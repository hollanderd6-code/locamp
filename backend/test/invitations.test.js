process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { makeSupabaseMock } = require('./helpers-mock');

// Monte routes/residents.js avec une fausse base, un faux e-mail et une
// session « gestionnaire » du camping c1.
async function monter(store) {
  const envois = [];
  const poser = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  const mock = makeSupabaseMock(store);
  mock.from = ((f) => (t) => { const q = f(t); q.insert = () => ({ then: (r) => Promise.resolve({ error: null }).then(r) }); return q; })(mock.from);
  poser('../lib/supabase', { supabase: mock });
  poser('../lib/email', { sendEmail: async (m) => { envois.push(m); return { sent: true }; } });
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
  return { url, envois, fermer: () => srv.close() };
}

const STORE = () => ({
  campings: [{ id: 'c1', nom: 'Les Pins' }],
  residents: [
    { id: 'r1', camping_id: 'c1', actif: true, email: 'a@b.fr', mot_de_passe_hash: null },
    { id: 'r2', camping_id: 'c1', actif: true, email: 'a@b.fr', mot_de_passe_hash: null },   // même adresse
    { id: 'r3', camping_id: 'c1', actif: true, email: 'deja@b.fr', mot_de_passe_hash: 'x' }, // déjà activé
    { id: 'r4', camping_id: 'c1', actif: true, email: null },                                // sans e-mail
    { id: 'r5', camping_id: 'c1', actif: false, email: 'parti@b.fr', mot_de_passe_hash: null }, // inactif
    { id: 'r6', camping_id: 'c2', actif: true, email: 'autre@b.fr', mot_de_passe_hash: null },  // autre camping
    { id: 'r7', camping_id: 'c1', actif: true, email: 'c@b.fr', mot_de_passe_hash: null },
  ],
});

test('INVITATIONS — l\'aperçu compte sans rien envoyer', async () => {
  const { url, envois, fermer } = await monter(STORE());
  try {
    const r = await (await fetch(url + '/invitations?apercu=1', { method: 'POST' })).json();
    assert.deepEqual(r, { a_inviter: 2, sans_email: 1, deja_actives: 1 });
    assert.equal(envois.length, 0);
  } finally { fermer(); }
});

test('INVITATIONS — un e-mail par adresse, seulement le camping actif', async () => {
  const { url, envois, fermer } = await monter(STORE());
  try {
    const r = await (await fetch(url + '/invitations', { method: 'POST' })).json();
    assert.equal(r.envoyees, 2);
    assert.deepEqual(envois.map((e) => e.to).sort(), ['a@b.fr', 'c@b.fr']);
  } finally { fermer(); }
});

test('FICHE — le condensat du mot de passe ne sort pas, seul l\'état d\'activation', async () => {
  const { url, fermer } = await monter(STORE());
  try {
    const r = await (await fetch(url + '/r3')).json();
    assert.equal(r.resident.portail_active, true);
    assert.equal('mot_de_passe_hash' in r.resident, false);
  } finally { fermer(); }
});
