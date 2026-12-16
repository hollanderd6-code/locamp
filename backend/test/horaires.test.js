process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');

// Horaires de notification (lib/horaires.js) : créneau, push retenu puis
// envoyé à l'ouverture, réponse automatique au résident.

/* Faux Supabase : filtres eq/in/like/gte/limit, insert/update avec select. */
function base(store) {
  let seq = 0;
  function from(table) {
    const filtres = []; let action = null; let patch = null; let lim = null;
    const lignes = () => (store[table] ||= []).filter((r) => filtres.every((f) => f(r)));
    const q = {
      select() { return q; },
      eq(k, v) { filtres.push((r) => r[k] === v); return q; },
      in(k, vs) { filtres.push((r) => vs.includes(r[k])); return q; },
      like(k, p) { const rx = new RegExp('^' + p.replace(/%/g, '.*') + '$'); filtres.push((r) => rx.test(r[k] || '')); return q; },
      gte(k, v) { filtres.push((r) => String(r[k]) >= String(v)); return q; },
      order() { return q; },
      limit(n) { lim = n; return q; },
      insert(row) { action = 'insert'; patch = row; return q; },
      update(p) { action = 'update'; patch = p; return q; },
      single() { return q.then((r) => ({ data: Array.isArray(r.data) ? r.data[0] : r.data, error: r.error })); },
      maybeSingle() { return q.single(); },
      then(res, rej) {
        let data;
        if (action === 'insert') {
          data = (Array.isArray(patch) ? patch : [patch]).map((p) => ({ id: 'n' + (++seq), created_at: new Date().toISOString(), lu: false, ...p }));
          store[table].push(...data);
        } else if (action === 'update') {
          data = lignes(); data.forEach((r) => Object.assign(r, patch));
        } else { data = lignes(); if (lim) data = data.slice(0, lim); }
        return Promise.resolve({ data, error: null, count: data.length }).then(res, rej);
      },
    };
    return q;
  }
  return { from };
}

function charger(store, envois) {
  const poser = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  for (const m of ['../lib/horaires', '../lib/push', '../lib/notifications']) delete require.cache[require.resolve(m)];
  poser('../lib/supabase', { supabase: base(store) });
  poser('firebase-admin/app', { initializeApp: () => ({}), getApp: () => { throw new Error('absente'); }, cert: () => ({}) });
  poser('firebase-admin/messaging', { getMessaging: () => ({
    sendEachForMulticast: async (m) => { envois.push(m); return { successCount: m.tokens.length, failureCount: 0, responses: m.tokens.map(() => ({})) }; },
  }) });
  process.env.FIREBASE_SA_GESTION = JSON.stringify({ project_id: 'test' });
  return { horaires: require('../lib/horaires'), notifications: require('../lib/notifications') };
}

// 10:00 et 22:30 à Paris (décembre : UTC+1).
const MATIN = new Date('2026-12-16T09:00:00Z');
const SOIR = new Date('2026-12-16T21:30:00Z');

test('créneau : journée, nuit, désactivé', () => {
  const { horaires: h } = charger({}, []);
  const jour = { actif: true, debut: '08:00', fin: '18:00' };
  assert.equal(h.minutesParis(MATIN), 600);
  assert.equal(h.dansCreneau(jour, MATIN), true);
  assert.equal(h.dansCreneau(jour, SOIR), false);
  const nuit = { actif: true, debut: '22:00', fin: '06:00' };
  assert.equal(h.dansCreneau(nuit, SOIR), true);
  assert.equal(h.dansCreneau(nuit, MATIN), false);
  assert.equal(h.dansCreneau({ ...jour, actif: false }, SOIR), true);
  assert.equal(h.dansCreneau(null, SOIR), true);
  assert.equal(h.dansCreneau({ actif: true, debut: '8h', fin: '18:00' }, SOIR), true, 'format invalide = pas de restriction');
});

function magasin() {
  return {
    user_campings: [
      { user_id: 'gerant', camping_id: 'c1', role: 'admin', permissions: {} },
      { user_id: 'aide', camping_id: 'c1', role: 'gestionnaire', permissions: {} },
    ],
    utilisateurs: [
      { id: 'gerant', preferences: { horaires: { actif: true, debut: '08:00', fin: '18:00' } } },
      { id: 'aide', preferences: {} },
    ],
    push_tokens: [
      { token: 't-gerant', canal: 'staff', user_id: 'gerant' },
      { token: 't-aide', canal: 'staff', user_id: 'aide' },
    ],
    notifications: [], messages: [],
  };
}

test('hors horaires : pas de push pour lui, push pour un collègue sans horaires', async () => {
  const store = magasin(); const envois = [];
  const { notifications } = charger(store, envois);
  const realDate = Date;
  global.Date = class extends realDate { constructor(...a) { super(...(a.length ? a : [SOIR])); } static now() { return SOIR.getTime(); } };
  try {
    await notifications.creerNotifsStaff('c1', { type: 'nouveau_message', titre: 'Nouveau message de Anne', perm: 'messagerie' });
    await new Promise((r) => setTimeout(r, 20));
  } finally { global.Date = realDate; }
  assert.deepEqual(envois.map((m) => m.tokens).flat(), ['t-aide']);
  const nGerant = store.notifications.find((n) => n.destinataire_user_id === 'gerant');
  assert.equal(nGerant.push_differe, true, 'retenue pour le gérant');
  assert.ok(envois[0].data.notif_id, 'le push porte l’id de la notification');
  assert.equal(envois[0].apns.payload.aps.badge, 1, 'pastille = non lues du destinataire');
});

test('ouverture du créneau : un seul push résume les messages retenus', async () => {
  const store = magasin(); const envois = [];
  const { horaires } = charger(store, envois);
  store.notifications.push(
    { id: 'a', destinataire_user_id: 'gerant', type: 'nouveau_message', titre: 'Nouveau message de Anne', lu: false, push_differe: true },
    { id: 'b', destinataire_user_id: 'gerant', type: 'nouveau_message', titre: 'Nouveau message de Paul', lu: false, push_differe: true },
  );
  assert.equal((await horaires.envoyerDifferes(SOIR)).envoyes, 0, 'toujours fermé le soir');
  const r = await horaires.envoyerDifferes(MATIN);
  assert.equal(r.envoyes, 1);
  assert.match(envois[0].notification.title, /2 messages reçus/);
  assert.ok(store.notifications.every((n) => !n.push_differe));
  assert.equal((await horaires.envoyerDifferes(MATIN)).envoyes, 0, 'pas deux fois');
});

test('réponse automatique : seulement si personne n’est joignable, une fois', async () => {
  const store = magasin(); const envois = [];
  const { horaires } = charger(store, envois);
  assert.equal(await horaires.reponseAutomatique('c1', 'r1', SOIR), null, 'le collègue sans horaires est joignable');
  store.utilisateurs[1].preferences = { horaires: { actif: true, debut: '09:00', fin: '17:00' } };
  assert.equal(await horaires.reponseAutomatique('c1', 'r1', MATIN), null, 'le gérant est dans son créneau');
  const m = await horaires.reponseAutomatique('c1', 'r1', SOIR);
  assert.ok(m);
  assert.equal(m.auteur, 'camping');
  assert.match(m.corps, /dès 8h\./);
  assert.equal(await horaires.reponseAutomatique('c1', 'r1', SOIR), null, 'pas de deuxième réponse');
});
