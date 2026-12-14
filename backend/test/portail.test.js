process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { makeSupabaseMock } = require('./helpers-mock');

// Charge lib/portail-auth.js avec une fausse base et un faux envoi d'e-mail.
function charger(store) {
  const envois = [];
  const sup = require.resolve('../lib/supabase');
  require.cache[sup] = { id: sup, filename: sup, loaded: true, exports: { supabase: makeSupabaseMock(store) } };
  const mail = require.resolve('../lib/email');
  require.cache[mail] = { id: mail, filename: mail, loaded: true,
    exports: { sendEmail: async (m) => { envois.push(m); return { sent: true }; } } };
  const p = require.resolve('../lib/portail-auth');
  delete require.cache[p];
  return { pauth: require('../lib/portail-auth'), envois };
}

const CAMPINGS = [{ id: 'c1', nom: 'Les Pins' }, { id: 'c2', nom: 'La Plage' }];
const EMPS = [{ id: 'e1', numero: '12' }, { id: 'e2', numero: '40' }];

test('PORTAIL — une adresse saisie avec des majuscules retrouve sa fiche', async () => {
  const hash = await bcrypt.hash('secret123', 4);
  const { pauth } = charger({ residents: [
    { id: 'r1', camping_id: 'c1', email: 'Jean.Dupont@Gmail.com', actif: true, mot_de_passe_hash: hash },
  ], campings: CAMPINGS });
  const out = await pauth.connexion('  jean.dupont@gmail.COM ', 'secret123');
  assert.ok(out.token, 'connexion acceptée malgré la casse');
});

test('PORTAIL — mauvais mot de passe refusé, compte non activé signalé', async () => {
  const hash = await bcrypt.hash('secret123', 4);
  const { pauth } = charger({ residents: [
    { id: 'r1', camping_id: 'c1', email: 'a@b.fr', actif: true, mot_de_passe_hash: hash },
    { id: 'r2', camping_id: 'c1', email: 'neuf@b.fr', actif: true, mot_de_passe_hash: null },
  ], campings: CAMPINGS });
  assert.equal((await pauth.connexion('a@b.fr', 'faux')).code, 401);
  const na = await pauth.connexion('neuf@b.fr', 'x');
  assert.equal(na.code, 403); assert.equal(na.non_active, true);
});

test('PORTAIL — même adresse sur deux fiches : choix de l\'espace', async () => {
  const hash = await bcrypt.hash('secret123', 4);
  const { pauth } = charger({ residents: [
    { id: 'r1', camping_id: 'c1', email: 'couple@b.fr', actif: true, mot_de_passe_hash: hash, emplacement_id: 'e1' },
    { id: 'r2', camping_id: 'c2', email: 'couple@b.fr', actif: true, mot_de_passe_hash: hash, emplacement_id: 'e2' },
  ], campings: CAMPINGS, emplacements: EMPS });
  const out = await pauth.connexion('couple@b.fr', 'secret123');
  assert.equal(out.espaces.length, 2);
  assert.deepEqual(out.espaces.map((e) => e.libelle).sort(), ['La Plage — emplacement 40', 'Les Pins — emplacement 12']);
});

test('PORTAIL — un mot de passe défini vaut pour toutes les fiches de l\'adresse', async () => {
  const store = { residents: [
    { id: 'r1', camping_id: 'c1', email: 'couple@b.fr', actif: true, mot_de_passe_hash: null },
    { id: 'r2', camping_id: 'c2', email: 'couple@b.fr', actif: true, mot_de_passe_hash: null },
    { id: 'r3', camping_id: 'c1', email: 'autre@b.fr', actif: true, mot_de_passe_hash: null },
  ], campings: CAMPINGS };
  const { pauth, envois } = charger(store);
  const inv = await pauth.envoyerActivation('r1');
  assert.equal(inv.ok, true);
  assert.equal(envois.length, 1);
  const jeton = envois[0].html.match(/activation=([^"&<\s]+)/)[1];
  const out = await pauth.activerCompte(jeton, 'nouveau123');
  assert.ok(out.token);
  assert.ok(store.residents[0].mot_de_passe_hash && store.residents[1].mot_de_passe_hash);
  assert.equal(store.residents[2].mot_de_passe_hash, null, 'une autre adresse n\'est pas touchée');
});

test('INVITATION — envoyée à la création, refusée sans e-mail', async () => {
  const { pauth, envois } = charger({ residents: [
    { id: 'r1', camping_id: 'c1', prenom: 'Léa', email: 'lea@b.fr', actif: true, mot_de_passe_hash: null },
    { id: 'r2', camping_id: 'c1', email: null, actif: true },
  ], campings: CAMPINGS });
  const ok = await pauth.envoyerActivation('r1');
  assert.equal(ok.envoye_a, 'lea@b.fr');
  assert.match(envois[0].html, /Les Pins/);
  assert.match(envois[0].html, /activation=/);
  assert.ok((await pauth.envoyerActivation('r2')).error);
});
