const test = require('node:test');
const assert = require('node:assert/strict');
const { etatLignes, verifierLignes } = require('../lib/lignes-paiement');

const f = { id: 'f1', numero: 'F-9', total_ttc: 470,
  lignes: [{ designation: 'Loyer', montant_ht: 400, taux_tva: 10 }, { designation: 'Bouteille de gaz', montant_ht: 25, taux_tva: 20 }] };

test('LIGNES — reste par ligne : payé précisément, puis paiements sans précision au prorata', () => {
  let e = etatLignes(f, []);
  assert.deepEqual(e.map((l) => l.reste), [440, 30]);
  e = etatLignes(f, [{ facture_id: 'f1', montant: 30, lignes: [{ index: 1, montant: 30 }] }]);
  assert.deepEqual(e.map((l) => l.reste), [440, 0], 'la bouteille est payée, le loyer reste dû');
  e = etatLignes(f, [{ facture_id: 'f1', montant: 235 }]);
  assert.deepEqual(e.map((l) => l.reste), [220, 15], 'un paiement global se répartit au prorata');
});

test('LIGNES — contrôles : pas plus que le reste de la ligne, détail cohérent', () => {
  assert.equal(verifierLignes(f, { facture_id: 'f1', montant: 30, lignes: [{ index: 1, montant: 30 }] }, []), null);
  assert.match(verifierLignes(f, { facture_id: 'f1', montant: 40, lignes: [{ index: 1, montant: 40 }] }, []), /reste 30,00/);
  assert.match(verifierLignes(f, { facture_id: 'f1', montant: 50, lignes: [{ index: 1, montant: 30 }] }, []), /ne correspond pas/);
  assert.match(verifierLignes(f, { facture_id: 'f1', montant: 10, lignes: [{ index: 7, montant: 10 }] }, []), /introuvable/);
  const deja = [{ facture_id: 'f1', montant: 30, lignes: [{ index: 1, montant: 30 }] }];
  assert.match(verifierLignes(f, { facture_id: 'f1', montant: 5, lignes: [{ index: 1, montant: 5 }] }, deja), /reste 0,00/);
});
