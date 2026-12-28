const { test } = require('node:test');
const assert = require('node:assert');

// Un refus d'Apple doit laisser une trace, sans le jeton, et sans effacer l'appareil.
test('push refusé : motif dans les journaux, jeton masqué, appareil conservé', async () => {
  const poser = (nom, exports) => {
    const id = require.resolve(nom);
    require.cache[id] = { id, filename: id, loaded: true, exports };
  };
  let effaces = 0;
  poser('../lib/supabase', { supabase: { from: (table) => {
    const q = { select: () => q, eq: () => q, in: () => q, delete: () => { effaces += 1; return q; },
      then: (ok) => ok(table === 'push_tokens'
        ? { data: [{ token: 'JETON-1', user_id: 'u1' }, { token: 'JETON-2', user_id: 'u1' }] } : { count: 1 }) };
    return q;
  } } });
  poser('firebase-admin/app', { initializeApp: () => ({}), getApp: () => { throw new Error('absente'); }, cert: () => ({}) });
  poser('firebase-admin/messaging', { getMessaging: () => ({ sendEachForMulticast: async (m) => ({
    successCount: 0, failureCount: m.tokens.length,
    responses: m.tokens.map((t) => ({ error: { code: 'messaging/third-party-auth-error', message: `Refus pour ${t}` } })),
  }) }) });
  process.env.FIREBASE_SA_GESTION = '{"project_id":"test"}';
  delete require.cache[require.resolve('../lib/push')];

  const lignes = []; const avant = console.error;
  console.error = (...a) => lignes.push(a.join(' '));
  try { await require('../lib/push').pushStaff(['u1'], { titre: 'Vente', donnees: { type: 'vente_equipe' } }); }
  finally { console.error = avant; }

  assert.equal(lignes.length, 1);
  assert.match(lignes[0], /staff : 2 refus sur 2 — messaging\/third-party-auth-error/);
  assert.ok(!lignes[0].includes('JETON-'));
  assert.equal(effaces, 0);
});
