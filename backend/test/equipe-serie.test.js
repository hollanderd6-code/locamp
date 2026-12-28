process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { makeSupabaseMock } = require('./helpers-mock');

// Numéro de série obligatoire à la vente (bouteilles de gaz) : saisi ou en photo.
const C = 'c1';
const STORE = () => ({
  user_campings: [{ user_id: 'marie', camping_id: C, role: 'salarie', permissions: {} }],
  utilisateurs: [{ id: 'marie', email: 'm@t.fr', nom: 'Martin', prenom: 'Marie' }],
  residents: [],
  equipe_produits: [
    { id: 'gaz', camping_id: C, nom: 'Butane', prix_ttc: 32.5, stock_suivi: false, stock: 0, seuil_alerte: 0, actif: true, numero_serie_requis: true },
    { id: 'jeton', camping_id: C, nom: 'Jeton', prix_ttc: 4, stock_suivi: false, stock: 0, seuil_alerte: 0, actif: true, numero_serie_requis: false },
  ],
  equipe_ventes: [],
  notifications: [],
});

async function monter(store) {
  const poser = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  const uploads = []; const appels = [];
  const mock = makeSupabaseMock(store);
  mock.rpc = (fn, args) => {
    appels.push(fn);
    if (fn !== 'equipe_vendre') return Promise.resolve({ data: {}, error: null });
    const v = { id: 'v' + (store.equipe_ventes.length + 1), camping_id: args.p_camping, produit_id: args.p_produit, produit_nom: 'Butane',
      quantite: args.p_quantite, montant: 32.5 * args.p_quantite, mode_paiement: args.p_mode, vendeur_id: args.p_vendeur };
    store.equipe_ventes.push(v);
    return Promise.resolve({ data: v, error: null });
  };
  poser('../lib/supabase', { supabase: mock });
  poser('../lib/audit', { writeAudit: async () => {} });
  poser('../lib/notifications', { creerNotifsStaff: async () => ({}) });
  poser('../lib/storage', { uploadDocument: async (p, buf, mime) => { uploads.push({ p, taille: buf.length, mime }); return p; }, signedUrl: async (p) => 'https://signe/' + p });
  poser('../middleware/auth', (() => {
    delete require.cache[require.resolve('../middleware/auth')];
    const vrai = require('../middleware/auth');
    return { ...vrai, auth: (q, s, n) => { q.user = { uid: 'marie' }; n(); } };
  })());
  delete require.cache[require.resolve('../routes/equipe')];
  const app = express(); app.use(express.json()); app.use('/api/equipe', require('../routes/equipe'));
  const srv = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const url = `http://127.0.0.1:${srv.address().port}/api/equipe`;
  const json = async (chemin, corps) => {
    const r = await fetch(url + chemin, { method: corps ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'x-camping-id': C }, body: corps ? JSON.stringify(corps) : undefined });
    return { status: r.status, json: await r.json() };
  };
  const formulaire = async (champs, photo) => {
    const f = new FormData();
    Object.entries(champs).forEach(([k, v]) => f.append(k, v));
    if (photo) f.append('photo', new Blob([photo], { type: 'image/jpeg' }), 'serie.jpg');
    const r = await fetch(url + '/ventes', { method: 'POST', headers: { 'x-camping-id': C }, body: f });
    return { status: r.status, json: await r.json() };
  };
  return { json, formulaire, uploads, appels, fermer: () => srv.close() };
}

const BASE = { produit_id: 'gaz', mode_paiement: 'especes', client: 'Passage' };

test('SÉRIE — bouteille sans numéro ni photo : refusée, rien de vendu', async () => {
  const store = STORE(); const m = await monter(store);
  try {
    const r = await m.json('/ventes', { ...BASE, quantite: 2, numeros_serie: ['A1'] });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /2 numéros/);
    assert.equal(store.equipe_ventes.length, 0);
  } finally { m.fermer(); }
});

test('SÉRIE — un numéro par bouteille : vente enregistrée avec ses numéros', async () => {
  const store = STORE(); const m = await monter(store);
  try {
    const r = await m.json('/ventes', { ...BASE, quantite: 2, numeros_serie: [' ab123 ', 'CD456'] });
    assert.equal(r.status, 201);
    assert.deepEqual(store.equipe_ventes[0].numeros_serie, ['AB123', 'CD456']);
    assert.equal(m.uploads.length, 0);
  } finally { m.fermer(); }
});

test('SÉRIE — la photo remplace la saisie', async () => {
  const store = STORE(); const m = await monter(store);
  try {
    const r = await m.formulaire({ ...BASE, quantite: '3', numeros_serie: '[]' }, Buffer.from('jpeg'));
    assert.equal(r.status, 201);
    assert.equal(m.uploads.length, 1);
    assert.match(m.uploads[0].p, /^equipe\/c1\/series\/v1\.jpg$/);
    assert.equal(store.equipe_ventes[0].photo_serie, m.uploads[0].p);
    // La liste dit qu'il y a une photo, sans livrer le chemin de stockage.
    const l = await m.json('/ventes');
    assert.equal(l.json.ventes[0].a_photo_serie, true);
    assert.equal('photo_serie' in l.json.ventes[0], false);
    assert.equal((await m.json('/ventes/v1/photo')).json.url, 'https://signe/equipe/c1/series/v1.jpg');
  } finally { m.fermer(); }
});

test('SÉRIE — produit sans exigence : vente libre', async () => {
  const store = STORE(); const m = await monter(store);
  try {
    assert.equal((await m.json('/ventes', { ...BASE, produit_id: 'jeton', quantite: 1 })).status, 201);
  } finally { m.fermer(); }
});
