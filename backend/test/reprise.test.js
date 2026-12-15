process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeSupabaseMock } = require('./helpers-mock');

// Soldes de reprise (db/22) : la dette d'avant Locamp est remboursée en premier,
// mais seulement par un paiement daté d'après l'arrêté du solde.
function charger(store) {
  const supPath = require.resolve('../lib/supabase');
  require.cache[supPath] = { id: supPath, filename: supPath, loaded: true, exports: { supabase: makeSupabaseMock(store) } };
  for (const m of ['../lib/reprise', '../lib/paiement', '../lib/relances', '../lib/notifications', '../lib/email']) {
    delete require.cache[require.resolve(m)];
  }
  return { ...require('../lib/paiement'), ...require('../lib/relances') };
}

const facture = { id: 'f1', camping_id: 'c1', resident_id: 'r1', total_ttc: 100, montant_regle: 0, statut: 'emise', date_emission: '2027-01-05' };
const reprise = (montant) => ({ id: 'p1', camping_id: 'c1', resident_id: 'r1', montant, date_reprise: '2026-12-31', libelle: null });

test('reprise débitrice — remboursée avant les factures', async () => {
  const { autoAffectations } = charger({ factures: [facture], soldes_reprise: [reprise(80)], reglements: [] });
  const aff = await autoAffectations('c1', 'r1', 150, '2027-01-10');
  assert.deepEqual(aff, [{ reprise_id: 'p1', montant: 80 }, { facture_id: 'f1', montant: 70 }]);
});

test('reprise débitrice — seul le reste dû est imputé', async () => {
  const { autoAffectations } = charger({
    factures: [facture], soldes_reprise: [reprise(80)],
    reglements: [{ id: 'g0', camping_id: 'c1', resident_id: 'r1', montant: 50, affectations: [{ reprise_id: 'p1', montant: 50 }] }],
  });
  const aff = await autoAffectations('c1', 'r1', 100, '2027-01-10');
  assert.deepEqual(aff, [{ reprise_id: 'p1', montant: 30 }, { facture_id: 'f1', montant: 70 }]);
});

test('reprise — un paiement daté d\'avant l\'arrêté ne la rembourse pas', async () => {
  const { autoAffectations } = charger({ factures: [facture], soldes_reprise: [reprise(80)], reglements: [] });
  const aff = await autoAffectations('c1', 'r1', 50, '2026-12-20');
  assert.deepEqual(aff, [{ facture_id: 'f1', montant: 50 }]);
});

test('reprise créditrice — rien à rembourser, mais l\'avance éteint les impayés', async () => {
  const store = { factures: [facture], soldes_reprise: [reprise(-30)], reglements: [], campings: [{ id: 'c1', parametres: {} }] };
  const { autoAffectations, listImpayes } = charger(store);
  assert.deepEqual(await autoAffectations('c1', 'r1', 20, '2027-01-10'), [{ facture_id: 'f1', montant: 20 }]);
  const imp = await listImpayes('c1');
  assert.equal(imp.total_du, 70);   // 100 dus − 30 d'avance
});

test('impayés — une reprise débitrice non réglée y figure, signalée', async () => {
  const store = { factures: [], soldes_reprise: [reprise(80)], reglements: [], campings: [{ id: 'c1', parametres: {} }] };
  const { listImpayes } = charger(store);
  const imp = await listImpayes('c1');
  assert.equal(imp.impayes.length, 1);
  assert.equal(imp.impayes[0].reprise, true);
  assert.equal(imp.impayes[0].reste, 80);
});
