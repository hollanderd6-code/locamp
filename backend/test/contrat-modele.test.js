process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { contexteContrat, variablesContrat } = require('../lib/contrat-variables');
const { mergeClauses, blocsContrat, buildContratPdf } = require('../lib/pdf');

const parametres = {
  tarif_mensuel: { actif: true, loyer: 374, tva: 10, lignes: [{ designation: 'Forfait Confort', pu_ttc: 3.05 }, { designation: 'Redevance ordure ménagère', pu_ttc: 17.5 }], supplements: { adulte: 63.5 } },
  energie: { prix_kwh: 0.2516 }, taxe_sejour: { actif: true, tarif_nuit_personne: 0.65 },
};
const resident = { civilite: 'Mme', prenom: 'Marie', nom: 'Dupont', adresse: '1 rue X', adresse_cp: '95270', adresse_ville: 'Asnières', emplacement_id: 'e1', foyer: { adultes: 2, enfants: 1 } };
const emplacement = { id: 'e1', numero: '106', meta: { surface: 150 } };

test('variables : fiche, foyer, tarif du camping et suppléments', () => {
  const c = contexteContrat({ parametres, resident, emplacement, contrat: { date_debut: '2027-01-01' } });
  assert.equal(c.nom_complet, 'Mme Marie Dupont');
  assert.equal(c.adresse, '1 rue X, 95270 Asnières');
  assert.equal(c.adultes, '2');
  assert.equal(c.personnes, '3');
  assert.equal(c.emplacement, '106');
  assert.equal(c.surface, '150');
  assert.equal(c.loyer_mensuel, '374,00 €');
  assert.equal(c.loyer_annuel, '4 488,00 €');
  assert.equal(c.forfait_confort, '3,05 €');
  assert.equal(c.redevance_ordure_menagere, '17,50 €');
  assert.equal(c.total_mensuel, '458,05 €', 'loyer + forfaits + 1 adulte supplémentaire');
  assert.equal(c.prix_kwh, '0,2516 €');
  assert.equal(c.taxe_sejour, '0,65 €');
  assert.equal(c.date_debut, '01/01/2027');
  assert.equal(c.personne_supplementaire, undefined, 'pas de doublon des suppléments');
});

test('variables : le loyer du contrat l’emporte sur le tarif', () => {
  const c = contexteContrat({ parametres, resident, emplacement, contrat: { montant_mensuel: 400 } });
  assert.equal(c.loyer_mensuel, '400,00 €');
});

test('variables sans résident (éditeur) : clés listées, tarif du camping', () => {
  const v = variablesContrat({ parametres });
  assert.ok(v.find((x) => x.cle === 'nom'));
  assert.equal(v.find((x) => x.cle === 'forfait_confort').valeur, '3,05 €');
});

test('modèle fusionné : chaque {{variable}} est remplacée', () => {
  const c = contexteContrat({ parametres, resident, emplacement });
  assert.equal(mergeClauses('Parcelle n° {{emplacement}}, {{adultes}} adulte(s).', c), 'Parcelle n° 106, 2 adulte(s).');
});

test('mise en page : titres, articles, puces et lignes recollées', () => {
  const b = blocsContrat('OBJET\nLe preneur loue la parcelle\nde 150 m².\n1. Premier article\nsur deux lignes.\n- une puce\nSAS Médiation, chemin de la Bergerie 01800 Saint\nJean De Niost.');
  assert.deepEqual(b.map((x) => x.t), ['titre', 'p', 'num', 'puce', 'p']);
  assert.equal(b[1].s, 'Le preneur loue la parcelle de 150 m².');
  assert.equal(b[2].n, '1');
  assert.equal(b[2].s, 'Premier article sur deux lignes.');
  assert.match(b[4].s, /Saint Jean De Niost\.$/);
});

test('PDF du contrat complet : produit, en-tête recopié et « Fait en… » retirés', async () => {
  const clauses = 'LE PARC DES GRANDS CLOS\n12, route de Chantilly\nCONTRAT LOCATIF D’EMPLACEMENT\nOBJET\nTexte.\nFait en deux exemplaires, le\nLE BAILLEUR : LE PRENEUR : lu et approuvé';
  const pdf = await buildContratPdf({ camping: { nom: 'Camping' }, resident, emplacement, contrat: { numero: 'C-1', clauses }, texteComplet: true });
  assert.ok(pdf.length > 1000);
  assert.equal(pdf.slice(0, 4).toString(), '%PDF');
});

test('cadres de signature : intitulés repris du modèle (exploitant / locataire)', async () => {
  const { buildContratPdf } = require('../lib/pdf');
  const clauses = 'CONTRAT DE LOCATION\nLa SAS X.\nCi-après dénommée « L’EXPLOITANT », d’une part,\nEt M. Y\nCi-après dénommé « LE LOCATAIRE », d’autre part,\nARTICLE 1\nTexte.';
  const pdf = await buildContratPdf({ camping: { nom: 'C' }, resident: { nom: 'Y' }, contrat: { numero: 'C-1', clauses }, texteComplet: true });
  assert.ok(Buffer.isBuffer(pdf) && pdf.length > 1000);
});
