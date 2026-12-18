const express = require('express');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { taxeSejourResident } = require('../lib/facturation');
const { nuitsParMois, joursDuMois } = require('../lib/absences');
const { buildAbsencePdf } = require('../lib/pdf');
const { auth, campingScope, requirePerm } = require('../middleware/auth');

/* ============================================================
   Absences déclarées par les résidents (taxe de séjour)
   Accepter ne touche pas aux nuits : le gestionnaire les retire lui-même
   (Tarif du camping › Taxe de séjour › Nuits du mois). Un rappel reste sur
   la fiche du résident et dans Nuits du mois tant qu'il n'a pas indiqué
   « C'est fait ».
   ============================================================ */
const router = express.Router();
router.use(auth, campingScope);

const MIGRATION = /absences_declarees|42P01|PGRST205/;
const enErreur = (res, e, ou) => {
  if (MIGRATION.test(`${e.code || ''} ${e.message || ''}`)) {
    return res.status(503).json({ error: 'Les absences demandent une mise à jour de la base (fichier db/26_absences_taxe_sejour.sql à lancer dans Supabase).' });
  }
  console.error(`[absences:${ou}]`, e.message);
  return res.status(500).json({ error: 'Erreur serveur' });
};

// GET /api/absences
router.get('/', async (req, res) => {
  try {
    const { data, error } = await supabase.from('absences_declarees')
      .select('id,resident_id,date_depart,date_retour,nuits,motif,statut,signe_le,traite_le,reponse,ajustements')
      .eq('camping_id', req.activeCampingId).order('created_at', { ascending: false }).limit(500)
    if (error) throw error;
    const ids = [...new Set((data || []).map((a) => a.resident_id))];
    const noms = {}; const empl = {};
    if (ids.length) {
      const { data: rs } = await supabase.from('residents').select('id,nom,prenom,emplacement_id').in('id', ids);
      const eids = (rs || []).map((r) => r.emplacement_id).filter(Boolean);
      const { data: es } = eids.length ? await supabase.from('emplacements').select('id,numero').in('id', eids) : { data: [] };
      const num = {}; (es || []).forEach((e) => { num[e.id] = e.numero; });
      (rs || []).forEach((r) => { noms[r.id] = [r.nom, r.prenom].filter(Boolean).join(' '); empl[r.id] = num[r.emplacement_id] || null; });
    }
    res.json({ absences: (data || []).map((a) => ({ ...a, resident: noms[a.resident_id] || '—', emplacement: empl[a.resident_id] || null,
      mois: nuitsParMois(a.date_depart, a.date_retour), a_reporter: a.statut === 'acceptee' && !(a.ajustements || {}).fait_le })) });
  } catch (e) { enErreur(res, e, 'list'); }
});

// GET /api/absences/:id/pdf  -> l'attestation signée
router.get('/:id/pdf', async (req, res) => {
  try {
    const { data: a, error } = await supabase.from('absences_declarees').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!a) return res.status(404).json({ error: 'Déclaration introuvable' });
    const [{ data: camping }, { data: resident }] = await Promise.all([
      supabase.from('campings').select('nom,raison_sociale,adresse,siret').eq('id', req.activeCampingId).maybeSingle(),
      supabase.from('residents').select('civilite,nom,prenom,emplacement_id').eq('id', a.resident_id).maybeSingle(),
    ]);
    let emplacement = null;
    if (resident && resident.emplacement_id) {
      ({ data: emplacement } = await supabase.from('emplacements').select('numero').eq('id', resident.emplacement_id).maybeSingle());
    }
    const pdf = await buildAbsencePdf({ camping: camping || {}, resident: resident || {}, emplacement, absence: a });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="absence_${(resident && resident.nom) || 'resident'}_${a.date_depart}.pdf"`);
    res.send(pdf);
  } catch (e) { enErreur(res, e, 'pdf'); }
});

async function lire(req) {
  const { data: a, error } = await supabase.from('absences_declarees').select('*')
    .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
  if (error) throw error;
  return a;
}

// Factures déjà faites pour ces mois : la taxe n'y bouge pas toute seule.
async function facturesTouchees(campingId, residentId, mois) {
  const { data } = await supabase.from('factures').select('id,numero,statut,periode')
    .eq('camping_id', campingId).eq('resident_id', residentId).in('periode', mois);
  return (data || []).filter((f) => f.statut !== 'annulee');
}

async function prevenir(a, titre, corps) {
  try {
    const { creerNotifResident } = require('../lib/notifications');
    await creerNotifResident(a.camping_id, a.resident_id, { type: 'absence_traitee', titre, corps, entite: 'absence', entite_id: a.id });
  } catch (e) { console.error('[absences:notif]', e.message); }
}
const dfr = (d) => String(d).split('-').reverse().join('/');

// POST /api/absences/:id/accepter  -> statut seulement : les nuits se retirent à la main.
router.post('/:id/accepter', requirePerm('facturer'), async (req, res) => {
  try {
    const a = await lire(req);
    if (!a) return res.status(404).json({ error: 'Déclaration introuvable' });
    if (a.statut === 'acceptee') return res.status(409).json({ error: 'Déjà acceptée' });
    const { error } = await supabase.from('absences_declarees').update({ statut: 'acceptee', ajustements: {},
      traite_le: new Date().toISOString(), traite_par: req.user.uid, reponse: null }).eq('id', a.id);
    if (error) throw error;
    await writeAudit(req, { action: 'update', entite: 'absences_declarees', entite_id: a.id, avant: { statut: a.statut }, apres: { statut: 'acceptee' } });
    await prevenir(a, 'Votre absence est acceptée',
      `Du ${dfr(a.date_depart)} au ${dfr(a.date_retour)} : ces ${a.nuits} nuit${a.nuits > 1 ? 's' : ''} ne seront pas comptées dans la taxe de séjour.`);
    const parMois = nuitsParMois(a.date_depart, a.date_retour);
    res.json({ ok: true, mois: parMois, factures: await facturesTouchees(req.activeCampingId, a.resident_id, Object.keys(parMois)) });
  } catch (e) { enErreur(res, e, 'accepter'); }
});

// POST /api/absences/:id/fait  -> les nuits ont été retirées à la main : le rappel disparaît.
router.post('/:id/fait', requirePerm('facturer'), async (req, res) => {
  try {
    const a = await lire(req);
    if (!a) return res.status(404).json({ error: 'Déclaration introuvable' });
    if (a.statut !== 'acceptee') return res.status(409).json({ error: 'Acceptez d\u2019abord la déclaration.' });
    const { error } = await supabase.from('absences_declarees')
      .update({ ajustements: { ...(a.ajustements || {}), fait_le: new Date().toISOString(), fait_par: req.user.uid } }).eq('id', a.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { enErreur(res, e, 'fait'); }
});

// POST /api/absences/:id/refuser { reponse }
router.post('/:id/refuser', requirePerm('facturer'), async (req, res) => {
  try {
    const reponse = String((req.body && req.body.reponse) || '').trim().slice(0, 500);
    if (!reponse) return res.status(400).json({ error: 'Indiquez au résident pourquoi elle est refusée.' });
    const a = await lire(req);
    if (!a) return res.status(404).json({ error: 'Déclaration introuvable' });
    if (a.statut === 'acceptee') return res.status(409).json({ error: 'Annulez d’abord l’acceptation.' });
    const { error } = await supabase.from('absences_declarees').update({ statut: 'refusee', reponse,
      traite_le: new Date().toISOString(), traite_par: req.user.uid }).eq('id', a.id);
    if (error) throw error;
    await writeAudit(req, { action: 'update', entite: 'absences_declarees', entite_id: a.id, avant: { statut: a.statut }, apres: { statut: 'refusee', reponse } });
    await prevenir(a, 'Votre déclaration d’absence est refusée', reponse);
    res.json({ ok: true });
  } catch (e) { enErreur(res, e, 'refuser'); }
});

// POST /api/absences/:id/rouvrir  -> annule l'acceptation (nuits remises) ou le refus.
router.post('/:id/rouvrir', requirePerm('facturer'), async (req, res) => {
  try {
    const a = await lire(req);
    if (!a) return res.status(404).json({ error: 'Déclaration introuvable' });
    if (a.statut === 'envoyee') return res.json({ ok: true });
    if (a.statut === 'acceptee') {
      const { data: r } = await supabase.from('residents').select('id,foyer').eq('camping_id', req.activeCampingId).eq('id', a.resident_id).maybeSingle();
      if (r) {
        const nuits = { ...((r.foyer || {}).nuits || {}) };
        for (const [p, retire] of Object.entries(a.ajustements || {}).filter(([k]) => /^\d{4}-\d{2}$/.test(k))) {
          const actuel = taxeSejourResident(r, p, joursDuMois(p)).nuits;
          const remis = Math.min(joursDuMois(p), actuel + Number(retire || 0));
          if (remis >= joursDuMois(p)) delete nuits[p]; else nuits[p] = remis;
        }
        const { error: e1 } = await supabase.from('residents').update({ foyer: { ...(r.foyer || {}), nuits } })
          .eq('camping_id', req.activeCampingId).eq('id', r.id);
        if (e1) throw e1;
      }
    }
    const { error } = await supabase.from('absences_declarees').update({ statut: 'envoyee', ajustements: {},
      traite_le: null, traite_par: null, reponse: null }).eq('id', a.id);
    if (error) throw error;
    await writeAudit(req, { action: 'update', entite: 'absences_declarees', entite_id: a.id, avant: { statut: a.statut, ajustements: a.ajustements }, apres: { statut: 'envoyee' } });
    res.json({ ok: true });
  } catch (e) { enErreur(res, e, 'rouvrir'); }
});

module.exports = router;
