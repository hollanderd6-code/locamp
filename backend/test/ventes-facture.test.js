// Vente d'équipe « paiement plus tard » portée sur la facture du résident.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeSupabaseMock } = require('./helpers-mock');

const C = 'c1';
const VENTE = () => ({ id: 'v1', camping_id: C, resident_id: 'r1', produit_nom: 'Gaz', quantite: 2, prix_unitaire: 46, montant: 92,
  mode_paiement: 'plus_tard', created_at: '2026-12-23T23:30:00Z', annulee_at: null, prestation_id: null });

function monter({ brouillon = false, statutFacture = 'brouillon', lienCasse = false } = {}) {
  const store = {
    equipe_ventes: [VENTE()], prestations: [],
    factures: brouillon ? [{ id: 'f1', camping_id: C, resident_id: 'r1', statut: statutFacture, numero: 'F-2027-0001', created_at: '2026-12-01',
      lignes: [{ designation: 'Loyer', montant_ht: 500, montant_ttc: 550 }], total_ht: 500, total_tva: 50, total_ttc: 550 }] : [],
  };
  const mock = makeSupabaseMock(store);
  const base = mock.from;
  mock.from = (t) => {
    const q = base(t);
    q.insert = (row) => { const r = { id: `${t}-${store[t].length + 1}`, statut: 'en_cours', facture_id: null, ...row }; store[t].push(r);
      return { select: () => ({ single: async () => ({ data: { ...r }, error: null }) }) }; };
    q.delete = () => { const f = []; const u = { eq: (k, v) => { f.push([k, v]); return u; },
      then: (ok) => { store[t] = store[t].filter((r) => !f.every(([k, v]) => r[k] === v)); return Promise.resolve({ error: null }).then(ok); } }; return u; };
    if (lienCasse && t === 'equipe_ventes') q.update = () => { const u = { eq: () => u, then: (ok) => Promise.resolve({ error: { message: 'panne' } }).then(ok) }; return u; };
    return q;
  };
  const p = require.resolve('../lib/supabase');
  require.cache[p] = { id: p, filename: p, loaded: true, exports: { supabase: mock } };
  for (const m of ['../lib/facturation', '../lib/ventes-facture']) delete require.cache[require.resolve(m)];
  return { store, lib: require('../lib/ventes-facture') };
}

test('sans brouillon : prestation en cours à 20 %, reprise à la prochaine facture', async () => {
  const { store, lib } = monter();
  assert.equal(await lib.porterSurFacture(C, store.equipe_ventes[0]), true);
  const [p] = store.prestations;
  assert.equal(p.type, 'vente'); assert.equal(p.statut, 'en_cours'); assert.equal(p.quantite, 2);
  assert.equal(p.montant_ttc, 92); assert.equal(p.montant_ht, 76.67); assert.equal(p.taux_tva, 20);
  assert.equal(p.date_debut, '2026-12-24', 'jour de Paris, pas UTC');
  assert.equal(store.equipe_ventes[0].prestation_id, p.id);
  assert.equal((await lib.etatsFacturation(C, store.equipe_ventes))[p.id].etat, 'prevue');
});

test('avec brouillon : ajoutée au total, puis retirée exactement si le résident paie avant', async () => {
  const { store, lib } = monter({ brouillon: true });
  await lib.porterSurFacture(C, store.equipe_ventes[0]);
  const f = store.factures[0];
  assert.equal(f.total_ttc, 642); assert.equal(f.lignes.length, 2);
  assert.equal((await lib.etatsFacturation(C, store.equipe_ventes))[store.prestations[0].id].etat, 'brouillon');

  const r = await lib.retirerDeLaFacture(C, store.equipe_ventes[0]);
  assert.equal(r.ok, true);
  assert.deepEqual([f.total_ht, f.total_tva, f.total_ttc, f.lignes.length], [500, 50, 550, 1]);
  assert.equal(store.prestations[0].statut, 'annulee');

  await lib.remettreSurFacture(C, r.annulee);   // l'encaissement a échoué ensuite
  assert.equal(f.total_ttc, 642);
  assert.equal(store.prestations[0].statut, 'facturee');
});

test('facture émise : ni encaissable ni annulable, la facture ne bouge pas', async () => {
  const { store, lib } = monter({ brouillon: true });
  await lib.porterSurFacture(C, store.equipe_ventes[0]);
  store.factures[0].statut = 'emise';
  assert.deepEqual(await lib.retirerDeLaFacture(C, store.equipe_ventes[0]), { ok: false });
  assert.equal(store.factures[0].total_ttc, 642);
  assert.deepEqual((await lib.etatsFacturation(C, store.equipe_ventes))[store.prestations[0].id], { etat: 'facturee', numero: 'F-2027-0001' });
});

test('rien sur la facture : non-résident, db/29 absente, ou lien impossible à enregistrer', async () => {
  let m = monter();
  assert.equal(await m.lib.porterSurFacture(C, { ...VENTE(), resident_id: null }), false);
  const sansColonne = VENTE(); delete sansColonne.prestation_id;
  assert.equal(await m.lib.porterSurFacture(C, sansColonne), false);
  assert.equal(m.store.prestations.length, 0);
  m = monter({ lienCasse: true });
  assert.equal(await m.lib.porterSurFacture(C, m.store.equipe_ventes[0]), false);
  assert.equal(m.store.prestations.length, 0, 'pas de prestation orpheline, qui serait facturée même payée');
});

test('facturation du mois : réservée une seule fois ; payée ou annulée, elle n’y entre pas', async () => {
  const { store, lib } = monter();
  await lib.porterSurFacture(C, store.equipe_ventes[0]);
  const id = store.prestations[0].id;
  assert.deepEqual(await lib.ventesAFacturer(C), { r1: [id] });
  const prises = await lib.reserver(C, [id]);
  assert.equal(prises.length, 1); assert.equal(prises[0].montant_ttc, 92);
  assert.equal((await lib.reserver(C, [id])).length, 0);
  assert.deepEqual(await lib.retirerDeLaFacture(C, store.equipe_ventes[0]), { ok: false }, 'plus encaissable une fois réservée');
  await lib.liberer(C, prises);
  assert.equal(store.prestations[0].statut, 'en_cours');
  assert.equal((await lib.retirerDeLaFacture(C, store.equipe_ventes[0])).ok, true);
  assert.equal((await lib.reserver(C, [id])).length, 0);
  store.equipe_ventes[0].mode_paiement = 'especes';
  assert.deepEqual(await lib.ventesAFacturer(C), {});
});
