const express = require('express');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { signedUrl } = require('../lib/storage');
const { runFacturationMensuelle, runFacturationResident, emettreFacture, creerFacture, genererPdfFacture, envoyerFactureEmail, currentPeriode, facturationDepuisTarif, compositionFoyer, taxeSejourResident } = require('../lib/facturation');
const { auth, campingScope, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(auth, campingScope);

// GET /api/factures  (filtres: resident_id, contrat_id, statut, periode)
router.get('/', async (req, res) => {
  try {
    let q = supabase.from('factures')
      .select('id,numero,resident_id,contrat_id,periode,date_emission,total_ttc,montant_regle,statut,avoir_de,efacture_statut,efacture_pa_id')
      .eq('camping_id', req.activeCampingId);
    for (const f of ['resident_id', 'contrat_id', 'statut', 'periode']) {
      if (req.query[f]) q = q.eq(f, req.query[f]);
    }
    if (req.query.debut) q = q.gte('date_emission', req.query.debut);   // plage exercice (facultatif)
    if (req.query.fin) q = q.lte('date_emission', req.query.fin);
    const { data, error } = await q.order('date_emission', { ascending: false });
    if (error) throw error;
    res.json({ factures: data });
  } catch (e) { console.error('[factures:list]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/factures/rapprochement?du=&au=  -> état de rapprochement factures / règlements.
// Pour chaque facture émise sur la plage, ses règlements affectés (mode, montant, date) et son solde.
router.get('/rapprochement', async (req, res) => {
  try {
    const { du, au } = req.query;
    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
    let q = supabase.from('factures')
      .select('id,numero,resident_id,date_emission,total_ttc,montant_regle,statut')
      .eq('camping_id', req.activeCampingId).neq('statut', 'annulee').neq('statut', 'avoir');
    if (du) q = q.gte('date_emission', du);
    if (au) q = q.lte('date_emission', au);
    const { data: factures, error } = await q.order('date_emission', { ascending: true }).order('numero', { ascending: true });
    if (error) throw error;

    const fids = (factures || []).map((f) => f.id);
    const [{ data: regs }, { data: moyens }] = await Promise.all([
      supabase.from('reglements').select('id,resident_id,mode,montant,date_reglement,reference,affectations').eq('camping_id', req.activeCampingId),
      supabase.from('moyens_paiement').select('code,libelle').eq('camping_id', req.activeCampingId),
    ]);
    const lib = {}; (moyens || []).forEach((m) => { lib[m.code] = m.libelle; });

    // Règlements affectés à ces factures (via le tableau jsonb affectations).
    const parFacture = {};
    for (const g of (regs || [])) {
      for (const a of (g.affectations || [])) {
        if (!a || !fids.includes(a.facture_id)) continue;
        (parFacture[a.facture_id] ||= []).push({
          mode: lib[g.mode] || g.mode, montant: r2(a.montant), date_reglement: g.date_reglement, reference: g.reference || null,
        });
      }
    }

    // Règlements NON affectés (part non lettrée) encaissés sur la période : rien ne se perd.
    const nonAffectesRaw = [];
    for (const g of (regs || [])) {
      if (du && String(g.date_reglement) < du) continue;
      if (au && String(g.date_reglement) > au) continue;
      // La part imputée sur un solde de reprise (d'avant Locamp) n'est rattachée à
      // aucune facture de cette liste : on la montre ici, signalée, pour ne rien perdre.
      const affecte = (g.affectations || []).reduce((s, a) => s + (a && a.facture_id ? Number(a.montant || 0) : 0), 0);
      const surReprise = r2((g.affectations || []).reduce((s, a) => s + (a && a.reprise_id ? Number(a.montant || 0) : 0), 0));
      const reste = r2(Number(g.montant || 0) - affecte);
      if (reste > 0.005) nonAffectesRaw.push({ ...g, affecte: r2(affecte), reste, sur_reprise: surReprise });
    }

    // Résidents : ceux des factures + ceux des règlements non affectés.
    const rids = [...new Set([
      ...(factures || []).map((f) => f.resident_id),
      ...nonAffectesRaw.map((g) => g.resident_id),
    ].filter(Boolean))];
    const { data: residents } = rids.length
      ? await supabase.from('residents').select('id,nom,prenom,compte_comptable').eq('camping_id', req.activeCampingId).in('id', rids)
      : { data: [] };
    const rmap = {}; (residents || []).forEach((r) => { rmap[r.id] = r; });
    const nomClient = (id) => { const r = rmap[id] || {}; return `${r.prenom ? r.prenom + ' ' : ''}${r.nom || ''}`.trim() || '—'; };

    let tFactures = 0, tRegles = 0, tSolde = 0;
    const lignes = (factures || []).map((f) => {
      const r = rmap[f.resident_id] || {};
      const solde = r2(Number(f.total_ttc) - Number(f.montant_regle || 0));
      tFactures += Number(f.total_ttc || 0); tRegles += Number(f.montant_regle || 0); tSolde += solde;
      return {
        id: f.id, numero: f.numero, date_emission: f.date_emission, statut: f.statut,
        client: nomClient(f.resident_id), compte_client: r.compte_comptable || null,
        total_ttc: r2(f.total_ttc), montant_regle: r2(f.montant_regle || 0), solde,
        reglements: (parFacture[f.id] || []).sort((a, b) => String(a.date_reglement).localeCompare(String(b.date_reglement))),
      };
    });

    const non_affectes = nonAffectesRaw
      .map((g) => ({
        client: nomClient(g.resident_id), mode: lib[g.mode] || g.mode,
        reference: [g.reference, g.sur_reprise > 0 ? `dont ${g.sur_reprise.toFixed(2).replace('.', ',')} € sur solde repris` : null].filter(Boolean).join(' — ') || null,
        date_reglement: g.date_reglement, montant: r2(g.montant), affecte: g.affecte, reste: g.reste,
      }))
      .sort((a, b) => String(a.date_reglement).localeCompare(String(b.date_reglement)));
    const totalNonAffecte = r2(non_affectes.reduce((s, g) => s + g.reste, 0));

    res.json({
      du: du || null, au: au || null, lignes, non_affectes,
      total: { factures: r2(tFactures), regles: r2(tRegles), solde: r2(tSolde), nb: lignes.length, non_affecte: totalNonAffecte },
    });
  } catch (e) { console.error('[factures:rapprochement]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/factures/run-mensuel  { periode?: 'YYYY-MM' }  (camping actif)
router.post('/run-mensuel', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const periode = (req.body && req.body.periode) || currentPeriode();
    const result = await runFacturationMensuelle(req.activeCampingId, periode);
    await writeAudit(req, { action: 'run_facturation', entite: 'factures',
      apres: { periode: result.periode, crees: result.crees, ignores: result.ignores, erreurs: result.erreurs } });
    res.json(result);
  } catch (e) { console.error('[factures:run]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// --- Tarif du camping (parametres.tarif_mensuel) + composition des foyers ---
// Un seul tarif pour tout le camping ; chaque résident d'un emplacement sans
// tarif propre ni modèle de logement est facturé ainsi, selon son foyer.
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const entier = (v, min) => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x >= min ? Math.min(x, 20) : min; };

function tarifPropre(b) {
  const s = b.supplements || {};
  return {
    actif: b.actif !== false,
    loyer: r2(b.loyer),
    tva: [0, 5.5, 10, 20].includes(Number(b.tva)) ? Number(b.tva) : 10,
    lignes: (Array.isArray(b.lignes) ? b.lignes : []).slice(0, 10)
      .map((l) => ({ designation: String(l.designation || '').slice(0, 120).trim(), pu_ttc: r2(l.pu_ttc) }))
      .filter((l) => l.designation && l.pu_ttc > 0),
    supplements: { adulte: r2(s.adulte), enfant: r2(s.enfant), animal: r2(s.animal) },
  };
}

// GET /api/factures/tarif-camping -> { tarif, residents:[{id,nom,prenom,emplacement,adultes,enfants,animaux,source,total}] }
router.get('/tarif-camping', async (req, res) => {
  try {
    const [campR, resR, empR] = await Promise.all([
      supabase.from('campings').select('parametres').eq('id', req.activeCampingId).maybeSingle(),
      supabase.from('residents').select('id,nom,prenom,foyer,facturation,emplacement_id')
        .eq('camping_id', req.activeCampingId).eq('actif', true),
      supabase.from('emplacements').select('id,numero,meta').eq('camping_id', req.activeCampingId),
    ]);
    if (resR.error) throw resR.error;
    const tarif = campR.data?.parametres?.tarif_mensuel || null;
    const emps = {}; (empR.data || []).forEach((e) => { emps[e.id] = e; });
    const residents = (resR.data || []).filter((r) => r.emplacement_id).map((r) => {
      const own = r.facturation || {};
      const aOwn = Number(own.loyer_mensuel || 0) > 0 || (own.lignes || []).length > 0;
      const modele = !aOwn && emps[r.emplacement_id]?.meta?.facture_type_id;
      const f = !aOwn && !modele ? facturationDepuisTarif(tarif, r) : null;
      const total = f ? r2(f.loyer_mensuel + f.lignes.reduce((s, l) => s + l.quantite * l.pu_ttc, 0)) : null;
      return {
        id: r.id, nom: r.nom, prenom: r.prenom, emplacement: emps[r.emplacement_id]?.numero ?? null,
        ...compositionFoyer(r),
        source: aOwn ? 'resident' : modele ? 'modele' : 'camping', total,
      };
    }).sort((a, b) => String(a.emplacement ?? '').localeCompare(String(b.emplacement ?? ''), 'fr', { numeric: true }));
    res.json({ tarif, residents });
  } catch (e) { console.error('[factures:tarif-get]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// PUT /api/factures/tarif-camping { tarif?, foyers?:[{id,adultes,enfants,animaux}] }
router.put('/tarif-camping', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const b = req.body || {};
    let tarif;
    if (b.tarif) {
      tarif = tarifPropre(b.tarif);
      if (tarif.actif && !(tarif.loyer > 0)) return res.status(400).json({ error: 'Indiquez le prix de la parcelle.' });
      const { data: c } = await supabase.from('campings').select('parametres').eq('id', req.activeCampingId).maybeSingle();
      const avant = c?.parametres?.tarif_mensuel || null;
      const parametres = { ...(c?.parametres || {}), tarif_mensuel: tarif };
      const { error } = await supabase.from('campings').update({ parametres }).eq('id', req.activeCampingId);
      if (error) throw error;
      await writeAudit(req, { action: 'update', entite: 'campings', entite_id: req.activeCampingId,
        avant: { tarif_mensuel: avant }, apres: { tarif_mensuel: tarif } });
    }
    let foyers = 0;
    const liste = (Array.isArray(b.foyers) ? b.foyers : []).slice(0, 1000);
    if (liste.length) {
      const ids = liste.map((f) => f.id).filter(Boolean);
      const { data: actuels, error } = await supabase.from('residents').select('id,foyer')
        .eq('camping_id', req.activeCampingId).in('id', ids);
      if (error) throw error;
      const parId = {}; (actuels || []).forEach((r) => { parId[r.id] = r; });
      for (const f of liste) {
        const r = parId[f.id];
        if (!r) continue;
        const avant = r.foyer || {};
        const apres = { ...avant, adultes: entier(f.adultes, 1), enfants: entier(f.enfants, 0), animaux: entier(f.animaux, 0) };
        if (apres.adultes === avant.adultes && apres.enfants === avant.enfants && apres.animaux === avant.animaux) continue;
        const { error: e2 } = await supabase.from('residents').update({ foyer: apres })
          .eq('camping_id', req.activeCampingId).eq('id', r.id);
        if (e2) throw e2;
        await writeAudit(req, { action: 'update', entite: 'residents', entite_id: r.id,
          avant: { foyer: avant }, apres: { foyer: apres } });
        foyers++;
      }
    }
    res.json({ ok: true, tarif: tarif || undefined, foyers });
  } catch (e) { console.error('[factures:tarif-put]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// --- Taxe de séjour : nuits du mois par résident (absences) ---
// GET /api/factures/nuits?periode=AAAA-MM -> { periode, jours, residents:[{id,nom,prenom,emplacement,adultes,nuits,saisi}] }
router.get('/nuits', async (req, res) => {
  try {
    const periode = /^\d{4}-\d{2}$/.test(req.query.periode || '') ? req.query.periode : currentPeriode();
    const [y, m] = periode.split('-').map(Number);
    const jours = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const [resR, empR] = await Promise.all([
      supabase.from('residents').select('id,nom,prenom,foyer,emplacement_id').eq('camping_id', req.activeCampingId).eq('actif', true),
      supabase.from('emplacements').select('id,numero').eq('camping_id', req.activeCampingId),
    ]);
    if (resR.error) throw resR.error;
    const nums = {}; (empR.data || []).forEach((e) => { nums[e.id] = e.numero; });
    const residents = (resR.data || []).filter((r) => r.emplacement_id).map((r) => {
      const { personnes, nuits } = taxeSejourResident(r, periode, jours);
      return { id: r.id, nom: r.nom, prenom: r.prenom, emplacement: nums[r.emplacement_id] ?? null,
        adultes: personnes, nuits, saisi: (r.foyer?.nuits || {})[periode] != null };
    }).sort((a, b) => String(a.emplacement ?? '').localeCompare(String(b.emplacement ?? ''), 'fr', { numeric: true }));
    res.json({ periode, jours, residents });
  } catch (e) { console.error('[factures:nuits-get]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// PUT /api/factures/nuits { periode, nuits:[{id, nuits|null}] }  (null = tout le mois)
router.put('/nuits', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const periode = req.body?.periode;
    if (!/^\d{4}-\d{2}$/.test(periode || '')) return res.status(400).json({ error: 'Mois invalide' });
    const [y, m] = periode.split('-').map(Number);
    const jours = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const liste = (Array.isArray(req.body?.nuits) ? req.body.nuits : []).slice(0, 1000);
    const ids = liste.map((x) => x.id).filter(Boolean);
    if (!ids.length) return res.json({ ok: true, modifies: 0 });
    const { data: actuels, error } = await supabase.from('residents').select('id,foyer')
      .eq('camping_id', req.activeCampingId).in('id', ids);
    if (error) throw error;
    const parId = {}; (actuels || []).forEach((r) => { parId[r.id] = r; });
    let modifies = 0;
    for (const x of liste) {
      const r = parId[x.id];
      if (!r) continue;
      const avant = r.foyer || {};
      const n = Math.floor(Number(x.nuits));
      const valeur = x.nuits == null || x.nuits === '' || !Number.isFinite(n) || n >= jours ? null : Math.max(0, n);
      const nuits = { ...(avant.nuits || {}) };
      if (valeur == null) delete nuits[periode]; else nuits[periode] = valeur;
      if ((avant.nuits || {})[periode] === nuits[periode]) continue;
      const apres = { ...avant, nuits };
      const { error: e2 } = await supabase.from('residents').update({ foyer: apres })
        .eq('camping_id', req.activeCampingId).eq('id', r.id);
      if (e2) throw e2;
      await writeAudit(req, { action: 'update', entite: 'residents', entite_id: r.id,
        avant: { nuits: avant.nuits || {} }, apres: { nuits } });
      modifies++;
    }
    res.json({ ok: true, modifies });
  } catch (e) { console.error('[factures:nuits-put]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// --- Configuration de facturation d'un résident (loyer + lignes récurrentes) ---
// Vit sur le RÉSIDENT (et non le contrat) : les tarifs évoluent, le contrat signé est figé.

// GET /api/factures/config/:resident_id
router.get('/config/:resident_id', async (req, res) => {
  try {
    const { data, error } = await supabase.from('residents').select('id,facturation,emplacement_id')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.resident_id).maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Résident introuvable' });

    // Config effective = config propre du résident (override) sinon modèle du logement (live).
    const own = data.facturation || {};
    const aOwn = Number(own.loyer_mensuel || 0) > 0 || (own.lignes || []).length > 0;
    let effective = own, source = aOwn ? 'resident' : 'aucun', modele = null;
    if (!aOwn && data.emplacement_id) {
      const [empR, campR] = await Promise.all([
        supabase.from('emplacements').select('meta').eq('camping_id', req.activeCampingId).eq('id', data.emplacement_id).maybeSingle(),
        supabase.from('campings').select('parametres').eq('id', req.activeCampingId).maybeSingle(),
      ]);
      const typeId = empR.data?.meta?.facture_type_id;
      const t = typeId && (campR.data?.parametres?.factures_types || []).find((x) => x && x.id === typeId);
      if (t) {
        modele = { id: t.id, nom: t.nom };
        effective = {
          loyer_mensuel: Number(t.loyer_mensuel || 0), loyer_tva: Number(t.loyer_tva || 0),
          loyer_prorata: t.loyer_prorata !== false, lignes: Array.isArray(t.lignes) ? t.lignes : [],
        };
        source = 'modele';
      }
    }
    if (source === 'aucun' && data.emplacement_id) {
      const { data: camp } = await supabase.from('campings').select('parametres').eq('id', req.activeCampingId).maybeSingle();
      const { data: r } = await supabase.from('residents').select('foyer').eq('id', data.id).maybeSingle();
      const f = facturationDepuisTarif(camp?.parametres?.tarif_mensuel, { ...data, foyer: r?.foyer });
      if (f) { effective = f; source = 'camping'; }
    }
    // Taxe de séjour (affichage) : tarif du camping × adultes du foyer.
    let taxe = null;
    {
      const { data: camp } = await supabase.from('campings').select('parametres').eq('id', req.activeCampingId).maybeSingle();
      const ts = camp?.parametres?.taxe_sejour;
      if (ts && ts.actif && Number(ts.tarif_nuit_personne) > 0) {
        const { data: r } = await supabase.from('residents').select('foyer').eq('id', data.id).maybeSingle();
        const { personnes } = taxeSejourResident({ foyer: r?.foyer }, currentPeriode(), 30);
        taxe = { tarif: Number(ts.tarif_nuit_personne), personnes };
      }
    }
    res.json({ facturation: own, effective, source, modele, taxe });
  } catch (e) {
    console.error('[factures:config-get]', e.message);
    res.status(500).json({ error: 'Erreur serveur — la migration db/18_facturation_resident.sql a-t-elle été exécutée ?' });
  }
});

// PUT /api/factures/config/:resident_id  { loyer_mensuel, loyer_tva, loyer_prorata, lignes[] }
router.put('/config/:resident_id', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data: avant } = await supabase.from('residents').select('id,facturation')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.resident_id).maybeSingle();
    if (!avant) return res.status(404).json({ error: 'Résident introuvable' });

    const b = req.body || {};
    const lignes = (Array.isArray(b.lignes) ? b.lignes : []).slice(0, 50).map((l) => ({
      designation: String(l.designation || '').slice(0, 200).trim(),
      quantite: Number(l.quantite) > 0 ? Number(l.quantite) : 1,
      pu_ttc: Math.round(Number(l.pu_ttc || 0) * 100) / 100,
      taux_tva: Number(l.taux_tva || 0),
      prorata: l.prorata === true,
    })).filter((l) => l.designation && l.pu_ttc !== 0);

    const annuel = b.periodicite === 'annuel';
    const facturation = {
      loyer_mensuel: Math.round(Number(b.loyer_mensuel || 0) * 100) / 100,
      loyer_tva: Number(b.loyer_tva || 0),
      loyer_prorata: b.loyer_prorata !== false,
      lignes,
      ...(annuel ? { periodicite: 'annuel', mois_annuel: Math.min(12, Math.max(1, Math.floor(Number(b.mois_annuel)) || 1)) } : {}),
    };

    const { data, error } = await supabase.from('residents').update({ facturation })
      .eq('camping_id', req.activeCampingId).eq('id', req.params.resident_id)
      .select('id,facturation').single();
    if (error) throw error;

    await writeAudit(req, { action: 'update', entite: 'residents', entite_id: req.params.resident_id,
      avant: { facturation: avant.facturation }, apres: { facturation } });
    res.json({ facturation: data.facturation });
  } catch (e) { console.error('[factures:config-put]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/factures/run-resident  { resident_id, periode? }  -> facture du mois d'un résident
router.post('/run-resident', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { resident_id } = req.body || {};
    if (!resident_id) return res.status(400).json({ error: 'resident_id requis' });
    const periode = (req.body && req.body.periode) || currentPeriode();
    const out = await runFacturationResident(req.activeCampingId, resident_id, periode);
    if (out.error) return res.status(out.code || 400).json({ error: out.error });
    await writeAudit(req, { action: 'create', entite: 'factures', entite_id: out.facture.id,
      apres: { numero: out.facture.numero, periode, total_ttc: out.facture.total_ttc } });
    res.status(201).json({ facture: out.facture });
  } catch (e) { console.error('[factures:run-resident]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/factures  facture ponctuelle manuelle  { resident_id, contrat_id?, periode?, lignes[] }
router.post('/', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { resident_id, contrat_id, periode, lignes } = req.body || {};
    if (!resident_id) return res.status(400).json({ error: 'resident_id requis' });
    if (!Array.isArray(lignes) || !lignes.length) return res.status(400).json({ error: 'lignes requises' });
    const facture = await creerFacture({ campingId: req.activeCampingId, resident_id, contrat_id, periode, lignes, req });
    await writeAudit(req, { action: 'create', entite: 'factures', entite_id: facture.id,
      apres: { numero: facture.numero, total_ttc: facture.total_ttc } });
    res.status(201).json({ facture });
  } catch (e) { console.error('[factures:create]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// --- Brouillons (proforma) : vérifier / ajuster / émettre ---

// POST /api/factures/:id/emettre  -> numéro définitif + chaîne fiscale + e-mail
router.post('/:id/emettre', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const out = await emettreFacture(req.activeCampingId, req.params.id, req);
    if (out.error) return res.status(out.code || 400).json({ error: out.error });
    await writeAudit(req, { action: 'create', entite: 'factures', entite_id: out.facture.id,
      apres: { numero: out.facture.numero, total_ttc: out.facture.total_ttc, emission: true } });
    res.json({ facture: out.facture });
  } catch (e) { console.error('[factures:emettre]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// PUT /api/factures/:id/lignes  { lignes[] }  -> BROUILLON uniquement
// Une facture émise est figée (inaltérabilité) : elle ne se corrige que par un avoir.
router.put('/:id/lignes', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data: f } = await supabase.from('factures').select('id,statut')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!f) return res.status(404).json({ error: 'Facture introuvable' });
    if (f.statut !== 'brouillon') {
      return res.status(409).json({ error: 'Facture déjà émise : elle ne peut plus être modifiée (utilisez un avoir).' });
    }
    const lignes = Array.isArray(req.body?.lignes) ? req.body.lignes : [];
    if (!lignes.length) return res.status(400).json({ error: 'Au moins une ligne est requise' });

    const { computeTotals } = require('../lib/facturation');
    const t = computeTotals(lignes);
    const { data, error } = await supabase.from('factures').update({
      lignes: t.lignes, total_ht: t.total_ht, total_tva: t.total_tva, total_ttc: t.total_ttc,
    }).eq('camping_id', req.activeCampingId).eq('id', req.params.id).select().single();
    if (error) throw error;

    await genererPdfFacture(req.activeCampingId, data).catch(() => {});
    await writeAudit(req, { action: 'update', entite: 'factures', entite_id: data.id,
      apres: { total_ttc: data.total_ttc, nb_lignes: t.lignes.length } });
    res.json({ facture: data });
  } catch (e) { console.error('[factures:lignes]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/factures/:id/prestations  { prestation_ids[] }  -> ajoute des prestations EN COURS
// à un BROUILLON existant. Additif : les lignes déjà présentes ne sont pas recalculées
// (leurs montants stockés sont préservés), on ne fait qu'ajouter celles des prestations.
router.post('/:id/prestations', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data: f } = await supabase.from('factures').select('id,statut,resident_id,lignes,total_ht,total_tva,total_ttc')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!f) return res.status(404).json({ error: 'Facture introuvable' });
    if (f.statut !== 'brouillon') {
      return res.status(409).json({ error: 'Seul un brouillon peut être complété (une facture émise se corrige par un avoir).' });
    }
    const ids = Array.isArray(req.body?.prestation_ids) ? req.body.prestation_ids : [];
    if (!ids.length) return res.status(400).json({ error: 'Aucune prestation sélectionnée' });

    const { data: prestas, error: pErr } = await supabase.from('prestations')
      .select('id,type,designation,quantite,pu_ht,taux_tva,montant_ttc,date_debut,date_fin,statut,resident_id')
      .eq('camping_id', req.activeCampingId).in('id', ids);
    if (pErr) throw pErr;
    if (!prestas || prestas.length !== ids.length) return res.status(400).json({ error: 'Sélection invalide (prestation introuvable)' });
    if (prestas.some((p) => p.resident_id !== f.resident_id)) return res.status(400).json({ error: 'Une prestation appartient à un autre résident' });
    if (prestas.some((p) => p.type === 'caution')) return res.status(400).json({ error: 'Les cautions ne se facturent pas — retire-les de la sélection' });
    if (prestas.some((p) => p.statut !== 'en_cours')) return res.status(409).json({ error: 'Certaines prestations sont déjà facturées ou annulées' });

    // Chaque prestation -> ligne. Le montant TTC stocké est la source de vérité :
    // on en redéduit le PU TTC pour que computeTotals redérive le HT sans dérive d'arrondi.
    const nouvelles = prestas.map((p) => {
      const q = Number(p.quantite || 1);
      const ttc = Number(p.montant_ttc);
      const l = {
        designation: p.designation, quantite: q, taux_tva: Number(p.taux_tva || 0),
        date_debut: p.date_debut || null, date_fin: p.date_fin || null,
      };
      if (Number.isFinite(ttc) && ttc > 0) l.pu_ttc = Math.round((ttc / q) * 10000) / 10000;
      else l.pu_ht = Number(p.pu_ht || 0);
      return l;
    });

    const { computeTotals } = require('../lib/facturation');
    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
    const tNew = computeTotals(nouvelles);   // ne recalcule QUE les lignes ajoutées
    const lignes = [...(f.lignes || []), ...tNew.lignes];
    const total_ht = r2(Number(f.total_ht) + tNew.total_ht);
    const total_tva = r2(Number(f.total_tva) + tNew.total_tva);
    const total_ttc = r2(Number(f.total_ttc) + tNew.total_ttc);

    const { data, error } = await supabase.from('factures').update({ lignes, total_ht, total_tva, total_ttc })
      .eq('camping_id', req.activeCampingId).eq('id', f.id).select().single();
    if (error) throw error;

    // rattache les prestations au brouillon (libérées s'il est supprimé)
    await supabase.from('prestations').update({ statut: 'facturee', facture_id: f.id, updated_at: new Date().toISOString() })
      .eq('camping_id', req.activeCampingId).in('id', ids);

    await genererPdfFacture(req.activeCampingId, data).catch(() => {});
    await writeAudit(req, { action: 'update', entite: 'factures', entite_id: data.id,
      apres: { total_ttc: data.total_ttc, prestations_ajoutees: ids } });
    res.json({ facture: data, prestations_ajoutees: ids.length });
  } catch (e) { console.error('[factures:add-prestations]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// DELETE /api/factures/:id  -> BROUILLON uniquement (libère les prestations reprises)
router.delete('/:id', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data: f } = await supabase.from('factures').select('id,statut,numero')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!f) return res.status(404).json({ error: 'Facture introuvable' });
    if (f.statut !== 'brouillon') {
      return res.status(409).json({ error: 'Seul un brouillon peut être supprimé. Une facture émise s\'annule par un avoir.' });
    }
    // libère les prestations rattachées au brouillon -> redeviennent facturables (en_cours)
    const { error: errP } = await supabase.from('prestations').update({ statut: 'en_cours', facture_id: null })
      .eq('camping_id', req.activeCampingId).eq('facture_id', f.id);
    if (errP) throw errP;
    // Une erreur de la base ne doit plus passer pour un succès : le brouillon
    // restait affiché après « Brouillon supprimé ».
    const { data: supprimes, error: errD } = await supabase.from('factures').delete()
      .eq('camping_id', req.activeCampingId).eq('id', f.id).select('id');
    if (errD) {
      console.error('[factures:delete]', errD.code, errD.message, errD.details || '');
      return res.status(409).json({ error: 'Suppression refusée par la base : ' + (errD.message || errD.code) });
    }
    if (!supprimes || !supprimes.length) return res.status(409).json({ error: 'Le brouillon n\'a pas pu être supprimé. Rechargez la page et réessayez.' });
    await writeAudit(req, { action: 'delete', entite: 'factures', entite_id: f.id, avant: { numero: f.numero } });
    res.json({ ok: true });
  } catch (e) { console.error('[factures:delete]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/factures/:id
router.get('/:id', async (req, res) => {
  try {
    const { data, error } = await supabase.from('factures').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Facture introuvable' });
    res.json({ facture: data });
  } catch (e) { console.error('[factures:get]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/factures/:id/avoir  (correction : émet un avoir, annule la facture d'origine)
router.post('/:id/avoir', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { data: src } = await supabase.from('factures').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!src) return res.status(404).json({ error: 'Facture introuvable' });
    if (src.statut === 'avoir' || src.statut === 'annulee') {
      return res.status(409).json({ error: 'Pièce non éligible à un avoir' });
    }
    // lignes négatives
    const lignesAvoir = (src.lignes || []).map((l) => ({
      designation: `Avoir — ${l.designation}`, quantite: l.quantite, pu_ht: -Math.abs(Number(l.pu_ht || 0)), taux_tva: l.taux_tva,
    }));
    const avoir = await creerFacture({
      campingId: req.activeCampingId, resident_id: src.resident_id, contrat_id: src.contrat_id,
      periode: src.periode, lignes: lignesAvoir, statut: 'avoir', avoir_de: src.id, req,
    });
    await supabase.from('factures').update({ statut: 'annulee' })
      .eq('camping_id', req.activeCampingId).eq('id', src.id);
    await writeAudit(req, { action: 'avoir', entite: 'factures', entite_id: avoir.id,
      apres: { numero: avoir.numero, avoir_de: src.numero } });
    res.status(201).json({ avoir });
  } catch (e) { console.error('[factures:avoir]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/factures/:id/email  -> (re)envoie la facture par e-mail au résident
router.post('/:id/email', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const out = await envoyerFactureEmail(req.activeCampingId, req.params.id, { force: true });
    if (out.error) return res.status(404).json({ error: 'Facture introuvable' });
    if (out.skipped === 'statut') return res.status(409).json({ error: 'Pièce non concernée (avoir/annulée)' });
    if (out.skipped === 'sans_email') return res.status(400).json({ error: 'Le résident n\'a pas d\'adresse e-mail' });
    if (out.skipped === 'email_non_configure') return res.status(400).json({ error: 'Service e-mail non configuré (Brevo)' });
    await writeAudit(req, { action: 'email', entite: 'factures', entite_id: req.params.id, apres: out });
    res.json({ ok: true, ...out });
  } catch (e) { console.error('[factures:email]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/factures/:id/facturx  -> facture au format Factur-X (PDF + XML EN 16931)
// Réservé aux clients ENTREPRISE : Factur-X est un flux B2B. Les ventes aux
// particuliers relèvent de l'e-reporting, pas de la facture électronique.
router.get('/:id/facturx', async (req, res) => {
  try {
    const { genererFacturx } = require('../lib/efacture/facturx');
    const out = await genererFacturx(req.activeCampingId, req.params.id);
    if (out.error) return res.status(out.code || 400).json({ error: out.error, b2c: !!out.b2c });

    await writeAudit(req, { action: 'access', entite: 'factures', entite_id: req.params.id,
      apres: { facturx: true, numero: out.numero } });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${out.numero}_facturx.pdf"`);
    res.send(out.buffer);
  } catch (e) { console.error('[factures:facturx]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/factures/:id/facturx.xml  -> le XML seul (contrôle / dépannage)
router.get('/:id/facturx.xml', async (req, res) => {
  try {
    const { genererFacturx } = require('../lib/efacture/facturx');
    const out = await genererFacturx(req.activeCampingId, req.params.id);
    if (out.error) return res.status(out.code || 400).json({ error: out.error, b2c: !!out.b2c });
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(out.xml);
  } catch (e) { console.error('[factures:facturx-xml]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/factures/:id/emettre-pa  -> envoie le Factur-X à la plateforme agréée (Pennylane…)
router.post('/:id/emettre-pa', async (req, res) => {
  try {
    const ef = require('../lib/efacture');
    const cx = await ef.chargerConnexion(req.activeCampingId);
    if (!cx || !/connect/.test(cx.statut || '')) {
      return res.status(400).json({ error: 'Aucune plateforme connectée. Paramètres → Facturation électronique.' });
    }
    const { genererFacturx } = require('../lib/efacture/facturx');
    const out = await genererFacturx(req.activeCampingId, req.params.id);
    if (out.error) return res.status(out.code || 400).json({ error: out.error, b2c: !!out.b2c });

    const { data: fac } = await supabase.from('factures')
      .select('id,numero,statut').eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!fac) return res.status(404).json({ error: 'Facture introuvable' });
    if (fac.statut === 'brouillon') return res.status(400).json({ error: 'Émettez d’abord la facture avant de l’envoyer à la PA.' });

    const ctx = await ef.contexte(req.activeCampingId);
    const driver = ef.getDriver(cx.pa_code);
    const r = await driver.emettre(ctx, { id: fac.id, numero: fac.numero }, out.buffer);

    await supabase.from('factures').update({
      efacture_pa_id: r.doc_externe_id || null,
      efacture_statut: r.statut || 'deposee',
      efacture_maj_at: new Date().toISOString(),
    }).eq('camping_id', req.activeCampingId).eq('id', fac.id);

    await writeAudit(req, { action: 'efacture.emission', entite: 'factures', entite_id: fac.id,
      apres: { pa: cx.pa_code, statut: r.statut, doc: r.doc_externe_id } });
    res.json({ ok: true, statut: r.statut, doc_externe_id: r.doc_externe_id });
  } catch (e) { console.error('[factures:emettre-pa]', e.message); res.status(500).json({ error: e.message || 'Erreur serveur' }); }
});

// GET /api/factures/:id/pdf  (régénère toujours : logo + identité à jour)
router.get('/:id/pdf', async (req, res) => {
  try {
    const { data: facture } = await supabase.from('factures').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!facture) return res.status(404).json({ error: 'Facture introuvable' });
    const path = await genererPdfFacture(req.activeCampingId, facture);
    const url = await signedUrl(path, 120);
    await writeAudit(req, { action: 'access', entite: 'factures', entite_id: facture.id, apres: { numero: facture.numero } });
    res.json({ url, expires_in: 120 });
  } catch (e) { console.error('[factures:pdf]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

module.exports = router;
