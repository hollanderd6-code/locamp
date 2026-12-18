const test = require('node:test');
const assert = require('node:assert/strict');
const { lireReleve, lireMontant, lireDate, empreintes, proposer } = require('../lib/releve-bancaire');

test('RELEVÉ — montants et dates au format des banques', () => {
  assert.equal(lireMontant('1 234,56'), 1234.56);
  assert.equal(lireMontant('-1.234,56'), -1234.56);
  assert.equal(lireMontant('1,234.56'), 1234.56);
  assert.equal(lireMontant('380,80 €'), 380.8);
  assert.equal(lireMontant(''), null);
  assert.equal(lireDate('05/12/2026'), '2026-12-05');
  assert.equal(lireDate('5-12-26'), '2026-12-05');
  assert.equal(lireDate('20261205120000'), '2026-12-05');
});

test('RELEVÉ — CSV type CIC (Débit / Crédit séparés, lignes d’en-tête avant)', () => {
  const csv = 'Compte courant;FR76...\n\nDate;Date de valeur;Débit;Crédit;Libellé;Solde\n'
    + '05/12/2026;05/12/2026;;3210,83;REMISE CHEQUES 0000004;12 000,00\n'
    + '06/12/2026;06/12/2026;-45,50;;PRLV SEPA EDF;11 954,50\n'
    + '07/12/2026;07/12/2026;;"1 000,00";VIR SEPA MARQUES SEBASTIEN;12 954,50\n';
  const { lignes, erreur } = lireReleve(csv);
  assert.equal(erreur, null);
  assert.deepEqual(lignes.map((l) => [l.date_operation, l.montant]), [['2026-12-05', 3210.83], ['2026-12-06', -45.5], ['2026-12-07', 1000]]);
  assert.equal(lignes[2].libelle, 'VIR SEPA MARQUES SEBASTIEN');
});

test('RELEVÉ — CSV à colonne Montant unique, et OFX', () => {
  const a = lireReleve('Date opération,Libellé,Montant\n2026-12-05,CB TPE 123,"152,40"\n2026-12-06,FRAIS,-3.20\n');
  assert.deepEqual(a.lignes.map((l) => l.montant), [152.4, -3.2]);
  const ofx = '<OFX><BANKTRANLIST><STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261207<TRNAMT>1000.00<NAME>VIR MARQUES<MEMO>LOYER DEC</STMTTRN></BANKTRANLIST></OFX>';
  const b = lireReleve(ofx);
  assert.deepEqual(b.lignes, [{ date_operation: '2026-12-07', libelle: 'VIR MARQUES LOYER DEC', montant: 1000 }]);
  assert.match(lireReleve('a;b\n1;2').erreur, /En-têtes introuvables/);
});

test('RELEVÉ — deux lignes identiques le même jour restent deux lignes', () => {
  const e = empreintes([{ date_operation: '2026-12-05', libelle: 'CB', montant: 5 }, { date_operation: '2026-12-05', libelle: 'CB', montant: 5 }]);
  assert.notEqual(e[0].empreinte, e[1].empreinte);
});

test('POINTAGE — remise, virement au nom du client, lot de cartes', () => {
  const ctx = {
    remises: [{ id: 'rem1', numero: 'R-2026-004', date_remise: '2026-12-03', total: 3210.83 }],
    reglements: [
      { id: 'v1', resident_id: 'r1', mode: 'virement', type: 'virement', montant: 1000, date_reglement: '2026-12-05' },
      { id: 'v2', resident_id: 'r2', mode: 'virement', type: 'virement', montant: 1000, date_reglement: '2026-12-06' },
      { id: 'c1', resident_id: 'r1', mode: 'cb', type: 'carte', montant: 100, date_reglement: '2026-12-08' },
      { id: 'c2', resident_id: 'r2', mode: 'cb', type: 'carte', montant: 52.4, date_reglement: '2026-12-08' },
      { id: 'ch', resident_id: 'r2', mode: 'cheque', type: 'cheque', remisable: true, montant: 1000, date_reglement: '2026-12-05' },
    ],
    nomDe: (id) => ({ r1: 'MARQUES Sébastien', r2: 'PICQUE Sylvie' }[id]),
  };
  assert.equal(proposer({ date_operation: '2026-12-05', libelle: 'REMISE CHEQUES', montant: 3210.83 }, ctx)[0].ids[0], 'rem1');
  const vir = proposer({ date_operation: '2026-12-07', libelle: 'VIR SEPA MARQUES SEBASTIEN', montant: 1000 }, ctx);
  assert.deepEqual(vir.map((p) => p.ids[0]), ['v1', 'v2'], 'le virement au nom du client passe devant ; le chèque n’est jamais proposé');
  const cb = proposer({ date_operation: '2026-12-09', libelle: 'REMISE CB 0012', montant: 152.4 }, ctx);
  assert.deepEqual(cb[0].ids.sort(), ['c1', 'c2']);
  assert.deepEqual(proposer({ date_operation: '2026-12-09', libelle: 'FRAIS', montant: -3 }, ctx), []);
  assert.deepEqual(proposer({ date_operation: '2026-12-07', libelle: 'X', montant: 1000 }, { ...ctx, dejaPointes: new Set(['v1', 'v2']) }), []);
});
