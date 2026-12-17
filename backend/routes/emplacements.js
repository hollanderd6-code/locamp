const express = require('express');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { auth, campingScope, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(auth, campingScope);

const EMP_FIELDS = ['numero', 'secteur', 'type', 'statut', 'loyer_base', 'periodicite',
  'coord_x', 'coord_y', 'latitude', 'longitude', 'meta'];

function pick(body, fields) {
  const out = {};
  for (const f of fields) if (body[f] !== undefined) out[f] = body[f];
  return out;
}

// GET /api/emplacements  (filtres: statut, secteur, type)
router.get('/', async (req, res) => {
  try {
    let q = supabase.from('emplacements').select('*').eq('camping_id', req.activeCampingId);
    if (req.query.statut) q = q.eq('statut', req.query.statut);
    if (req.query.secteur) q = q.eq('secteur', req.query.secteur);
    if (req.query.type) q = q.eq('type', req.query.type);
    const { data, error } = await q.order('numero');
    if (error) throw error;

    /* Le resident rattache voyage avec l'emplacement : c'est lui qui dit si
       l'emplacement est occupe. La colonne « statut » ne le sait pas — rien
       ne la met a jour quand quelqu'un s'installe. */
    const { data: ress } = await supabase.from('residents')
      .select('id,nom,prenom,emplacement_id')
      .eq('camping_id', req.activeCampingId).not('emplacement_id', 'is', null);

    const byEmp = {};
    (ress || []).forEach((r) => { byEmp[r.emplacement_id] = { id: r.id, nom: r.nom, prenom: r.prenom }; });

    res.json({ emplacements: (data || []).map((e) => ({ ...e, resident: byEmp[e.id] || null })) });
  } catch (e) {
    console.error('[emplacements:list]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET /api/emplacements/carte  -> données pour la carte interactive
// (défini AVANT /:id pour éviter la collision de route)
router.get('/carte', async (req, res) => {
  try {
    const cid = req.activeCampingId;
    const [emps, ress, camp] = await Promise.all([
      supabase.from('emplacements')
        .select('id,numero,secteur,type,statut,coord_x,coord_y,latitude,longitude')
        .eq('camping_id', cid),
      supabase.from('residents')
        .select('id,nom,prenom,emplacement_id')
        .eq('camping_id', cid).not('emplacement_id', 'is', null),
      supabase.from('campings').select('parametres').eq('id', cid).maybeSingle(),
    ]);
    if (emps.error) throw emps.error;
    if (ress.error) throw ress.error;

    const byEmp = {};
    (ress.data || []).forEach((r) => {
      byEmp[r.emplacement_id] = { id: r.id, nom: r.nom, prenom: r.prenom };
    });
    const emplacements = (emps.data || []).map((e) => ({ ...e, resident: byEmp[e.id] || null }));

    res.json({
      plan: camp.data?.parametres?.plan || null,   // { mode, image_url, ... } configurable
      emplacements,
    });
  } catch (e) {
    console.error('[emplacements:carte]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Loyer de chaque parcelle (« Loyer de base ») : liste et mise à jour groupée,
// pour la saisie initiale et les augmentations annuelles.
const r2 = (n) => Math.round(Number(n) * 100) / 100;

// GET /api/emplacements/tarifs -> { emplacements:[{id,numero,secteur,loyer_base,occupant,source}], tarif_camping }
router.get('/tarifs', async (req, res) => {
  try {
    const [empR, resR, campR] = await Promise.all([
      supabase.from('emplacements').select('id,numero,secteur,loyer_base,meta').eq('camping_id', req.activeCampingId),
      supabase.from('residents').select('id,nom,prenom,emplacement_id,facturation')
        .eq('camping_id', req.activeCampingId).eq('actif', true).not('emplacement_id', 'is', null),
      supabase.from('campings').select('parametres').eq('id', req.activeCampingId).maybeSingle(),
    ]);
    if (empR.error) throw empR.error;
    const occ = {};
    (resR.data || []).forEach((r) => { if (!occ[r.emplacement_id]) occ[r.emplacement_id] = r; });
    const emplacements = (empR.data || []).map((e) => {
      const r = occ[e.id];
      const own = r && r.facturation || {};
      const aOwn = Number(own.loyer_mensuel || 0) > 0 || (own.lignes || []).length > 0;
      return {
        id: e.id, numero: e.numero, secteur: e.secteur || null,
        loyer_base: Number(e.loyer_base) > 0 ? r2(e.loyer_base) : null,
        occupant: r ? `${r.prenom || ''} ${r.nom || ''}`.trim() : null,
        // Ce qui décide du loyer facturé : tarif particulier du résident,
        // modèle du logement, sinon le loyer de la parcelle.
        source: !r ? null : aOwn ? 'resident' : e.meta?.facture_type_id ? 'modele' : 'parcelle',
      };
    }).sort((a, b) => String(a.numero).localeCompare(String(b.numero), 'fr', { numeric: true }));
    const t = campR.data?.parametres?.tarif_mensuel;
    res.json({ emplacements, tarif_camping: t && t.actif && Number(t.loyer) > 0 ? Number(t.loyer) : null });
  } catch (e) {
    console.error('[emplacements:tarifs]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET /api/emplacements/:id  (avec résident courant)
router.get('/:id', async (req, res) => {
  try {
    const { data: emp, error } = await supabase.from('emplacements').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!emp) return res.status(404).json({ error: 'Emplacement introuvable' });

    const { data: residents } = await supabase.from('residents')
      .select('id,nom,prenom,email,telephone,solde')
      .eq('camping_id', req.activeCampingId).eq('emplacement_id', emp.id);

    res.json({ emplacement: emp, residents: residents || [] });
  } catch (e) {
    console.error('[emplacements:get]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// POST /api/emplacements  (admin, gestionnaire)
router.post('/', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const body = pick(req.body || {}, EMP_FIELDS);
    if (!body.numero) return res.status(400).json({ error: 'numero requis' });
    body.camping_id = req.activeCampingId;

    const { data, error } = await supabase.from('emplacements').insert(body).select().single();
    if (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Numéro déjà utilisé' });
      throw error;
    }
    await writeAudit(req, { action: 'create', entite: 'emplacements', entite_id: data.id, apres: data });
    res.status(201).json({ emplacement: data });
  } catch (e) {
    console.error('[emplacements:create]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// PUT /api/emplacements/positions  -> enregistrement groupé des positions carte
// (défini AVANT /:id pour éviter la collision de route)
router.put('/positions', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const positions = Array.isArray(req.body?.positions) ? req.body.positions : [];
    if (!positions.length) return res.json({ updated: 0 });

    const bornX = (v) => (v == null ? null : Math.round(Math.max(0, Math.min(1000, Number(v)))));
    const bornY = (v) => (v == null ? null : Math.round(Math.max(0, Math.min(620, Number(v)))));

    let updated = 0;
    for (const p of positions) {
      if (!p || !p.id) continue;
      const patch = { coord_x: bornX(p.coord_x), coord_y: bornY(p.coord_y) };
      const { error } = await supabase.from('emplacements').update(patch)
        .eq('camping_id', req.activeCampingId).eq('id', p.id);
      if (error) throw error;
      updated += 1;
    }
    await writeAudit(req, { action: 'update', entite: 'emplacements', entite_id: null, apres: { positions_maj: updated } });
    res.json({ updated });
  } catch (e) {
    console.error('[emplacements:positions]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// PUT /api/emplacements/tarifs { tarifs:[{id, loyer_base|null}], motif? }
router.put('/tarifs', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const tarifs = Array.isArray(req.body?.tarifs) ? req.body.tarifs.slice(0, 2000) : [];
    if (!tarifs.length) return res.json({ updated: 0 });
    for (const t of tarifs) {
      const v = t && t.loyer_base;
      if (!t || !t.id || (v != null && v !== '' && !(Number(v) >= 0 && Number(v) < 100000))) {
        return res.status(400).json({ error: 'Montant invalide' });
      }
    }
    const ids = tarifs.map((t) => t.id);
    const { data: avant, error: e1 } = await supabase.from('emplacements').select('id,numero,loyer_base')
      .eq('camping_id', req.activeCampingId).in('id', ids);
    if (e1) throw e1;
    const parId = {}; (avant || []).forEach((e) => { parId[e.id] = e; });
    const changes = [];
    for (const t of tarifs) {
      const a = parId[t.id];
      if (!a) continue;
      const nouveau = t.loyer_base == null || t.loyer_base === '' ? 0 : r2(t.loyer_base);
      if (r2(a.loyer_base || 0) === nouveau) continue;
      const { error } = await supabase.from('emplacements').update({ loyer_base: nouveau })
        .eq('camping_id', req.activeCampingId).eq('id', a.id);
      if (error) throw error;
      changes.push({ numero: a.numero, avant: r2(a.loyer_base || 0), apres: nouveau });
    }
    if (changes.length) {
      await writeAudit(req, { action: 'update', entite: 'emplacements', entite_id: null,
        apres: { loyers_maj: changes.length, motif: String(req.body?.motif || '').slice(0, 200) || null, changes } });
    }
    res.json({ updated: changes.length });
  } catch (e) {
    console.error('[emplacements:tarifs-put]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// PUT /api/emplacements/:id  (admin, gestionnaire)
router.put('/:id', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data: avant } = await supabase.from('emplacements').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!avant) return res.status(404).json({ error: 'Emplacement introuvable' });

    const patch = pick(req.body || {}, EMP_FIELDS);
    const { data, error } = await supabase.from('emplacements').update(patch)
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).select().single();
    if (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Numéro déjà utilisé' });
      throw error;
    }
    await writeAudit(req, { action: 'update', entite: 'emplacements', entite_id: data.id, avant, apres: data });
    res.json({ emplacement: data });
  } catch (e) {
    console.error('[emplacements:update]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// DELETE /api/emplacements/:id  (admin, gestionnaire)
// Refuse si un resident est rattache : un emplacement habite ne se supprime
// pas, on demenage d'abord. Les releves de compteur de cet emplacement
// partent avec lui (ON DELETE CASCADE, cf. db/08_releves_compteurs.sql) ;
// residents et prestations sont seulement detaches (ON DELETE SET NULL).
router.delete('/:id', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data: emp } = await supabase.from('emplacements').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!emp) return res.status(404).json({ error: 'Emplacement introuvable' });

    const { data: occupants } = await supabase.from('residents')
      .select('id,nom,prenom')
      .eq('camping_id', req.activeCampingId).eq('emplacement_id', emp.id);

    if (occupants && occupants.length) {
      const qui = occupants.map((r) => `${r.prenom || ''} ${r.nom || ''}`.trim()).filter(Boolean).join(', ');
      return res.status(409).json({
        error: `Emplacement ${emp.numero} occupé par ${qui || 'un résident'} : `
          + 'déplacez le résident vers un autre emplacement avant de le supprimer.',
      });
    }

    const { error } = await supabase.from('emplacements').delete()
      .eq('camping_id', req.activeCampingId).eq('id', emp.id);
    if (error) throw error;

    await writeAudit(req, { action: 'delete', entite: 'emplacements', entite_id: emp.id, avant: emp });
    res.json({ ok: true, numero: emp.numero });
  } catch (e) {
    console.error('[emplacements:delete]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;
