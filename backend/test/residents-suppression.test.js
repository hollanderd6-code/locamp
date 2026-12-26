process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { makeSupabaseMock } = require('./helpers-mock');
const { nomResident } = require('../lib/nom-resident');

// Suppression d'une fiche créée par erreur, et nom d'un couple.
async function monter(store) {
  const poser = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  const supprimes = [];
  poser('../lib/supabase', { supabase: makeSupabaseMock(store) });
  poser('../lib/storage', { removeDocument: async (p) => { supprimes.push(p); } });
  poser('../lib/email', { sendEmail: async () => ({ sent: true }) });
  poser('../lib/audit', { writeAudit: async () => {} });
  poser('../middleware/auth', {
    auth: (q, s, n) => { q.user = { uid: 'u1' }; n(); },
    campingScope: (q, s, n) => { q.activeCampingId = 'c1'; q.activeRole = 'gestionnaire'; n(); },
    requireRole: () => (q, s, n) => n(),
  });
  for (const m of ['../lib/portail-auth', '../routes/residents']) delete require.cache[require.resolve(m)];
  const app = express(); app.use(express.json()); app.use('/r', require('../routes/residents'));
  const srv = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const url = `http://127.0.0.1:${srv.address().port}/r`;
  const envoyer = async (chemin, methode) => {
    const r = await fetch(url + chemin, { method: methode });
    return { status: r.status, json: await r.json() };
  };
  return { envoyer, supprimes, fermer: () => srv.close() };
}

const STORE = () => ({
  emplacements: [{ id: 'e1', camping_id: 'c1', statut: 'occupe' }],
  residents: [
    { id: 'r1', camping_id: 'c1', nom: 'Erreur', emplacement_id: 'e1', actif: true },
    { id: 'r2', camping_id: 'c1', nom: 'Facturé', actif: true },
  ],
  documents: [{ id: 'd1', camping_id: 'c1', resident_id: 'r1', storage_path: 'docs/cni.pdf' }],
  contrats: [{ id: 'k1', camping_id: 'c1', resident_id: 'r1', statut: 'brouillon', pdf_path: 'contrats/k1.pdf' }],
  factures: [{ id: 'f1', camping_id: 'c1', resident_id: 'r2', statut: 'emise' }],
  reglements_registre: [], equipe_ventes: [], cloture_soldes: [], soldes_reprise: [],
});

test('SUPPRESSION — fiche sans pièce : effacée, avec ses fichiers et son brouillon', async () => {
  const store = STORE();
  const { envoyer, supprimes, fermer } = await monter(store);
  try {
    assert.deepEqual((await envoyer('/r1/suppression', 'GET')).json, { possible: true, raisons: [] });
    const r = await envoyer('/r1', 'DELETE');
    assert.equal(r.status, 200);
    assert.equal(store.residents.some((x) => x.id === 'r1'), false);
    assert.equal(store.contrats.length, 0);
    assert.deepEqual(supprimes.sort(), ['contrats/k1.pdf', 'docs/cni.pdf']);
  } finally { fermer(); }
});

test('SUPPRESSION — une facture existe : refusée, la fiche reste', async () => {
  const store = STORE();
  const { envoyer, fermer } = await monter(store);
  try {
    const q = await envoyer('/r2/suppression', 'GET');
    assert.equal(q.json.possible, false);
    assert.deepEqual(q.json.raisons, ['1 facture']);
    const r = await envoyer('/r2', 'DELETE');
    assert.equal(r.status, 409);
    assert.match(r.json.error, /Archivez-le/);
    assert.equal(store.residents.some((x) => x.id === 'r2'), true);
  } finally { fermer(); }
});

test('SUPPRESSION — un contrat émis bloque, un brouillon non', async () => {
  const store = STORE();
  store.contrats[0].statut = 'signe';
  const { envoyer, fermer } = await monter(store);
  try {
    assert.deepEqual((await envoyer('/r1/suppression', 'GET')).json.raisons, ['1 contrat émis']);
    assert.equal((await envoyer('/r1', 'DELETE')).status, 409);
  } finally { fermer(); }
});

test('NOM — co-titulaire : même nom ou deux noms', () => {
  assert.equal(nomResident({ civilite: 'M.', prenom: 'Jean', nom: 'Dupont' }), 'M. Jean Dupont');
  assert.equal(nomResident({ civilite: 'M.', prenom: 'Jean', nom: 'Dupont', co_civilite: 'Mme', co_prenom: 'Marie' }), 'M. et Mme Jean et Marie Dupont');
  assert.equal(nomResident({ civilite: 'M.', prenom: 'Jean', nom: 'Dupont', co_civilite: 'Mme', co_prenom: 'Marie', co_nom: 'Martin' }), 'M. Jean Dupont et Mme Marie Martin');
  assert.equal(nomResident({ civilite: 'Mme', prenom: 'Anne', nom: 'Roy', co_civilite: 'Mme', co_prenom: 'Lise' }), 'Mmes Anne et Lise Roy');
  assert.equal(nomResident({ prenom: 'Jean', nom: 'Dupont', co_prenom: 'Marie', co_nom: 'Martin' }, { civilite: false }), 'Jean Dupont et Marie Martin');
});
