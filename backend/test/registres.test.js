const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { PDFDocument } = require('pdf-lib');
const { makeSupabaseMock } = require('./helpers-mock');

const store = {}; const notifs = []; const fichiers = {};
const poser = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
poser('../lib/supabase', { supabase: makeSupabaseMock(store, { cles: { registre_rappels: ['camping_id', 'cle'] } }) });
poser('../lib/audit', { writeAudit: async () => {} });
poser('../lib/notifications', { creerNotifsStaff: async (c, n) => { notifs.push([c, n.type, n.titre]); } });
poser('../lib/storage', { uploadDocument: async (p, b) => { fichiers[p] = b; }, downloadDocument: async (p) => fichiers[p], removeDocument: async () => {} });
let role = 'admin'; let camping = 'c1';
const vrai = require('../middleware/auth');
poser('../middleware/auth', { ...vrai, auth: (q, s, n) => { q.user = { uid: 'u1' }; n(); }, campingScope: (q, s, n) => { q.activeCampingId = camping; q.activeRole = role; q.activePermissions = {}; n(); } });

const R = require('../lib/registres'); const D = require('../lib/duer-modeles');
const { jourParis } = require('../lib/fiscal');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const vide = () => { for (const k of Object.keys(store)) delete store[k]; notifs.length = 0; role = 'admin'; camping = 'c1';
  Object.assign(store, { campings: [{ id: 'c1', nom: 'Camping Les Princes', actif: true }, { id: 'c2', nom: 'Le Parc des Grands Clos', actif: true }], utilisateurs: [{ id: 'u1', prenom: 'Ana', nom: 'Roy' }] }); };

let base; let serveur;
test.before(async () => { const app = express(); app.use(express.json({ limit: '2mb' })); app.use('/r', require('../routes/registres')); await new Promise((ok) => { serveur = app.listen(0, '127.0.0.1', ok); }); base = `http://127.0.0.1:${serveur.address().port}/r`; });
test.after(() => serveur.close());
test.beforeEach(vide);
async function appel(methode, url, body) {
  const r = await fetch(base + url, { method: methode, headers: body instanceof FormData ? {} : { 'Content-Type': 'application/json' }, body: body instanceof FormData ? body : body && JSON.stringify(body) });
  const pdf = (r.headers.get('content-type') || '').includes('pdf');
  return { code: r.status, d: pdf ? Buffer.from(await r.arrayBuffer()) : await r.json().catch(() => null) };
}

test('semaines : lundi à dimanche, et semaines oubliées', () => {
  assert.equal(R.lundi('2026-12-25'), '2026-12-21'); assert.equal(R.lundi('2026-12-27'), '2026-12-21'); assert.equal(R.jourSemaine('2026-12-25'), 4);
  assert.deepEqual(R.semainesManquantes([{ date_constat: '2026-12-01' }, { date_constat: '2026-12-16' }, { date_constat: '2026-12-09', annulee_at: 'x' }], '2026-12-25'), ['2026-12-07']);
  assert.equal(R.estDate('2026-02-31'), false);
});

test('laverie : chaque machine est contrôlée, défaut décrit, signature exigée', async () => {
  const m = (await appel('POST', '/machines', { nom: 'Lave-linge 1', type: 'lave_linge' })).d.machine;
  const v = { date_constat: jourParis(), signataire_nom: 'Ana', signature_png: PNG };
  assert.match((await appel('POST', '/laverie', { ...v, machines: [] })).d.error, /Lave-linge 1/);
  assert.match((await appel('POST', '/laverie', { ...v, machines: [{ id: m.id, etat: 'defaut' }] })).d.error, /défaut/);
  assert.match((await appel('POST', '/laverie', { ...v, signature_png: 'x', machines: [{ id: m.id, etat: 'ok' }] })).d.error, /signature/);
  assert.match((await appel('POST', '/laverie', { ...v, date_constat: '2999-01-01', machines: [{ id: m.id, etat: 'ok' }] })).d.error, /futur/);
  const { code, d } = await appel('POST', '/laverie', { ...v, machines: [{ id: m.id, etat: 'ok' }] });
  assert.deepEqual([code, d.entree.resultat, d.entree.auteur_nom], [201, 'conforme', 'Ana Roy']);
  const e = store.registre_entrees[0];
  assert.equal(e.empreinte, R.empreinte(R.contenuSigne(e))); assert.notEqual(e.empreinte, R.empreinte(R.contenuSigne({ ...e, resultat: 'reserves' })));
  assert.equal((await appel('GET', '/laverie')).d.faite, true);
  // annulée : la ligne reste, la semaine redevient à faire
  assert.equal((await appel('POST', `/entrees/${e.id}/annuler`, { motif: '' })).code, 400);
  assert.equal((await appel('POST', `/entrees/${e.id}/annuler`, { motif: 'erreur' })).code, 200);
  const l = (await appel('GET', '/laverie')).d; assert.deepEqual([l.faite, l.entrees.length], [false, 1]);
});

test('droits et cloisonnement : lecture seule refusée, autre camping invisible', async () => {
  const m = (await appel('POST', '/machines', { nom: 'A', type: 'lave_linge' })).d.machine;
  camping = 'c2'; assert.equal((await appel('PATCH', `/machines/${m.id}`, { actif: false })).code, 404); assert.equal((await appel('GET', '/laverie')).d.machines.length, 0);
  camping = 'c1'; role = 'lecture'; assert.equal((await appel('POST', '/machines', { nom: 'B', type: 'lave_linge' })).code, 403); assert.equal((await appel('GET', '/laverie')).code, 200);
});

test('rappel du vendredi : une fois, seulement si rien n’est signé et s’il y a des machines', async () => {
  store.registre_machines = [{ id: 'm', camping_id: 'c1', actif: true }];
  assert.equal((await R.envoyerRappels('2026-12-24')).envoyes, 0, 'jeudi');
  assert.equal((await R.envoyerRappels('2026-12-25')).envoyes, 1); assert.equal((await R.envoyerRappels('2026-12-25')).envoyes, 0);
  assert.deepEqual(notifs.map((n) => n.slice(0, 2)), [['c1', 'registre_laverie']]);
  store.registre_entrees = [{ id: 'e', camping_id: 'c1', registre: 'laverie', date_constat: '2026-12-29', annulee_at: null }];
  assert.equal((await R.envoyerRappels('2027-01-01')).envoyes, 0, 'déjà signée');
  assert.equal((await R.envoyerRappels('2027-01-08')).envoyes, 1);
});

test('sécurité : rappels à un mois puis en retard, jamais pour un équipement absent', async () => {
  store.registre_entrees = [{ id: 'e1', camping_id: 'c1', registre: 'securite', categorie: 'extincteurs', date_constat: '2026-01-10', date_prochaine: '2027-01-10', created_at: 'a', annulee_at: null }];
  assert.equal((await R.envoyerRappels('2026-12-01')).envoyes, 0); assert.equal((await R.envoyerRappels('2026-12-15')).envoyes, 1);
  assert.equal((await R.envoyerRappels('2026-12-16')).envoyes, 0); assert.equal((await R.envoyerRappels('2027-01-11')).envoyes, 1);
  store.registre_rappels = []; store.registre_fiches = [{ camping_id: 'c1', contenu: { non_concernes: ['extincteurs'] } }];
  assert.equal((await R.envoyerRappels('2027-01-11')).envoyes, 0);
});

test('sécurité : l’entreprise signe avec ses observations, une seule fois', async () => {
  const { d } = await appel('POST', '/securite', { categorie: 'extincteurs', resultat: 'conforme', date_constat: jourParis(), entreprise: 'Feu Pro', date_prochaine: R.decaler(jourParis(), 365) });
  assert.equal(d.entree.signe_le, undefined);
  const s = { signataire_nom: 'Léo', signataire_qualite: 'Technicien', observations_signataire: 'Un extincteur à changer', signature_png: PNG };
  assert.equal((await appel('POST', `/entrees/${d.entree.id}/signer`, s)).code, 200); assert.equal((await appel('POST', `/entrees/${d.entree.id}/signer`, s)).code, 409);
  const e = store.registre_entrees[0]; assert.deepEqual([e.entreprise, e.observations_signataire], ['Feu Pro', 'Un extincteur à changer']); assert.equal(e.empreinte, R.empreinte(R.contenuSigne(e)));
  assert.equal((await appel('POST', '/securite', { categorie: 'constructor', resultat: 'conforme', date_constat: jourParis() })).code, 400);
  assert.equal((await appel('GET', '/securite')).d.controles.find((c) => c.cle === 'extincteurs').etat, 'ok');
});

test('documents : photo convertie, fichier inconnu refusé, retrait sans effacement', async () => {
  const envoyer = (contenu, nom) => { const f = new FormData(); f.append('file', new Blob([contenu]), nom); return appel('POST', '/documents', f); };
  assert.equal((await envoyer('bonjour', 'a.exe')).code, 400);
  const { code, d } = await envoyer(Buffer.from(PNG.split(',')[1], 'base64'), 'été.png'); assert.deepEqual([code, d.document.mime, d.document.titre], [201, 'image/jpeg', 'été']);
  const lib = await PDFDocument.create(); lib.addPage(); await envoyer(Buffer.from(await lib.save()), 'rapport.pdf'); await envoyer('%PDF-1.4 abîmé', 'casse.pdf');
  const pages = async (b) => (await PDFDocument.load(b)).getPageCount();
  assert.equal((await appel('GET', '/pdf/securite')).code, 200);
  const avant = await pages((await appel('GET', '/pdf/dossier')).d);
  assert.equal((await appel('DELETE', `/documents/${d.document.id}`)).code, 200); assert.equal(Object.keys(fichiers).length, 3);
  assert.equal(await pages((await appel('GET', '/pdf/dossier')).d), avant - 1);
});

test('DUER : adapté au camping, signé seulement une fois vérifié, version figée', async () => {
  const noms = (n) => D.duerInitial({ nom: n }).unites.map((u) => u.nom).join('|');
  assert.match(noms('Camping Les Princes'), /mobil-homes loués/); assert.match(noms('Le Parc des Grands Clos'), /compteurs.*Salle commune/); assert.doesNotMatch(noms('Démo'), /gaz|compteurs/);
  const lu = (await appel('GET', '/duer')).d; assert.ok(lu.a_verifier > 30); assert.equal(store.duer_versions, undefined, 'lire n’écrit rien');
  const c = lu.brouillon.contenu; const enr = await appel('PUT', '/duer', { contenu: c }); assert.equal(enr.code, 200);
  assert.equal((await appel('PUT', '/duer', { contenu: c, updated_at: 'ancien' })).code, 409);
  const signer = (u, x = {}) => appel('POST', '/duer/signer', { updated_at: u, signataire_nom: 'Ana', signature_png: PNG, ...x });
  assert.match((await signer(enr.d.updated_at)).d.error, /à vérifier/);
  c.unites.forEach((u) => u.risques.forEach((r) => { r.a_verifier = false; }));
  let e2 = await appel('PUT', '/duer', { contenu: c, updated_at: enr.d.updated_at }); assert.match((await signer(e2.d.updated_at)).d.error, /effectif/);
  Object.assign(c, { effectif: '3', participants: 'Ana', penibilite: 'Aucune' }); e2 = await appel('PUT', '/duer', { contenu: c, updated_at: e2.d.updated_at });
  assert.equal((await signer(e2.d.updated_at)).d.version.numero, 1);
  assert.equal((await appel('PUT', '/duer', { contenu: c, updated_at: e2.d.updated_at })).code, 409, 'version signée figée');
  assert.equal((await appel('POST', '/duer/brouillon')).code, 201); const b = (await appel('GET', '/duer')).d;
  assert.match((await signer(b.brouillon.updated_at)).d.error, /change/); assert.equal((await signer(b.brouillon.updated_at, { motif: 'Nouvelle tondeuse' })).d.version.numero, 2);
  for (const q of ['duer', 'affiche', 'laverie', 'dossier']) assert.equal((await appel('GET', `/pdf/${q}`)).d.subarray(0, 5).toString(), '%PDF-');
});
