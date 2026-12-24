const express = require('express');
const { supabase } = require('../lib/supabase');
const { runFacturationMensuelle, currentPeriode } = require('../lib/facturation');
const { runRelances } = require('../lib/relances');

const router = express.Router();

// Protection par secret partagé (en-tête x-cron-secret). Aucune session utilisateur.
router.use((req, res, next) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers['x-cron-secret'] !== secret) return res.status(403).json({ error: 'Interdit' });
  next();
});

async function forEachCamping(fn) {
  const { data: campings, error } = await supabase.from('campings').select('id,nom').eq('actif', true);
  if (error) throw error;
  const resultats = [];
  for (const c of (campings || [])) {
    try { resultats.push({ camping_id: c.id, nom: c.nom, ...(await fn(c.id)) }); }
    catch (e) { resultats.push({ camping_id: c.id, nom: c.nom, erreur: e.message }); }
  }
  return resultats;
}

// POST /api/cron/notifs-differees — pushs retenus hors horaires, envoyés à
// l'ouverture du créneau de chacun. À appeler toutes les 15 minutes.
router.post('/notifs-differees', async (req, res) => {
  try { res.json(await require('../lib/horaires').envoyerDifferes()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/cron/emails — nouveaux e-mails des campings -> notifications.
router.post('/emails', async (req, res) => {
  try { res.json(await require('../lib/boite-mail').releverTout()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/cron/signatures — contrats non signés : rappel tous les 7 jours.
router.post('/signatures', async (req, res) => {
  try { res.json(await require('../lib/demande-signature').envoyerRappels()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/cron/registres — laverie le vendredi, vérifications à échéance, DUER.
router.post('/registres', async (req, res) => {
  try { res.json(await require('../lib/registres').envoyerRappels()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/cron/facturation-mensuelle  { periode? }
router.post('/facturation-mensuelle', async (req, res) => {
  try {
    const periode = (req.body && req.body.periode) || currentPeriode();
    const resultats = await forEachCamping((id) => runFacturationMensuelle(id, periode).then((r) => ({ ...r, factures: undefined })));
    res.json({ periode, campings: resultats.length, resultats });
  } catch (e) { console.error('[cron:facturation]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/cron/echeances  -> rappels assurances + fins de contrat (tous campings)
router.post('/echeances', async (req, res) => {
  try {
    const { runRappels } = require('../lib/echeances');
    const resultats = await forEachCamping((id) => runRappels(id));
    res.json({ campings: resultats.length, resultats });
  } catch (e) { console.error('[cron:echeances]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* POST /api/cron/relances
   Reprend EXACTEMENT le comportement de la boucle qu'elle remplace :
     · uniquement les campings ayant activé parametres.relances.auto ;
     · cooldown de 7 jours (une facture n'est pas relancée deux fois
       dans la semaine).
   Sans ces deux règles, la route relançait tous les campings actifs
   tous les jours — ce n'est pas ce que la boucle faisait.

   ?force=1 ignore le réglage du camping et passe le cooldown à 1 jour :
   pour un déclenchement manuel depuis l'interface, jamais pour le cron. */
router.post('/relances', async (req, res) => {
  try {
    const force = req.query.force === '1' || req.body?.force === true;
    const cooldownJours = force ? 1 : 7;

    const { data: campings, error } = await supabase
      .from('campings').select('id,nom,parametres').eq('actif', true);
    if (error) throw error;

    const resultats = [];
    for (const c of (campings || [])) {
      if (!force && c.parametres?.relances?.auto !== true) {
        resultats.push({ camping_id: c.id, nom: c.nom, ignore: 'relances automatiques désactivées' });
        continue;
      }
      try {
        resultats.push({ camping_id: c.id, nom: c.nom, ...(await runRelances(c.id, { cooldownJours })) });
      } catch (e) {
        resultats.push({ camping_id: c.id, nom: c.nom, erreur: e.message });
      }
    }
    const envoyees = resultats.reduce((n, r) => n + (r.envoyees || 0), 0);
    console.log('[cron:relances] ' + resultats.length + ' camping(s), ' + envoyees + ' relance(s) envoyée(s)');
    res.json({ campings: resultats.length, envoyees, resultats });
  } catch (e) { console.error('[cron:relances]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* POST /api/cron/cloture-fiscale
   Clôture la journée de la veille pour tous les campings — archivage
   exigé par l'article 286-I-3° bis du CGI.

   cloturerVeille() est idempotent : une période déjà clôturée n'est
   jamais re-clôturée. Un double appel est donc sans effet, et une
   journée manquée peut être rattrapée en relançant. */
router.post('/cloture-fiscale', async (req, res) => {
  try {
    const out = await require('../lib/fiscal').cloturerVeille();
    console.log('[cron:cloture-fiscale] terminé');
    res.json({ ok: true, resultat: out || null });
  } catch (e) {
    console.error('[cron:cloture-fiscale]', e.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

/* POST /api/cron/tout
   Un seul Cron Job Render, toutes les 15 minutes, au lieu de cinq : la route
   regarde l'heure de Paris et lance ce qui est dû dans ce quart d'heure.
     toutes les 15 min      notifications retenues, nouveaux e-mails des campings
     05:00                  clôture fiscale de la veille
     06:00 le 1er du mois   facturation mensuelle
     07:00                  relances (si activées dans le camping)
     08:00                  échéances (assurances, fins de contrat)
     09:00                  contrats à signer : rappel tous les 7 jours ; registres
   Chaque tâche ne tourne qu'au premier quart d'heure de son heure ; une
   erreur dans l'une n'empêche pas les autres. ?heure=HH:MM pour essayer. */
function heureParis(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour12: false,
    day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { jour: Number(p.day), h: Number(p.hour) % 24, m: Number(p.minute) };
}
function tachesDues({ jour, h, m }) {
  const debut = m < 15;
  const dues = ['notifs-differees'];
  if (debut && h === 5) dues.push('cloture-fiscale');
  if (debut && h === 6 && jour === 1) dues.push('facturation-mensuelle');
  if (debut && h === 7) dues.push('relances');
  if (debut && h === 8) dues.push('echeances');
  if (debut && h === 9) dues.push('signatures', 'registres');
  dues.push('emails');   // en dernier : une boîte lente ne retarde pas le reste
  return dues;
}
router.post('/tout', async (req, res) => {
  const t = heureParis();
  const essai = String(req.query.heure || '').match(/^(\d{1,2}):(\d{2})$/);
  if (essai) { t.h = Number(essai[1]); t.m = Number(essai[2]); }
  if (req.query.jour) t.jour = Number(req.query.jour);
  const dues = tachesDues(t);
  const resultats = {};
  for (const nom of dues) {
    const layer = router.stack.find((l) => l.route && l.route.path === '/' + nom && l.route.methods.post);
    resultats[nom] = await new Promise((ok) => {
      const fauxRes = {
        statusCode: 200,
        status(c) { this.statusCode = c; return this; },
        json(b) { ok(this.statusCode >= 400 ? { erreur: (b && b.error) || 'Erreur' } : b); return this; },
      };
      Promise.resolve(layer.route.stack[0].handle({ ...req, query: {}, body: {} }, fauxRes, () => ok({ erreur: 'non traité' })))
        .catch((e) => ok({ erreur: e.message }));
    });
  }
  console.log(`[cron:tout] ${String(t.h).padStart(2, '0')}:${String(t.m).padStart(2, '0')} → ${dues.join(', ')}`);
  res.json({ heure_paris: `${String(t.h).padStart(2, '0')}:${String(t.m).padStart(2, '0')}`, taches: dues, resultats });
});

router.tachesDues = tachesDues;
module.exports = router;
