process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { makeSupabaseMock } = require('./helpers-mock');

// Salariés (routes/equipe.js). Les fonctions SQL equipe_* (stock, annulation)
// sont vérifiées sur une vraie base PostgreSQL ; ici on teste les règles de
// la route : qui peut quoi, et ce qui est transmis à la base.

const C = 'c1';
const STORE = () => ({
  user_campings: [
    { user_id: 'gerant', camping_id: C, role: 'admin', permissions: {} },
    { user_id: 'marie', camping_id: C, role: 'salarie', permissions: {} },
    { user_id: 'paul', camping_id: C, role: 'salarie', permissions: {} },
  ],
  utilisateurs: [
    { id: 'gerant', email: 'g@t.fr', nom: 'G', prenom: '' },
    { id: 'marie', email: 'm@t.fr', nom: 'Martin', prenom: 'Marie' },
    { id: 'paul', email: 'p@t.fr', nom: 'Durand', prenom: 'Paul' },
  ],
  residents: [
    { id: 'r1', camping_id: C, nom: 'Leroy', prenom: 'Anne', email: null, actif: true },
    { id: 'r2', camping_id: C, nom: 'Durand', prenom: 'Paul', email: 'p@t.fr', actif: true },
  ],
  equipe_produits: [{ id: 'gaz', camping_id: C, nom: 'Butane', prix_ttc: 32.5, stock_suivi: true, stock: 5, seuil_alerte: 1, actif: true }],
  equipe_ventes: [
    { id: 'v-marie', camping_id: C, vendeur_id: 'marie', created_at: new Date().toISOString(), annulee_at: null, produit_nom: 'Butane', quantite: 1, montant: 32.5, mode_paiement: 'especes' },
    { id: 'v-paul', camping_id: C, vendeur_id: 'paul', created_at: new Date().toISOString(), annulee_at: null, produit_nom: 'Butane', quantite: 2, montant: 65, mode_paiement: 'carte' },
    { id: 'v-hier', camping_id: C, vendeur_id: 'marie', created_at: new Date(Date.now() - 2 * 86400000).toISOString(), annulee_at: null, produit_nom: 'Butane', quantite: 1, montant: 32.5, mode_paiement: 'especes' },
  ],
  notifications: [],
});

async function monter(store, uid) {
  const poser = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  const appels = [];
  const mock = makeSupabaseMock(store);
  const base = mock.from;
  mock.from = (t) => { const q = base(t); q.insert = () => ({ then: (r) => Promise.resolve({ error: null }).then(r) }); return q; };
  mock.rpc = (fn, args) => { appels.push({ fn, args }); return Promise.resolve({ data: { id: 'nouvelle', ...args }, error: null }); };
  poser('../lib/supabase', { supabase: mock });
  poser('../lib/audit', { writeAudit: async () => {} });
  poser('../lib/notifications', { creerNotifsStaff: async () => ({}) });
  // Le vrai middleware : c'est lui qui ferme l'API au salarié.
  poser('../middleware/auth', (() => {
    delete require.cache[require.resolve('../middleware/auth')];
    const vrai = require('../middleware/auth');
    return { ...vrai, auth: (q, s, n) => { q.user = { uid }; n(); } };
  })());
  for (const m of ['../routes/equipe', '../routes/admin']) delete require.cache[require.resolve(m)];
  const app = express(); app.use(express.json());
  app.use('/api/equipe', require('../routes/equipe'));
  const { campingScope } = require('../middleware/auth');
  app.get('/api/residents', (q, s, n) => { q.user = { uid }; n(); }, campingScope, (q, s) => s.json({ ok: true }));
  const srv = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const appel = async (chemin, methode = 'GET', corps) => {
    const r = await fetch(url + chemin, { method: methode, headers: { 'Content-Type': 'application/json', 'x-camping-id': C },
      body: corps ? JSON.stringify(corps) : undefined });
    return { status: r.status, json: await r.json() };
  };
  return { appel, appels, fermer: () => srv.close() };
}

test('ÉQUIPE — liste des adresses ouvertes au salarié', () => {
  const { accesSalarie } = require('../middleware/auth');
  for (const u of ['/api/equipe/ventes', '/api/equipe/ventes?du=2026-12-01', '/api/auth/me', '/api/admin/mes-droits',
    '/api/notifications/compteur', '/api/push/register']) assert.equal(accesSalarie(u), true, u);
  for (const u of ['/api/residents', '/api/factures', '/api/admin/utilisateurs', '/api/messages/conversations',
    '/api/compta/fec', '/api/notificationsX', '/api/equipeX']) assert.equal(accesSalarie(u), false, u);
});

test('ÉQUIPE — un salarié ne voit pas le reste de la gestion', async () => {
  const { appel, fermer } = await monter(STORE(), 'marie');
  try {
    const r = await appel('/api/residents');
    assert.equal(r.status, 403);
    assert.equal((await appel('/api/equipe/salaries')).status, 403);   // réservé à la gestion
    assert.equal((await appel('/api/equipe/produits', 'POST', { nom: 'x', prix_ttc: 1 })).status, 403);
    assert.equal((await appel('/api/equipe/produits/gaz/stock', 'POST', { type: 'reappro', quantite: 3 })).status, 403);
  } finally { fermer(); }
});

test('ÉQUIPE — la vente part au nom du salarié connecté, sans prix venu de l\'écran', async () => {
  const { appel, appels, fermer } = await monter(STORE(), 'marie');
  try {
    const r = await appel('/api/equipe/ventes', 'POST', { produit_id: 'gaz', quantite: 2, mode_paiement: 'especes', prix_ttc: 0.01, vendeur_id: 'paul' });
    assert.equal(r.status, 201);
    const a = appels.find((x) => x.fn === 'equipe_vendre');
    assert.equal(a.args.p_vendeur, 'marie');
    assert.equal(a.args.p_quantite, 2);
    assert.equal(a.args.p_camping, C);
    assert.ok(!Object.keys(a.args).some((k) => /prix/.test(k)), 'aucun prix transmis : la base prend celui du produit');
    assert.equal((await appel('/api/equipe/ventes', 'POST', { produit_id: 'gaz', quantite: 0, mode_paiement: 'especes' })).status, 400);
    assert.equal((await appel('/api/equipe/ventes', 'POST', { produit_id: 'gaz', quantite: 1, mode_paiement: 'bitcoin' })).status, 400);
  } finally { fermer(); }
});

test('ÉQUIPE — le salarié ne voit que ses ventes ; la gestion voit tout', async () => {
  const s = STORE();
  const m = await monter(s, 'marie');
  try {
    const r = await m.appel('/api/equipe/ventes');
    assert.deepEqual(r.json.ventes.map((v) => v.id).sort(), ['v-hier', 'v-marie']);
    assert.equal(r.json.ventes.find((v) => v.id === 'v-marie').annulable, true);
    assert.equal(r.json.ventes.find((v) => v.id === 'v-hier').annulable, false);
  } finally { m.fermer(); }
  const g = await monter(s, 'gerant');
  try {
    const r = await g.appel('/api/equipe/ventes');
    assert.equal(r.json.ventes.length, 3);
    assert.equal(r.json.totaux.montant, 130);
    assert.equal(r.json.totaux.par_vendeur.marie.especes, 65);
  } finally { g.fermer(); }
});

test('ÉQUIPE — annulation : sa propre vente du jour seulement ; la gestion annule tout', async () => {
  const s = STORE();
  const m = await monter(s, 'marie');
  try {
    assert.equal((await m.appel('/api/equipe/ventes/v-paul/annuler', 'POST')).status, 403);
    const hier = await m.appel('/api/equipe/ventes/v-hier/annuler', 'POST');
    assert.equal(hier.status, 403);
    assert.match(hier.json.error, /jour précédent/);
    assert.equal((await m.appel('/api/equipe/ventes/v-marie/annuler', 'POST')).status, 200);
    assert.equal(m.appels.at(-1).fn, 'equipe_annuler_vente');
  } finally { m.fermer(); }
  const g = await monter(s, 'gerant');
  try {
    assert.equal((await g.appel('/api/equipe/ventes/v-hier/annuler', 'POST')).status, 200);
    assert.equal((await g.appel('/api/equipe/ventes/v-paul/annuler', 'POST')).status, 200);
  } finally { g.fermer(); }
});

test('ÉQUIPE — inviter un locataire sans e-mail : message clair, rien de créé', async () => {
  const s = STORE();
  const { appel, fermer } = await monter(s, 'gerant');
  try {
    const r = await appel('/api/equipe/salaries', 'POST', { resident_id: 'r1' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /n.a pas d.adresse e-mail/);
    assert.equal(s.user_campings.length, 3);
    assert.equal((await appel('/api/equipe/salaries', 'POST', { email: 'pas-une-adresse' })).status, 400);
  } finally { fermer(); }
});

test('ÉQUIPE — début de journée à Paris, y compris aux changements d\'heure', () => {
  const { debutJourParis } = require('../routes/equipe');
  assert.equal(debutJourParis(new Date('2026-12-14T15:00:00Z')), '2026-12-13T23:00:00.000Z');
  assert.equal(debutJourParis(new Date('2026-07-01T23:30:00Z')), '2026-07-01T22:00:00.000Z'); // déjà le 2 juillet à Paris
  assert.equal(debutJourParis(new Date('2026-03-29T10:00:00Z')), '2026-03-28T23:00:00.000Z'); // passage à l'heure d'été
  assert.equal(debutJourParis(new Date('2026-10-25T10:00:00Z')), '2026-10-24T22:00:00.000Z'); // retour à l'heure d'hiver
});
