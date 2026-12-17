process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { makeSupabaseMock } = require('./helpers-mock');

// Règle de la fiche résident : au moins un e-mail OU un téléphone.
async function monter(store) {
  const poser = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  const mock = makeSupabaseMock(store);
  const base = mock.from;
  mock.from = (t) => {
    const q = base(t);
    q.insert = (row) => {
      const r = { id: 'nouveau', ...row };
      (store[t] ||= []).push(r);
      return { select: () => ({ single: () => Promise.resolve({ data: r, error: null }) }) };
    };
    const up = q.update;
    q.update = (patch) => {
      const u = up(patch);
      return { eq: () => ({ eq: (k, v) => {
        u.eq(k, v).then(() => {});   // applique la modification
        return { select: () => ({ single: () => Promise.resolve({ data: (store[t] || []).find((x) => x[k] === v), error: null }) }) };
      } }) };
    };
    return q;
  };
  mock.rpc = () => Promise.resolve({ data: 1, error: null });
  poser('../lib/supabase', { supabase: mock });
  poser('../lib/email', { sendEmail: async () => ({ sent: true }) });
  poser('../lib/audit', { writeAudit: async () => {} });
  poser('../middleware/auth', {
    auth: (q, s, n) => { q.user = { uid: 'u1' }; n(); },
    campingScope: (q, s, n) => { q.activeCampingId = 'c1'; q.activeRole = 'gestionnaire'; n(); },
    requireRole: () => (q, s, n) => n(),
  });
  for (const m of ['../lib/portail-auth', '../routes/residents']) delete require.cache[require.resolve(m)];
  const app = express(); app.use(express.json()); app.use('/r', require('../routes/residents'));
  const srv = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const url = `http://127.0.0.1:${srv.address().port}/r`;
  const envoyer = async (chemin, methode, corps) => {
    const r = await fetch(url + chemin, { method: methode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
    return { status: r.status, json: await r.json() };
  };
  return { envoyer, fermer: () => srv.close() };
}

const STORE = () => ({
  campings: [{ id: 'c1', nom: 'Les Pins', parametres: {} }],
  emplacements: [],
  residents: [
    { id: 'r1', camping_id: 'c1', nom: 'Martin', email: 'm@b.fr', telephone: null, actif: true },
    { id: 'r2', camping_id: 'c1', nom: 'Ancien', email: null, telephone: null, actif: true }, // fiche d'avant la règle
  ],
});

test('CONTACT — erreurContact : l\'un OU l\'autre suffit', () => {
  const { erreurContact } = require('../routes/residents');
  assert.equal(erreurContact({ email: 'a@b.fr' }), null);
  assert.equal(erreurContact({ telephone: '06 12 34 56 78' }), null);
  assert.equal(erreurContact({ email: 'a@b.fr', telephone: '0612345678' }), null);
  assert.match(erreurContact({}), /au moins une adresse e-mail ou un numéro de téléphone/);
  assert.match(erreurContact({ email: '  ', telephone: '' }), /au moins/);
  assert.match(erreurContact({ email: 'pas-une-adresse' }), /e-mail invalide/);
  assert.match(erreurContact({ telephone: '12' }), /téléphone invalide/);
});

test('CONTACT — création refusée sans e-mail ni téléphone, message en français', async () => {
  const { envoyer, fermer } = await monter(STORE());
  try {
    const r = await envoyer('/', 'POST', { nom: 'Dupont' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'Indiquez au moins une adresse e-mail ou un numéro de téléphone.');
  } finally { fermer(); }
});

test('CONTACT — création acceptée avec seulement un e-mail, ou seulement un téléphone', async () => {
  const store = STORE();
  const { envoyer, fermer } = await monter(store);
  try {
    const a = await envoyer('/', 'POST', { nom: 'Email', email: ' Jean@B.fr ' });
    assert.equal(a.status, 201);
    assert.equal(a.json.resident.email, 'jean@b.fr');
    const b = await envoyer('/', 'POST', { nom: 'Tel', telephone: '06 12 34 56 78' });
    assert.equal(b.status, 201);
    assert.equal(b.json.resident.telephone, '06 12 34 56 78');
    assert.equal(b.json.resident.email, undefined);
  } finally { fermer(); }
});

test('CONTACT — modification : vider le seul contact est refusé, remplacer l\'un par l\'autre est accepté', async () => {
  const store = STORE();
  const { envoyer, fermer } = await monter(store);
  try {
    const refus = await envoyer('/r1', 'PUT', { email: null, telephone: null });
    assert.equal(refus.status, 400);
    assert.equal(store.residents[0].email, 'm@b.fr'); // rien n'a été écrit
    const ok = await envoyer('/r1', 'PUT', { email: null, telephone: '0612345678' });
    assert.equal(ok.status, 200);
    assert.equal(store.residents[0].telephone, '0612345678');
  } finally { fermer(); }
});

test('CONTACT — une ancienne fiche sans contact reste modifiable sur les autres champs', async () => {
  const store = STORE();
  const { envoyer, fermer } = await monter(store);
  try {
    const r = await envoyer('/r2', 'PUT', { notes_internes: 'parti en juin' });
    assert.equal(r.status, 200);
  } finally { fermer(); }
});
