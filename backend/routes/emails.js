// ============================================================
//  E-mails du camping (db/30_emails_campings.sql, lib/boite-mail.js)
//  Lecture et envoi : droit « messagerie ». Connexion de la boîte : admin.
// ============================================================
const express = require('express');
const multer = require('multer');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { chiffrer } = require('../lib/coffre');
const boite = require('../lib/boite-mail');
const { auth, campingScope, requirePerm } = require('../middleware/auth');

const router = express.Router();
router.use(auth, campingScope, requirePerm('messagerie'));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 8 } });
const TOTAL_MAX = 18 * 1024 * 1024;
const FORMAT = /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]{2,}$/;

function erreur(res, e, contexte) {
  if (e.boite) return res.status(e.code).json({ error: e.message });
  console.error(`[emails:${contexte}]`, e.message);
  return res.status(500).json({ error: 'Erreur serveur' });
}
const absente = (e) => /email_comptes/.test(e?.message || '');
const traiter = (contexte, fn) => async (req, res) => { try { await fn(req, res); } catch (e) { erreur(res, e, contexte); } };

async function compteDe(req) {
  const c = await boite.lireCompte(req.activeCampingId);
  if (!c) throw new boite.ErreurBoite('Aucune boîte e-mail n’est connectée pour ce camping.', 409);
  if (c.statut === 'erreur') throw new boite.ErreurBoite('OVH refuse le mot de passe enregistré : reconnectez la boîte.', 422);
  return c;
}
// Mot de passe refusé pendant l'usage : on le note, pour ne pas insister.
async function utiliser(req, fn) {
  const c = await compteDe(req);
  try { return await fn(c); }
  catch (e) {
    if (e.motif === 'identifiants') await supabase.from('email_comptes').update({ statut: 'erreur' }).eq('camping_id', c.camping_id);
    throw e;
  }
}
function uidDe(req) {
  const n = Number(req.params.uid);
  if (!Number.isInteger(n) || n < 1 || n > 4294967295) throw new boite.ErreurBoite('E-mail introuvable.', 404);
  return n;
}
// Jamais le mot de passe, même chiffré.
const vuePublique = (c) => (c ? { adresse: c.adresse, nom: c.nom, serveur: c.serveur, statut: c.statut, envoi_ok: c.envoi_ok } : null);

/* ---------- Compte ---------- */
router.get('/compte', traiter('compte', async (req, res) => {
  try { res.json({ compte: vuePublique(await boite.lireCompte(req.activeCampingId)) }); }
  catch (e) { if (!absente(e)) throw e; res.json({ compte: null, migration: true }); }
}));

// PUT /api/emails/compte { adresse, mot_de_passe, nom, serveur }
router.put('/compte', requirePerm('admin'), traiter('connecter', async (req, res) => {
  const b = req.body || {};
  const adresse = String(b.adresse || '').trim().toLowerCase();
  const mdp = String(b.mot_de_passe || '');
  if (!FORMAT.test(adresse)) return res.status(400).json({ error: 'Adresse e-mail invalide.' });
  if (!mdp) return res.status(400).json({ error: 'Mot de passe requis.' });
  const serveur = String(b.serveur || '').trim().toLowerCase() || boite.SERVEUR_DEFAUT;
  const essai = await boite.verifier({ adresse, mdp, serveur });
  const ligne = { camping_id: req.activeCampingId, adresse, nom: String(b.nom || '').trim().slice(0, 120) || null, serveur,
    secret_chiffre: chiffrer(mdp, req.activeCampingId), statut: 'ok', ...essai, updated_at: new Date().toISOString() };
  const { data, error } = await supabase.from('email_comptes').upsert(ligne, { onConflict: 'camping_id' }).select().single();
  if (error) {
    if (absente(error)) return res.status(409).json({ error: 'La base n’est pas prête : exécutez db/30_emails_campings.sql.' });
    throw error;
  }
  boite.fermer(req.activeCampingId);
  await writeAudit(req, { action: 'update', entite: 'email_comptes', entite_id: req.activeCampingId, apres: vuePublique(data) });
  res.json({ compte: vuePublique(data) });
}));

// Réessaie l'envoi (offre d'hébergement changée, panne passagère).
router.post('/compte/essai-envoi', requirePerm('admin'), traiter('essai-envoi', async (req, res) => {
  const c = await compteDe(req);
  const envoi_ok = await boite.verifierEnvoi({ adresse: c.adresse, mdp: boite.motDePasse(c), serveur: c.serveur });
  await supabase.from('email_comptes').update({ envoi_ok }).eq('camping_id', c.camping_id);
  res.json({ envoi_ok });
}));

router.delete('/compte', requirePerm('admin'), traiter('deconnecter', async (req, res) => {
  const { error } = await supabase.from('email_comptes').delete().eq('camping_id', req.activeCampingId);
  if (error) throw error;
  boite.fermer(req.activeCampingId);
  await writeAudit(req, { action: 'delete', entite: 'email_comptes', entite_id: req.activeCampingId });
  res.json({ ok: true });
}));

/* ---------- E-mails ---------- */
router.get('/non-lus', traiter('non-lus', async (req, res) => {
  let c = null;
  try { c = await boite.lireCompte(req.activeCampingId); } catch (e) { if (!absente(e)) throw e; }
  if (!c || c.statut !== 'ok') return res.json({ total: 0 });
  res.json({ total: await boite.nonLus(c) });
}));

// Résidents reconnus à leur adresse : { adresse: { id, nom, emplacement } }
async function residentsParAdresse(campingId, liste) {
  const cherches = new Set(liste.filter(Boolean));
  const out = {};
  if (!cherches.size) return out;
  // Les fiches gardent l'adresse telle que saisie : comparaison sans la casse.
  const { data: tous } = await supabase.from('residents').select('id,nom,prenom,email,emplacement_id').eq('camping_id', campingId).eq('actif', true).not('email', 'is', null);
  const cle = (r) => String(r.email || '').trim().toLowerCase();
  const data = (tous || []).filter((r) => cherches.has(cle(r)));
  const eids = [...new Set(data.map((r) => r.emplacement_id).filter(Boolean))];
  const nums = {};
  if (eids.length) {
    const { data: es } = await supabase.from('emplacements').select('id,numero').eq('camping_id', campingId).in('id', eids);
    (es || []).forEach((e) => { nums[e.id] = e.numero; });
  }
  data.forEach((r) => { out[cle(r)] ||= { id: r.id, nom: `${r.prenom || ''} ${r.nom || ''}`.trim(), emplacement: nums[r.emplacement_id] || null }; });
  return out;
}

// GET /api/emails?dossier=reception&q=&avant=<uid>
router.get('/', traiter('liste', async (req, res) => {
  const r = await utiliser(req, (c) => boite.lister(c, { dossier: String(req.query.dossier || 'reception'),
    q: String(req.query.q || '').trim().slice(0, 100), avant: parseInt(req.query.avant, 10) || null }));
  const residents = await residentsParAdresse(req.activeCampingId, r.emails.flatMap((m) => [m.de?.adresse, m.a[0]?.adresse]));
  res.json({ ...r, residents });
}));

// GET /api/emails/destinataires -> résidents ayant une adresse (aide à la saisie)
router.get('/destinataires', traiter('destinataires', async (req, res) => {
  const { data, error } = await supabase.from('residents').select('nom,prenom,email')
    .eq('camping_id', req.activeCampingId).eq('actif', true).not('email', 'is', null).order('nom');
  if (error) throw error;
  res.json({ destinataires: (data || []).filter((r) => r.email).map((r) => ({ nom: `${r.prenom || ''} ${r.nom || ''}`.trim(), adresse: r.email })) });
}));

// POST /api/emails/envoyer (multipart) a, cc, objet, corps, dossier, uid, fichiers[]
function fichiers(req, res, next) {
  upload.array('fichiers', 8)(req, res, (e) => (e
    ? res.status(400).json({ error: e.code === 'LIMIT_FILE_SIZE' ? 'Pièce jointe trop lourde (10 Mo au plus).' : 'Pièces jointes refusées (8 au plus).' }) : next()));
}
const decouper = (s) => [...new Set(String(s || '').split(/[,;\n]+/).map((x) => (x.match(/<([^<>]+)>/) || [null, x])[1].trim()).filter(Boolean))];
router.post('/envoyer', fichiers, traiter('envoyer', async (req, res) => {
  const b = req.body || {};
  const a = decouper(b.a); const cc = decouper(b.cc).filter((x) => !a.includes(x));
  const refus = (m) => res.status(400).json({ error: m });
  if (!a.length) return refus('Indiquez un destinataire.');
  const faux = [...a, ...cc].find((x) => !FORMAT.test(x));
  if (faux) return refus(`Adresse invalide : ${faux}`);
  if (a.length + cc.length > 20) return refus('20 destinataires au plus. Pour écrire à tous les résidents, utilisez « Faire une annonce ».');
  const objet = String(b.objet || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 250);
  const corps = String(b.corps || '').slice(0, 100000);
  const pieces = (req.files || []).map((f) => ({ nom: Buffer.from(f.originalname, 'latin1').toString('utf8'), type: f.mimetype, contenu: f.buffer }));
  if (!corps.trim() && !pieces.length) return refus('Le message est vide.');
  if (pieces.reduce((s, f) => s + f.contenu.length, 0) > TOTAL_MAX) return refus('Pièces jointes trop lourdes (18 Mo au total).');
  const uid = parseInt(b.uid, 10);
  const origine = b.dossier && uid > 0 ? { dossier: String(b.dossier), uid } : null;
  const r = await utiliser(req, (c) => boite.envoyer(c, { a, cc, objet, corps, fichiers: pieces, origine }));
  // Trace de l'envoi, sans le contenu.
  await writeAudit(req, { action: 'create', entite: 'emails', apres: { a, cc, objet, pieces: pieces.length } });
  res.status(201).json(r);
}));

router.get('/:dossier/:uid', traiter('lire', async (req, res) => {
  const uid = uidDe(req);
  const m = await utiliser(req, (c) => boite.lire(c, req.params.dossier, uid));
  const residents = await residentsParAdresse(req.activeCampingId, [m.de?.adresse, m.a[0]?.adresse]);
  res.json({ email: m, residents });
}));

router.get('/:dossier/:uid/pieces/:n', traiter('piece', async (req, res) => {
  const uid = uidDe(req);
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n < 0) return res.status(404).json({ error: 'Pièce jointe introuvable.' });
  const p = await utiliser(req, (c) => boite.piece(c, req.params.dossier, uid, n));
  // Toujours téléchargée, jamais affichée comme une page de Locamp.
  res.set({ 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(p.nom).replace(/['()*]/g, (x) => '%' + x.charCodeAt(0).toString(16))}` });
  res.send(p.contenu);
}));

router.post('/:dossier/:uid/lu', traiter('lu', async (req, res) => {
  const uid = uidDe(req);
  await utiliser(req, (c) => boite.marquer(c, req.params.dossier, uid, req.body?.lu !== false));
  res.json({ ok: true });
}));

// POST /api/emails/:dossier/:uid/deplacer { vers: 'corbeille' | 'reception' | 'indesirables' }
router.post('/:dossier/:uid/deplacer', traiter('deplacer', async (req, res) => {
  const uid = uidDe(req);
  const vers = String(req.body?.vers || '');
  if (!['corbeille', 'reception', 'indesirables'].includes(vers)) return res.status(400).json({ error: 'Dossier inconnu.' });
  await utiliser(req, (c) => boite.deplacer(c, req.params.dossier, uid, vers));
  res.json({ ok: true });
}));

module.exports = router;
