process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeSupabaseMock } = require('./helpers-mock');

// Relevé de compteur -> charge posée sur le brouillon, puis retirée pour correction.
function charger(store) {
  const supPath = require.resolve('../lib/supabase');
  require.cache[supPath] = { id: supPath, filename: supPath, loaded: true, exports: { supabase: makeSupabaseMock(store) } };
  const fPath = require.resolve('../lib/facturation');
  delete require.cache[fPath];
  const lib = require('../lib/facturation');
  return lib;
}

function store() {
  return {
    factures: [{ id: 'f1', camping_id: 'c1', resident_id: 'r1', statut: 'brouillon', created_at: '2026-12-17',
      lignes: [{ designation: 'Loyer', quantite: 1, pu_ht: 340, pu_ttc: 374, taux_tva: 10, montant_ht: 340, origine: 'periodique' }],
      total_ht: 340, total_tva: 34, total_ttc: 374 }],
    prestations: [{ id: 'p1', camping_id: 'c1', resident_id: 'r1', type: 'charge', statut: 'en_cours', facture_id: null,
      designation: 'Charges [1200›1350|150 kWh]', quantite: 150, pu_ht: 0.2, taux_tva: 20, montant_ttc: 36, date_debut: '2026-12-01', date_fin: '2027-01-31' }],
  };
}

test('une charge s\'ajoute au brouillon du résident, totaux à jour', async () => {
  const s = store();
  const lib = charger(s);
  lib.genererPdfFacture = async () => null;
  const f = await lib.brouillonDuResident('c1', 'r1');
  assert.equal(f.id, 'f1');
  const maj = await lib.ajouterPrestationsAuBrouillon('c1', f, [s.prestations[0]]);
  assert.equal(maj.lignes.length, 2);
  assert.equal(maj.lignes[1].prestation_id, 'p1');
  assert.equal(maj.total_ttc, 410);
  assert.equal(maj.lignes[0].montant_ht, 340, 'la ligne existante garde son montant');
  assert.equal(s.prestations[0].statut, 'facturee');
  assert.equal(s.prestations[0].facture_id, 'f1');
});

test('retirer la charge du brouillon remet le brouillon et la charge comme avant', async () => {
  const s = store();
  const lib = charger(s);
  await lib.ajouterPrestationsAuBrouillon('c1', s.factures[0], [s.prestations[0]]);
  const fid = await lib.retirerPrestationDuBrouillon('c1', 'p1');
  assert.equal(fid, 'f1');
  assert.equal(s.factures[0].lignes.length, 1);
  assert.equal(s.factures[0].total_ttc, 374);
  assert.equal(s.factures[0].total_ht, 340);
  assert.equal(s.factures[0].total_tva, 34);
  assert.equal(s.prestations[0].statut, 'en_cours');
  assert.equal(s.prestations[0].facture_id, null);
});

test('une facture émise n\'est jamais touchée', async () => {
  const s = store();
  const lib = charger(s);
  await lib.ajouterPrestationsAuBrouillon('c1', s.factures[0], [s.prestations[0]]);
  s.factures[0].statut = 'emise';
  assert.equal(await lib.retirerPrestationDuBrouillon('c1', 'p1'), null);
  assert.equal(s.factures[0].lignes.length, 2);
  assert.equal(await lib.brouillonDuResident('c1', 'r1'), null);
});

test('computeTotals garde le repère de la charge', () => {
  const { computeTotals } = require('../lib/facturation');
  const t = computeTotals([{ designation: 'x', quantite: 1, pu_ttc: 12, taux_tva: 20, prestation_id: 'p9' }]);
  assert.equal(t.lignes[0].prestation_id, 'p9');
});
