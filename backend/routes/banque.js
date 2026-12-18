const express = require('express');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { lireReleve, empreintes, proposer } = require('../lib/releve-bancaire');
const { auth, campingScope, requireRole } = require('../middleware/auth');

/* ============================================================
   Rapprochement bancaire
   On importe le relevé de la banque, chaque ligne créditrice est pointée
   sur ce qui l'explique (bordereau de remise, virement d'un résident, lot de
   cartes bancaires). Ce qui reste d'un côté ou de l'autre saute aux yeux :
   argent reçu à la banque sans encaissement saisi, ou encaissement saisi
   jamais arrivé à la banque.
   ============================================================ */
const router = express.Router();
router.use(auth, campingScope, requireRole('admin', 'comptabilite'));

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const ilYA = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

// Ce qui peut expliquer une ligne : remises pas encore vues, encaissements libres.
async function contexte(cid) {
  const [{ data: lignes, error }, { data: rems }, { data: regs }, { data: moyens }, { data: residents }] = await Promise.all([
    supabase.from('banque_lignes').select('*').eq('camping_id', cid).order('date_operation', { ascending: false }).limit(1000),
    supabase.from('remises_banque').select('id,numero,date_remise,statut,moyen_code,banque').eq('camping_id', cid)
      .gte('date_remise', ilYA(400)),
    supabase.from('reglements').select('id,resident_id,mode,montant,date_reglement,reference,remise_id').eq('camping_id', cid)
      .gte('date_reglement', ilYA(400)),
    supabase.from('moyens_paiement').select('code,libelle,type,remisable').eq('camping_id', cid).then((r) => r, () => ({ data: [] })),
    supabase.from('residents').select('id,nom,prenom').eq('camping_id', cid),
  ]);
  if (error) {
    // Migration db/25 pas encore passée : on le dit clairement.
    if (/banque_lignes|42P01|PGRST205/.test(`${error.code || ''} ${error.message || ''}`)) {
      const e = new Error('Le rapprochement bancaire demande une mise à jour de la base (fichier db/25_rapprochement_bancaire.sql à lancer dans Supabase).');
      e.status = 503; throw e;
    }
    throw error;
  }
  const mm = {}; (moyens || []).forEach((m) => { mm[m.code] = m; });
  const noms = {}; (residents || []).forEach((r) => { noms[r.id] = `${r.nom || ''}${r.prenom ? ' ' + r.prenom : ''}`.trim(); });
  const dejaPointes = new Set();
  for (const l of (lignes || [])) if (l.statut === 'pointee') (l.rapproche_ids || []).forEach((id) => dejaPointes.add(id));
  const totaux = {};
  for (const g of (regs || [])) if (g.remise_id) totaux[g.remise_id] = r2((totaux[g.remise_id] || 0) + Number(g.montant));
  const remises = (rems || []).filter((r) => r.statut !== 'annulee')
    .map((r) => ({ ...r, total: totaux[r.id] || 0, moyen_libelle: (mm[r.moyen_code] || {}).libelle || r.moyen_code }));
  const reglements = (regs || []).map((g) => {
    const m = mm[g.mode] || {};
    return { ...g, type: m.type || g.mode, mode_libelle: m.libelle || g.mode,
      remisable: m.remisable != null ? !!m.remisable : ['cheque', 'ancv'].includes(g.mode), resident: noms[g.resident_id] || '' };
  });
  return { lignes: lignes || [], remises, reglements, dejaPointes, nomDe: (id) => noms[id] || '' };
}

// GET /api/banque  -> lignes du relevé, propositions, et ce qui est attendu à la banque.
router.get('/', async (req, res) => {
  try {
    const ctx = await contexte(req.activeCampingId);
    const lignes = ctx.lignes.map((l) => {
      const x = { ...l, montant: Number(l.montant) };
      if (x.statut === 'a_pointer') x.propositions = proposer(x, ctx).slice(0, 3);
      if (x.statut === 'pointee') {
        x.pointe_sur = x.rapproche_type === 'remise'
          ? ctx.remises.filter((r) => (x.rapproche_ids || []).includes(r.id)).map((r) => `Remise ${r.numero}`)
          : ctx.reglements.filter((g) => (x.rapproche_ids || []).includes(g.id)).map((g) => `${g.mode_libelle} · ${g.resident || '—'}`);
      }
      return x;
    });
    // Attendus à la banque : déposés ou reçus il y a plus de 5 jours, jamais vus sur le relevé
    // (ni pointés, ni proposés pour une ligne en attente).
    const proposes = new Set();
    lignes.forEach((x) => (x.propositions || []).forEach((p) => p.ids.forEach((id) => proposes.add(id))));
    const vu = (id) => ctx.dejaPointes.has(id) || proposes.has(id);
    const premier = ctx.lignes.length ? ctx.lignes[ctx.lignes.length - 1].date_operation : null;
    const limite = ilYA(5);
    const attendus = !premier ? [] : [
      ...ctx.remises.filter((r) => !vu(r.id) && r.date_remise >= premier && r.date_remise <= limite && r.total > 0)
        .map((r) => ({ type: 'remise', id: r.id, date: r.date_remise, montant: r.total, libelle: `Remise ${r.numero} · ${r.moyen_libelle}` })),
      ...ctx.reglements.filter((g) => !vu(g.id) && !g.remisable && !g.remise_id && g.type !== 'espece'
          && Number(g.montant) > 0 && g.date_reglement >= premier && g.date_reglement <= limite)
        .map((g) => ({ type: 'reglement', id: g.id, date: g.date_reglement, montant: Number(g.montant), libelle: `${g.mode_libelle} · ${g.resident || '—'}` })),
    ].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    res.json({ lignes, attendus });
  } catch (e) { console.error('[banque:list]', e.message); res.status(e.status || 500).json({ error: e.status ? e.message : 'Erreur serveur' }); }
});

// POST /api/banque/import  { texte, fichier }
router.post('/import', async (req, res) => {
  try {
    const { texte, fichier } = req.body || {};
    if (!texte || String(texte).length > 5e6) return res.status(400).json({ error: 'Fichier vide ou trop gros.' });
    const lu = lireReleve(texte);
    if (lu.erreur) return res.status(400).json({ error: lu.erreur });
    const lignes = empreintes(lu.lignes);
    const { data: exist } = await supabase.from('banque_lignes').select('empreinte').eq('camping_id', req.activeCampingId)
      .in('empreinte', lignes.map((l) => l.empreinte));
    const deja = new Set((exist || []).map((x) => x.empreinte));
    const nouvelles = lignes.filter((l) => !deja.has(l.empreinte))
      .map((l) => ({ ...l, camping_id: req.activeCampingId, fichier: fichier ? String(fichier).slice(0, 120) : null }));
    if (nouvelles.length) {
      const { error } = await supabase.from('banque_lignes').insert(nouvelles);
      if (error) throw error;
    }
    await writeAudit(req, { action: 'import', entite: 'banque_lignes', apres: { fichier, lues: lignes.length, ajoutees: nouvelles.length } });
    const dates = lignes.map((l) => l.date_operation).sort();
    res.json({ lues: lignes.length, ajoutees: nouvelles.length, deja: lignes.length - nouvelles.length,
      du: dates[0] || null, au: dates[dates.length - 1] || null });
  } catch (e) { console.error('[banque:import]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/banque/:id/candidats  -> pour pointer à la main
router.get('/:id/candidats', async (req, res) => {
  try {
    const ctx = await contexte(req.activeCampingId);
    const l = ctx.lignes.find((x) => x.id === req.params.id);
    if (!l) return res.status(404).json({ error: 'Ligne introuvable' });
    const d0 = new Date(l.date_operation + 'T12:00');
    const proche = (d, avant, apres) => { const k = (d0 - new Date(String(d).slice(0, 10) + 'T12:00')) / 86400000; return k >= -apres && k <= avant; };
    res.json({
      remises: ctx.remises.filter((r) => !ctx.dejaPointes.has(r.id) && proche(r.date_remise, 45, 5))
        .map((r) => ({ id: r.id, libelle: `Remise ${r.numero} · ${r.moyen_libelle}`, date: r.date_remise, montant: r.total })),
      reglements: ctx.reglements.filter((g) => !ctx.dejaPointes.has(g.id) && !g.remisable && !g.remise_id && Number(g.montant) > 0 && proche(g.date_reglement, 45, 10))
        .map((g) => ({ id: g.id, libelle: `${g.mode_libelle} · ${g.resident || '—'}${g.reference ? ' · ' + g.reference : ''}`, date: g.date_reglement, montant: Number(g.montant) }))
        .sort((a, b) => String(b.date).localeCompare(String(a.date))),
    });
  } catch (e) { console.error('[banque:candidats]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/banque/:id/pointer  { type: 'remise'|'reglements', ids: [] }
router.post('/:id/pointer', async (req, res) => {
  try {
    const { type, ids } = req.body || {};
    if (!['remise', 'reglements'].includes(type) || !Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'Choisissez ce qui correspond à cette ligne.' });
    const ctx = await contexte(req.activeCampingId);
    const l = ctx.lignes.find((x) => x.id === req.params.id);
    if (!l) return res.status(404).json({ error: 'Ligne introuvable' });
    if (l.statut === 'pointee') return res.status(409).json({ error: 'Ligne déjà pointée' });
    if (ids.some((id) => ctx.dejaPointes.has(id))) return res.status(409).json({ error: 'Déjà pointé sur une autre ligne du relevé.' });
    let total = 0;
    if (type === 'remise') {
      if (ids.length !== 1) return res.status(400).json({ error: 'Une ligne = une remise.' });
      const r = ctx.remises.find((x) => x.id === ids[0]);
      if (!r) return res.status(404).json({ error: 'Remise introuvable' });
      total = r.total;
    } else {
      for (const id of ids) {
        const g = ctx.reglements.find((x) => x.id === id);
        if (!g) return res.status(404).json({ error: 'Encaissement introuvable' });
        total += Number(g.montant);
      }
    }
    if (Math.abs(r2(total) - Number(l.montant)) > 0.004) {
      return res.status(400).json({ error: `Le total choisi (${r2(total).toFixed(2).replace('.', ',')} €) ne correspond pas à la ligne du relevé (${Number(l.montant).toFixed(2).replace('.', ',')} €).` });
    }
    const { error } = await supabase.from('banque_lignes').update({ statut: 'pointee', rapproche_type: type, rapproche_ids: ids,
      pointe_le: new Date().toISOString(), pointe_par: req.user.uid }).eq('camping_id', req.activeCampingId).eq('id', l.id);
    if (error) throw error;
    // Une remise vue sur le relevé est encaissée : même effet que « Vu sur le relevé ».
    if (type === 'remise') {
      const r = ctx.remises.find((x) => x.id === ids[0]);
      if (r.statut === 'remise') {
        await supabase.from('reglements').update({ statut_cheque: 'encaisse' }).eq('remise_id', r.id);
        await supabase.from('remises_banque').update({ statut: 'encaissee', date_encaissement: l.date_operation }).eq('id', r.id);
      }
    }
    await writeAudit(req, { action: 'update', entite: 'banque_lignes', entite_id: l.id, apres: { pointee: type, ids, montant: l.montant } });
    res.json({ ok: true });
  } catch (e) { console.error('[banque:pointer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/banque/:id/ignorer  — frais, prélèvements, virement interne : rien à pointer.
router.post('/:id/ignorer', async (req, res) => {
  try {
    const { error } = await supabase.from('banque_lignes').update({ statut: 'ignoree', rapproche_type: null, rapproche_ids: [],
      pointe_le: new Date().toISOString(), pointe_par: req.user.uid }).eq('camping_id', req.activeCampingId).eq('id', req.params.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { console.error('[banque:ignorer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/banque/:id/depointer  — revenir en « à pointer ».
router.post('/:id/depointer', async (req, res) => {
  try {
    const { data: l } = await supabase.from('banque_lignes').select('*').eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!l) return res.status(404).json({ error: 'Ligne introuvable' });
    if (l.rapproche_type === 'remise' && (l.rapproche_ids || [])[0]) {
      const rid = l.rapproche_ids[0];
      const { data: r } = await supabase.from('remises_banque').select('id,statut,date_encaissement').eq('id', rid).maybeSingle();
      // On ne revient sur l'encaissement que s'il venait de ce pointage.
      if (r && r.statut === 'encaissee' && r.date_encaissement === l.date_operation) {
        await supabase.from('remises_banque').update({ statut: 'remise', date_encaissement: null }).eq('id', rid);
        await supabase.from('reglements').update({ statut_cheque: 'remis' }).eq('remise_id', rid);
      }
    }
    const { error } = await supabase.from('banque_lignes').update({ statut: 'a_pointer', rapproche_type: null, rapproche_ids: [],
      pointe_le: null, pointe_par: null }).eq('camping_id', req.activeCampingId).eq('id', l.id);
    if (error) throw error;
    await writeAudit(req, { action: 'update', entite: 'banque_lignes', entite_id: l.id, avant: { statut: l.statut, ids: l.rapproche_ids }, apres: { statut: 'a_pointer' } });
    res.json({ ok: true });
  } catch (e) { console.error('[banque:depointer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

module.exports = router;
