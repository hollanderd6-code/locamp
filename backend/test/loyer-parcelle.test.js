'use strict';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resoudreFacturation, facturationDepuisTarif, loyerParcelle } = require('../lib/facturation');

const tarif = { actif: true, tva: 10, loyer: 374, lignes: [{ designation: 'Forfait Confort', pu_ttc: 3.05 }], supplements: { adulte: 63.5 } };
const res = { emplacement_id: 'e1', foyer: { adultes: 2 } };

test('loyer de la parcelle : remplace le prix du tarif, garde forfaits et suppléments', () => {
  const f = resoudreFacturation(res, { loyer_base: 620 }, { tarif_mensuel: tarif });
  assert.equal(f.loyer_mensuel, 620);
  assert.equal(f._loyer_parcelle, true);
  assert.deepEqual(f.lignes.map((l) => l.designation), ['Forfait Confort', 'Personne supplémentaire']);
});

test('parcelle sans loyer : tarif du camping inchangé', () => {
  const f = resoudreFacturation(res, { loyer_base: 0 }, { tarif_mensuel: tarif });
  assert.equal(f.loyer_mensuel, 374);
  assert.equal(f._loyer_parcelle, undefined);
});

test('loyer de parcelle sans tarif du camping actif : loyer seul, TVA 10 %', () => {
  const f = facturationDepuisTarif(null, res, { loyer_base: 550 });
  assert.equal(f.loyer_mensuel, 550);
  assert.equal(f.loyer_tva, 10);
  assert.deepEqual(f.lignes, []);
});

test('tarif particulier du résident : prioritaire sur le loyer de la parcelle', () => {
  const f = resoudreFacturation({ ...res, facturation: { loyer_mensuel: 300, lignes: [] } }, { loyer_base: 620 }, { tarif_mensuel: tarif });
  assert.equal(f.loyer_mensuel, 300);
});

test('loyerParcelle : arrondi au centime, 0 si vide', () => {
  assert.equal(loyerParcelle({ loyer_base: '602.004' }), 602);
  assert.equal(loyerParcelle({ loyer_base: null }), 0);
  assert.equal(loyerParcelle(null), 0);
});

test('ligne « par personne » : × occupants (adultes + enfants), tarif sans prix unique', () => {
  const t = { actif: true, tva: 10, loyer: 0, supplements: {}, lignes: [
    { designation: 'Forfait confort', pu_ttc: 6 },
    { designation: 'Provision charges eau', pu_ttc: 7.2, par_personne: true },
    { designation: 'Redevance OM', pu_ttc: 17.5 },
  ] };
  const f = resoudreFacturation({ emplacement_id: 'e1', foyer: { adultes: 2, enfants: 1 } }, { loyer_base: 620 }, { tarif_mensuel: t });
  assert.equal(f.loyer_mensuel, 620);
  assert.deepEqual(f.lignes.map((l) => [l.designation, l.quantite, l.pu_ttc]),
    [['Forfait confort', 1, 6], ['Provision charges eau', 3, 7.2], ['Redevance OM', 1, 17.5]]);
  // parcelle sans loyer et tarif sans prix : rien de facturé automatiquement
  assert.equal(facturationDepuisTarif(t, { foyer: {} }, { loyer_base: 0 }), null);
});
