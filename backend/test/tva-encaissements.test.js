process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeSupabaseMock } = require('./helpers-mock');

function handler(store, version = 1) {
  const supPath = require.resolve('../lib/supabase');
  require.cache[supPath] = { id: supPath, filename: supPath, loaded: true, exports: { supabase: makeSupabaseMock(store, { version }) } };
  delete require.cache[require.resolve('../lib/fiscal')];
  const p = require.resolve('../routes/compta');
  delete require.cache[p];
  const router = require('../routes/compta');
  const layer = router.stack.find((l) => l.route && l.route.path === '/tva-encaissements');
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}
async function appel(store, query, version) {
  let out;
  await handler(store, version)({ activeCampingId: 'c1', query }, { json: (d) => { out = d; }, status() { return this; } });
  return out;
}

const store = () => ({
  residents: [{ id: 'r1', camping_id: 'c1', nom: 'FOUQUET', prenom: 'Jean-Pierre' }],
  factures: [{ id: 'f1', camping_id: 'c1', numero: 'F-1', total_ttc: 320,
    lignes: [{ montant_ht: 200, taux_tva: 10 }, { montant_ht: 100, taux_tva: 0 }, { montant_ht: 0, taux_tva: 20 }] }],
  reglements: [
    { id: 'g1', camping_id: 'c1', resident_id: 'r1', mode: 'cheque', montant: 500, date_reglement: '2026-11-10',
      affectations: [{ reprise_id: 'p1', montant: 100 }, { facture_id: 'f1', montant: 320 }] },
  ],
});

test('TVA ENCAISSEMENTS — ventilation par taux, solde repris hors TVA, reste non lettré à part', async () => {
  const d = await appel(store(), { debut: '2026-11-01', fin: '2026-11-30' });
  assert.equal(d.encaisse, 500);
  assert.equal(d.reprises, 100, 'la part qui solde le report ne paie pas de TVA');
  assert.equal(d.non_ventile, 80);
  assert.equal(d.par_taux[10].ttc, 220);
  assert.equal(d.par_taux[10].tva, 20);
  assert.equal(d.par_taux[0].ttc, 100);
  assert.equal(d.total_tva_exigible, 20);
  assert.equal(d.detail.length, 3);
  assert.equal(d.detail[0].resident, 'FOUQUET Jean-Pierre');
});

test('TVA ENCAISSEMENTS — le non lettré compté au taux choisi (comme « règlements non répartis »)', async () => {
  const d = await appel(store(), { debut: '2026-11-01', fin: '2026-11-30', taux_non_reparti: '10' });
  assert.equal(d.non_ventile, 0);
  assert.equal(d.par_taux[10].ttc, 300);
  assert.equal(d.total_tva_exigible, 27.27);
});

test('TVA ENCAISSEMENTS — la bouteille de gaz payée seule l’est à 20 %, le loyer ensuite à 10 %', async () => {
  const s = {
    residents: [{ id: 'r1', camping_id: 'c1', nom: 'X' }],
    factures: [{ id: 'f1', camping_id: 'c1', numero: 'F-9', total_ttc: 470,
      lignes: [{ designation: 'Loyer', montant_ht: 400, taux_tva: 10 }, { designation: 'Bouteille de gaz', montant_ht: 25, taux_tva: 20 }] }],
    reglements: [
      { id: 'g1', camping_id: 'c1', resident_id: 'r1', mode: 'espece', montant: 30, date_reglement: '2026-11-05',
        affectations: [{ facture_id: 'f1', montant: 30, lignes: [{ index: 1, montant: 30 }] }] },
      { id: 'g2', camping_id: 'c1', resident_id: 'r1', mode: 'cb', montant: 440, date_reglement: '2026-12-05',
        affectations: [{ facture_id: 'f1', montant: 440 }] },
    ],
  };
  const nov = await appel(s, { debut: '2026-11-01', fin: '2026-11-30' });
  assert.deepEqual(Object.keys(nov.par_taux), ['20']);
  assert.equal(nov.par_taux[20].tva, 5);
  assert.equal(nov.detail[0].libelle, 'Bouteille de gaz');
  const dec = await appel(s, { debut: '2026-12-01', fin: '2026-12-31' });
  assert.deepEqual(Object.keys(dec.par_taux), ['10'], 'le reste de la facture, c’est le loyer');
  assert.equal(dec.par_taux[10].tva, 40);
});

test('TVA ENCAISSEMENTS — un mois déclaré ne bouge plus : l’annulation compte en négatif le mois où elle est faite', async () => {
  const f = { id: 'f1', camping_id: 'c1', numero: 'F-1', total_ttc: 110, lignes: [{ montant_ht: 100, taux_tva: 10 }] };
  const annule = { id: 'g1', camping_id: 'c1', resident_id: 'r1', mode: 'cheque', montant: 110, date_reglement: '2026-11-20',
    affectations: [{ facture_id: 'f1', montant: 110 }], annule_at: '2026-12-03T10:00:00Z', annule_le: '2026-12-03' };
  const s = () => ({ residents: [{ id: 'r1', camping_id: 'c1', nom: 'X' }], factures: [f],
    reglements_registre: [annule], reglements: [] });
  const nov = await appel(s(), { debut: '2026-11-01', fin: '2026-11-30' }, 16);
  assert.equal(nov.total_tva_exigible, 10, 'novembre garde la TVA déclarée');
  const dec = await appel(s(), { debut: '2026-12-01', fin: '2026-12-31' }, 16);
  assert.equal(dec.total_tva_exigible, -10, 'décembre la reprend');
  assert.equal(dec.encaisse, -110);
  assert.ok(dec.detail[0].annulation);
});
