// ============================================================
//  Registres obligatoires : laverie, sécurité, DUER
//  Une ligne signée ne se modifie pas ; une version signée du DUER ne se
//  modifie ni ne se supprime. Tout s'imprime en PDF.
// ============================================================
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { jourParis } = require('../lib/fiscal');
const { canEmbedImage } = require('../lib/pdf');
const { uploadDocument, downloadDocument, removeDocument } = require('../lib/storage');
const { auth, campingScope, requirePerm } = require('../middleware/auth');
const R = require('../lib/registres');
const D = require('../lib/duer-modeles');
const P = require('../lib/pdf-registres');

const router = express.Router();
router.use(auth, campingScope);
const ecrire = requirePerm('gerer_residents');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

class Refus extends Error { constructor(message, code = 400) { super(message); this.code = code; this.refus = true; } }
const MIGRATION = /42P01|PGRST205/;
// Enveloppe commune : refus lisibles, table absente, erreur serveur.
const route = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (e.refus) return res.status(e.code).json({ error: e.message });
    if (MIGRATION.test(`${e.code || ''} ${e.message || ''}`)) return res.status(503).json({ error: 'Les registres ne sont pas encore activés : exécutez db/31_registres.sql dans Supabase.', migration: true });
    console.error('[registres]', req.method, req.path, e.message);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
};
const lire = async (q) => { const { data, error } = await q; if (error) throw error; return data; };
const t = (v, max) => String(v ?? '').trim().slice(0, max) || null;
const uuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v || ''));

const COLONNES = 'id,registre,categorie,date_constat,resultat,observations,donnees,entreprise,date_prochaine,observations_signataire,signataire_nom,signataire_qualite,signe_le,auteur_nom,created_at,annulee_at,annulee_par,annulee_motif';
const lireCamping = (id) => lire(supabase.from('campings').select('id,nom,raison_sociale,siret,adresse').eq('id', id).maybeSingle());
const lireMachines = (id) => lire(supabase.from('registre_machines').select('*').eq('camping_id', id).order('created_at'));
const lireEntrees = (id, registre, colonnes = COLONNES) => lire(supabase.from('registre_entrees').select(colonnes).eq('camping_id', id).eq('registre', registre).order('date_constat', { ascending: false }));
const lireDocuments = (id) => lire(supabase.from('registre_documents').select('id,entree_id,titre,mime,taille,storage_path,auteur_nom,created_at').eq('camping_id', id).is('retire_at', null).order('created_at', { ascending: false }));
const lireFiche = async (id) => (await lire(supabase.from('registre_fiches').select('contenu').eq('camping_id', id).maybeSingle()))?.contenu || {};
const lireVersions = (id, colonnes = 'id,numero,statut,motif,signataire_nom,signe_le,updated_at') => lire(supabase.from('duer_versions').select(colonnes).eq('camping_id', id).order('created_at', { ascending: false }));

async function nomUtilisateur(req) {
  const { data: u } = await supabase.from('utilisateurs').select('nom,prenom,email').eq('id', req.user.uid).maybeSingle();
  return u ? (`${u.prenom || ''} ${u.nom || ''}`.trim() || u.email) : 'Équipe';
}
function signature(corps, { qualite = false } = {}) {
  const nom = t(corps.signataire_nom, 150); const img = String(corps.signature_png || '');
  if (!nom) throw new Refus('Indiquez le nom de la personne qui signe.');
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 500000 || !canEmbedImage(Buffer.from(img.split(',')[1], 'base64'))) throw new Refus('La signature manque ou n’est pas lisible.');
  return { signataire_nom: nom, ...(qualite ? { signataire_qualite: t(corps.signataire_qualite, 150) } : {}), signature_png: img, signe_le: new Date().toISOString() };
}
function dateConstat(v) {
  if (!R.estDate(v)) throw new Refus('La date n’est pas valable.');
  if (v > jourParis()) throw new Refus('La date ne peut pas être dans le futur.');
  return v;
}
async function creerEntree(req, ligne) {
  const base = { camping_id: req.activeCampingId, auteur_id: req.user.uid, auteur_nom: await nomUtilisateur(req), donnees: {}, ...ligne };
  if (base.signe_le) base.empreinte = R.empreinte(R.contenuSigne(base));
  const e = await lire(supabase.from('registre_entrees').insert(base).select(COLONNES).single());
  await writeAudit(req, { action: 'create', entite: 'registre_entrees', entite_id: e.id, apres: { registre: e.registre, categorie: e.categorie, date: e.date_constat } });
  return e;
}

/* ---------- Laverie ---------- */
router.get('/laverie', route(async (req, res) => {
  const id = req.activeCampingId; const auj = jourParis();
  const [machines, entrees] = await Promise.all([lireMachines(id), lireEntrees(id, 'laverie')]);
  const semaine = R.lundi(auj);
  res.json({ machines, entrees, semaine, aujourdhui: auj, faite: entrees.some((e) => !e.annulee_at && e.date_constat >= semaine), manquantes: R.semainesManquantes(entrees, auj) });
}));

function machineRecue(b) {
  const nom = t(b.nom, 100); if (!nom) throw new Refus('Donnez un nom à la machine.');
  if (!P.TYPES[b.type]) throw new Refus('Choisissez le type de machine.');
  return { nom, type: b.type, numero_serie: t(b.numero_serie, 100) };
}
router.post('/machines', ecrire, route(async (req, res) => {
  const m = await lire(supabase.from('registre_machines').insert({ camping_id: req.activeCampingId, actif: true, ...machineRecue(req.body || {}) }).select('*').single());
  res.status(201).json({ machine: m });
}));
router.patch('/machines/:id', ecrire, route(async (req, res) => {
  if (!uuid(req.params.id)) throw new Refus('Machine introuvable', 404);
  const b = req.body || {}; const patch = typeof b.actif === 'boolean' && b.nom === undefined ? { actif: b.actif } : machineRecue(b);
  const m = await lire(supabase.from('registre_machines').update(patch).eq('camping_id', req.activeCampingId).eq('id', req.params.id).select('*').maybeSingle());
  if (!m) throw new Refus('Machine introuvable', 404);
  res.json({ machine: m });
}));

router.post('/laverie', ecrire, route(async (req, res) => {
  const b = req.body || {}; const date = dateConstat(b.date_constat);
  const actives = (await lireMachines(req.activeCampingId)).filter((m) => m.actif);
  if (!actives.length) throw new Refus('Ajoutez d’abord les machines de la laverie.');
  const recues = Array.isArray(b.machines) ? b.machines : [];
  const machines = actives.map((m) => {
    const r = recues.find((x) => x && x.id === m.id);
    if (!r || !['ok', 'defaut', 'arret'].includes(r.etat)) throw new Refus(`Indiquez l’état de la machine « ${m.nom} ».`);
    return { id: m.id, nom: m.nom, type: m.type, numero_serie: m.numero_serie || null, etat: r.etat, remarque: t(r.remarque, 500) };
  });
  const observations = t(b.observations, 3000); const defaut = machines.some((m) => m.etat === 'defaut');
  if (defaut && !observations && !machines.some((m) => m.etat === 'defaut' && m.remarque)) throw new Refus('Décrivez le défaut constaté dans les observations.');
  const entree = await creerEntree(req, { registre: 'laverie', categorie: 'verification', date_constat: date, observations, donnees: { machines, affiches: b.affiches !== false },
    resultat: defaut ? 'non_conforme' : b.affiches === false || observations ? 'reserves' : 'conforme', ...signature(b) });
  res.status(201).json({ entree });
}));

/* ---------- Sécurité ---------- */
router.get('/securite', route(async (req, res) => {
  const id = req.activeCampingId; const auj = jourParis();
  const [fiche, entrees, documents] = await Promise.all([lireFiche(id), lireEntrees(id, 'securite'), lireDocuments(id)]);
  res.json({ fiche, champs: P.CHAMPS_FICHE, categories: R.CATEGORIES, aujourdhui: auj, entrees, documents: documents.map(({ storage_path: _, ...d }) => d), controles: R.etatControles(entrees, auj, fiche.non_concernes || []) });
}));

router.put('/fiche', ecrire, route(async (req, res) => {
  const avant = await lireFiche(req.activeCampingId); const b = req.body || {}; const contenu = { ...avant };
  for (const [k] of P.CHAMPS_FICHE) if (b[k] !== undefined) contenu[k] = t(b[k], 4000) || '';
  if (Array.isArray(b.non_concernes)) contenu.non_concernes = b.non_concernes.filter((c) => R.CATEGORIES[c]);
  await lire(supabase.from('registre_fiches').upsert({ camping_id: req.activeCampingId, contenu, updated_at: new Date().toISOString() }, { onConflict: 'camping_id' }));
  await writeAudit(req, { action: 'update', entite: 'registre_fiches', entite_id: req.activeCampingId, avant, apres: contenu });
  res.json({ fiche: contenu });
}));

router.post('/securite', ecrire, route(async (req, res) => {
  const b = req.body || {}; const date = dateConstat(b.date_constat);
  if (!Object.hasOwn(R.CATEGORIES, b.categorie)) throw new Refus('Choisissez ce qui a été vérifié.');
  if (!['conforme', 'reserves', 'non_conforme', 'information'].includes(b.resultat)) throw new Refus('Choisissez le résultat.');
  const prochaine = b.date_prochaine || null;
  if (prochaine && (!R.estDate(prochaine) || prochaine <= date)) throw new Refus('La prochaine date doit être après l’intervention.');
  const observations = t(b.observations, 5000);
  if (['reserves', 'non_conforme'].includes(b.resultat) && !observations && !t(b.observations_signataire, 5000)) throw new Refus('Décrivez ce qui n’est pas conforme.');
  const entree = await creerEntree(req, { registre: 'securite', categorie: b.categorie, date_constat: date, resultat: b.resultat, observations, entreprise: t(b.entreprise, 200), date_prochaine: prochaine,
    ...(b.signature_png ? { observations_signataire: t(b.observations_signataire, 5000), ...signature(b, { qualite: true }) } : {}) });
  res.status(201).json({ entree });
}));

// L'entreprise signe sur place une ligne déjà saisie.
router.post('/entrees/:id/signer', ecrire, route(async (req, res) => {
  if (!uuid(req.params.id)) throw new Refus('Ligne introuvable', 404);
  const e = await lire(supabase.from('registre_entrees').select('*').eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle());
  if (!e) throw new Refus('Ligne introuvable', 404);
  if (e.signe_le || e.annulee_at) throw new Refus('Cette ligne est déjà signée ou annulée.', 409);
  const patch = { ...signature(req.body || {}, { qualite: true }), observations_signataire: t(req.body.observations_signataire, 5000), entreprise: t(req.body.entreprise, 200) || e.entreprise };
  patch.empreinte = R.empreinte(R.contenuSigne({ ...e, ...patch }));
  const signee = await lire(supabase.from('registre_entrees').update(patch).eq('camping_id', req.activeCampingId).eq('id', e.id).is('signe_le', null).is('annulee_at', null).select(COLONNES).maybeSingle());
  if (!signee) throw new Refus('Cette ligne est déjà signée ou annulée.', 409);
  await writeAudit(req, { action: 'signature', entite: 'registre_entrees', entite_id: e.id, apres: { signataire: signee.signataire_nom } });
  res.json({ entree: signee });
}));

router.post('/entrees/:id/annuler', ecrire, route(async (req, res) => {
  const motif = t(req.body?.motif, 500); if (!motif) throw new Refus('Indiquez pourquoi cette ligne est annulée.');
  if (!uuid(req.params.id)) throw new Refus('Ligne introuvable', 404);
  const e = await lire(supabase.from('registre_entrees').update({ annulee_at: new Date().toISOString(), annulee_par: await nomUtilisateur(req), annulee_motif: motif })
    .eq('camping_id', req.activeCampingId).eq('id', req.params.id).is('annulee_at', null).select(COLONNES).maybeSingle());
  if (!e) throw new Refus('Ligne introuvable ou déjà annulée.', 404);
  await writeAudit(req, { action: 'annulation', entite: 'registre_entrees', entite_id: e.id, apres: { motif } });
  res.json({ entree: e });
}));

/* ---------- Documents : PDF gardés tels quels, photos ramenées en JPEG ---------- */
router.post('/documents', ecrire, (req, res, next) => upload.single('file')(req, res, (e) => (e ? res.status(400).json({ error: e.code === 'LIMIT_FILE_SIZE' ? 'Fichier trop lourd (15 Mo maximum).' : 'Fichier refusé.' }) : next())), route(async (req, res) => {
  if (!req.file) throw new Refus('Choisissez un fichier.');
  const id = req.activeCampingId; const entreeId = req.body.entree_id || null;
  if (entreeId) {
    const e = uuid(entreeId) && await lire(supabase.from('registre_entrees').select('id').eq('camping_id', id).eq('registre', 'securite').eq('id', entreeId).maybeSingle());
    if (!e) throw new Refus('Ligne introuvable', 404);
  }
  let { buffer } = req.file; let mime = 'application/pdf';
  if (buffer.subarray(0, 1024).indexOf('%PDF-') < 0) {
    try { buffer = await require('sharp')(buffer).rotate().resize(2000, 2000, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 82 }).toBuffer(); mime = 'image/jpeg'; }
    catch { throw new Refus('Format non accepté : choisissez un PDF ou une photo (JPEG ou PNG).'); }
  }
  const nom = Buffer.from(req.file.originalname || '', 'latin1').toString('utf8').replace(/\.[^.]+$/, '');
  const chemin = `${id}/registres/${crypto.randomUUID()}.${mime === 'application/pdf' ? 'pdf' : 'jpg'}`;
  const auteur = await nomUtilisateur(req);
  await uploadDocument(chemin, buffer, mime);
  let d;
  try { d = await lire(supabase.from('registre_documents').insert({ camping_id: id, entree_id: entreeId, titre: t(req.body.titre, 200) || t(nom, 200) || 'Document', storage_path: chemin, mime, taille: buffer.length, auteur_nom: auteur }).select('id,entree_id,titre,mime,taille,auteur_nom,created_at').single()); }
  catch (e) { await removeDocument(chemin).catch(() => {}); throw e; }
  await writeAudit(req, { action: 'create', entite: 'registre_documents', entite_id: d.id, apres: { titre: d.titre } });
  res.status(201).json({ document: d });
}));

router.get('/documents/:id', route(async (req, res) => {
  const d = uuid(req.params.id) && await lire(supabase.from('registre_documents').select('storage_path,mime').eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle());
  if (!d) throw new Refus('Document introuvable', 404);
  res.type(d.mime).send(await downloadDocument(d.storage_path));
}));

// Retiré de la liste, jamais effacé : le fichier reste dans l'espace de stockage.
router.delete('/documents/:id', ecrire, route(async (req, res) => {
  const d = uuid(req.params.id) && await lire(supabase.from('registre_documents').update({ retire_at: new Date().toISOString() }).eq('camping_id', req.activeCampingId).eq('id', req.params.id).is('retire_at', null).select('id,titre').maybeSingle());
  if (!d) throw new Refus('Document introuvable', 404);
  await writeAudit(req, { action: 'retrait', entite: 'registre_documents', entite_id: d.id, avant: { titre: d.titre } });
  res.json({ ok: true });
}));

/* ---------- DUER ---------- */
// Brouillon en cours ; sans aucune version, la proposition adaptée au camping.
async function duerCourant(id) {
  const versions = await lireVersions(id); const signees = versions.filter((v) => v.statut === 'signee').sort((a, b) => b.numero - a.numero);
  const b = versions.find((v) => v.statut === 'brouillon');
  let brouillon = b ? await lire(supabase.from('duer_versions').select('*').eq('camping_id', id).eq('id', b.id).maybeSingle()) : null;
  if (!brouillon && !signees.length) brouillon = { id: null, statut: 'brouillon', updated_at: null, contenu: D.duerInitial(await lireCamping(id) || {}) };
  return { brouillon, signees };
}
router.get('/duer', route(async (req, res) => {
  const { brouillon, signees } = await duerCourant(req.activeCampingId);
  const derniere = signees[0] ? await lire(supabase.from('duer_versions').select('id,numero,signe_le,signataire_nom,motif,contenu').eq('camping_id', req.activeCampingId).eq('id', signees[0].id).maybeSingle()) : null;
  res.json({ brouillon, versions: signees, derniere, a_verifier: brouillon ? D.aVerifier(brouillon.contenu) : 0 });
}));

router.put('/duer', ecrire, route(async (req, res) => {
  const id = req.activeCampingId; const contenu = D.nettoyerDuer(req.body?.contenu); const vu = req.body?.updated_at || null;
  if (!contenu.unites.length) throw new Refus('Le document doit contenir au moins un poste.');
  const { brouillon } = await duerCourant(id); const maintenant = new Date().toISOString();
  if (!brouillon) throw new Refus('Commencez une mise à jour avant de modifier le document.', 409);
  let v;
  if (!brouillon.id) {
    const { data, error } = await supabase.from('duer_versions').insert({ camping_id: id, statut: 'brouillon', contenu, updated_at: maintenant }).select('id,updated_at').single();
    if (error && error.code === '23505') throw new Refus('Ce document vient d’être modifié ailleurs. Rechargez la page.', 409);
    if (error) throw error; v = data;
  } else {
    v = vu && await lire(supabase.from('duer_versions').update({ contenu, updated_at: maintenant }).eq('camping_id', id).eq('id', brouillon.id).eq('statut', 'brouillon').eq('updated_at', vu).select('id,updated_at').maybeSingle());
    if (!v) throw new Refus('Ce document vient d’être modifié ailleurs. Rechargez la page.', 409);
  }
  res.json({ updated_at: v.updated_at, a_verifier: D.aVerifier(contenu) });
}));

// Mise à jour : repart de la dernière version signée.
router.post('/duer/brouillon', ecrire, route(async (req, res) => {
  const id = req.activeCampingId; const { brouillon, signees } = await duerCourant(id);
  if (brouillon) throw new Refus('Une mise à jour est déjà en cours.', 409);
  const v = await lire(supabase.from('duer_versions').select('contenu').eq('camping_id', id).eq('id', signees[0].id).maybeSingle());
  const { error } = await supabase.from('duer_versions').insert({ camping_id: id, statut: 'brouillon', contenu: v.contenu, updated_at: new Date().toISOString() });
  if (error && error.code !== '23505') throw error;
  res.status(201).json({ ok: true });
}));

router.post('/duer/signer', ecrire, route(async (req, res) => {
  const id = req.activeCampingId; const { brouillon, signees } = await duerCourant(id);
  if (!brouillon || !brouillon.id) throw new Refus('Enregistrez d’abord le document.');
  if (!req.body?.updated_at || req.body.updated_at !== brouillon.updated_at) throw new Refus('Ce document vient d’être modifié ailleurs. Rechargez la page.', 409);
  const c = brouillon.contenu; const reste = D.aVerifier(c);
  if (reste) throw new Refus(`Il reste ${reste} risque${reste > 1 ? 's' : ''} à vérifier avant de signer.`);
  for (const [k, n] of [['effectif', 'l’effectif'], ['participants', 'les personnes qui ont participé'], ['penibilite', 'l’exposition aux facteurs de risques']]) if (!c[k]) throw new Refus(`Complétez ${n} avant de signer.`);
  const motif = t(req.body.motif, 500) || (signees.length ? null : 'Première version');
  if (!motif) throw new Refus('Indiquez ce qui change dans cette version.');
  const numero = (signees[0]?.numero || 0) + 1;
  const patch = { statut: 'signee', numero, motif, ...signature(req.body) };
  patch.empreinte = R.empreinte({ camping_id: id, numero, contenu: c, motif, signataire_nom: patch.signataire_nom, signe_le: patch.signe_le, signature_png: patch.signature_png });
  const v = await lire(supabase.from('duer_versions').update(patch).eq('camping_id', id).eq('id', brouillon.id).eq('statut', 'brouillon').eq('updated_at', brouillon.updated_at).select('id,numero').maybeSingle());
  if (!v) throw new Refus('Ce document vient d’être modifié ailleurs. Rechargez la page.', 409);
  await writeAudit(req, { action: 'signature', entite: 'duer_versions', entite_id: v.id, apres: { numero, motif } });
  res.json({ version: v });
}));

/* ---------- Impression ---------- */
function periode(q) {
  const fin = R.estDate(q.fin) ? q.fin : jourParis(); const debut = R.estDate(q.debut) ? q.debut : R.decaler(fin, -365);
  if (debut > fin) throw new Refus('La date de début est après la date de fin.');
  return { debut, fin };
}
const dansPeriode = (l, { debut, fin }) => l.filter((e) => e.date_constat >= debut && e.date_constat <= fin).sort((a, b) => (a.date_constat < b.date_constat ? 1 : -1));
const AVEC_SIGNATURE = `${COLONNES},signature_png`;
async function editionLaverie(camping, p) {
  const [machines, entrees] = await Promise.all([lireMachines(camping.id), lireEntrees(camping.id, 'laverie', AVEC_SIGNATURE)]);
  return P.pdfLaverie({ camping, machines, entrees: dansPeriode(entrees, p), manquantes: R.semainesManquantes(entrees, jourParis()).filter((s) => s >= p.debut && s <= p.fin), ...p });
}
async function editionSecurite(camping, p, documents) {
  const [fiche, entrees] = await Promise.all([lireFiche(camping.id), lireEntrees(camping.id, 'securite', AVEC_SIGNATURE)]);
  return P.pdfSecurite({ camping, fiche, controles: R.etatControles(entrees, jourParis(), fiche.non_concernes || []), entrees: dansPeriode(entrees, p), documents, ...p });
}
async function editionDuer(camping, versionId) {
  const { brouillon, signees } = await duerCourant(camping.id);
  if (versionId === 'projet' || (!versionId && !signees.length)) {
    if (!brouillon) throw new Refus('Aucune mise à jour en cours.', 404);
    return P.pdfDuer({ camping, version: brouillon, historique: signees });
  }
  const cible = versionId || signees[0].id;
  const version = uuid(cible) && await lire(supabase.from('duer_versions').select('*').eq('camping_id', camping.id).eq('id', cible).eq('statut', 'signee').maybeSingle());
  if (!version) throw new Refus('Version introuvable', 404);
  return P.pdfDuer({ camping, version, historique: signees.filter((s) => s.numero <= version.numero) });
}
const POIDS_MAX = 80 * 1024 * 1024;   // pièces jointes d'un dossier, pour ne pas saturer le serveur
const joindre = (documents) => { let total = 0; return documents.map((d) => ({ titre: d.titre, mime: d.mime, buffer: () => { total += d.taille || 0; if (total > POIDS_MAX) throw new Error('dossier trop lourd'); return downloadDocument(d.storage_path); } })); };

router.get('/pdf/:quoi', route(async (req, res) => {
  const camping = await lireCamping(req.activeCampingId); if (!camping) throw new Refus('Camping introuvable', 404);
  const p = periode(req.query); let pdf;
  const dossier = async (parties) => {
    const { pdf: b, ecartes } = await P.assembler(parties);
    if (!ecartes.length) return b;
    return (await P.assembler([{ titre: 'dossier', buffer: b }, { titre: 'liste', buffer: await P.pdfManquants({ camping, titres: ecartes }) }])).pdf;
  };
  switch (req.params.quoi) {
    case 'laverie': pdf = await editionLaverie(camping, p); break;
    case 'securite': {
      const docs = await lireDocuments(camping.id); pdf = await editionSecurite(camping, p, docs);
      if (docs.length) pdf = await dossier([{ titre: 'Registre de sécurité', buffer: pdf }, ...joindre(docs)]);
      break;
    }
    case 'duer': pdf = await editionDuer(camping, req.query.version); break;
    case 'affiche': {
      const { brouillon, signees } = await duerCourant(camping.id);
      const c = brouillon?.contenu || (await lire(supabase.from('duer_versions').select('contenu').eq('camping_id', camping.id).eq('id', signees[0].id).maybeSingle())).contenu;
      pdf = await P.pdfAffiche({ camping, consultation: c.consultation }); break;
    }
    case 'dossier': {
      const docs = await lireDocuments(camping.id);
      pdf = await dossier([{ titre: 'Registre de sécurité', buffer: await editionSecurite(camping, p, docs) }, { titre: 'Registre de la laverie', buffer: await editionLaverie(camping, p) },
        { titre: 'DUER', buffer: await editionDuer(camping) }, ...joindre(docs)]);
      break;
    }
    default: throw new Refus('Document inconnu', 404);
  }
  res.type('application/pdf').set('Cache-Control', 'no-store').send(pdf);
}));

module.exports = router;
