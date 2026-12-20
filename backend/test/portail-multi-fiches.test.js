process.env.SUPABASE_URL ||= 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test'; process.env.JWT_SECRET ||= 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { makeSupabaseMock } = require('./helpers-mock');

// Un locataire avec deux emplacements au Parc (même adresse e-mail) et un troisième
// dans un autre camping. Son espace du Parc montre les deux fiches ensemble.
function monter(store) {
  for (const k of ['../lib/supabase', '../routes/portail', '../lib/portail-auth', '../lib/reprise', '../middleware/auth', '../lib/notifications', '../lib/email', '../lib/push'])
    delete require.cache[require.resolve(k)];
  const base = makeSupabaseMock(store);
  const sb = { ...base, from: (tab) => {
    const q = base.from(tab);
    q.insert = (rows) => {
      const liste = (Array.isArray(rows) ? rows : [rows]).map((x, i) => ({ id: `${tab}${(store[tab] || []).length + i + 1}`, ...x }));
      (store[tab] ||= []).push(...liste);
      return { select: () => ({ single: async () => ({ data: liste[0], error: null }) }), then: (ok, ko) => Promise.resolve({ data: null, error: null }).then(ok, ko) };
    };
    return q;
  } };
  require.cache[require.resolve('../lib/supabase')] = { exports: { supabase: sb } };
  const notifs = [];
  require.cache[require.resolve('../lib/notifications')] = { exports: { creerNotifResident: async () => {}, creerNotifsStaff: async (c, n) => { notifs.push(n); } } };
  require.cache[require.resolve('../lib/email')] = { exports: { sendEmail: async () => ({ sent: true }) } };
  const vrai = require('../middleware/auth');
  require.cache[require.resolve('../middleware/auth')] = { exports: { ...vrai,
    authResident: (q, s, n) => { q.resident = { id: 'r1', camping_id: 'c1', email: 'Paul@Mail.fr' }; n(); } } };
  const app = require('express')(); app.use(require('express').json()); app.use('/p', require('../routes/portail'));
  return { app, notifs };
}

const STORE = () => ({
  campings: [{ id: 'c1', nom: 'Le Parc', parametres: { taxe_sejour: { actif: true } } }, { id: 'c2', nom: 'La Plage' }],
  residents: [
    { id: 'r1', camping_id: 'c1', email: 'Paul@Mail.fr', actif: true, emplacement_id: 'e1', nom: 'Martin', prenom: 'Paul' },
    { id: 'r2', camping_id: 'c1', email: 'PAUL@mail.fr', actif: true, emplacement_id: 'e2', nom: 'Martin', prenom: 'Paul' },
    { id: 'r3', camping_id: 'c2', email: 'paul@mail.fr', actif: true, emplacement_id: 'e3', nom: 'Martin', prenom: 'Paul' },
    { id: 'r4', camping_id: 'c1', email: 'autre@mail.fr', actif: true, emplacement_id: 'e4' },
  ],
  emplacements: [{ id: 'e1', numero: '12', secteur: 'A' }, { id: 'e2', numero: '40', secteur: 'B' }, { id: 'e3', numero: '7' }, { id: 'e4', numero: '99' }],
  factures: [
    { id: 'f1', camping_id: 'c1', resident_id: 'r1', numero: 'F1', periode: '2026-11', date_emission: '2026-11-01', total_ttc: 100, montant_regle: 0, statut: 'emise' },
    { id: 'f2', camping_id: 'c1', resident_id: 'r2', numero: 'F2', periode: '2026-11', date_emission: '2026-11-01', total_ttc: 200, montant_regle: 0, statut: 'emise' },
    { id: 'f3', camping_id: 'c2', resident_id: 'r3', numero: 'F3', periode: '2026-11', date_emission: '2026-11-01', total_ttc: 300, montant_regle: 0, statut: 'emise' },
    { id: 'f4', camping_id: 'c1', resident_id: 'r4', numero: 'F4', periode: '2026-11', date_emission: '2026-11-01', total_ttc: 400, montant_regle: 0, statut: 'emise' },
  ],
  annonces: [
    { id: 'a1', camping_id: 'c1', titre: 'Eau secteur B', secteurs: ['B'], retiree_le: null, created_at: '2026-12-01', fin: '2099-01-01' },
    { id: 'a2', camping_id: 'c1', titre: 'Secteur C', secteurs: ['C'], retiree_le: null, created_at: '2026-12-01', fin: '2099-01-01' },
  ],
  absences_declarees: [], audit_log: [], soldes_reprise: [],
});

test('ESPACE UNIQUE — les deux emplacements du même camping, pas ceux des autres', async () => {
  const store = STORE();
  const { app, notifs } = monter(store);
  const srv = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const url = `http://localhost:${srv.address().port}/p`;
  try {
    const { factures } = await (await fetch(url + '/factures')).json();
    assert.deepEqual(factures.map((f) => f.numero).sort(), ['F1', 'F2']);
    assert.ok(factures.every((f) => f.resident_id));

    const moi = await (await fetch(url + '/moi')).json();
    assert.deepEqual(moi.emplacements.map((e) => e.numero).sort(), ['12', '40']);

    const ann = await (await fetch(url + '/annonces')).json();
    assert.deepEqual(ann.annonces.map((a) => a.titre), ['Eau secteur B'], 'annonce du secteur de son 2e emplacement');

    const pdfAutre = await fetch(url + '/factures/f4/pdf');
    assert.equal(pdfAutre.status, 404, 'la facture d’un autre locataire reste inaccessible');

    const r = await fetch(url + '/absences', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ date_depart: '2027-02-01', date_retour: '2027-02-10', signature_png: 'data:image/png;base64,' + 'A'.repeat(300), consentement: true }) });
    assert.equal(r.status, 201, await r.clone().text());
    assert.deepEqual(store.absences_declarees.map((a) => a.resident_id).sort(), ['r1', 'r2'], 'une déclaration par emplacement');
    await new Promise((ok) => setTimeout(ok, 30));
    assert.equal(notifs.filter((n) => n.type === 'absence_declaree').length, 1, 'une seule notification au camping');
  } finally { srv.close(); }
});

test('CONNEXION — un camping = un espace ; plusieurs campings = choix', async () => {
  const hash = await bcrypt.hash('secret123', 4);
  const store = STORE();
  store.residents.forEach((r) => { r.mot_de_passe_hash = hash; });
  monter(store);
  const pauth = require('../lib/portail-auth');
  const out = await pauth.connexion('paul@mail.fr', 'secret123');
  assert.deepEqual(out.espaces.map((e) => e.libelle).sort(), ['La Plage — emplacement 7', 'Le Parc — emplacements 12, 40']);

  store.residents = store.residents.filter((r) => r.id !== 'r3');
  delete require.cache[require.resolve('../lib/portail-auth')];
  const seul = await require('../lib/portail-auth').connexion('paul@mail.fr', 'secret123');
  assert.ok(seul.token && !seul.espaces, 'un seul camping : connexion directe');
});
