// Contrats à signer : envoi (e-mail + notification), rappels tous les 7 jours, suppression.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { makeSupabaseMock } = require('./helpers-mock');

const poser = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
const store = {}; const mails = []; const notifs = []; let panne = false;
poser('../lib/supabase', { supabase: makeSupabaseMock(store) });
poser('../lib/audit', { writeAudit: async () => {} });
poser('../lib/email', { sendEmail: async (m) => { if (panne) throw new Error('Brevo 500'); mails.push(m); return { sent: true }; } });
poser('../lib/notifications', { creerNotifResident: async (c, r, n) => { notifs.push({ r, ...n }); return { inseree: true }; }, creerNotifsStaff: async () => {} });
poser('../lib/storage', { uploadDocument: async () => {}, signedUrl: async () => 'x', removeDocument: async () => {}, downloadDocument: async () => Buffer.from('pdf') });
poser('../middleware/auth', { auth: (q, s, n) => { q.user = { uid: 'u' }; n(); }, campingScope: (q, s, n) => { q.activeCampingId = 'c1'; n(); },
  requirePerm: () => (q, s, n) => n(), requireRole: () => (q, s, n) => n() });
process.env.PUBLIC_APP_URL = 'https://exemple.test/';
const { envoyerDemande, envoyerRappels, suiviContrats, rappelDu } = require('../lib/demande-signature');

const jour = (n, h = 10) => new Date(Date.UTC(2027, 0, 1 + n, h));
const doc = () => store.documents_signature[0];
beforeEach(() => {
  panne = false; mails.length = 0; notifs.length = 0;
  store.campings = [{ id: 'c1', nom: 'Les Princes', actif: true }];
  store.residents = [{ id: 'r1', camping_id: 'c1', nom: 'Martin', prenom: '<b>Léa', email: 'lea@test.fr', actif: true, portail_active_le: 'x' }];
  store.contrats = [{ id: 'k1', camping_id: 'c1', resident_id: 'r1', numero: 'C-2026-0001', statut: 'emis', date_fin: '2027-12-31', pdf_path: 'p' }];
  store.documents_signature = [{ id: 'd1', camping_id: 'c1', resident_id: 'r1', contrat_id: 'k1', titre: 'Contrat C-2026-0001', statut: 'brouillon', champs: [{}], evenements: [], jeton: null, jeton_expire: null, date_envoi: null }];
});
const envoyeLe = (d) => Object.assign(doc(), { statut: 'envoye', jeton: 'j', jeton_expire: 'e', date_envoi: d.toISOString() });

test('envoi : un e-mail avec le lien ET une notification', async () => {
  const r = await envoyerDemande({ ...doc() }, { base: 'https://exemple.test' });
  assert.equal(r.ok && r.email && r.notification && r.espace, true);
  assert.equal(doc().statut, 'envoye');
  assert.equal(mails[0].to, 'lea@test.fr');
  assert.ok(mails[0].html.includes(`https://exemple.test/signature/?jeton=${doc().jeton}`));
  assert.ok(!mails[0].html.includes('<b>Léa'));
  assert.deepEqual([notifs[0].r, notifs[0].type], ['r1', 'signature_demandee']);
});

test('e-mail en panne : le contrat reste « à envoyer », sans notification', async () => {
  panne = true;
  const r = await envoyerDemande({ ...doc() }, { base: 'x' });
  assert.equal(r.code, 502);
  assert.deepEqual([doc().statut, doc().jeton, doc().date_envoi, notifs.length], ['brouillon', null, null, 0]);
});

test('rappels : au 7e jour, puis 7 jours plus tard, même lien', async () => {
  envoyeLe(jour(0, 16));
  assert.equal(rappelDu(doc(), jour(6, 8)), false);
  assert.equal(rappelDu(doc(), jour(7, 8)), true);
  doc().evenements = [{ libelle: 'Rappel automatique envoyé', date: jour(7, 8).toISOString() }];
  assert.equal(rappelDu(doc(), jour(13, 8)), false);
  assert.equal(rappelDu(doc(), jour(14, 8)), true);
});

test('rappel : e-mail + notification, une seule fois même si deux passages se croisent', async () => {
  envoyeLe(new Date(Date.now() - 8 * 864e5));
  const vieux = { ...doc() };
  assert.equal((await envoyerRappels()).envoyes, 1);
  assert.equal((await envoyerDemande(vieux, { base: 'x', rappel: true })).code, 409);
  assert.equal((await envoyerRappels()).envoyes, 0);
  assert.deepEqual([mails.length, notifs.length, doc().jeton], [1, 1, 'j']);
  assert.match(mails[0].subject, /^Rappel/);
  const s = await suiviContrats('c1', ['k1']);
  assert.equal(s.k1.statut, 'envoye'); assert.ok(s.k1.dernier_rappel);
});

test('rappel en panne : un seul essai par jour, et la demande reste envoyée', async () => {
  envoyeLe(new Date(Date.now() - 8 * 864e5)); panne = true;
  assert.equal((await envoyerRappels()).echecs, 1);
  assert.equal(doc().statut, 'envoye');
  panne = false;
  assert.equal((await envoyerRappels()).envoyes, 0);
  assert.equal((await envoyerRappels(new Date(Date.now() + 864e5))).envoyes, 1);
});

test('pas de rappel : signé sur papier, terminé, résident parti, document hors contrat', async () => {
  for (const f of [() => { store.contrats[0].statut = 'signe'; }, () => { store.contrats[0].statut = 'emis'; store.contrats[0].date_fin = '2020-01-01'; },
    () => { store.contrats[0].date_fin = null; store.residents[0].actif = false; }, () => { store.residents[0].actif = true; doc().contrat_id = null; }]) {
    envoyeLe(new Date(Date.now() - 30 * 864e5)); f();
    assert.equal((await envoyerRappels()).envoyes, 0);
  }
  assert.equal(mails.length, 0);
});

test('routes : suppression, reprise de la demande, signature papier', async () => {
  const app = express(); app.use(express.json()); app.use('/k', require('../routes/contrats'));
  const srv = app.listen(0); const u = `http://127.0.0.1:${srv.address().port}/k`;
  const del = (id) => fetch(`${u}/${id}`, { method: 'DELETE' }).then((r) => r.status);
  try {
    envoyeLe(jour(0));
    assert.equal(await del('k1'), 409, 'chez le résident');
    assert.equal((await fetch(`${u}/k1/envoyer-signature`, { method: 'POST' })).status, 409, 'pas de second envoi');
    assert.equal((await fetch(`${u}/k1/signer-papier`, { method: 'POST' })).status, 200);
    assert.deepEqual([doc().statut, doc().jeton], ['annule', null]);
    assert.equal(await del('k1'), 409, 'signé');
    store.contrats[0].statut = 'emis'; Object.assign(doc(), { statut: 'brouillon' });
    assert.equal(await del('k1'), 200);
    assert.deepEqual([store.contrats.length, store.documents_signature.length], [0, 0]);
  } finally { srv.close(); }
});
