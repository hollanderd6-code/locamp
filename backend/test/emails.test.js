// Boîte e-mail des campings : secret, serveurs autorisés, relevé des nouveaux e-mails.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeSupabaseMock } = require('./helpers-mock');
process.env.JWT_SECRET ||= 'cle-de-test';

const poser = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
const store = { email_comptes: [] };
const notifs = [];
poser('../lib/supabase', { supabase: makeSupabaseMock(store) });
poser('../lib/notifications', { creerNotifsStaff: async (c, n) => { notifs.push(n); } });

// Boîte simulée : ce que l'IMAP renverrait.
let boite; let connexions = 0;
poser('imapflow', { ImapFlow: class {
  constructor(o) { this.o = o; this.usable = true; }
  on() {}
  async connect() { connexions += 1; if (this.o.auth.pass !== 'bon') throw Object.assign(new Error('non'), { authenticationFailed: true }); }
  async status() { return { uidNext: boite.uids.length + 1, uidValidity: boite.validite }; }
  async getMailboxLock() { return { release() {} }; }
  async search(q) { const min = parseInt(q.uid, 10); return boite.uids.filter((u) => u >= min || u === boite.uids.length); }
  async* fetch(l) { for (const u of l.split(',')) yield { uid: Number(u), flags: new Set(), envelope: { subject: `Objet ${u}`, from: [{ name: `Client ${u}`, address: `c${u}@test.fr` }] } }; }
  async logout() {}
  close() {}
} });
const { chiffrer, dechiffrer } = require('../lib/coffre');
const mail = require('../lib/boite-mail');
const compte = (mdp, sup) => ({ camping_id: 'c1', adresse: 'contact@camping.fr', serveur: 'ssl0.ovh.net', statut: 'ok', uid_validite: '1', dernier_uid: 2, secret_chiffre: chiffrer(mdp, 'c1'), ...sup });
const suite = (n) => Array.from({ length: n }, (_, i) => i + 1);

test('mot de passe : chiffré, illisible pour un autre camping ou si altéré', () => {
  const s = chiffrer('sécret', 'c1');
  assert.ok(!s.includes('sécret'));
  assert.notEqual(s, chiffrer('sécret', 'c1'));
  assert.equal(dechiffrer(s, 'c1'), 'sécret');
  assert.throws(() => dechiffrer(s, 'c2'));
  assert.throws(() => dechiffrer(s.slice(0, -4) + 'AAA=', 'c1'));
});

test('serveurs : OVH seulement, toujours chiffrés', () => {
  assert.equal(mail.parametresServeur('').imap.host, 'ssl0.ovh.net');
  assert.equal(mail.parametresServeur('pro1.mail.ovh.net').smtp.requireTLS, true);
  for (const h of ['127.0.0.1', 'localhost', 'evil.fr', 'pro1.mail.ovh.net.evil.fr', 'evil.fr/ssl0.ovh.net']) {
    assert.throws(() => mail.parametresServeur(h), /Serveur inconnu/, h);
  }
});

test('relevé : chaque nouvel e-mail est signalé une seule fois', async () => {
  notifs.length = 0; boite = { uids: suite(4), validite: 1 };
  store.email_comptes = [compte('bon')];
  const vieux = { ...store.email_comptes[0] };
  assert.equal((await mail.releverCamping(vieux)).nouveaux, 2);
  assert.deepEqual(notifs.map((n) => n.titre), ['E-mail de Client 3', 'E-mail de Client 4']);
  assert.ok(notifs.every((n) => n.perm === 'messagerie' && n.type === 'nouvel_email'));
  // Un relevé parti en même temps, avec l'ancien repère, ne signale rien.
  assert.equal((await mail.releverCamping(vieux)).nouveaux, 0);
  assert.equal((await mail.releverCamping({ ...store.email_comptes[0] })).nouveaux, 0);
  assert.equal(notifs.length, 2);
});

test('relevé : une seule notification quand beaucoup arrivent, aucune si la boîte est recréée', async () => {
  notifs.length = 0; boite = { uids: suite(9), validite: 1 };
  store.email_comptes = [compte('bon')];
  await mail.releverCamping({ ...store.email_comptes[0] });
  assert.deepEqual(notifs.map((n) => n.titre), ['7 nouveaux e-mails']);
  boite.validite = 2; boite.uids = suite(12);
  await mail.releverCamping({ ...store.email_comptes[0] });
  assert.equal(notifs.length, 1);
  assert.equal(store.email_comptes[0].dernier_uid, 12);
});

test('mot de passe refusé : la boîte passe en erreur et n’est plus interrogée', async () => {
  store.email_comptes = [compte('faux')];
  mail.fermer('c1');
  assert.equal((await mail.releverTout()).erreurs, 1);
  assert.equal(store.email_comptes[0].statut, 'erreur');
  const avant = connexions;
  assert.equal((await mail.releverTout()).boites, 0);
  assert.equal(connexions, avant);
});

test('les nouveaux e-mails respectent les horaires de réception', () => {
  assert.ok(require('../lib/horaires').TYPES_MESSAGES.includes('nouvel_email'));
});
