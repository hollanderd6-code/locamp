const express = require('express');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { envoyerActivation } = require('../lib/portail-auth');
const { buildReleve } = require('../lib/releve');
const { lireReprises, regleParReprise } = require('../lib/reprise');
const { exStart } = require('../lib/releve');
const { buildRelevePdf } = require('../lib/pdf');
const { removeDocument } = require('../lib/storage');
const { auth, campingScope, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(auth, campingScope);

const RES_FIELDS = ['emplacement_id', 'civilite', 'nom', 'prenom',
  // Co-titulaire (couple) : figure sur le contrat et les factures.
  'co_civilite', 'co_nom', 'co_prenom', 'date_naissance', 'nationalite',
  'email', 'telephone', 'adresse', 'foyer', 'notes_internes', 'actif',
  // Client entreprise (B2B) : requis pour produire une facture Factur-X.
  'raison_sociale', 'siret', 'tva_intra', 'adresse_cp', 'adresse_ville', 'adresse_pays',
  // Attestation d'assurance (echeances / rappels automatiques).
  'assurance_expire_le', 'assurance_ref'];

// Le condensat du mot de passe du portail ne quitte jamais le serveur :
// l'écran de gestion n'a besoin que de savoir si l'espace est activé.
function sansSecret(r) {
  if (!r) return r;
  const { mot_de_passe_hash, ...reste } = r;
  return { ...reste, portail_active: !!mot_de_passe_hash };
}

function pick(body, fields) {
  const out = {};
  for (const f of fields) if (body[f] !== undefined) out[f] = body[f];
  // L'adresse sert d'identifiant au portail locataire : on la range en
  // minuscules et sans espaces, sinon « Jean.Dupont@gmail.com » (majuscule
  // mise d'office par le téléphone) ne retrouverait jamais sa fiche.
  if (typeof out.email === 'string') out.email = out.email.trim().toLowerCase() || null;
  if (typeof out.telephone === 'string') out.telephone = out.telephone.trim() || null;
  return out;
}

// Un résident doit pouvoir être joint : au moins un e-mail OU un téléphone,
// sans que l'un des deux soit obligatoire à lui seul. Renvoie le message
// d'erreur à afficher, ou null si la fiche est valable.
const MSG_CONTACT = 'Indiquez au moins une adresse e-mail ou un numéro de téléphone.';
// Co-titulaire vide : on n'envoie pas les colonnes (une base sans db/32 refuserait
// toute création). Rempli, ou à effacer sur une fiche qui en avait un : on écrit.
const CO_FIELDS = ['co_civilite', 'co_nom', 'co_prenom'];
function nettoyerCo(body, avant = null) {
  const vide = CO_FIELDS.every((k) => !String(body[k] == null ? '' : body[k]).trim());
  const avaitCo = avant && CO_FIELDS.some((k) => avant[k]);
  for (const k of CO_FIELDS) {
    if (!(k in body)) continue;
    if (vide && !avaitCo) delete body[k];
    else body[k] = String(body[k] == null ? '' : body[k]).trim() || null;
  }
  return body;
}

function erreurContact(fiche) {
  const email = (fiche.email || '').trim();
  const tel = (fiche.telephone || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Adresse e-mail invalide.';
  if (tel && (tel.match(/\d/g) || []).length < 6) return 'Numéro de téléphone invalide.';
  if (!email && !tel) return MSG_CONTACT;
  return null;
}

// Recalcule le statut d'un emplacement selon qu'un résident y est rattaché.
// Ne touche pas aux statuts 'reserve' / 'indisponible' (gérés manuellement).
async function reconcileStatut(campingId, empId) {
  if (!empId) return;
  const { data: emp } = await supabase.from('emplacements')
    .select('statut').eq('camping_id', campingId).eq('id', empId).maybeSingle();
  if (!emp || ['reserve', 'indisponible'].includes(emp.statut)) return;

  const { count } = await supabase.from('residents')
    .select('id', { count: 'exact', head: true })
    .eq('camping_id', campingId).eq('emplacement_id', empId).eq('actif', true);

  const nouveau = (count || 0) > 0 ? 'occupe' : 'libre';
  if (nouveau !== emp.statut) {
    await supabase.from('emplacements').update({ statut: nouveau })
      .eq('camping_id', campingId).eq('id', empId);
  }
}

// GET /api/residents  (recherche ?q= sur nom/prénom/email/téléphone)
router.get('/', async (req, res) => {
  try {
    const cid = req.activeCampingId;
    let q = supabase.from('residents')
      .select('id,civilite,nom,prenom,email,telephone,emplacement_id,actif,compte_comptable,assurance_expire_le')
      .eq('camping_id', cid);
    const s = (req.query.q || '').trim();
    if (s) q = q.or(`nom.ilike.%${s}%,prenom.ilike.%${s}%,email.ilike.%${s}%,telephone.ilike.%${s}%`);
    const { data, error } = await q.order('nom');
    if (error) throw error;
    const residents = data || [];

    // Solde recalculé (même règle que le relevé de compte) : Σ factures − Σ règlements.
    // Négatif = avoir en faveur du client. Deux agrégats suffisent quel que soit le nombre de résidents.
    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
    const ids = residents.map((r) => r.id);
    const soldeMap = {};
    if (ids.length) {
      const [factR, reglR] = await Promise.all([
        supabase.from('factures').select('resident_id,total_ttc,statut').eq('camping_id', cid).in('resident_id', ids),
        supabase.from('reglements').select('resident_id,montant').eq('camping_id', cid).in('resident_id', ids),
      ]);
      (factR.data || []).forEach((f) => {
        if (f.statut === 'brouillon' || !f.resident_id) return;   // un brouillon n'est pas encore une créance
        soldeMap[f.resident_id] = (soldeMap[f.resident_id] || 0) + Number(f.total_ttc || 0);
      });
      (reglR.data || []).forEach((g) => {
        if (!g.resident_id) return;
        soldeMap[g.resident_id] = (soldeMap[g.resident_id] || 0) - Number(g.montant || 0);
      });
    }
    // Solde de reprise (d'avant Locamp) : débiteur (+) ou créditeur (−).
    for (const [rid, rep] of await lireReprises(cid, ids)) soldeMap[rid] = (soldeMap[rid] || 0) + rep.montant;
    residents.forEach((r) => { r.solde = r2(soldeMap[r.id] || 0); });

    // Conformité contrat : contrat de référence par résident (hors annulés) —
    // sans date de fin (illimité) sinon celui qui finit le plus tard — et signé ou non.
    const ctrMap = {};
    if (ids.length) {
      const { data: ctrs } = await supabase.from('contrats')
        .select('resident_id,date_fin,statut').eq('camping_id', cid).neq('statut', 'annule').in('resident_id', ids);
      (ctrs || []).forEach((c) => {
        const cur = ctrMap[c.resident_id];
        const mieux = !cur || (!c.date_fin && cur.date_fin) || (c.date_fin && cur.date_fin && c.date_fin > cur.date_fin);
        if (mieux) ctrMap[c.resident_id] = { date_fin: c.date_fin || null, signe: c.statut === 'signe' };
        else if (cur && !cur.signe && c.statut === 'signe' && (c.date_fin || null) === (cur.date_fin || null)) cur.signe = true;
      });
    }
    residents.forEach((r) => { r.contrat = ctrMap[r.id] || null; });

    // Espace locataire : activé ou non (le condensat ne quitte pas le serveur),
    // et dates de suivi (db/24 ; ignorées si la migration n'est pas passée).
    if (ids.length) {
      const [hashR, suiviR, coR] = await Promise.all([
        supabase.from('residents').select('id,mot_de_passe_hash').eq('camping_id', cid).in('id', ids),
        supabase.from('residents').select('id,portail_invite_le,portail_active_le,portail_derniere_visite').eq('camping_id', cid).in('id', ids),
        // Co-titulaire (db/32 ; ignoré si la migration n'est pas passée).
        supabase.from('residents').select('id,co_civilite,co_nom,co_prenom').eq('camping_id', cid).in('id', ids),
      ]);
      const co = {}; (coR.error ? [] : coR.data || []).forEach((x) => { co[x.id] = x; });
      const actif = new Set((hashR.data || []).filter((x) => x.mot_de_passe_hash).map((x) => x.id));
      const suivi = {}; (suiviR.error ? [] : suiviR.data || []).forEach((x) => { suivi[x.id] = x; });
      residents.forEach((r) => {
        const s = suivi[r.id] || {};
        r.portail_active = actif.has(r.id);
        r.portail_invite_le = s.portail_invite_le || null;
        r.portail_active_le = s.portail_active_le || null;
        r.portail_derniere_visite = s.portail_derniere_visite || null;
        const c = co[r.id] || {};
        r.co_civilite = c.co_civilite || null; r.co_nom = c.co_nom || null; r.co_prenom = c.co_prenom || null;
      });
    }

    res.json({ residents });
  } catch (e) {
    console.error('[residents:list]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET /api/residents/:id  (vue 360 : résident + emplacement + documents)
// GET /api/residents/prochain-compte -> numéro que recevrait un nouveau résident
// (aperçu : la séquence n'avance pas, le numéro est réservé à l'enregistrement).
router.get('/prochain-compte', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const cid = req.activeCampingId;
    const [{ data: camp }, { data: cpt }] = await Promise.all([
      supabase.from('campings').select('parametres').eq('id', cid).maybeSingle(),
      supabase.from('compteurs').select('valeur').eq('camping_id', cid).eq('cle', 'compte_client').maybeSingle()
        .then((r) => r, () => ({ data: null })),
    ]);
    const cc = (camp?.parametres || {}).comptabilite || {};
    const racine = String(cc.racine_client || '411').replace(/[^0-9A-Za-z]/g, '');
    const lng = Math.min(Math.max(Number(cc.longueur_seq_client || 5), 2), 8);
    let seq = Number(cpt?.valeur || 0) + 1;
    let compte = racine + String(seq).padStart(lng, '0');
    for (let i = 0; i < 500 && await titulaireCompte(cid, compte); i++) {
      seq++; compte = racine + String(seq).padStart(lng, '0');
    }
    res.json({ compte });
  } catch (e) { console.error('[residents:prochain-compte]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/residents/compte-libre?compte=&sauf=  -> contrôle immédiat dans le formulaire
router.get('/compte-libre', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const r = await compteSaisi(req.activeCampingId, req.query.compte, req.query.sauf || null);
    res.json(r.erreur ? { libre: false, error: r.erreur } : { libre: true, compte: r.compte });
  } catch (e) { console.error('[residents:compte-libre]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/residents/reprises -> soldes de reprise du camping (écran de saisie groupée)
router.get('/reprises', requireRole('admin', 'gestionnaire', 'comptabilite'), async (req, res) => {
  try {
    const reps = await lireReprises(req.activeCampingId);
    const { data: regs } = await supabase.from('reglements').select('affectations').eq('camping_id', req.activeCampingId);
    const regle = regleParReprise(regs);
    res.json({ reprises: [...reps.values()].map((r) => ({ ...r, regle: regle.get(r.id) || 0 })) });
  } catch (e) { console.error('[residents:reprises]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

router.get('/:id', async (req, res) => {
  try {
    const { data: resident, error } = await supabase.from('residents').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!resident) return res.status(404).json({ error: 'Résident introuvable' });

    let emplacement = null;
    if (resident.emplacement_id) {
      const { data } = await supabase.from('emplacements')
        .select('id,numero,secteur,type,statut,loyer_base')
        .eq('id', resident.emplacement_id).maybeSingle();
      emplacement = data || null;
    }
    const { data: documents } = await supabase.from('documents')
      .select('id,type,nom_fichier,date_expiration,created_at')
      .eq('camping_id', req.activeCampingId).eq('resident_id', resident.id)
      .order('created_at', { ascending: false });

    const reprise = (await lireReprises(req.activeCampingId, [resident.id])).get(resident.id) || null;
    res.json({ resident: sansSecret(resident), emplacement, documents: documents || [], reprise });
  } catch (e) {
    console.error('[residents:get]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// POST /api/residents  (admin, gestionnaire)
// Génère le prochain compte auxiliaire client : racine + séquence paddée (ex. 411 + 00001)
// Un numéro saisi à la main (repris de l'ancien logiciel ou du comptable)
// peut se trouver sur le chemin de la séquence : on saute les numéros pris.
async function nextCompteClient(campingId) {
  const { data: camp } = await supabase.from('campings').select('parametres').eq('id', campingId).maybeSingle();
  const cc = (camp?.parametres || {}).comptabilite || {};
  const racine = String(cc.racine_client || '411').replace(/[^0-9A-Za-z]/g, '');
  const lng = Math.min(Math.max(Number(cc.longueur_seq_client || 5), 2), 8);
  for (let essai = 0; essai < 500; essai++) {
    const { data: seqData, error } = await supabase.rpc('next_compteur', { p_camping: campingId, p_cle: 'compte_client' });
    if (error) throw error;
    const seq = Array.isArray(seqData) ? seqData[0] : seqData;
    const compte = racine + String(seq).padStart(lng, '0');
    if (!(await titulaireCompte(campingId, compte))) return compte;
  }
  throw new Error('aucun numéro de compte libre');
}

// Le résident qui porte déjà ce numéro de compte (hors `saufId`), ou null.
async function titulaireCompte(campingId, compte, saufId = null) {
  let q = supabase.from('residents').select('id,nom,prenom').eq('camping_id', campingId).eq('compte_comptable', compte);
  if (saufId) q = q.neq('id', saufId);
  const { data } = await q.limit(1);
  return (data && data[0]) || null;
}

// Contrôle d'un numéro de compte saisi à la main. Renvoie { compte } ou { erreur, status }.
async function compteSaisi(campingId, brut, saufId = null) {
  const compte = String(brut == null ? '' : brut).replace(/\s+/g, '').toUpperCase();
  if (!compte) return { compte: null };
  if (!/^[0-9A-Z]{3,20}$/.test(compte)) {
    return { status: 400, erreur: 'Le numéro de compte ne peut contenir que des chiffres et des lettres (3 à 20 caractères, sans espace).' };
  }
  const pris = await titulaireCompte(campingId, compte, saufId);
  if (pris) {
    const nom = `${pris.prenom ? pris.prenom + ' ' : ''}${pris.nom || ''}`.trim();
    return { status: 409, erreur: `Le compte ${compte} est déjà utilisé par ${nom}.` };
  }
  return { compte };
}

router.post('/', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const body = nettoyerCo(pick(req.body || {}, RES_FIELDS));
    if (!body.nom) return res.status(400).json({ error: 'nom requis' });
    const errC = erreurContact(body);
    if (errC) return res.status(400).json({ error: errC });
    body.camping_id = req.activeCampingId;
    const saisi = await compteSaisi(req.activeCampingId, (req.body || {}).compte_comptable);
    if (saisi.erreur) return res.status(saisi.status).json({ error: saisi.erreur });
    if (saisi.compte) body.compte_comptable = saisi.compte;
    else {
      try { body.compte_comptable = await nextCompteClient(req.activeCampingId); }
      catch (e) { console.error('[residents:compte]', e.message); } // non bloquant (colonne absente, etc.)
    }

    const { data, error } = await supabase.from('residents').insert(body).select().single();
    if (error && error.code === '23505') return res.status(409).json({ error: 'Ce numéro de compte client vient d\u2019être attribué à un autre résident. Réessayez.' });
    if (error) throw error;

    await reconcileStatut(req.activeCampingId, data.emplacement_id);
    await writeAudit(req, { action: 'create', entite: 'residents', entite_id: data.id, apres: sansSecret(data) });

    // Pas d'invitation automatique au portail : le camping l'envoie quand il
    // le décide (bouton de la fiche, ou invitation groupée de la liste).
    res.status(201).json({ resident: sansSecret(data) });
  } catch (e) {
    console.error('[residents:create]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// PUT /api/residents/:id  (admin, gestionnaire)
// Si l'emplacement change, on réconcilie le statut de l'ancien ET du nouveau.
router.put('/:id', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data: avant } = await supabase.from('residents').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!avant) return res.status(404).json({ error: 'Résident introuvable' });

    const patch = nettoyerCo(pick(req.body || {}, RES_FIELDS), avant);
    // Numéro de compte client : modifiable, jamais vidé, jamais en double.
    if (req.body && 'compte_comptable' in req.body) {
      const saisi = await compteSaisi(req.activeCampingId, req.body.compte_comptable, avant.id);
      if (saisi.erreur) return res.status(saisi.status).json({ error: saisi.erreur });
      if (saisi.compte && saisi.compte !== avant.compte_comptable) patch.compte_comptable = saisi.compte;
    }
    // On ne contrôle que si la modification touche au contact : une mise à
    // jour d'un autre champ ne doit pas bloquer une ancienne fiche incomplète.
    if ('email' in patch || 'telephone' in patch) {
      const errC = erreurContact({ ...avant, ...patch });
      if (errC) return res.status(400).json({ error: errC });
    }
    const { data, error } = await supabase.from('residents').update(patch)
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).select().single();
    if (error && error.code === '23505') return res.status(409).json({ error: 'Ce numéro de compte client est déjà utilisé par un autre résident.' });
    if (error) throw error;

    if ('emplacement_id' in patch && patch.emplacement_id !== avant.emplacement_id) {
      await reconcileStatut(req.activeCampingId, avant.emplacement_id);
      await reconcileStatut(req.activeCampingId, data.emplacement_id);
    } else if ('actif' in patch) {
      await reconcileStatut(req.activeCampingId, data.emplacement_id);
    }

    await writeAudit(req, { action: 'update', entite: 'residents', entite_id: data.id, avant: sansSecret(avant), apres: sansSecret(data) });
    res.json({ resident: sansSecret(data) });
  } catch (e) {
    console.error('[residents:update]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// POST /api/residents/attribuer-comptes  (admin) — attribue un compte aux résidents qui n'en ont pas,
// par ordre de création (numérotation stable).
router.post('/attribuer-comptes', requireRole('admin'), async (req, res) => {
  try {
    const { data: sans, error } = await supabase.from('residents')
      .select('id,nom,prenom').eq('camping_id', req.activeCampingId)
      .is('compte_comptable', null).order('created_at');
    if (error) throw error;
    let attribues = 0;
    for (const r of (sans || [])) {
      const compte = await nextCompteClient(req.activeCampingId);
      const { error: upErr } = await supabase.from('residents').update({ compte_comptable: compte }).eq('id', r.id);
      if (!upErr) attribues++;
    }
    await writeAudit(req, { action: 'attribuer_comptes', entite: 'residents', apres: { attribues } });
    res.json({ attribues, restants: (sans || []).length - attribues });
  } catch (e) { console.error('[residents:attribuer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// PUT /api/residents/:id/reprise  { montant, sens: 'debiteur'|'crediteur', date_reprise, libelle? }  (admin)
// Solde du résident au démarrage sur Locamp (ancien logiciel, cahier). Montant 0 : la reprise est retirée.
// Ce n'est pas une facture : rien ne part au journal fiscal ni en chiffre d'affaires.
router.put('/:id/reprise', requireRole('admin'), async (req, res) => {
  try {
    const cid = req.activeCampingId;
    const b = req.body || {};
    const { data: resident } = await supabase.from('residents').select('id,nom,prenom')
      .eq('camping_id', cid).eq('id', req.params.id).maybeSingle();
    if (!resident) return res.status(404).json({ error: 'Résident introuvable' });

    const brut = Math.round(Number(String(b.montant ?? '').replace(',', '.')) * 100) / 100;
    if (!Number.isFinite(brut) || brut < 0) return res.status(400).json({ error: 'Indiquez un montant positif (ou 0 pour retirer le solde repris).' });
    if (brut > 0 && !['debiteur', 'crediteur'].includes(b.sens)) {
      return res.status(400).json({ error: 'Précisez si le solde est débiteur (le résident doit) ou créditeur (avance du résident).' });
    }
    const montant = b.sens === 'crediteur' ? -brut : brut;
    const date = String(b.date_reprise || '').slice(0, 10);
    if (brut > 0 && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Date de reprise invalide.' });

    const avant = (await lireReprises(cid, [resident.id])).get(resident.id) || null;

    // Un exercice clôturé est scellé : on ne change plus ce qui l'alimente.
    const dm = await (async () => {
      const { data } = await supabase.from('campings').select('parametres').eq('id', cid).maybeSingle();
      return Math.min(Math.max(Number((data?.parametres || {}).exercice_debut_mois || 1), 1), 12);
    })();
    const exos = [avant && avant.date_reprise, brut > 0 && date].filter(Boolean).map((d) => exStart(d, dm));
    if (exos.length) {
      const { data: clos } = await supabase.from('cloture_soldes').select('exercice')
        .eq('camping_id', cid).gte('exercice', Math.min(...exos)).limit(1)
        .then((r) => r, () => ({ data: [] }));
      if (clos && clos.length) {
        return res.status(409).json({ error: `L'exercice ${clos[0].exercice} est clôturé : le solde repris ne peut plus être modifié.` });
      }
    }

    // Les règlements déjà imputés sur la reprise : on n'en retire pas plus que ce qui reste.
    const { data: regs } = await supabase.from('reglements').select('affectations')
      .eq('camping_id', cid).eq('resident_id', resident.id);
    const dejaRegle = avant ? (regleParReprise(regs).get(avant.id) || 0) : 0;

    let apres = null;
    if (brut === 0) {
      if (avant) {
        const { error } = await supabase.from('soldes_reprise').delete().eq('id', avant.id);
        if (error) throw error;
      }
    } else {
      const ligne = { montant, date_reprise: date, libelle: String(b.libelle || '').trim().slice(0, 120) || null };
      const q = avant
        ? supabase.from('soldes_reprise').update(ligne).eq('id', avant.id)
        : supabase.from('soldes_reprise').insert({ ...ligne, camping_id: cid, resident_id: resident.id, created_by: req.user.uid });
      const { data, error } = await q.select().single();
      if (error) throw error;
      apres = data;
    }

    // Les imputations des règlements suivent le nouveau montant : on remet l'imputation
    // du résident à plat (les montants encaissés ne bougent pas, rien de fiscal n'est touché).
    if (dejaRegle > 0 || (montant > 0 && (regs || []).length)) {
      await require('../lib/lettrage').relettrerResident(cid, resident.id);
    }

    await writeAudit(req, { action: avant ? (apres ? 'update' : 'delete') : 'create', entite: 'soldes_reprise',
      entite_id: resident.id, avant, apres });
    res.json({ reprise: apres });
  } catch (e) { console.error('[residents:reprise]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/residents/:id/releve?annee=  -> relevé de compte (grand livre auxiliaire)
router.get('/:id/releve', async (req, res) => {
  try {
    const d = await buildReleve(req.activeCampingId, req.params.id, req.query.annee);
    if (!d) return res.status(404).json({ error: 'Résident introuvable' });
    res.json(d);
  } catch (e) { console.error('[residents:releve]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/residents/:id/releve.pdf?annee=  -> relevé à envoyer au client
router.get('/:id/releve.pdf', async (req, res) => {
  try {
    const d = await buildReleve(req.activeCampingId, req.params.id, req.query.annee);
    if (!d) return res.status(404).json({ error: 'Résident introuvable' });
    const { data: camping } = await supabase.from('campings')
      .select('nom,raison_sociale,adresse,siret,tva').eq('id', req.activeCampingId).maybeSingle();

    const pdf = await buildRelevePdf({ camping: camping || {}, ...d });
    await writeAudit(req, { action: 'access', entite: 'residents', entite_id: req.params.id,
      apres: { doc: 'releve', annee: d.annee } });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="releve_${d.annee}.pdf"`);
    res.send(pdf);
  } catch (e) { console.error('[residents:releve-pdf]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/residents/invitations[?apercu=1]  -> invitation groupée au portail
// Tous les résidents ACTIFS du camping actif, avec une adresse e-mail, dont
// l'espace n'est pas encore activé. Une adresse portée par plusieurs fiches
// ne reçoit qu'un e-mail (le mot de passe vaudra pour toutes ses fiches).
// ?apercu=1 compte sans rien envoyer, pour la confirmation à l'écran.
router.post('/invitations', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data, error } = await supabase.from('residents')
      .select('id,email,mot_de_passe_hash')
      .eq('camping_id', req.activeCampingId).eq('actif', true);
    if (error) throw error;
    const actifs = data || [];
    const valide = (e) => typeof e === 'string' && e.includes('@');
    const sansEmail = actifs.filter((r) => !valide(r.email)).length;
    const dejaActives = actifs.filter((r) => valide(r.email) && r.mot_de_passe_hash).length;
    const vus = new Set();
    const aInviter = [];
    for (const r of actifs) {
      if (!valide(r.email) || r.mot_de_passe_hash) continue;
      const e = r.email.trim().toLowerCase();
      if (vus.has(e)) continue;
      vus.add(e); aInviter.push(r);
    }

    if (req.query.apercu === '1') {
      return res.json({ a_inviter: aInviter.length, sans_email: sansEmail, deja_actives: dejaActives });
    }

    let envoyees = 0, simulees = 0;
    const erreurs = [];
    for (const r of aInviter) {
      try {
        const out = await envoyerActivation(r.id);
        if (out.error) erreurs.push({ resident_id: r.id, erreur: out.error });
        else if (out.simule) simulees++;
        else envoyees++;
      } catch (e) { erreurs.push({ resident_id: r.id, erreur: e.message }); }
    }
    await writeAudit(req, { action: 'email', entite: 'residents', entite_id: null,
      apres: { invitation_groupee: { envoyees, simulees, erreurs: erreurs.length } } });
    res.json({ envoyees, simulees, erreurs, sans_email: sansEmail, deja_actives: dejaActives });
  } catch (e) { console.error('[residents:invitations]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/residents/:id/invitation  -> (re)envoie l'invitation d'activation
router.post('/:id/invitation', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data: r } = await supabase.from('residents').select('id')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!r) return res.status(404).json({ error: 'Résident introuvable' });

    const out = await envoyerActivation(req.params.id, { renvoi: true });
    if (out.error) return res.status(400).json({ error: out.error });

    await writeAudit(req, { action: 'email', entite: 'residents', entite_id: req.params.id,
      apres: { invitation: out.envoye_a } });

    res.json({
      ok: true,
      envoye_a: out.envoye_a,
      message: out.simule
        ? 'Service e-mail non configuré — invitation non envoyée.'
        : `Invitation envoyée à ${out.envoye_a}`,
      lien_dev: out.lien_dev,
    });
  } catch (e) { console.error('[residents:invitation]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* Ce qui empêche de supprimer un résident. Une facture, un encaissement ou un
   contrat émis font partie des registres que le camping doit conserver (CGI,
   art. 286 ; 10 ans en comptabilité) : on ne les efface pas, et on n'efface pas
   leur client. Le résident est alors archivé (« ancien résident »). */
async function obstaclesSuppression(campingId, id) {
  const compte = async (table, filtre) => {
    let q = supabase.from(table).select('id', { count: 'exact', head: true }).eq('camping_id', campingId).eq('resident_id', id);
    if (filtre) q = filtre(q);
    const { count, error } = await q;
    if (error) {
      // Table absente sur une base ancienne : rien à y conserver.
      if (error.code === '42P01' || /does not exist|schema cache/i.test(error.message || '')) return 0;
      throw error;
    }
    return count || 0;
  };
  const [factures, reglements, contrats, ventes, clotures, reprise] = await Promise.all([
    compte('factures'),
    compte('reglements_registre'),
    compte('contrats', (q) => q.neq('statut', 'brouillon')),
    compte('equipe_ventes'),
    compte('cloture_soldes'),
    compte('soldes_reprise', (q) => q.neq('montant', 0)),
  ]);
  const raisons = [];
  const pl = (n, un, plusieurs) => `${n} ${n > 1 ? plusieurs : un}`;
  if (factures) raisons.push(pl(factures, 'facture', 'factures'));
  if (reglements) raisons.push(pl(reglements, 'encaissement', 'encaissements'));
  if (contrats) raisons.push(pl(contrats, 'contrat émis', 'contrats émis'));
  if (ventes) raisons.push(pl(ventes, 'vente en caisse', 'ventes en caisse'));
  if (clotures) raisons.push('un solde scellé à une clôture d\u2019exercice');
  if (reprise) raisons.push('un solde de reprise');
  return raisons;
}

// GET /api/residents/:id/suppression — peut-on supprimer ? (pour afficher le bon bouton)
router.get('/:id/suppression', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const raisons = await obstaclesSuppression(req.activeCampingId, req.params.id);
    res.json({ possible: raisons.length === 0, raisons });
  } catch (e) { console.error('[residents:suppression?]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// DELETE /api/residents/:id — corrige une fiche créée par erreur.
// Refusé dès qu'il existe une pièce comptable ou un contrat émis : on archive alors.
router.delete('/:id', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const cid = req.activeCampingId;
    const { data: avant } = await supabase.from('residents').select('*')
      .eq('camping_id', cid).eq('id', req.params.id).maybeSingle();
    if (!avant) return res.status(404).json({ error: 'Résident introuvable' });

    const raisons = await obstaclesSuppression(cid, avant.id);
    if (raisons.length) {
      return res.status(409).json({
        error: `Impossible de supprimer : ce résident a ${raisons.join(', ')}. Ces pièces doivent être conservées. Archivez-le plutôt (« Ancien résident »).`,
        raisons,
      });
    }

    // Fichiers rattachés : documents déposés et contrats en brouillon.
    const [{ data: docs }, { data: brouillons }] = await Promise.all([
      supabase.from('documents').select('storage_path').eq('camping_id', cid).eq('resident_id', avant.id),
      supabase.from('contrats').select('id,pdf_path').eq('camping_id', cid).eq('resident_id', avant.id).eq('statut', 'brouillon'),
    ]);
    if ((brouillons || []).length) {
      const { error } = await supabase.from('contrats').delete().in('id', brouillons.map((c) => c.id));
      if (error) throw error;
    }

    const { error } = await supabase.from('residents').delete().eq('camping_id', cid).eq('id', avant.id);
    if (error && error.code === '23503') {
      return res.status(409).json({ error: 'Impossible de supprimer : des pièces sont encore rattachées à ce résident. Archivez-le plutôt.' });
    }
    if (error) throw error;

    // Ménage du stockage après coup : un fichier orphelin ne doit pas bloquer.
    const chemins = [...(docs || []).map((d) => d.storage_path), ...(brouillons || []).map((c) => c.pdf_path)].filter(Boolean);
    await Promise.all(chemins.map((p) => removeDocument(p).catch(() => {})));

    await reconcileStatut(cid, avant.emplacement_id);
    await writeAudit(req, { action: 'delete', entite: 'residents', entite_id: avant.id, avant: sansSecret(avant) });
    res.json({ ok: true });
  } catch (e) {
    console.error('[residents:delete]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;
module.exports.erreurContact = erreurContact;
