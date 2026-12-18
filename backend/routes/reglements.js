const express = require('express');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { inscrireReglement, chainageEnBase, jourParis } = require('../lib/fiscal');
const { recomputeFacture, autoAffectations } = require('../lib/paiement');
const { resteReprise } = require('../lib/reprise');
const { etatLignes, verifierLignes, affectationsDe } = require('../lib/lignes-paiement');
const { getStripe } = require('../lib/stripe');
const { auth, campingScope, requireRole, requirePerm } = require('../middleware/auth');

const router = express.Router();
router.use(auth, campingScope);

/* Types de moyens de paiement pour lesquels la référence est obligatoire :
   sans elle, la ligne du relevé bancaire ne peut plus être reliée à
   l'encaissement au moment du rapprochement.

   Indexé par TYPE et non par code, comme la règle de remise en banque juste
   en dessous : un moyen ajouté par le camping (« Chèque BNP », code maison)
   hérite de la règle du moment qu'il est typé « cheque ». Une liste de codes
   l'aurait oublié en silence.

   Absents volontairement : espece (rien à référencer), carte (le TPE porte
   sa trace), stripe (aucune saisie humaine), autre (on ne sait pas ce que
   c'est — exiger un champ sans savoir ce qu'il doit contenir bloquerait la
   saisie sans rien garantir). */
const REF_REQUISE = {
  cheque: 'le numéro du chèque',
  virement: 'le libellé du virement',
  ancv: 'le numéro du titre ANCV',
};

// GET /api/reglements/a-payer?resident_id=
// Ce que le résident doit, facture par facture et ligne par ligne, pour
// choisir au comptoir ce qu'il paie (« juste la bouteille de gaz »).
router.get('/a-payer', requirePerm('encaisser'), async (req, res) => {
  try {
    const rid = req.query.resident_id;
    if (!rid) return res.status(400).json({ error: 'resident_id requis' });
    const [{ data: factures, error: e1 }, { data: regs, error: e2 }, rep] = await Promise.all([
      supabase.from('factures').select('id,numero,date_emission,periode,total_ttc,montant_regle,statut,lignes')
        .eq('camping_id', req.activeCampingId).eq('resident_id', rid)
        .in('statut', ['emise', 'partielle', 'en_retard']).order('date_emission', { ascending: true }),
      supabase.from('reglements').select('affectations').eq('camping_id', req.activeCampingId).eq('resident_id', rid),
      resteReprise(req.activeCampingId, rid).catch(() => ({})),
    ]);
    if (e1) throw e1; if (e2) throw e2;
    const out = [];
    for (const f of (factures || [])) {
      const reste = Math.round((Number(f.total_ttc) - Number(f.montant_regle || 0)) * 100) / 100;
      if (reste <= 0.004) continue;
      const lignes = etatLignes(f, affectationsDe(f.id, regs))
        .filter((l) => l.reste > 0.004)
        .map(({ index, designation, taux, ttc, reste: r }) => ({ index, designation, taux, ttc, reste: r }));
      out.push({ id: f.id, numero: f.numero, date_emission: f.date_emission, periode: f.periode, total_ttc: f.total_ttc, reste, lignes });
    }
    const reprise = rep && rep.reprise && rep.reste > 0.004
      ? { id: rep.reprise.id, reste: rep.reste, date_reprise: rep.reprise.date_reprise } : null;
    res.json({ factures: out, reprise });
  } catch (e) { console.error('[reglements:a-payer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/reglements  (filtre: resident_id)
// GET /api/reglements/journal?du=&au=  -> encaissements agrégés par mode de paiement.
router.get('/journal', async (req, res) => {
  try {
    const { du, au } = req.query;
    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
    let q = supabase.from('reglements').select('mode,montant,date_reglement').eq('camping_id', req.activeCampingId);
    if (du) q = q.gte('date_reglement', du);
    if (au) q = q.lte('date_reglement', au);
    const { data, error } = await q;
    if (error) throw error;
    const { data: moyens } = await supabase.from('moyens_paiement').select('code,libelle').eq('camping_id', req.activeCampingId);
    const lib = {}; (moyens || []).forEach((m) => { lib[m.code] = m.libelle; });

    const parMode = {};
    let tMontant = 0, tNb = 0;
    for (const g of (data || [])) {
      const k = g.mode || '—';
      if (!parMode[k]) parMode[k] = { mode: k, libelle: lib[k] || k, nb: 0, montant: 0 };
      parMode[k].nb += 1; parMode[k].montant += Number(g.montant || 0);
      tNb += 1; tMontant += Number(g.montant || 0);
    }
    const lignes = Object.values(parMode)
      .map((m) => ({ ...m, montant: r2(m.montant) }))
      .sort((a, b) => b.montant - a.montant);
    res.json({ du: du || null, au: au || null, lignes, total: { nb: tNb, montant: r2(tMontant) } });
  } catch (e) { console.error('[reglements:journal]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

router.get('/', async (req, res) => {
  try {
    let q = supabase.from('reglements').select('*').eq('camping_id', req.activeCampingId);
    if (req.query.resident_id) q = q.eq('resident_id', req.query.resident_id);
    if (req.query.debut) q = q.gte('date_reglement', req.query.debut);   // plage exercice (facultatif)
    if (req.query.fin) q = q.lte('date_reglement', req.query.fin);
    const { data, error } = await q.order('date_reglement', { ascending: false });
    if (error) throw error;
    res.json({ reglements: data });
  } catch (e) { console.error('[reglements:list]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/reglements  { resident_id?, mode, montant, date_reglement?, reference?, statut_cheque?, affectations?[] }
// Si affectations absentes et resident_id fourni -> lettrage auto (plus anciennes factures d'abord).
// POST /api/reglements/lettrer  { resident_id } — applique le crédit d'avance aux factures impayées
router.post('/lettrer', requirePerm('encaisser'), async (req, res) => {
  try {
    const residentId = req.body && req.body.resident_id;
    if (!residentId) return res.status(400).json({ error: 'resident_id requis' });
    const { appliquerCredit } = require('../lib/lettrage');
    const r = await appliquerCredit(req.activeCampingId, residentId);
    await writeAudit(req, { action: 'update', entite: 'residents', entite_id: residentId,
      apres: { lettrage: 'credit', factures: r.factures, montant: r.affecte } });
    res.json(r);
  } catch (e) { console.error('[reglements:lettrer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/reglements/relettrer  { resident_id }
// Remet a plat l'imputation des paiements d'un resident. Reserve a l'admin :
// l'operation reecrit toutes ses affectations.
router.post('/relettrer', requireRole('admin'), async (req, res) => {
  try {
    const residentId = req.body && req.body.resident_id;
    if (!residentId) return res.status(400).json({ error: 'resident_id requis' });

    const { relettrerResident } = require('../lib/lettrage');
    const r = await relettrerResident(req.activeCampingId, residentId);

    await writeAudit(req, { action: 'update', entite: 'residents', entite_id: residentId,
      apres: { relettrage: true, reglements: r.remis, affecte: r.affecte, factures: r.factures } });
    res.json(r);
  } catch (e) {
    console.error('[reglements:relettrer]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/', requirePerm('encaisser'), async (req, res) => {
  try {
    const { resident_id, mode, montant, date_reglement, reference, statut_cheque } = req.body || {};
    if (!mode) return res.status(400).json({ error: 'mode requis' });
    /* montant == null laissait passer 0 et les négatifs : un règlement à 0 €
       entre dans la chaîne fiscale et lettre sur rien ; un négatif retire de
       l'argent d'une facture sans avoir pour le justifier. */
    const m = Number(montant);
    if (!Number.isFinite(m) || m <= 0) {
      return res.status(400).json({ error: 'Le montant doit être un nombre supérieur à zéro.' });
    }

    // Le mode doit correspondre à un moyen de paiement actif du camping.
    let moyen = null;
    const { data: moyens } = await supabase.from('moyens_paiement')
      .select('code,libelle,type,remisable,actif').eq('camping_id', req.activeCampingId).eq('code', mode).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    moyen = moyens || null;
    if (moyen && moyen.actif === false) return res.status(400).json({ error: `Moyen de paiement « ${moyen.libelle} » désactivé` });

    /* Référence obligatoire selon le type du moyen. Même forme que la règle de
       remise ci-dessous : la configuration du camping d'abord, un repli sur le
       code ensuite (un camping sans moyens configurés utilise 'cheque' tel quel).

       Ce contrôle vivait uniquement dans le formulaire. Tout autre chemin
       d'écriture — import de relevé, application mobile — le contournait sans
       que rien ne le signale. */
    const typeMoyen = moyen ? moyen.type : mode;
    const refAttendue = REF_REQUISE[String(typeMoyen || '')];
    if (refAttendue && !String(reference || '').trim()) {
      return res.status(400).json({
        error: `Référence obligatoire pour ce moyen de paiement : indiquez ${refAttendue}. `
          + 'Sans elle, l\'encaissement ne pourra pas être retrouvé au rapprochement bancaire.',
      });
    }

    const autoMode = !Array.isArray(req.body.affectations);
    let affectations = autoMode ? null : req.body.affectations;
    if (!affectations && resident_id) affectations = await autoAffectations(req.activeCampingId, resident_id, m, date_reglement || jourParis());
    affectations = affectations || [];
    // Imputation explicite sur un solde de reprise : il doit être celui de ce
    // résident, et l'on n'impute jamais plus que ce qu'il en reste.
    if (!autoMode && affectations.some((a) => a && a.reprise_id)) {
      const { reprise, reste } = resident_id ? await resteReprise(req.activeCampingId, resident_id) : {};
      for (const a of affectations) {
        if (!a || !a.reprise_id) continue;
        if (!reprise || a.reprise_id !== reprise.id) return res.status(400).json({ error: 'Solde repris introuvable pour ce résident.' });
        if (String(date_reglement || jourParis()).slice(0, 10) <= String(reprise.date_reprise)) {
          return res.status(400).json({ error: 'Ce paiement est daté d\u2019avant l\u2019arrêté du solde repris : il y est déjà compté.' });
        }
        if (Number(a.montant) > reste + 0.004) {
          return res.status(400).json({ error: `Il reste ${reste.toFixed(2).replace('.', ',')} € à régler sur le solde repris.` });
        }
      }
    }

    /* Imputation choisie au comptoir (« juste la bouteille de gaz ») : chaque
       facture doit être celle de ce résident, encore due, et chaque ligne
       ne reçoit pas plus que ce qu'il en reste. On n'impute jamais plus que
       le montant encaissé ; un surplus reste en avance sur le compte. */
    if (!autoMode && affectations.some((a) => a && a.facture_id)) {
      if (!resident_id) return res.status(400).json({ error: 'Résident requis pour imputer sur une facture.' });
      const total = affectations.reduce((s, a) => s + Number((a && a.montant) || 0), 0);
      if (total > m + 0.004) return res.status(400).json({ error: 'Le détail dépasse le montant encaissé.' });
      const ids = [...new Set(affectations.filter((a) => a && a.facture_id).map((a) => a.facture_id))];
      if (ids.length !== affectations.filter((a) => a && a.facture_id).length) {
        return res.status(400).json({ error: 'Une même facture est indiquée deux fois.' });
      }
      const [{ data: facs }, { data: regsRes }] = await Promise.all([
        supabase.from('factures').select('id,numero,resident_id,total_ttc,montant_regle,statut,lignes')
          .eq('camping_id', req.activeCampingId).in('id', ids),
        supabase.from('reglements').select('affectations').eq('camping_id', req.activeCampingId).eq('resident_id', resident_id),
      ]);
      for (const a of affectations) {
        if (!a || !a.facture_id) continue;
        const f = (facs || []).find((x) => x.id === a.facture_id);
        if (!f || f.resident_id !== resident_id) return res.status(400).json({ error: 'Facture introuvable pour ce résident.' });
        if (!['emise', 'partielle', 'en_retard'].includes(f.statut)) return res.status(400).json({ error: `La facture ${f.numero} n\u2019est plus à payer.` });
        const am = Number(a.montant);
        if (!Number.isFinite(am) || am <= 0) return res.status(400).json({ error: 'Montant imputé invalide.' });
        const reste = Number(f.total_ttc) - Number(f.montant_regle || 0);
        if (am > reste + 0.004) return res.status(400).json({ error: `Il reste ${reste.toFixed(2).replace('.', ',')} € à payer sur la facture ${f.numero}.` });
        const err = verifierLignes(f, a, affectationsDe(f.id, regsRes));
        if (err) return res.status(400).json({ error: err });
        // On ne garde que ce qui sert : index et montant, arrondis.
        a.montant = Math.round(am * 100) / 100;
        if (Array.isArray(a.lignes) && a.lignes.length) {
          a.lignes = a.lignes.map((x) => ({ index: Number(x.index), montant: Math.round(Number(x.montant) * 100) / 100 }));
        } else delete a.lignes;
      }
    }

    // Un moyen remisable (chèque, ANCV…) entre dans le circuit des remises : statut « reçu ».
    const remisable = moyen ? !!moyen.remisable : mode === 'cheque';
    const statut = statut_cheque || (remisable ? 'recu' : null);

    const { data: reglement, error } = await supabase.from('reglements').insert({
      camping_id: req.activeCampingId, resident_id: resident_id || null, mode, montant: m,
      date_reglement: date_reglement || jourParis(),
      reference: reference || null, statut_cheque: statut, affectations,
      auteur_id: req.user.uid,
    }).select().single();
    if (error) throw error;

    // Inaltérabilité (art. 286-I-3° bis du CGI) : l'encaissement entre dans la chaîne fiscale.
    await inscrireReglement(req.activeCampingId, reglement, req);

    for (const a of affectations) await recomputeFacture(req.activeCampingId, a.facture_id);

    // Balayage auto-réparateur : en encaissement automatique, on lettre tout crédit non
    // affecté restant (ce paiement + avances antérieures bloquées) sur les factures ouvertes,
    // des plus anciennes aux plus récentes. Rend inutile toute affectation manuelle ultérieure.
    // (Ignoré si l'appelant a fourni des affectations explicites : on respecte son intention.)
    if (autoMode && resident_id) {
      try { await require('../lib/lettrage').appliquerCredit(req.activeCampingId, resident_id); }
      catch (e) { console.error('[reglement:auto-lettrage]', e.message); }
    }

    await writeAudit(req, { action: 'create', entite: 'reglements', entite_id: reglement.id,
      apres: { mode, montant: m, affectations: affectations.length } });
    res.status(201).json({ reglement });
  } catch (e) { console.error('[reglements:create]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// PUT /api/reglements/:id/statut-cheque  { statut_cheque }
router.put('/:id/statut-cheque', requirePerm('encaisser'), async (req, res) => {
  try {
    const { statut_cheque } = req.body || {};
    if (!['recu', 'remis', 'encaisse'].includes(statut_cheque)) return res.status(400).json({ error: 'statut_cheque invalide' });
    const { data, error } = await supabase.from('reglements').update({ statut_cheque })
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).select().single();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Règlement introuvable' });
    res.json({ reglement: data });
  } catch (e) { console.error('[reglements:cheque]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* Annuler un encaissement (admin).
   Un encaissement ne se SUPPRIME pas (art. 286-I-3° bis du CGI) : il s'annule.
   La ligne d'origine reste en base (reglements_registre), marquée annulée ;
   l'annulation entre dans la chaîne fiscale comme une écriture inverse, avec
   son auteur, sa date et son motif. Pour l'utilisateur, le résultat est le
   même qu'une suppression : l'encaissement disparaît des listes et les
   factures qu'il payait redeviennent dues.

   POST /api/reglements/:id/annuler  { motif }
   DELETE /api/reglements/:id        { motif }   (même effet, ancienne route) */
async function annulerReglement(req, res) {
  try {
    const motif = String(req.body?.motif || req.query.motif || '').trim();
    if (!motif) return res.status(400).json({ error: 'Motif d\'annulation obligatoire (il figure au journal fiscal)' });
    if (!await chainageEnBase()) {
      return res.status(503).json({ error: 'Annulation indisponible : exécuter db/16_inalterabilite.sql dans Supabase.' });
    }
    const { data: reg } = await supabase.from('reglements').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!reg) return res.status(404).json({ error: 'Règlement introuvable (ou déjà annulé)' });

    const { data, error } = await supabase.rpc('reglement_annuler', {
      p_camping: req.activeCampingId, p_id: reg.id, p_auteur: req.user.uid, p_motif: motif,
    });
    if (error) throw error;
    const annule = Array.isArray(data) ? data[0] : data;
    if (!annule) return res.status(409).json({ error: 'Règlement déjà annulé' });

    for (const a of (reg.affectations || [])) await recomputeFacture(req.activeCampingId, a.facture_id);
    await writeAudit(req, { action: 'annulation', entite: 'reglements', entite_id: reg.id,
      avant: { mode: reg.mode, montant: reg.montant, date_reglement: reg.date_reglement, affectations: reg.affectations },
      apres: { annule_le: annule.annule_le, motif } });
    res.json({ ok: true, reglement: annule });
  } catch (e) { console.error('[reglements:annuler]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
}
router.post('/:id/annuler', requireRole('admin'), annulerReglement);
router.delete('/:id', requireRole('admin'), annulerReglement);

// GET /api/reglements/annules  -> encaissements annulés (consultation, contrôle fiscal)
router.get('/annules', requirePerm('compta'), async (req, res) => {
  try {
    if (!await chainageEnBase()) return res.json({ reglements: [] });
    const { data, error } = await supabase.from('reglements_registre').select('*')
      .eq('camping_id', req.activeCampingId).not('annule_at', 'is', null)
      .order('annule_at', { ascending: false }).limit(200);
    if (error) throw error;
    res.json({ reglements: data || [] });
  } catch (e) { console.error('[reglements:annules]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/reglements/facture/:id/lien-paiement  -> crée une session Stripe Checkout
router.post('/facture/:id/lien-paiement', requirePerm('encaisser'), async (req, res) => {
  try {
    const stripe = getStripe();
    if (!stripe) return res.status(400).json({ error: 'Stripe non configuré (STRIPE_SECRET_KEY manquant)' });
    const { data: f } = await supabase.from('factures').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!f) return res.status(404).json({ error: 'Facture introuvable' });
    const reste = Math.round((Number(f.total_ttc) - Number(f.montant_regle)) * 100) / 100;
    if (reste <= 0) return res.status(400).json({ error: 'Facture déjà réglée' });

    const base = (process.env.PUBLIC_APP_URL || `https://${req.headers.host}`).replace(/\/$/, '');
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ price_data: { currency: 'eur', product_data: { name: `Facture ${f.numero}` }, unit_amount: Math.round(reste * 100) }, quantity: 1 }],
      metadata: { camping_id: req.activeCampingId, facture_id: f.id, resident_id: f.resident_id || '' },
      // Le lien est payé par le locataire : retour sur son espace.
      success_url: `${base}/portail/?paiement=ok`,
      cancel_url: `${base}/portail/?paiement=annule`,
    });
    await writeAudit(req, { action: 'create', entite: 'stripe_session', entite_id: session.id, apres: { facture: f.numero, montant: reste } });
    res.json({ url: session.url });
  } catch (e) { console.error('[reglements:lien]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

module.exports = router;
