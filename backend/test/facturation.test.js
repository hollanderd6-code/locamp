process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeTotals, buildLignes, htDepuisTtc } = require('../lib/facturation');

const r2 = (n) => Math.round(n * 100) / 100;

test('htDepuisTtc — dérive le HT depuis un TTC', () => {
  assert.equal(htDepuisTtc(120, 20), 100);      // 120 TTC @20% -> 100 HT
  assert.equal(htDepuisTtc(100, 0), 100);       // 0% -> inchangé
  assert.equal(htDepuisTtc(110, 10), 100);      // @10%
});

test('computeTotals — ligne HT simple, TVA 0%', () => {
  const t = computeTotals([{ designation: 'Loyer', quantite: 1, pu_ht: 300, taux_tva: 0 }]);
  assert.equal(t.total_ht, 300);
  assert.equal(t.total_tva, 0);
  assert.equal(t.total_ttc, 300);
});

test('computeTotals — TVA 20% et quantité', () => {
  const t = computeTotals([{ designation: 'Gaz', quantite: 2, pu_ht: 19.17, taux_tva: 20 }]);
  assert.equal(t.total_ht, 38.34);
  assert.equal(t.total_tva, 7.67);              // 38.34 * 0.20 = 7.668 -> 7.67
  assert.equal(t.total_ttc, 46.01);
});

test('computeTotals — saisie TTC prioritaire, HT dérivé', () => {
  const t = computeTotals([{ designation: 'Forfait', quantite: 1, pu_ttc: 120, taux_tva: 20 }]);
  assert.equal(t.total_ht, 100);                // 120 TTC -> 100 HT
  assert.equal(t.total_tva, 20);
  assert.equal(t.total_ttc, 120);
});

test('computeTotals — multi-taux, TTC = HT + TVA', () => {
  const t = computeTotals([
    { designation: 'Loyer', quantite: 1, pu_ht: 558.35, taux_tva: 0 },
    { designation: 'Charges', quantite: 1, pu_ht: 52.13, taux_tva: 10 },
    { designation: 'Gaz', quantite: 2, pu_ht: 19.17, taux_tva: 20 },
  ]);
  // HT = 558.35 + 52.13 + 38.34 = 648.82
  assert.equal(t.total_ht, 648.82);
  // TVA = 0 + 5.213->5.21 + 7.668->7.67 = 12.88
  assert.equal(t.total_tva, 12.88);
  assert.equal(t.total_ttc, r2(t.total_ht + t.total_tva));
  // invariant fondamental : TTC == HT + TVA
  assert.equal(t.total_ttc, 661.7);
});

test('computeTotals — liste vide', () => {
  const t = computeTotals([]);
  assert.deepEqual([t.total_ht, t.total_tva, t.total_ttc], [0, 0, 0]);
});

test('computeTotals — déduit les nuits depuis les dates', () => {
  const t = computeTotals([{ designation: 'Séjour', quantite: 1, pu_ht: 100, taux_tva: 0, date_debut: '2026-07-01', date_fin: '2026-07-31' }]);
  assert.equal(t.lignes[0].nuits, 30);
});

// ---- buildLignes : prorata ----
const paramsLoyer = { facturation: { tva_taux_loyer: 0 } };

test('buildLignes — mois plein : loyer entier', () => {
  const l = buildLignes({ montant_mensuel: 420, date_debut: '2026-01-01', date_fin: null }, {}, '2026-07', paramsLoyer);
  const t = computeTotals(l);
  assert.equal(t.total_ttc, 420);
  assert.equal(l[0].nuits, 31);
});

test('buildLignes — prorata entrée le 16/07 (16 jours sur 31)', () => {
  const l = buildLignes({ montant_mensuel: 420, date_debut: '2026-07-16', date_fin: null }, {}, '2026-07', paramsLoyer);
  // 420 * 16/31 = 216.774 -> 216.77
  assert.equal(r2(l[0].pu_ttc), 216.77);
  assert.match(l[0].designation, /prorata 16\/31/);
});

test('buildLignes — taxe de séjour ajoutée si active', () => {
  const params = { facturation: { tva_taux_loyer: 0 }, taxe_sejour: { actif: true, tarif_nuit_personne: 0.66 } };
  const l = buildLignes({ montant_mensuel: 300, date_debut: '2026-01-01', date_fin: null }, { foyer: { occupants: 2 } }, '2026-07', params);
  // 2 pers * 31 nuits * 0.66 = 40.92
  const taxe = l.find((x) => /Taxe de séjour/.test(x.designation));
  assert.ok(taxe, 'ligne taxe présente');
  assert.equal(r2(taxe.pu_ht), 40.92);
});

test('buildLignes — pas de loyer si montant nul', () => {
  const l = buildLignes({ montant_mensuel: 0 }, {}, '2026-07', paramsLoyer);
  assert.equal(l.length, 0);
});
// ---- Facture de période vs facture manuelle de la même période ----
const { estFactureDePeriode } = require('../lib/facturation');

test('PÉRIODE — les lignes de la facturation du mois sont marquées', () => {
  const lignes = buildLignes(null, { facturation: { loyer_mensuel: 400 } }, '2026-12', {});
  const t = computeTotals(lignes);
  assert.ok(t.lignes.every((l) => l.origine === 'periodique'));
  assert.equal(estFactureDePeriode({ lignes: t.lignes }, '2026-12'), true);
});

test('PÉRIODE — une facture manuelle de la même période ne bloque pas le loyer', () => {
  const manuelle = computeTotals([{ designation: 'Électricité 120 kWh', quantite: 1, pu_ttc: 46.8, taux_tva: 20 }]);
  assert.equal(estFactureDePeriode({ lignes: manuelle.lignes }, '2026-12'), false);
});

test('PÉRIODE — une facture du mois émise avant le marqueur est reconnue', () => {
  const ancienne = [{ designation: 'Loyer emplacement — Décembre 2026', quantite: 1, pu_ht: 400 }];
  assert.equal(estFactureDePeriode({ lignes: ancienne }, '2026-12'), true);
});

// --- Tarif du camping, selon le foyer ---
const { resoudreFacturation } = require('../lib/facturation');
const TARIF = {
  actif: true, loyer: 374, tva: 10,
  lignes: [{ designation: 'Forfait Confort', pu_ttc: 3.05 }, { designation: 'Redevance ordures ménagères', pu_ttc: 17.5 }],
  supplements: { adulte: 63.5, enfant: 27, animal: 9.5 },
};
const totalMois = (resident) => {
  const r = { emplacement_id: 'e1', ...resident };
  r.facturation = resoudreFacturation(r, { meta: {} }, { tarif_mensuel: TARIF });
  return computeTotals(buildLignes(null, r, '2027-01', {}));
};

test('tarif du camping : une personne = parcelle + forfait + ordures, TVA 10 %', () => {
  const t = totalMois({ foyer: {} });
  assert.equal(t.total_ttc, 394.55);
  assert.deepEqual(t.lignes.map((l) => l.taux_tva), [10, 10, 10]);
});

test('tarif du camping : 2 adultes, 1 enfant, 2 animaux', () => {
  const t = totalMois({ foyer: { adultes: 2, enfants: 1, animaux: 2 } });
  assert.equal(t.total_ttc, 394.55 + 63.5 + 27 + 19);
  const animal = t.lignes.find((l) => l.designation.startsWith('Animal'));
  assert.equal(animal.quantite, 2);
});

test('tarif du camping : un tarif propre au résident reste prioritaire', () => {
  const t = totalMois({ foyer: { adultes: 3 }, facturation: { loyer_mensuel: 300, lignes: [] } });
  assert.equal(t.total_ttc, 300);
});

test('tarif du camping : sans emplacement ou tarif inactif, rien', () => {
  const r = { foyer: {} };
  assert.deepEqual(resoudreFacturation(r, null, { tarif_mensuel: TARIF }), {});
  const r2 = { emplacement_id: 'e1', foyer: {} };
  assert.deepEqual(resoudreFacturation(r2, { meta: {} }, { tarif_mensuel: { ...TARIF, actif: false } }), {});
});

// --- Taxe de séjour : adultes du foyer, nuits du mois modifiables ---
const PARAM_TS = { taxe_sejour: { actif: true, tarif_nuit_personne: 0.5 } };
const ligneTaxe = (foyer) => buildLignes(null, { foyer, facturation: { loyer_mensuel: 374 } }, '2027-01', PARAM_TS)
  .find((l) => l.designation.startsWith('Taxe de séjour'));

test('taxe de séjour : adultes × toutes les nuits du mois par défaut', () => {
  const l = ligneTaxe({ adultes: 2, enfants: 1 });
  assert.equal(l.pu_ht, 31);   // 0,50 × 2 × 31
  assert.match(l.designation, /2 pers\. × 31 nuits/);
});

test('taxe de séjour : nuits saisies pour le mois (absence)', () => {
  const l = ligneTaxe({ adultes: 1, nuits: { '2027-01': 10, '2027-02': 3 } });
  assert.equal(l.pu_ht, 5);
  assert.match(l.designation, /1 pers\. × 10 nuits/);
});

test('taxe de séjour : 0 nuit, pas de ligne', () => {
  assert.equal(ligneTaxe({ adultes: 2, nuits: { '2027-01': 0 } }), undefined);
});

// --- Forfait annuel (tarif particulier) ---
const ANNUEL = { periodicite: 'annuel', mois_annuel: 1, loyer_mensuel: 4200, loyer_tva: 10,
  lignes: [{ designation: 'Redevance ordures ménagères', pu_ttc: 210, taux_tva: 10 }] };

test('forfait annuel : facturé le mois choisi, pour l\'année, taxe de séjour comprise', () => {
  const l = buildLignes(null, { foyer: { adultes: 2 }, facturation: ANNUEL }, '2027-01', { taxe_sejour: { actif: true, tarif_nuit_personne: 0.5 } });
  const t = computeTotals(l);
  assert.equal(t.total_ttc, 4200 + 210 + 365);   // taxe : 0,50 × 2 × 365
  assert.match(l[0].designation, /Forfait annuel — janvier 2027 à décembre 2027/);
});

test('forfait annuel : rien les autres mois', () => {
  assert.deepEqual(buildLignes(null, { foyer: {}, facturation: ANNUEL }, '2027-02', { taxe_sejour: { actif: true, tarif_nuit_personne: 0.5 } }), []);
});

test('forfait annuel : prioritaire sur le tarif du camping', () => {
  const r = { emplacement_id: 'e1', foyer: {}, facturation: ANNUEL };
  assert.equal(resoudreFacturation(r, { meta: {} }, { tarif_mensuel: TARIF }).periodicite, 'annuel');
});

const { nomFichierFacture } = require('../lib/facturation');
test('nom du fichier PDF : numéro de facture, avoir, proforma', () => {
  assert.equal(nomFichierFacture({ statut: 'emise', numero: 'F-2027-0001' }), 'Facture F-2027-0001.pdf');
  assert.equal(nomFichierFacture({ statut: 'avoir', numero: 'A-2027/3' }), 'Avoir A-2027-3.pdf');
  assert.equal(nomFichierFacture({ statut: 'brouillon', periode: '2027-01' }, { nom: 'Dupont', prenom: 'Marie' }), 'Proforma Dupont Marie janvier 2027.pdf');
  assert.equal(nomFichierFacture({ statut: 'brouillon', periode: '2027-02' }, { nom: 'Lefèvre' }), 'Proforma Lefevre fevrier 2027.pdf');
});

test('PDF : SIRET lisible, n° de proforma, pied de page légal', () => {
  const { fmtSiret, refProforma, piedLegal } = require('../lib/pdf');
  assert.equal(fmtSiret('50453771300035'), '504 537 713 00035');
  assert.equal(fmtSiret('504537713'), '504 537 713');
  assert.equal(refProforma({ periode: '2027-01' }, { emplacement: '106' }), 'PRO-202701-106');
  assert.equal(refProforma({ date_emission: '2026-12-17' }, {}), 'PRO-20261217');
  const p = piedLegal({ raison_sociale: 'SAS X', adresse: '1 rue A 95270 Asnières', siret: '50453771300035', tva: 'FR28504537713' },
    { mentions_societe: 'SAS au capital de 200 000 €', code_naf: '5530Z', regime_tva: 'TVA acquittée sur les encaissements' });
  assert.equal(p.length, 3);
  assert.match(p[0], /Asnières, France$/);
  assert.match(p[1], /SIRET 504 537 713 00035 .*TVA intracom\. FR28504537713/);
  assert.match(p[2], /Code NAF 5530Z .*encaissements/);
});
