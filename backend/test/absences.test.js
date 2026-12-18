const test = require('node:test');
const assert = require('node:assert/strict');
const { nuitsParMois, totalNuits, verifierDeclaration, appliquerAbsence } = require('../lib/absences');

const SIG = 'data:image/png;base64,iVBORw0KGgo=';

test('ABSENCE — nuits comptées dans le mois de leur date (retour = nuit au camping)', () => {
  assert.deepEqual(nuitsParMois('2026-12-10', '2026-12-15'), { '2026-12': 5 });
  assert.deepEqual(nuitsParMois('2026-12-28', '2027-01-04'), { '2026-12': 4, '2027-01': 3 });
  assert.equal(totalNuits('2027-02-01', '2027-03-01'), 28);
  assert.deepEqual(nuitsParMois('2026-12-15', '2026-12-15'), {});
});

test('ABSENCE — saisie vérifiée : dates, durée, ancienneté, signature obligatoire', () => {
  const ok = { date_depart: '2026-12-10', date_retour: '2026-12-15', signature_png: SIG };
  assert.equal(verifierDeclaration(ok, '2026-12-18'), null);
  assert.match(verifierDeclaration({ ...ok, date_retour: '2026-12-10' }, '2026-12-18'), /après/);
  assert.match(verifierDeclaration({ ...ok, signature_png: '' }, '2026-12-18'), /signature est obligatoire/);
  assert.match(verifierDeclaration({ ...ok, date_depart: '2025-06-01', date_retour: '2025-06-10' }, '2026-12-18'), /trop ancienne/);
  assert.match(verifierDeclaration({ ...ok, date_retour: '2028-01-01' }, '2026-12-18'), /au plus un an/);
});

test('ABSENCE — accepter retire les nuits de ce qui est compté, sans descendre sous zéro', () => {
  const actuelles = (p) => ({ '2026-12': 31, '2027-01': 2 }[p]);
  const { nuits, ajustements } = appliquerAbsence({ '2026-12': 4, '2027-01': 3 }, actuelles);
  assert.deepEqual(nuits, { '2026-12': 27, '2027-01': 0 });
  assert.deepEqual(ajustements, { '2026-12': 4, '2027-01': 2 }, 'on ne retire que ce qui était compté');
});

test('ABSENCE — routes gestion : accepter puis rouvrir remet les nuits', async () => {
  const { makeSupabaseMock } = require('./helpers-mock');
  const store = {
    residents: [{ id: 'r1', camping_id: 'c1', nom: 'MARQUES', foyer: { adultes: 2, nuits: { '2026-12': 20 } } }],
    absences_declarees: [{ id: 'a1', camping_id: 'c1', resident_id: 'r1', date_depart: '2026-12-28', date_retour: '2027-01-04', nuits: 7, statut: 'envoyee', ajustements: {} }],
    factures: [{ id: 'f1', camping_id: 'c1', resident_id: 'r1', periode: '2026-12', statut: 'brouillon', numero: null }],
    audit_log: [], notifications: [],
  };
  for (const k of ['../lib/supabase', '../routes/absences', '../lib/audit', '../middleware/auth', '../lib/notifications']) delete require.cache[require.resolve(k)];
  require.cache[require.resolve('../lib/supabase')] = { exports: { supabase: makeSupabaseMock(store) } };
  require.cache[require.resolve('../lib/audit')] = { exports: { writeAudit: async () => {} } };
  require.cache[require.resolve('../lib/notifications')] = { exports: { creerNotifResident: async () => {}, creerNotifsStaff: async () => {} } };
  const vrai = require('../middleware/auth');
  require.cache[require.resolve('../middleware/auth')] = { exports: { ...vrai,
    auth: (q, s, n) => { q.user = { uid: 'u1' }; n(); },
    campingScope: (q, s, n) => { q.activeCampingId = 'c1'; q.activeRole = 'gestionnaire'; q.activePermissions = {}; n(); } } };
  const router = require('../routes/absences');
  const app = require('express')(); app.use(require('express').json()); app.use('/a', router);
  const srv = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const url = `http://localhost:${srv.address().port}/a`;
  try {
    const r = await (await fetch(url + '/a1/accepter', { method: 'POST' })).json();
    assert.deepEqual(store.residents[0].foyer.nuits, { '2026-12': 16, '2027-01': 28 });
    assert.equal(r.factures.length, 1, 'le brouillon de décembre est signalé');
    assert.equal(store.absences_declarees[0].statut, 'acceptee');
    await fetch(url + '/a1/rouvrir', { method: 'POST' });
    assert.deepEqual(store.residents[0].foyer.nuits, { '2026-12': 20 }, 'janvier revient à « tout le mois »');
    assert.equal(store.absences_declarees[0].statut, 'envoyee');
    const ref = await fetch(url + '/a1/refuser', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(ref.status, 400, 'un refus doit être motivé');
  } finally { srv.close(); }
});
