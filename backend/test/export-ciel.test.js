process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeSupabaseMock } = require('./helpers-mock');

function charger(store) {
  const mock = makeSupabaseMock(store);
  const supPath = require.resolve('../lib/supabase');
  require.cache[supPath] = { id: supPath, filename: supPath, loaded: true, exports: { supabase: mock } };
  for (const m of ['../lib/fiscal', '../lib/ventilation', '../lib/export-compta']) delete require.cache[require.resolve(m)];
  return require('../lib/export-compta');
}

const store = () => ({
  campings: [{ id: 'c1', parametres: {} }],
  residents: [
    { id: 'r1', camping_id: 'c1', nom: 'FOUQUET', prenom: 'Jean-Pierre', compte_comptable: '41106002' },
    { id: 'r2', camping_id: 'c1', nom: 'PICQUE', prenom: 'Sylvie', compte_comptable: '41116041' },
  ],
  moyens_paiement: [
    { camping_id: 'c1', code: 'cheque', libelle: 'Chèques', compte_comptable: null },
    { camping_id: 'c1', code: 'cb', libelle: 'Cartes Bancaires', compte_comptable: null },
  ],
  factures: [
    { id: 'f1', camping_id: 'c1', resident_id: 'r1', numero: 'F-1533', statut: 'emise', date_emission: '2026-12-01', total_ttc: 440,
      lignes: [{ designation: 'Loyer emplacement', quantite: 1, pu_ht: 400, montant_ht: 400, taux_tva: 10 }] },
  ],
  reglements: [
    { id: 'g1', camping_id: 'c1', resident_id: 'r1', mode: 'cheque', montant: 300, date_reglement: '2026-12-03', reference: '7594076', remise_id: 'rem1' },
    { id: 'g2', camping_id: 'c1', resident_id: 'r2', mode: 'cheque', montant: 100, date_reglement: '2026-12-15', reference: '3499148', remise_id: null },
    { id: 'g3', camping_id: 'c1', resident_id: 'r1', mode: 'cb', montant: 140, date_reglement: '2026-12-04' },
  ],
  remises_banque: [{ id: 'rem1', camping_id: 'c1', numero: 'R-2026-004', date_remise: '2026-12-05', statut: 'remise' }],
});

test('EXPORT CIEL — fichier complet : équilibré, 142 car., contrepartie par bordereau de remise', async () => {
  const { exportCompta } = charger(store());
  const { buffer, lignes } = await exportCompta('c1', '2026-12-01', '2026-12-31');
  const txt = buffer.toString('latin1');
  assert.ok(txt.endsWith('\r\n'));
  const ls = txt.split('\r\n').filter(Boolean);
  assert.equal(ls.length, lignes);
  ls.forEach((l) => { assert.equal(l.length, 142, l); assert.equal(l.slice(137), 'O2003'); });

  // Chaque mouvement est équilibré
  const parPiece = {};
  for (const l of ls) {
    const mt = Number(l.slice(71, 84).replace(',', '.'));
    parPiece[l.slice(0, 5)] = (parPiece[l.slice(0, 5)] || 0) + (l[84] === 'D' ? mt : -mt);
  }
  Object.entries(parPiece).forEach(([p, s]) => assert.ok(Math.abs(s) < 0.005, `pièce ${p} déséquilibrée : ${s}`));

  const banque = ls.filter((l) => l.slice(5, 7) === 'BQ' && l.slice(35, 41) === '512001');
  const remise = banque.find((l) => l.slice(46, 71).trim() === 'Remise R-2026-004');
  assert.ok(remise, 'une contrepartie au nom du bordereau');
  assert.equal(remise.slice(7, 15), '20261205', 'à la date de la remise');
  assert.equal(remise.slice(71, 84), '0000000300,00');
  const nonRemis = banque.find((l) => l.slice(46, 71).trim() === 'Paiements 15/12/2026');
  assert.ok(nonRemis, 'le chèque pas encore remis a sa propre contrepartie');
  const facture = ls.find((l) => l.slice(5, 7) === 'VT' && l[84] === 'D');
  assert.equal(facture.slice(23, 35).trim(), '1533', 'n° de facture en pièce');
});
