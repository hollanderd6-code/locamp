const express = require('express');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { buildEcritures, toFEC, toCSV } = require('../lib/comptabilite');
const { reglementsComptables } = require('../lib/fiscal');
const { auth, campingScope, requireRole } = require('../middleware/auth');

const { exportCompta } = require('../lib/export-compta');
const { ttcLignes, poidsParTaux, affectationsDe } = require('../lib/lignes-paiement');
const { chargerPlan, fusionner, ventilerLigne, ligneHt, DEFAUT: VENT_DEFAUT } = require('../lib/ventilation');

const router = express.Router();
router.use(auth, campingScope);

function periode(req) {
  const fin = req.query.fin || new Date().toISOString().slice(0, 10);
  const debut = req.query.debut || `${fin.slice(0, 4)}-01-01`;
  return { debut, fin };
}

// GET /api/compta/ecritures?debut=YYYY-MM-DD&fin=YYYY-MM-DD  (JSON, inspection)
router.get('/ecritures', requireRole('admin', 'comptabilite'), async (req, res) => {
  try {
    const { debut, fin } = periode(req);
    const lignes = await buildEcritures(req.activeCampingId, debut, fin);
    const totDebit = lignes.reduce((s, l) => s + Number(String(l.Debit).replace(',', '.')), 0);
    const totCredit = lignes.reduce((s, l) => s + Number(String(l.Credit).replace(',', '.')), 0);
    res.json({ debut, fin, lignes, total_debit: Math.round(totDebit * 100) / 100, total_credit: Math.round(totCredit * 100) / 100 });
  } catch (e) { console.error('[compta:ecritures]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/compta/fec?debut&fin  -> fichier FEC (téléchargement)
router.get('/fec', requireRole('admin', 'comptabilite'), async (req, res) => {
  try {
    const { debut, fin } = periode(req);
    const lignes = await buildEcritures(req.activeCampingId, debut, fin);
    const { data: camp } = await supabase.from('campings').select('siret').eq('id', req.activeCampingId).maybeSingle();
    const siren = (camp?.siret || 'SIREN').replace(/\s/g, '').slice(0, 9);
    const fichier = `${siren}FEC${fin.replace(/-/g, '')}.txt`;
    await writeAudit(req, { action: 'export', entite: 'compta_fec', apres: { debut, fin, lignes: lignes.length } });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fichier}"`);
    res.send(toFEC(lignes));
  } catch (e) { console.error('[compta:fec]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/compta/export.csv?debut&fin  -> écritures en CSV générique
router.get('/export.csv', requireRole('admin', 'comptabilite'), async (req, res) => {
  try {
    const { debut, fin } = periode(req);
    const lignes = await buildEcritures(req.activeCampingId, debut, fin);
    await writeAudit(req, { action: 'export', entite: 'compta_csv', apres: { debut, fin, lignes: lignes.length } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ecritures_${debut}_${fin}.csv"`);
    res.send(toCSV(lignes));
  } catch (e) { console.error('[compta:csv]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/compta/tva-encaissements?debut=YYYY-MM-DD&fin=YYYY-MM-DD[&taux_non_reparti=10]
// Régime "TVA sur les encaissements" : la TVA est exigible au paiement.
// Ventile chaque règlement de la période par taux de TVA, au prorata des factures lettrées.
//  - la part qui solde un SOLDE REPRIS (ancien logiciel, année précédente) ne
//    donne pas lieu à TVA : elle a été déclarée quand elle a été facturée ;
//  - la part non lettrée (avance, paiement sans facture) est comptée au taux
//    choisi (taux_non_reparti), ou laissée à part si aucun taux n'est donné.
router.get('/tva-encaissements', requireRole('admin', 'comptabilite'), async (req, res) => {
  try {
    const { debut, fin } = periode(req);
    const tnr = req.query.taux_non_reparti;
    const tauxNonReparti = tnr === undefined || tnr === '' || tnr === 'aucun' ? null : Number(tnr);
    const [{ data: regs, error: e1 }, { data: factures, error: e2 }, { data: residents }, { data: moyens }] = await Promise.all([
      /* Registre des encaissements, annulations comprises : un paiement annulé
         reste dans le mois où il a été reçu (TVA déjà déclarée), et son
         annulation vient en négatif dans le mois où elle est faite. Lire la
         table vivante faisait changer après coup un mois déjà déclaré. */
      reglementsComptables(req.activeCampingId, debut, fin).then((data) => ({ data }), (error) => ({ error })),
      supabase.from('factures').select('id,numero,lignes,total_ttc,total_tva')
        .eq('camping_id', req.activeCampingId),
      supabase.from('residents').select('id,nom,prenom,compte_comptable').eq('camping_id', req.activeCampingId),
      supabase.from('moyens_paiement').select('code,libelle').eq('camping_id', req.activeCampingId)
        .then((r) => r, () => ({ data: [] })),
    ]);
    if (e1) throw e1; if (e2) throw e2;
    // Tous les règlements (toutes dates) : un paiement ligne à ligne, même
    // d'un autre mois, change ce qui reste à ventiler sur sa facture.
    let tousRegs = regs || [];
    const { data: tr } = await supabase.from('reglements').select('id,affectations').eq('camping_id', req.activeCampingId)
      .then((r) => r, () => ({ data: null }));
    if (Array.isArray(tr)) tousRegs = tr;
    const fmap = {}; (factures || []).forEach((f) => { fmap[f.id] = f; });
    const rmap = {}; (residents || []).forEach((r) => { rmap[r.id] = r; });
    const mlib = {}; (moyens || []).forEach((m) => { mlib[m.code] = m.libelle; });

    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
    // Répartition TTC par taux d'une facture (à partir de ses lignes)
    function ttcParTaux(f) {
      const out = {};
      for (const l of (f.lignes || [])) {
        const ht = Number(l.montant_ht != null ? l.montant_ht : (l.quantite || 1) * (l.pu_ht || 0));
        const taux = Number(l.taux_tva || 0);
        out[taux] = (out[taux] || 0) + ht * (1 + taux / 100);
      }
      return out;
    }

    const parTaux = {};      // taux -> { base_ht, tva, ttc }
    const ajouter = (t, ttc) => {
      const ht = ttc / (1 + t / 100);
      if (!parTaux[t]) parTaux[t] = { base_ht: 0, tva: 0, ttc: 0 };
      parTaux[t].base_ht += ht; parTaux[t].tva += ttc - ht; parTaux[t].ttc += ttc;
    };
    const detail = [];
    let nonVentile = 0;      // encaissements sans lettrage, sans taux choisi
    let reprises = 0;        // parts qui soldent un solde repris : hors TVA
    for (const g of (regs || [])) {
      // Annulation : même ventilation que le paiement annulé, en négatif.
      const sg = g.annulation ? -1 : 1;
      const affs = g.annulation ? (g.affectations_origine || []) : (Array.isArray(g.affectations) ? g.affectations : []);
      const aj = (taux, v) => ajouter(taux, sg * v);
      const pousser = (x) => detail.push({ ...x, montant: r2(sg * x.montant),
        ventilation: Object.fromEntries(Object.entries(x.ventilation || {}).map(([k, v]) => [k, r2(sg * v)])),
        ...(g.annulation ? { annulation: true, libelle: `Annulation${x.libelle ? ' — ' + x.libelle : ''}` } : {}) });
      const res = rmap[g.resident_id] || {};
      const base = { id: g.id, date: g.date_reglement, mode: g.mode, mode_libelle: mlib[g.mode] || g.mode,
        resident: `${res.nom || ''}${res.prenom ? ' ' + res.prenom : ''}`.trim() || '—',
        compte: res.compte_comptable || null };
      let resteRegl = Math.abs(Number(g.montant || 0));
      for (const a of affs) {
        const part = r2(Math.min(Number(a.montant || 0), resteRegl));
        if (part <= 0) continue;
        if (a.reprise_id) {
          resteRegl = r2(resteRegl - part);
          reprises = r2(reprises + sg * part);
          pousser({ ...base, montant: part, nature: 'reprise', libelle: 'Solde repris (déjà déclaré)', ventilation: {} });
          continue;
        }
        const f = fmap[a.facture_id];
        if (!f || !Number(f.total_ttc)) continue;
        resteRegl = r2(resteRegl - part);
        const dSplit = {};
        // Lignes payées précisément : chacune à son propre taux.
        let precis = 0;
        const libLignes = [];
        if (Array.isArray(a.lignes) && a.lignes.length) {
          const tl = ttcLignes(f);
          for (const x of a.lignes) {
            const l = tl.find((y) => y.index === Number(x.index));
            const mt = Math.min(Number(x.montant || 0), part - precis);
            if (!l || mt <= 0) continue;
            aj(l.taux, mt);
            dSplit[l.taux] = r2((dSplit[l.taux] || 0) + mt);
            precis += mt;
            libLignes.push(l.designation);
          }
        }
        // Le reste, au prorata de ce qui reste à payer par taux.
        const resteGlobal = part - precis;
        if (resteGlobal > 0.004) {
          const repart = tousRegs.length ? poidsParTaux(f, affectationsDe(f.id, tousRegs)) : ttcParTaux(f);
          const totTtc = Object.values(repart).reduce((s2, v) => s2 + v, 0) || Number(f.total_ttc);
          for (const [taux, ttcTaux] of Object.entries(repart)) {
            const enc = resteGlobal * (ttcTaux / totTtc);
            if (enc <= 0) continue;
            aj(Number(taux), enc);
            dSplit[Number(taux)] = r2((dSplit[Number(taux)] || 0) + enc);
          }
        }
        pousser({ ...base, montant: part, nature: 'facture', facture: f.numero, ventilation: dSplit,
          ...(libLignes.length ? { libelle: libLignes.join(', ') } : {}) });
      }
      if (resteRegl > 0.004) {
        if (tauxNonReparti != null && Number.isFinite(tauxNonReparti)) {
          aj(tauxNonReparti, resteRegl);
          pousser({ ...base, montant: resteRegl, nature: 'non_reparti', libelle: `Non lettré, compté à ${tauxNonReparti} %`,
            ventilation: { [tauxNonReparti]: resteRegl } });
        } else {
          nonVentile = r2(nonVentile + sg * resteRegl);
          pousser({ ...base, montant: resteRegl, nature: 'non_reparti', libelle: 'Non lettré (TVA non calculée)', ventilation: {} });
        }
      }
    }
    for (const t in parTaux) { parTaux[t].base_ht = r2(parTaux[t].base_ht); parTaux[t].tva = r2(parTaux[t].tva); parTaux[t].ttc = r2(parTaux[t].ttc); }
    const totalTva = r2(Object.values(parTaux).reduce((s2, v) => s2 + v.tva, 0));
    const totalTtc = r2(Object.values(parTaux).reduce((s2, v) => s2 + v.ttc, 0));
    const totalHt = r2(Object.values(parTaux).reduce((s2, v) => s2 + v.base_ht, 0));
    const encaisse = r2((regs || []).reduce((s2, g) => s2 + Number(g.montant || 0), 0));
    res.json({ debut, fin, par_taux: parTaux, total_tva_exigible: totalTva, total_ttc: totalTtc, total_ht: totalHt,
      encaisse, non_ventile: nonVentile, reprises, taux_non_reparti: tauxNonReparti, detail,
      reglements: detail /* ancien nom */ });
  } catch (e) { console.error('[compta:tva-enc]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/compta/export-logiciel?debut=&fin=
// Fichier d'import du logiciel comptable : colonnes fixes 142 car., ISO-8859-1, CRLF.
router.get('/export-logiciel', requireRole('admin', 'comptabilite'), async (req, res) => {
  try {
    const p = periode(req);
    const { buffer, lignes, pieces } = await exportCompta(req.activeCampingId, p.debut, p.fin);
    await writeAudit(req, { action: 'export', entite: 'compta',
      apres: { debut: p.debut, fin: p.fin, lignes, pieces, format: 'colonnes_fixes' } });
    // Ciel Compta : Dossier > Importer > « Format Ciel (XIMPORT) ».
    const per = String(p.debut).slice(0, 7) === String(p.fin).slice(0, 7)
      ? String(p.debut).slice(0, 7) : `${p.debut}_${p.fin}`;
    res.setHeader('Content-Type', 'text/plain; charset=ISO-8859-1');
    res.setHeader('Content-Disposition', `attachment; filename="XIMPORT_${per}.TXT"`);
    res.send(buffer);
  } catch (e) { console.error('[compta:export-logiciel]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/compta/ventilation?debut&fin
// Ce que recoit chaque nature facturee sur la periode : le compte, la regle
// qui a repondu, et le montant. « a_ventiler » liste ce qui ne correspond a
// AUCUNE regle — c'est la seule chose a regler, et elle etait invisible.
router.get('/ventilation', requireRole('admin', 'comptabilite'), async (req, res) => {
  try {
    const { debut, fin } = periode(req);
    const plan = await chargerPlan(req.activeCampingId);
    const { data: factures, error } = await supabase.from('factures')
      .select('id,numero,date_emission,statut,lignes')
      .eq('camping_id', req.activeCampingId)
      .gte('date_emission', debut).lte('date_emission', fin);
    if (error) throw error;

    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
    // Regroupement par designation : le gestionnaire pense « le menage »,
    // pas « la ligne 3 de la facture 412 ».
    const parDesignation = new Map();
    for (const f of (factures || [])) {
      for (const l of (f.lignes || [])) {
        const nom = String(l.designation || '(sans désignation)').trim();
        const v = ventilerLigne(nom, plan);
        const cle = nom.toLowerCase();
        const e = parDesignation.get(cle) || {
          designation: nom, compte: v.compte, libelle: v.libelle,
          regle: v.mot, a_ventiler: v.attente, ht: 0, lignes: 0,
          taux: new Set(), exemples: [],
        };
        e.ht = r2(e.ht + ligneHt(l));
        e.lignes += 1;
        e.taux.add(Number(l.taux_tva || 0));
        if (e.exemples.length < 3 && f.numero) e.exemples.push(f.numero);
        parDesignation.set(cle, e);
      }
    }
    const lignes = [...parDesignation.values()]
      .map((e) => ({ ...e, taux: [...e.taux].sort((a, b) => a - b) }))
      .sort((a, b) => (b.a_ventiler - a.a_ventiler) || (Math.abs(b.ht) - Math.abs(a.ht)));

    const aVentiler = lignes.filter((l) => l.a_ventiler);
    res.json({
      debut, fin, plan, lignes,
      a_ventiler: { nombre: aVentiler.length, ht: r2(aVentiler.reduce((s, l) => s + l.ht, 0)) },
      defaut: VENT_DEFAUT,
    });
  } catch (e) {
    console.error('[compta:ventilation]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// PUT /api/compta/ventilation  { regles[], compte_defaut, libelle_defaut,
//                                compte_attente, attente_active, comptes_tva }
// Enregistre dans campings.parametres.ventilation. Les deux exports le
// relisent au prochain telechargement : rien n'est fige dans le code.
router.put('/ventilation', requireRole('admin', 'comptabilite'), async (req, res) => {
  try {
    const b = req.body || {};
    const { data: camp } = await supabase.from('campings').select('parametres')
      .eq('id', req.activeCampingId).maybeSingle();
    const parametres = (camp && camp.parametres) || {};

    // On n'accepte que des regles utilisables : un mot vide attraperait
    // TOUTES les lignes (indexOf('') === 0), un compte vide casserait le fichier.
    const regles = Array.isArray(b.regles) ? b.regles
      .map((r) => ({
        contient: String((r && r.contient) || '').trim(),
        compte: String((r && r.compte) || '').trim(),
        libelle: String((r && r.libelle) || '').trim(),
      }))
      .filter((r) => r.contient && r.compte) : [];
    if (Array.isArray(b.regles) && !regles.length && b.regles.length) {
      return res.status(400).json({ error: 'Chaque règle demande un mot-clé et un compte.' });
    }

    const comptes_tva = {};
    for (const [k, v] of Object.entries(b.comptes_tva || {})) {
      const t = Number(k);
      if (!Number.isFinite(t)) continue;
      const c = String(v || '').trim();
      if (c) comptes_tva[t] = c;
    }

    const ventilation = {
      regles,
      compte_defaut: String(b.compte_defaut || '').trim() || VENT_DEFAUT.compte_defaut,
      libelle_defaut: String(b.libelle_defaut || '').trim() || VENT_DEFAUT.libelle_defaut,
      compte_attente: String(b.compte_attente || '').trim() || VENT_DEFAUT.compte_attente,
      libelle_attente: String(b.libelle_attente || '').trim() || VENT_DEFAUT.libelle_attente,
      attente_active: !!b.attente_active,
      ...(Object.keys(comptes_tva).length ? { comptes_tva } : {}),
    };

    const { error } = await supabase.from('campings')
      .update({ parametres: { ...parametres, ventilation } })
      .eq('id', req.activeCampingId);
    if (error) throw error;

    await writeAudit(req, { action: 'update', entite: 'compta_ventilation',
      avant: parametres.ventilation || null, apres: ventilation });
    res.json({ ok: true, plan: fusionner({ ...parametres, ventilation }) });
  } catch (e) {
    console.error('[compta:ventilation-put]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;
