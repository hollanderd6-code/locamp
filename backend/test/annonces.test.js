const test = require('node:test');
const assert = require('node:assert/strict');
const { destinataires, texteMessage, active, verifier } = require('../lib/annonces');

test('ANNONCE — tout le camping ou seulement certains secteurs', () => {
  const residents = [{ id: 'r1', emplacement_id: 'e1' }, { id: 'r2', emplacement_id: 'e2' }, { id: 'r3', emplacement_id: null }, { id: 'r4', emplacement_id: 'e1', actif: false }];
  const emplacements = [{ id: 'e1', secteur: 'Les Pins' }, { id: 'e2', secteur: 'Bord de l’eau' }];
  assert.deepEqual(destinataires(residents, emplacements, []).map((r) => r.id), ['r1', 'r2', 'r3']);
  assert.deepEqual(destinataires(residents, emplacements, ['Les Pins']).map((r) => r.id), ['r1']);
});

test('ANNONCE — texte, période d’affichage, vérifications', () => {
  assert.equal(texteMessage({ titre: 'Coupure d’eau', corps: 'De 9 h à 12 h.', debut: '2026-12-22', fin: '2026-12-22' }), '📢 Coupure d’eau — le 22/12/2026\n\nDe 9 h à 12 h.');
  assert.equal(active({ fin: '2026-12-22' }, '2026-12-22'), true);
  assert.equal(active({ fin: '2026-12-22' }, '2026-12-23'), false, 'disparaît après la date de fin');
  assert.equal(active({ created_at: '2026-12-01T10:00:00Z' }, '2026-12-15'), true, 'sans fin : 14 jours');
  assert.equal(active({ created_at: '2026-12-01T10:00:00Z' }, '2026-12-16'), false);
  assert.equal(active({ fin: '2027-01-01', retiree_le: 'x' }, '2026-12-20'), false, 'retirée');
  assert.match(verifier({ titre: '', corps: 'x' }), /titre/);
  assert.match(verifier({ titre: 'T', corps: 'x', debut: '2026-12-22', fin: '2026-12-20' }), /avant/);
  assert.equal(verifier({ titre: 'T', corps: 'x' }), null);
});

test('ANNONCE — envoi à un secteur : messages, annonce gardée, compte', async () => {
  const { makeSupabaseMock } = require('./helpers-mock');
  const store = {
    residents: [{ id: 'r1', camping_id: 'c1', actif: true, emplacement_id: 'e1', email: null }, { id: 'r2', camping_id: 'c1', actif: true, emplacement_id: 'e2', email: null }],
    emplacements: [{ id: 'e1', camping_id: 'c1', secteur: 'A' }, { id: 'e2', camping_id: 'c1', secteur: 'B' }],
    messages: [], annonces: [], campings: [{ id: 'c1', nom: 'X' }],
  };
  for (const k of ['../lib/supabase', '../routes/messages', '../lib/audit', '../middleware/auth', '../lib/notifications', '../lib/email']) delete require.cache[require.resolve(k)];
  const base = makeSupabaseMock(store);
  const sb = { ...base, from: (tab) => {
    const q = base.from(tab);
    q.insert = (rows) => {
      const liste = (Array.isArray(rows) ? rows : [rows]).map((x, i) => ({ id: `${tab}${(store[tab] || []).length + i + 1}`, ...x }));
      (store[tab] ||= []).push(...liste);
      const res = { data: null, error: null };
      return { select: () => ({ single: async () => ({ data: liste[0], error: null }) }), then: (ok, ko) => Promise.resolve(res).then(ok, ko) };
    };
    return q;
  } };
  require.cache[require.resolve('../lib/supabase')] = { exports: { supabase: sb } };
  require.cache[require.resolve('../lib/audit')] = { exports: { writeAudit: async () => {} } };
  const notifs = [];
  require.cache[require.resolve('../lib/notifications')] = { exports: { creerNotifResident: async (c, r, n) => { notifs.push([r, n.type, n.titre]); }, creerNotifsStaff: async () => {} } };
  require.cache[require.resolve('../lib/email')] = { exports: { sendEmail: async () => {} } };
  const vrai = require('../middleware/auth');
  require.cache[require.resolve('../middleware/auth')] = { exports: { ...vrai,
    auth: (q, s, n) => { q.user = { uid: 'u1' }; n(); },
    campingScope: (q, s, n) => { q.activeCampingId = 'c1'; q.activeRole = 'admin'; q.activePermissions = {}; n(); },
    requireRole: () => (q, s, n) => n() } };
  const app = require('express')(); app.use(require('express').json()); app.use('/m', require('../routes/messages'));
  const srv = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const url = `http://localhost:${srv.address().port}/m`;
  try {
    const sec = await (await fetch(url + '/groupe/secteurs')).json();
    assert.deepEqual(sec, { total: 2, secteurs: [{ secteur: 'A', residents: 1 }, { secteur: 'B', residents: 1 }] });
    const r = await (await fetch(url + '/groupe', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ titre: 'Coupure d’eau', corps: 'De 9 h à 12 h.', secteurs: ['A'], debut: '2026-12-22', fin: '2026-12-22', email: false }) })).json();
    assert.equal(r.destinataires, 1, JSON.stringify(r));
    assert.equal(store.messages.length, 1);
    assert.equal(store.messages[0].resident_id, 'r1');
    assert.match(store.messages[0].corps, /^📢 Coupure d’eau — le 22\/12\/2026/);
    assert.equal(store.annonces.length, 1);
    assert.deepEqual(store.annonces[0].secteurs, ['A']);
    await new Promise((ok) => setTimeout(ok, 50));
    assert.deepEqual(notifs, [['r1', 'annonce', 'Coupure d’eau — le 22/12/2026']]);
    const vide = await fetch(url + '/groupe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ titre: 'T', corps: 'x', secteurs: ['Z'] }) });
    assert.equal(vide.status, 400);
  } finally { srv.close(); }
});
