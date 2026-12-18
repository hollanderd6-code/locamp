process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { visibleAuLocataire } = require('../lib/factures-visibles');

test('ESPACE LOCATAIRE — un brouillon suit la même règle de dates', () => {
  assert.equal(visibleAuLocataire({ statut: 'brouillon', periode: '2026-12', date_emission: '2026-12-01' }, '2026-12-18'), true);
  assert.equal(visibleAuLocataire({ statut: 'brouillon', periode: '2027-01', date_emission: '2026-12-18' }, '2026-12-18'), false);
});

test('ESPACE LOCATAIRE — la facture de janvier se voit à partir du 1er janvier', () => {
  const f = { statut: 'emise', periode: '2027-01', date_emission: '2026-12-18' };
  assert.equal(visibleAuLocataire(f, '2026-12-18'), false);
  assert.equal(visibleAuLocataire(f, '2026-12-31'), false);
  assert.equal(visibleAuLocataire(f, '2027-01-01'), true);
});

test('ESPACE LOCATAIRE — factures du mois, passées, sans période ou annuelles', () => {
  assert.equal(visibleAuLocataire({ statut: 'emise', periode: '2026-12', date_emission: '2026-12-01' }, '2026-12-18'), true);
  assert.equal(visibleAuLocataire({ statut: 'reglee', periode: '2026-03', date_emission: '2026-03-01' }, '2026-12-18'), true);
  assert.equal(visibleAuLocataire({ statut: 'emise', periode: null, date_emission: '2026-12-10' }, '2026-12-18'), true);
  assert.equal(visibleAuLocataire({ statut: 'emise', periode: null, date_emission: '2026-12-20' }, '2026-12-18'), false);
  assert.equal(visibleAuLocataire({ statut: 'emise', periode: '2027', date_emission: '2026-12-18' }, '2026-12-18'), false);
  assert.equal(visibleAuLocataire({ statut: 'avoir', periode: '2026-11', date_emission: '2026-12-02' }, '2026-12-18'), true);
});
