// ============================================================
//  Salariés : ventes, stock, messages (db/21_salaries.sql)
//
//  Deux publics sur les mêmes adresses :
//   - la gestion (droit « equipe » : admin, gestionnaire) voit tout,
//     fixe les produits et les prix, réapprovisionne, invite ;
//   - le salarié (rôle « salarie ») enregistre ses ventes, voit le stock
//     et ses propres ventes, écrit au camping. middleware/auth.js lui ferme
//     tout le reste de l'API.
//
//  Une vente payée est un CAHIER DE SUIVI, pas un encaissement : rien ne part
//  en facture, au journal fiscal ni en comptabilité. Seule exception : une
//  vente « paiement plus tard » à un résident, portée sur sa facture
//  (lib/ventes-facture.js).
// ============================================================
const express = require('express');
const multer = require('multer');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { creerNotifsStaff } = require('../lib/notifications');
const { porterSurFacture, retirerDeLaFacture, remettreSurFacture, etatsFacturation } = require('../lib/ventes-facture');
const { auth, campingScope, droitsEffectifs } = require('../middleware/auth');
const { uploadDocument, signedUrl } = require('../lib/storage');

// Photo de l'étiquette d'une bouteille (numéro de série) : une image, 8 Mo au plus.
const photoSerie = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (req, f, cb) => cb(null, /^image\//.test(f.mimetype || '')),
}).single('photo');

const router = express.Router();
router.use(auth, campingScope);

const MODES_RECUS = ['especes', 'carte', 'cheque', 'autre'];
const MODES = [...MODES_RECUS, 'plus_tard'];   // plus_tard : db/28
const LIBELLES_MODES = { especes: 'espèces', carte: 'carte', cheque: 'chèque', autre: 'autre paiement', plus_tard: 'à payer plus tard' };
const DEJA_FACTUREE = 'Cet article est déjà sur une facture du résident : enregistrez le paiement sur la facture.';
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

const estSalarie = (req) => req.activeRole === 'salarie';
const estGestion = (req) => !!droitsEffectifs(req.activeRole, req.activePermissions).equipe;

function gestion(req, res, next) {
  if (!estGestion(req)) return res.status(403).json({ error: 'Réservé à la gestion du camping' });
  next();
}
function gestionOuSalarie(req, res, next) {
  if (!estGestion(req) && !estSalarie(req)) return res.status(403).json({ error: 'Accès refusé' });
  next();
}

// Erreurs levées par les fonctions SQL equipe_* -> message en français.
const ERREURS_SQL = {
  stock_insuffisant: [409, 'Stock insuffisant pour cette vente.'],
  produit_introuvable: [404, 'Produit introuvable ou désactivé.'],
  quantite_invalide: [400, 'Quantité invalide.'],
  vente_introuvable: [404, 'Vente introuvable.'],
  deja_annulee: [409, 'Cette vente est déjà annulée.'],
  stock_non_suivi: [400, 'Le stock de ce produit n’est pas suivi.'],
  type_invalide: [400, 'Opération de stock invalide.'],
};
function erreurSql(res, error, contexte) {
  const cle = Object.keys(ERREURS_SQL).find((k) => String(error?.message || '').includes(k));
  if (cle) { const [code, msg] = ERREURS_SQL[cle]; return res.status(code).json({ error: msg }); }
  console.error(`[equipe:${contexte}]`, error?.message);
  return res.status(500).json({ error: 'Erreur serveur' });
}

// Début du jour à Paris, en ISO (pour « annulable dans la journée » et les
// filtres par date). Le décalage est lu à 0 h UTC du jour, avant le
// changement d'heure de 2-3 h : juste même les jours de bascule.
function debutJourParis(d = new Date()) {
  const jour = d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' }); // AAAA-MM-JJ
  const minuitUtc = new Date(`${jour}T00:00:00Z`);
  const tz = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', timeZoneName: 'shortOffset' })
    .formatToParts(minuitUtc).find((p) => p.type === 'timeZoneName').value; // « GMT+1 »
  const m = tz.match(/GMT([+-])(\d+)(?::(\d+))?/);
  const minutes = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 0;
  return new Date(minuitUtc.getTime() - minutes * 60000).toISOString();
}

/* ------------------------------- Moi ------------------------------------ */

// GET /api/equipe/moi -> ce que l'écran doit afficher
router.get('/moi', gestionOuSalarie, (req, res) => {
  res.json({ salarie: estSalarie(req), gestion: estGestion(req), user_id: req.user.uid });
});

/* ----------------------------- Produits --------------------------------- */

// GET /api/equipe/produits (?inclure_inactifs=1 pour la gestion)
router.get('/produits', gestionOuSalarie, async (req, res) => {
  try {
    let q = supabase.from('equipe_produits').select('*').eq('camping_id', req.activeCampingId);
    if (!(estGestion(req) && req.query.inclure_inactifs === '1')) q = q.eq('actif', true);
    const { data, error } = await q.order('nom');
    if (error) throw error;
    res.json({ produits: data || [] });
  } catch (e) { console.error('[equipe:produits]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

function lireProduit(b, creation) {
  const out = {};
  if (b.nom !== undefined) out.nom = String(b.nom || '').trim();
  if (b.prix_ttc !== undefined) out.prix_ttc = r2(String(b.prix_ttc).replace(',', '.'));
  if (b.stock_suivi !== undefined) out.stock_suivi = !!b.stock_suivi;
  if (b.seuil_alerte !== undefined) out.seuil_alerte = Math.max(0, parseInt(b.seuil_alerte, 10) || 0);
  if (b.actif !== undefined) out.actif = !!b.actif;
  if (b.numero_serie_requis !== undefined) out.numero_serie_requis = !!b.numero_serie_requis;
  if (creation && b.stock !== undefined) out.stock = Math.max(0, parseInt(b.stock, 10) || 0);
  if ('nom' in out && !out.nom) return { error: 'Nom du produit requis.' };
  if ('prix_ttc' in out && (!Number.isFinite(out.prix_ttc) || out.prix_ttc < 0)) return { error: 'Prix invalide.' };
  return { out };
}

// POST /api/equipe/produits { nom, prix_ttc, stock_suivi, stock, seuil_alerte }
router.post('/produits', gestion, async (req, res) => {
  try {
    const { out, error: errV } = lireProduit(req.body || {}, true);
    if (errV) return res.status(400).json({ error: errV });
    if (!out.nom) return res.status(400).json({ error: 'Nom du produit requis.' });
    const stockInitial = out.stock_suivi ? (out.stock || 0) : 0;
    delete out.stock;   // le stock de départ passe par un mouvement « inventaire », pour l'historique
    const { data, error } = await supabase.from('equipe_produits')
      .insert({ ...out, stock: 0, camping_id: req.activeCampingId }).select().single();
    if (error) throw error;
    let produit = data;
    if (produit.stock_suivi && stockInitial > 0) {
      const r = await supabase.rpc('equipe_stock', { p_camping: req.activeCampingId, p_produit: produit.id,
        p_type: 'inventaire', p_valeur: stockInitial, p_user: req.user.uid, p_note: 'Stock de départ' });
      if (r.error) throw r.error;
      produit = (Array.isArray(r.data) ? r.data[0] : r.data) || produit;
    }
    await writeAudit(req, { action: 'create', entite: 'equipe_produits', entite_id: produit.id, apres: produit });
    res.status(201).json({ produit });
  } catch (e) { console.error('[equipe:produit-create]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// PUT /api/equipe/produits/:id { nom?, prix_ttc?, stock_suivi?, seuil_alerte?, actif? }
// Le stock ne se modifie pas ici : réapprovisionnement ou inventaire.
router.put('/produits/:id', gestion, async (req, res) => {
  try {
    const { out, error: errV } = lireProduit(req.body || {}, false);
    if (errV) return res.status(400).json({ error: errV });
    const { data: avant } = await supabase.from('equipe_produits').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!avant) return res.status(404).json({ error: 'Produit introuvable.' });
    const { data, error } = await supabase.from('equipe_produits').update(out)
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).select().single();
    if (error) throw error;
    await writeAudit(req, { action: 'update', entite: 'equipe_produits', entite_id: data.id, avant, apres: data });
    res.json({ produit: data });
  } catch (e) { console.error('[equipe:produit-update]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/equipe/produits/:id/stock { type: 'reappro'|'inventaire', quantite, note? }
router.post('/produits/:id/stock', gestion, async (req, res) => {
  const b = req.body || {};
  if (!['reappro', 'inventaire'].includes(b.type)) return res.status(400).json({ error: 'Opération de stock invalide.' });
  const q = parseInt(b.quantite, 10);
  if (!Number.isInteger(q) || q < 0 || (b.type === 'reappro' && q === 0)) return res.status(400).json({ error: 'Quantité invalide.' });
  const { data, error } = await supabase.rpc('equipe_stock', { p_camping: req.activeCampingId, p_produit: req.params.id,
    p_type: b.type, p_valeur: q, p_user: req.user.uid, p_note: b.note || null });
  if (error) return erreurSql(res, error, 'stock');
  const produit = Array.isArray(data) ? data[0] : data;
  await writeAudit(req, { action: 'update', entite: 'equipe_produits', entite_id: req.params.id,
    apres: { stock: { type: b.type, quantite: q, stock: produit?.stock } } });
  res.json({ produit });
});

// GET /api/equipe/mouvements?produit_id=  -> historique du stock (50 derniers)
router.get('/mouvements', gestion, async (req, res) => {
  try {
    let q = supabase.from('equipe_stock_mouvements').select('*').eq('camping_id', req.activeCampingId);
    if (req.query.produit_id) q = q.eq('produit_id', req.query.produit_id);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(100);
    if (error) throw error;
    const noms = await nomsUtilisateurs((data || []).map((m) => m.user_id));
    res.json({ mouvements: (data || []).map((m) => ({ ...m, user_nom: noms[m.user_id] || null })) });
  } catch (e) { console.error('[equipe:mouvements]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* ------------------------------ Ventes ---------------------------------- */

async function nomsUtilisateurs(ids) {
  const uniques = [...new Set(ids.filter(Boolean))];
  if (!uniques.length) return {};
  const { data } = await supabase.from('utilisateurs').select('id,nom,prenom,email').in('id', uniques);
  const out = {};
  (data || []).forEach((u) => { out[u.id] = `${u.prenom || ''} ${u.nom || ''}`.trim() || u.email; });
  return out;
}

// GET /api/equipe/ventes?du=AAAA-MM-JJ&au=AAAA-MM-JJ&vendeur_id=&produit_id=&resident_id=
// Le salarié ne voit que ses ventes. Totaux hors ventes annulées.
//   - montant, quantite, par_produit : ce qui a été VENDU dans la période ;
//   - par_mode, especes : l'argent REÇU dans la période, au nom de qui l'a
//     reçu (une vente « plus tard » compte le jour où elle est payée) ;
//   - a_encaisser : toutes les ventes pas encore payées, sans limite de date,
//     sauf celles d'une facture émise (elles se règlent avec elle).
router.get('/ventes', gestionOuSalarie, async (req, res) => {
  try {
    const personne = estSalarie(req) ? req.user.uid : (req.query.vendeur_id || null);
    const lire = (colonnePersonne = 'vendeur_id') => {
      let q = supabase.from('equipe_ventes').select('*').eq('camping_id', req.activeCampingId);
      if (personne) q = q.eq(colonnePersonne, personne);
      if (req.query.produit_id) q = q.eq('produit_id', req.query.produit_id);
      if (req.query.resident_id) q = q.eq('resident_id', req.query.resident_id);
      // Retrouver la vente d'une bouteille par son numéro de série.
      if (req.query.serie) q = q.contains('numeros_serie', [String(req.query.serie).trim().toUpperCase()]);
      return q;
    };
    const jour = /^\d{4}-\d{2}-\d{2}$/;
    const debut = jour.test(req.query.du || '') ? debutJourParis(new Date(`${req.query.du}T12:00:00Z`)) : null;
    let fin = null;
    if (jour.test(req.query.au || '')) {
      const lendemain = new Date(`${req.query.au}T12:00:00Z`); lendemain.setUTCDate(lendemain.getUTCDate() + 1);
      fin = debutJourParis(lendemain);
    }
    const borner = (q, col) => {
      if (debut) q = q.gte(col, debut);
      if (fin) q = q.lt(col, fin);
      return q.order(col, { ascending: false }).limit(1000);
    };
    const [vendues, payees, dues] = await Promise.all([
      borner(lire(), 'created_at'),
      borner(lire('payee_par').not('payee_at', 'is', null), 'payee_at'),
      lire().eq('mode_paiement', 'plus_tard').is('annulee_at', null).order('created_at', { ascending: true }).limit(1000),
    ]);
    if (vendues.error) throw vendues.error;
    // payee_at absent : db/28 pas encore exécutée, on n'offre pas « plus tard ».
    const plusTardPossible = !payees.error;
    if (dues.error) throw dues.error;
    const ventes = vendues.data || [];
    const encaissees = payees.data || [];
    const etats = await etatsFacturation(req.activeCampingId, [...ventes, ...(dues.data || [])]);
    const etatDe = (v) => (v.mode_paiement === 'plus_tard' && !v.annulee_at && etats[v.prestation_id]) || null;
    const aEncaisser = (dues.data || []).filter((v) => etatDe(v)?.etat !== 'facturee');

    const toutes = [...ventes, ...encaissees, ...aEncaisser];
    const noms = await nomsUtilisateurs(toutes.flatMap((v) => [v.vendeur_id, v.annulee_par, v.payee_par]));
    const rids = [...new Set(toutes.map((v) => v.resident_id).filter(Boolean))];
    const residents = {};
    if (rids.length) {
      const { data: rs } = await supabase.from('residents').select('id,nom,prenom').in('id', rids);
      (rs || []).forEach((r) => { residents[r.id] = `${r.prenom || ''} ${r.nom || ''}`.trim(); });
    }

    const debutJour = debutJourParis();
    const totaux = { montant: 0, quantite: 0, par_mode: {}, par_produit: {}, par_vendeur: {}, a_encaisser: 0 };
    const vendeur = (id) => (totaux.par_vendeur[id] ||= { nom: noms[id] || '—', quantite: 0, montant: 0, especes: 0 });
    const recevoir = (v, qui) => {
      totaux.par_mode[v.mode_paiement] = r2((totaux.par_mode[v.mode_paiement] || 0) + Number(v.montant));
      if (v.mode_paiement === 'especes') { const vd = vendeur(qui); vd.especes = r2(vd.especes + Number(v.montant)); }
    };
    const presenter = ({ photo_serie: photoSerie, ...v }) => ({
      ...v,
      a_photo_serie: !!photoSerie,
      vendeur_nom: noms[v.vendeur_id] || '—',
      annulee_par_nom: v.annulee_par ? (noms[v.annulee_par] || '—') : null,
      payee_par_nom: v.payee_par ? (noms[v.payee_par] || '—') : null,
      resident_nom: v.resident_id ? (residents[v.resident_id] || 'Résident') : null,
      facturation: etatDe(v)?.etat || null,
      facture_numero: estGestion(req) ? (etatDe(v)?.numero || null) : null,
      annulable: !v.annulee_at && etatDe(v)?.etat !== 'facturee' && (estGestion(req) || (v.vendeur_id === req.user.uid && v.created_at >= debutJour)),
      encaissable: !v.annulee_at && v.mode_paiement === 'plus_tard' && etatDe(v)?.etat !== 'facturee',
    });
    for (const v of ventes) {
      if (v.annulee_at) continue;
      totaux.montant = r2(totaux.montant + Number(v.montant));
      totaux.quantite += v.quantite;
      const p = (totaux.par_produit[v.produit_nom] ||= { quantite: 0, montant: 0 });
      p.quantite += v.quantite; p.montant = r2(p.montant + Number(v.montant));
      const vd = vendeur(v.vendeur_id);
      vd.quantite += v.quantite; vd.montant = r2(vd.montant + Number(v.montant));
      // Payée sur le moment ; les paiements différés sont comptés juste après.
      if (v.mode_paiement !== 'plus_tard' && !v.payee_at) recevoir(v, v.vendeur_id);
    }
    for (const v of encaissees) if (!v.annulee_at) recevoir(v, v.payee_par || v.vendeur_id);
    totaux.a_encaisser = r2(aEncaisser.reduce((s, v) => s + Number(v.montant), 0));

    res.json({ ventes: ventes.map(presenter), a_encaisser: aEncaisser.map(presenter), totaux, plus_tard_possible: plusTardPossible });
  } catch (e) { console.error('[equipe:ventes]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/equipe/clients?q= -> locataires actifs pour noter l'acheteur
// (nom + emplacement seulement : le salarié n'a pas accès aux fiches).
router.get('/clients', gestionOuSalarie, async (req, res) => {
  try {
    const { data, error } = await supabase.from('residents').select('id,nom,prenom,emplacement_id')
      .eq('camping_id', req.activeCampingId).eq('actif', true).order('nom');
    if (error) throw error;
    const eids = [...new Set((data || []).map((r) => r.emplacement_id).filter(Boolean))];
    const emps = {};
    if (eids.length) {
      const { data: es } = await supabase.from('emplacements').select('id,numero').in('id', eids);
      (es || []).forEach((e) => { emps[e.id] = e.numero; });
    }
    res.json({ clients: (data || []).map((r) => ({
      id: r.id, nom: `${r.prenom || ''} ${r.nom || ''}`.trim(), emplacement: emps[r.emplacement_id] || null,
    })) });
  } catch (e) { console.error('[equipe:clients]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/equipe/ventes { produit_id, quantite, mode_paiement, resident_id | client, note? }
// L'acheteur est obligatoire : un locataire (resident_id) ou un nom (client).
// Le prix vient du produit : ni le salarié ni l'écran ne le fixent.
function lirePhotoSerie(req, res, next) {
  photoSerie(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Photo trop lourde (8 Mo au plus).' : 'Photo illisible.' });
    next();
  });
}

// Numéros saisis : tableau, ou texte JSON (envoi avec photo), ou texte séparé par virgules.
function lireNumerosSerie(brut) {
  let l = brut;
  if (typeof l === 'string') { try { l = JSON.parse(l); } catch { l = l.split(/[,;\n]/); } }
  if (!Array.isArray(l)) return [];
  return [...new Set(l.map((x) => String(x == null ? '' : x).trim().toUpperCase().slice(0, 60)).filter(Boolean))];
}

router.post('/ventes', gestionOuSalarie, lirePhotoSerie, async (req, res) => {
  const b = req.body || {};
  const quantite = parseInt(b.quantite, 10);
  if (!b.produit_id) return res.status(400).json({ error: 'Choisissez un produit.' });
  if (!Number.isInteger(quantite) || quantite <= 0 || quantite > 999) return res.status(400).json({ error: 'Quantité invalide.' });
  if (!MODES.includes(b.mode_paiement)) return res.status(400).json({ error: 'Moyen de paiement invalide.' });

  let residentId = b.resident_id || null;
  const client = String(b.client || '').trim().slice(0, 120) || null;
  if (!residentId && !client) return res.status(400).json({ error: 'Indiquez l\u2019acheteur : nom ou numéro de parcelle.' });
  if (residentId) {
    const { data: r } = await supabase.from('residents').select('id')
      .eq('camping_id', req.activeCampingId).eq('id', residentId).maybeSingle();
    if (!r) return res.status(400).json({ error: 'Locataire introuvable.' });
  }
  // Numéro de série obligatoire (bouteilles de gaz…) : un par article, ou une photo.
  const { data: prod } = await supabase.from('equipe_produits').select('*')
    .eq('camping_id', req.activeCampingId).eq('id', b.produit_id).maybeSingle();
  const numeros = lireNumerosSerie(b.numeros_serie);
  const photo = req.file || null;
  if (prod?.numero_serie_requis && !photo && numeros.length < quantite) {
    return res.status(400).json({ error: quantite > 1
      ? `Numéro de série obligatoire : saisissez les ${quantite} numéros, ou prenez l\u2019étiquette en photo.`
      : 'Numéro de série obligatoire : saisissez-le, ou prenez l\u2019étiquette en photo.' });
  }
  if (numeros.length > quantite) return res.status(400).json({ error: `${numeros.length} numéros de série pour ${quantite} article${quantite > 1 ? 's' : ''}.` });
  const { data, error } = await supabase.rpc('equipe_vendre', {
    p_camping: req.activeCampingId, p_produit: b.produit_id, p_quantite: quantite, p_mode: b.mode_paiement,
    p_vendeur: req.user.uid, p_resident: residentId,
    p_client: client, p_note: b.note ? String(b.note).slice(0, 500) : null,
  });
  if (error && b.mode_paiement === 'plus_tard' && /mode_paiement_check/.test(error.message || '')) {
    return res.status(409).json({ error: 'Le paiement plus tard n\u2019est pas encore activé (db/28 à exécuter).' });
  }
  if (error) return erreurSql(res, error, 'vente');
  let vente = Array.isArray(data) ? data[0] : data;

  // Numéros et photo sont joints à la vente. S'ils ne peuvent pas l'être alors
  // qu'ils sont obligatoires, la vente est annulée (stock remis) : jamais une
  // bouteille vendue sans sa trace.
  if (vente && (numeros.length || photo)) {
    try {
      const maj = {};
      if (numeros.length) maj.numeros_serie = numeros;
      if (photo) {
        const ext = (photo.mimetype.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '');
        maj.photo_serie = await uploadDocument(`equipe/${req.activeCampingId}/series/${vente.id}.${ext}`, photo.buffer, photo.mimetype);
      }
      const { data: v2, error: e2 } = await supabase.from('equipe_ventes').update(maj)
        .eq('camping_id', req.activeCampingId).eq('id', vente.id).select().single();
      if (e2) throw e2;
      vente = v2 || vente;
    } catch (e) {
      console.error('[equipe:vente-serie]', e.message);
      if (prod?.numero_serie_requis) {
        await supabase.rpc('equipe_annuler_vente', { p_camping: req.activeCampingId, p_vente: vente.id, p_user: req.user.uid });
        return res.status(500).json({ error: 'Le numéro de série n\u2019a pas pu être enregistré : la vente est annulée, réessayez.' });
      }
    }
  }
  await writeAudit(req, { action: 'create', entite: 'equipe_ventes', entite_id: vente?.id, apres: vente });

  // À payer plus tard par un résident : portée sur sa prochaine facture.
  const surFacture = vente?.mode_paiement === 'plus_tard' && await porterSurFacture(req.activeCampingId, vente);

  // Vente d'un salarié : la gestion est prévenue (best-effort).
  if (estSalarie(req) && vente) {
    try {
      const noms = await nomsUtilisateurs([req.user.uid]);
      let acheteur = client;
      if (residentId) {
        const { data: r } = await supabase.from('residents').select('nom,prenom').eq('id', residentId).maybeSingle();
        acheteur = r ? `${r.prenom || ''} ${r.nom || ''}`.trim() : null;
      }
      const montant = Number(vente.montant).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
      creerNotifsStaff(req.activeCampingId, { type: 'vente_equipe',
        titre: `Vente de ${noms[req.user.uid] || 'un salarié'} : ${vente.quantite} × ${vente.produit_nom}`,
        corps: [montant, LIBELLES_MODES[vente.mode_paiement], acheteur, surFacture ? 'ajouté à sa facture' : null].filter(Boolean).join(' · '),
        entite: 'equipe_vente', entite_id: vente.id, lien: '#/equipe', perm: 'equipe' });
    } catch { /* notification facultative */ }
  }

  // Stock bas : la gestion est prévenue (best-effort).
  try {
    const { data: p } = await supabase.from('equipe_produits').select('nom,stock,stock_suivi,seuil_alerte')
      .eq('id', b.produit_id).maybeSingle();
    if (p && p.stock_suivi && p.stock <= p.seuil_alerte) {
      creerNotifsStaff(req.activeCampingId, { type: 'stock_bas', titre: `Stock bas : ${p.nom}`,
        corps: `Il reste ${p.stock} en stock.`, lien: '#/stock', perm: 'equipe' });
    }
  } catch { /* notification facultative */ }
  res.status(201).json({ vente, sur_facture: !!surFacture });
});

// GET /api/equipe/ventes/:id/photo -> lien temporaire vers la photo du numéro de série.
// Le salarié : ses propres ventes. La gestion : toutes.
router.get('/ventes/:id/photo', gestionOuSalarie, async (req, res) => {
  try {
    const { data: v } = await supabase.from('equipe_ventes').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!v || !v.photo_serie) return res.status(404).json({ error: 'Pas de photo pour cette vente.' });
    if (!estGestion(req) && v.vendeur_id !== req.user.uid) return res.status(403).json({ error: 'Accès refusé' });
    res.json({ url: await signedUrl(v.photo_serie, 300) });
  } catch (e) { console.error('[equipe:photo]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/equipe/ventes/:id/annuler
// Le salarié : sa propre vente, le jour même. La gestion : toute vente.
router.post('/ventes/:id/annuler', gestionOuSalarie, async (req, res) => {
  const { data: v } = await supabase.from('equipe_ventes').select('*')
    .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
  if (!v) return res.status(404).json({ error: 'Vente introuvable.' });
  if (!estGestion(req)) {
    if (v.vendeur_id !== req.user.uid) return res.status(403).json({ error: 'Vous ne pouvez annuler que vos propres ventes.' });
    if (v.created_at < debutJourParis()) {
      return res.status(403).json({ error: 'Une vente d’un jour précédent ne peut être annulée que par le camping.' });
    }
  }
  let retrait = { ok: true, annulee: null };
  if (!v.annulee_at) {
    try { retrait = await retirerDeLaFacture(req.activeCampingId, v); }
    catch (e) { console.error('[equipe:annuler]', e.message); return res.status(500).json({ error: 'Erreur serveur' }); }
    if (!retrait.ok) return res.status(409).json({ error: DEJA_FACTUREE });
  }
  const { data, error } = await supabase.rpc('equipe_annuler_vente', {
    p_camping: req.activeCampingId, p_vente: req.params.id, p_user: req.user.uid,
  });
  if (error) {
    if (!/deja_annulee/.test(error.message || '')) await remettreSurFacture(req.activeCampingId, retrait.annulee);
    return erreurSql(res, error, 'annuler');
  }
  const vente = Array.isArray(data) ? data[0] : data;
  await writeAudit(req, { action: 'update', entite: 'equipe_ventes', entite_id: req.params.id, avant: v, apres: vente });
  res.json({ vente });
});

// POST /api/equipe/ventes/:id/encaisser { mode_paiement }
// L'acheteur paie une vente « plus tard ». Le salarié n'encaisse que ses ventes.
router.post('/ventes/:id/encaisser', gestionOuSalarie, async (req, res) => {
  try {
    const mode = req.body?.mode_paiement;
    if (!MODES_RECUS.includes(mode)) return res.status(400).json({ error: 'Moyen de paiement invalide.' });
    const { data: v } = await supabase.from('equipe_ventes').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!v) return res.status(404).json({ error: 'Vente introuvable.' });
    if (!estGestion(req) && v.vendeur_id !== req.user.uid) {
      return res.status(403).json({ error: 'Vous ne pouvez encaisser que vos propres ventes.' });
    }
    if (v.annulee_at || v.mode_paiement !== 'plus_tard') return res.status(409).json({ error: 'Cette vente est déjà payée ou annulée.' });
    // D'abord la retirer de la facture à venir : jamais encaissée et facturée à la fois.
    const retrait = await retirerDeLaFacture(req.activeCampingId, v);
    if (!retrait.ok) return res.status(409).json({ error: DEJA_FACTUREE });
    // Les conditions sont dans la mise à jour : deux encaissements simultanés
    // ne peuvent pas passer tous les deux, ni une vente annulée entre-temps.
    const { data: vente, error } = await supabase.from('equipe_ventes')
      .update({ mode_paiement: mode, payee_at: new Date().toISOString(), payee_par: req.user.uid })
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id)
      .eq('mode_paiement', 'plus_tard').is('annulee_at', null).select().maybeSingle();
    if (error) { await remettreSurFacture(req.activeCampingId, retrait.annulee); throw error; }
    if (!vente) return res.status(409).json({ error: 'Cette vente est déjà payée ou annulée.' });
    await writeAudit(req, { action: 'update', entite: 'equipe_ventes', entite_id: v.id, avant: v, apres: vente });
    res.json({ vente });
  } catch (e) { console.error('[equipe:encaisser]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* ----------------------------- Salariés --------------------------------- */

// GET /api/equipe/salaries -> comptes salariés du camping + ventes du mois
router.get('/salaries', gestion, async (req, res) => {
  try {
    const { data: liens, error } = await supabase.from('user_campings').select('user_id')
      .eq('camping_id', req.activeCampingId).eq('role', 'salarie');
    if (error) throw error;
    const ids = (liens || []).map((l) => l.user_id);
    if (!ids.length) return res.json({ salaries: [] });
    const { data: users } = await supabase.from('utilisateurs')
      .select('id,email,nom,prenom,actif,doit_changer_mdp').in('id', ids);
    const { data: nonLus } = await supabase.from('equipe_messages').select('salarie_id')
      .eq('camping_id', req.activeCampingId).eq('auteur', 'salarie').eq('lu', false);
    const nl = {};
    (nonLus || []).forEach((m) => { nl[m.salarie_id] = (nl[m.salarie_id] || 0) + 1; });
    const salaries = (users || []).map((u) => ({
      id: u.id, email: u.email, nom: `${u.prenom || ''} ${u.nom || ''}`.trim() || u.email,
      en_attente: !!u.doit_changer_mdp, non_lus: nl[u.id] || 0,
    })).sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
    res.json({ salaries });
  } catch (e) { console.error('[equipe:salaries]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/equipe/salaries { email, nom, prenom } ou { resident_id }
// Crée l'accès salarié et envoie les identifiants par e-mail (bouton de la
// gestion : jamais automatique). Un locataire déjà enregistré est invité
// avec l'adresse de sa fiche.
router.post('/salaries', gestion, async (req, res) => {
  try {
    const b = { ...(req.body || {}) };
    if (b.resident_id) {
      const { data: r } = await supabase.from('residents').select('id,nom,prenom,email')
        .eq('camping_id', req.activeCampingId).eq('id', b.resident_id).maybeSingle();
      if (!r) return res.status(404).json({ error: 'Locataire introuvable.' });
      if (!r.email) {
        return res.status(400).json({ error: 'Ce locataire n’a pas d’adresse e-mail : ajoutez-la sur sa fiche, elle lui servira d’identifiant.' });
      }
      b.email = r.email; b.nom = b.nom || r.nom; b.prenom = b.prenom || r.prenom;
    }
    const { creerAcces } = require('./admin');
    const out = await creerAcces(req, { email: b.email, nom: b.nom, prenom: b.prenom, role: 'salarie' });
    res.status(out.status).json(out.json);
  } catch (e) { console.error('[equipe:inviter]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// DELETE /api/equipe/salaries/:id -> retire l'accès (les ventes restent)
router.delete('/salaries/:id', gestion, async (req, res) => {
  try {
    const { data: lien } = await supabase.from('user_campings').select('user_id,role')
      .eq('camping_id', req.activeCampingId).eq('user_id', req.params.id).maybeSingle();
    if (!lien || lien.role !== 'salarie') return res.status(404).json({ error: 'Salarié introuvable.' });
    const { error } = await supabase.from('user_campings').delete()
      .eq('camping_id', req.activeCampingId).eq('user_id', req.params.id);
    if (error) throw error;
    await writeAudit(req, { action: 'delete', entite: 'user_campings', entite_id: req.params.id, avant: lien });
    res.json({ ok: true });
  } catch (e) { console.error('[equipe:retirer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* ----------------------------- Messages --------------------------------- */

// La conversation est celle du salarié connecté, ou celle choisie par la gestion.
async function conversation(req) {
  if (estSalarie(req)) return req.user.uid;
  const sid = req.query.salarie_id || (req.body && req.body.salarie_id);
  if (!sid) return null;
  const { data } = await supabase.from('user_campings').select('user_id')
    .eq('camping_id', req.activeCampingId).eq('user_id', sid).eq('role', 'salarie').maybeSingle();
  return data ? sid : null;
}

async function lireNotifs(userId, type, entiteId) {
  try {
    await supabase.from('notifications').update({ lu: true, lu_at: new Date().toISOString() })
      .eq('destinataire_user_id', userId).eq('type', type).eq('entite_id', entiteId).eq('lu', false);
  } catch (e) { console.error('[equipe:notifs-lues]', e.message); }
}

// GET /api/equipe/messages/non-lus -> badge
router.get('/messages/non-lus', gestionOuSalarie, async (req, res) => {
  try {
    let q = supabase.from('equipe_messages').select('id').eq('camping_id', req.activeCampingId).eq('lu', false);
    q = estSalarie(req) ? q.eq('salarie_id', req.user.uid).eq('auteur', 'gestion') : q.eq('auteur', 'salarie');
    const { data, error } = await q;
    if (error) throw error;
    res.json({ total: (data || []).length });
  } catch (e) { console.error('[equipe:non-lus]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/equipe/messages?salarie_id= -> fil, et marque lus les messages reçus
router.get('/messages', gestionOuSalarie, async (req, res) => {
  try {
    const sid = await conversation(req);
    if (!sid) return res.status(400).json({ error: 'Salarié introuvable.' });
    const { data, error } = await supabase.from('equipe_messages').select('*')
      .eq('camping_id', req.activeCampingId).eq('salarie_id', sid).order('created_at');
    if (error) throw error;
    const recus = estSalarie(req) ? 'gestion' : 'salarie';
    await supabase.from('equipe_messages').update({ lu: true })
      .eq('camping_id', req.activeCampingId).eq('salarie_id', sid).eq('auteur', recus).eq('lu', false);
    // Lire le fil vaut lecture de ses notifications (pastille de l'icone).
    await lireNotifs(req.user.uid, estSalarie(req) ? 'message_equipe' : 'message_salarie', sid);
    const noms = await nomsUtilisateurs((data || []).map((m) => m.auteur_id));
    res.json({ messages: (data || []).map((m) => ({ ...m, auteur_nom: noms[m.auteur_id] || null })) });
  } catch (e) { console.error('[equipe:messages]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/equipe/messages { corps, salarie_id? }
router.post('/messages', gestionOuSalarie, async (req, res) => {
  try {
    const corps = String((req.body || {}).corps || '').trim();
    if (!corps) return res.status(400).json({ error: 'Message vide.' });
    if (corps.length > 4000) return res.status(400).json({ error: 'Message trop long (4000 caractères au plus).' });
    const sid = await conversation(req);
    if (!sid) return res.status(400).json({ error: 'Salarié introuvable.' });
    const auteur = estSalarie(req) ? 'salarie' : 'gestion';
    const { data, error } = await supabase.from('equipe_messages').insert({
      camping_id: req.activeCampingId, salarie_id: sid, auteur, auteur_id: req.user.uid, corps,
    }).select().single();
    if (error) throw error;

    // Notification in-app (et push si l'appareil est inscrit), best-effort.
    const extrait = corps.length > 120 ? corps.slice(0, 117) + '…' : corps;
    if (auteur === 'salarie') {
      const noms = await nomsUtilisateurs([req.user.uid]);
      creerNotifsStaff(req.activeCampingId, { type: 'message_salarie', titre: `Message de ${noms[req.user.uid] || 'un salarié'}`,
        corps: extrait, entite: 'salarie', entite_id: sid, lien: '#/equipe-messages', perm: 'equipe' });
    } else {
      // La notification d'abord : la pastille du push la compte.
      (async () => {
        const { data: n, error: e } = await supabase.from('notifications').insert({ camping_id: req.activeCampingId,
          canal: 'staff', destinataire_user_id: sid, type: 'message_equipe', titre: 'Nouveau message du camping',
          corps: extrait, entite: 'salarie', entite_id: sid, lien: '#/mes-messages', donnees: {} }).select('id').maybeSingle();
        if (e) console.error('[equipe:notif]', e.message);
        await require('../lib/push').pushStaff([sid], { titre: 'Nouveau message du camping', corps: extrait,
          donnees: { type: 'message_equipe', entite: 'salarie', entite_id: sid }, notifIds: n ? { [sid]: n.id } : {} });
      })().catch(() => {});
    }
    res.status(201).json({ message: data });
  } catch (e) { console.error('[equipe:message]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

module.exports = router;
module.exports.debutJourParis = debutJourParis;
