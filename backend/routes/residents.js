const express = require('express');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { envoyerActivation } = require('../lib/portail-auth');
const { buildReleve } = require('../lib/releve');
const { buildRelevePdf } = require('../lib/pdf');
const { auth, campingScope, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(auth, campingScope);

const RES_FIELDS = ['emplacement_id', 'civilite', 'nom', 'prenom', 'date_naissance', 'nationalite',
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

    res.json({ residents });
  } catch (e) {
    console.error('[residents:list]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET /api/residents/:id  (vue 360 : résident + emplacement + documents)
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

    res.json({ resident: sansSecret(resident), emplacement, documents: documents || [] });
  } catch (e) {
    console.error('[residents:get]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// POST /api/residents  (admin, gestionnaire)
// Génère le prochain compte auxiliaire client : racine + séquence paddée (ex. 411 + 00001)
async function nextCompteClient(campingId) {
  const { data: camp } = await supabase.from('campings').select('parametres').eq('id', campingId).maybeSingle();
  const cc = (camp?.parametres || {}).comptabilite || {};
  const racine = String(cc.racine_client || '411').replace(/[^0-9A-Za-z]/g, '');
  const lng = Math.min(Math.max(Number(cc.longueur_seq_client || 5), 2), 8);
  const { data: seqData, error } = await supabase.rpc('next_compteur', { p_camping: campingId, p_cle: 'compte_client' });
  if (error) throw error;
  const seq = Array.isArray(seqData) ? seqData[0] : seqData;
  return racine + String(seq).padStart(lng, '0');
}

router.post('/', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const body = pick(req.body || {}, RES_FIELDS);
    if (!body.nom) return res.status(400).json({ error: 'nom requis' });
    const errC = erreurContact(body);
    if (errC) return res.status(400).json({ error: errC });
    body.camping_id = req.activeCampingId;
    try { body.compte_comptable = await nextCompteClient(req.activeCampingId); }
    catch (e) { console.error('[residents:compte]', e.message); } // non bloquant (colonne absente, etc.)

    const { data, error } = await supabase.from('residents').insert(body).select().single();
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

    const patch = pick(req.body || {}, RES_FIELDS);
    // On ne contrôle que si la modification touche au contact : une mise à
    // jour d'un autre champ ne doit pas bloquer une ancienne fiche incomplète.
    if ('email' in patch || 'telephone' in patch) {
      const errC = erreurContact({ ...avant, ...patch });
      if (errC) return res.status(400).json({ error: errC });
    }
    const { data, error } = await supabase.from('residents').update(patch)
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).select().single();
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

module.exports = router;
module.exports.erreurContact = erreurContact;
