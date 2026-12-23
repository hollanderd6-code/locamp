// ============================================================
//  Boîte e-mail d'un camping (OVH) : lecture IMAP, envoi SMTP
//
//  Rien n'est copié dans Locamp : chaque écran interroge la boîte. La
//  connexion IMAP est gardée deux minutes pour ne pas se reconnecter à
//  chaque clic.
// ============================================================
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const { simpleParser } = require('mailparser');
const { supabase } = require('./supabase');
const { dechiffrer } = require('./coffre');

const SERVEUR_DEFAUT = 'ssl0.ovh.net';
const TAILLE_MAX = 30 * 1024 * 1024;
const PAR_PAGE = 30;

// Erreur dont le message peut être montré à l'utilisateur.
class ErreurBoite extends Error {
  constructor(message, code = 502, motif = 'boite') { super(message); this.code = code; this.motif = motif; this.boite = true; }
}

/* Serveurs acceptés : ceux d'OVH uniquement (le serveur Locamp ne doit pas
   pouvoir être envoyé vers une adresse quelconque). */
function parametresServeur(nom) {
  const h = String(nom || SERVEUR_DEFAUT).trim().toLowerCase();
  if (h === SERVEUR_DEFAUT) {
    return { imap: { host: h, port: 993, secure: true }, smtp: { host: h, port: 465, secure: true } };
  }
  if (/^(pro|ex)\d{0,3}\.mail\.ovh\.net$/.test(h)) {   // Email Pro et Exchange
    return { imap: { host: h, port: 993, secure: true }, smtp: { host: h, port: 587, secure: false, requireTLS: true } };
  }
  throw new ErreurBoite('Serveur inconnu. Exemples : ssl0.ovh.net, pro1.mail.ovh.net, ex5.mail.ovh.net.', 400);
}
const reglages = { parametresServeur };   // remplaçable dans les tests

function traduire(e) {
  if (e.boite) return e;
  if (e.authenticationFailed || e.code === 'EAUTH' || e.responseCode === 535) {
    return new ErreurBoite('Adresse ou mot de passe refusé par OVH.', 422, 'identifiants');
  }
  if (e.responseCode >= 500 && e.responseCode < 600) return new ErreurBoite('E-mail refusé par le serveur : ' + String(e.response || '').slice(0, 200), 422, 'refus');
  return new ErreurBoite('La boîte e-mail ne répond pas pour le moment. Réessayez dans un instant.', 502, 'connexion');
}

/* ---------- Compte ---------- */
async function lireCompte(campingId) {
  const { data, error } = await supabase.from('email_comptes').select('*').eq('camping_id', campingId).maybeSingle();
  if (error) throw error;
  return data || null;
}
function motDePasse(compte) {
  try { return dechiffrer(compte.secret_chiffre, compte.camping_id); }
  catch { throw new ErreurBoite('Le mot de passe enregistré n’est plus lisible : saisissez-le à nouveau.', 422, 'identifiants'); }
}

/* ---------- IMAP ---------- */
async function ouvrir({ adresse, mdp, serveur }) {
  const client = new ImapFlow({
    ...reglages.parametresServeur(serveur).imap, auth: { user: adresse, pass: mdp }, logger: false,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 60000, disableAutoIdle: true,
  });
  client.on('error', () => {});   // coupure : la prochaine demande se reconnecte
  try { await client.connect(); } catch (e) { try { client.close(); } catch { /* déjà fermé */ } throw e; }
  return client;
}

const ouverts = new Map();   // campingId -> { client: Promise, version, minuterie }
function fermer(campingId) {
  const o = ouverts.get(campingId);
  if (!o) return;
  ouverts.delete(campingId);
  clearTimeout(o.minuterie);
  o.client.then((c) => c.logout().catch(() => c.close())).catch(() => {});
}
async function client(compte) {
  let o = ouverts.get(compte.camping_id);
  if (o && o.version !== compte.secret_chiffre) { fermer(compte.camping_id); o = null; }
  if (o) {
    const c = await o.client.catch(() => null);
    if (!c || !c.usable) { if (ouverts.get(compte.camping_id) === o) fermer(compte.camping_id); o = null; }
  }
  // Une autre demande a pu ouvrir la connexion pendant l'attente.
  o = o || ouverts.get(compte.camping_id);
  if (!o) {
    o = { version: compte.secret_chiffre, client: ouvrir({ adresse: compte.adresse, mdp: motDePasse(compte), serveur: compte.serveur }) };
    const moi = o;
    o.client.catch(() => { if (ouverts.get(compte.camping_id) === moi) ouverts.delete(compte.camping_id); });
    ouverts.set(compte.camping_id, o);
  }
  clearTimeout(o.minuterie);
  o.minuterie = setTimeout(() => fermer(compte.camping_id), 120000);
  if (o.minuterie.unref) o.minuterie.unref();
  return o.client;
}
async function avecBoite(compte, fn) {
  try { return await fn(await client(compte)); }
  catch (e) {
    const t = traduire(e);
    if (t.motif === 'connexion') { console.error('[boite-mail]', e.code || '', e.message); fermer(compte.camping_id); }
    throw t;
  }
}
async function avecDossier(c, chemin, fn) {
  const verrou = await c.getMailboxLock(chemin);
  try { return await fn(); } finally { verrou.release(); }
}

/* ---------- Dossiers ---------- */
const DOSSIERS = {
  reception: null,
  envoyes: { usage: '\\Sent', noms: /^(inbox[./])?(sent|sent items|sent messages|envoy[ée]s|éléments envoyés|messages envoyés)$/i },
  indesirables: { usage: '\\Junk', noms: /^(inbox[./])?(junk|spam|junk e-?mail|courrier indésirable|indésirables)$/i },
  corbeille: { usage: '\\Trash', noms: /^(inbox[./])?(trash|deleted items|deleted messages|corbeille|éléments supprimés)$/i },
};
async function cheminDossier(c, cle) {
  if (!Object.prototype.hasOwnProperty.call(DOSSIERS, cle)) throw new ErreurBoite('Dossier inconnu.', 400);
  if (cle === 'reception') return 'INBOX';
  const liste = await c.list();
  const d = DOSSIERS[cle];
  const t = liste.find((x) => x.specialUse === d.usage) || liste.find((x) => d.noms.test(x.path)) || null;
  return t ? t.path : null;
}

/* ---------- Lecture ---------- */
const adresses = (l) => (l || []).filter((a) => a && a.address).map((a) => ({ nom: a.name || '', adresse: String(a.address).toLowerCase() }));
function aPieceJointe(n) {
  if (!n) return false;
  if (n.childNodes) return n.childNodes.some(aPieceJointe);
  return n.disposition === 'attachment';
}
function resume(m) {
  const e = m.envelope || {};
  return { uid: m.uid, objet: e.subject || '', de: adresses(e.from)[0] || null, a: adresses(e.to),
    date: (m.internalDate || e.date) ? new Date(m.internalDate || e.date).toISOString() : null,
    lu: !!m.flags?.has('\\Seen'), repondu: !!m.flags?.has('\\Answered'), piece_jointe: aPieceJointe(m.bodyStructure) };
}

async function lister(compte, { dossier = 'reception', q = '', avant = null } = {}) {
  return avecBoite(compte, async (c) => {
    const chemin = await cheminDossier(c, dossier);
    if (!chemin) return { emails: [], suite: null, total: 0 };
    return avecDossier(c, chemin, async () => {
      const filtre = q ? { or: [{ from: q }, { to: q }, { subject: q }, { body: q }] } : { all: true };
      let uids = ((await c.search(filtre, { uid: true })) || []).sort((a, b) => b - a);
      const total = uids.length;
      if (avant) uids = uids.filter((u) => u < avant);
      const page = uids.slice(0, PAR_PAGE);
      const emails = [];
      if (page.length) {
        for await (const m of c.fetch(page.join(','), { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true }, { uid: true })) emails.push(resume(m));
      }
      emails.sort((a, b) => b.uid - a.uid);
      return { emails, total, suite: uids.length > PAR_PAGE ? page[page.length - 1] : null };
    });
  });
}

async function nonLus(compte) {
  return avecBoite(compte, async (c) => {
    const s = await c.status('INBOX', { unseen: true });
    return s.unseen || 0;
  });
}

// E-mail complet, analysé. À appeler dossier ouvert.
async function analyser(c, uid) {
  const m = await c.fetchOne(String(uid), { uid: true, size: true }, { uid: true });
  if (!m) throw new ErreurBoite('Cet e-mail n’existe plus dans la boîte.', 404);
  if (m.size > TAILLE_MAX) throw new ErreurBoite('Cet e-mail est trop lourd pour être ouvert dans Locamp. Ouvrez-le dans le webmail OVH.', 413);
  const { source } = await c.fetchOne(String(uid), { source: true }, { uid: true });
  return simpleParser(source, { skipTextToHtml: true });
}
const piecesVisibles = (p) => (p.attachments || []).filter((a) => !(a.related && p.html));
const personnes = (x) => [].concat(x || []).flatMap((y) => adresses(y.value));

async function lire(compte, dossier, uid) {
  return avecBoite(compte, async (c) => {
    const chemin = await cheminDossier(c, dossier);
    if (!chemin) throw new ErreurBoite('Dossier introuvable.', 404);
    return avecDossier(c, chemin, async () => {
      const p = await analyser(c, uid);
      await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      return {
        uid, dossier, objet: p.subject || '', de: personnes(p.from)[0] || null, a: personnes(p.to), cc: personnes(p.cc),
        repondre_a: personnes(p.replyTo)[0] || personnes(p.from)[0] || null,
        date: p.date ? p.date.toISOString() : null, texte: p.text || '', html: p.html || null,
        pieces: piecesVisibles(p).map((a, n) => ({ n, nom: a.filename || `piece-${n + 1}`, type: a.contentType, taille: a.size })),
      };
    });
  });
}

async function piece(compte, dossier, uid, n) {
  return avecBoite(compte, async (c) => {
    const chemin = await cheminDossier(c, dossier);
    if (!chemin) throw new ErreurBoite('Dossier introuvable.', 404);
    return avecDossier(c, chemin, async () => {
      const a = piecesVisibles(await analyser(c, uid))[n];
      if (!a) throw new ErreurBoite('Pièce jointe introuvable.', 404);
      return { nom: a.filename || `piece-${n + 1}`, contenu: a.content };
    });
  });
}

async function marquer(compte, dossier, uid, lu) {
  return avecBoite(compte, async (c) => {
    const chemin = await cheminDossier(c, dossier);
    if (!chemin) throw new ErreurBoite('Dossier introuvable.', 404);
    return avecDossier(c, chemin, () => (lu
      ? c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true }) : c.messageFlagsRemove(String(uid), ['\\Seen'], { uid: true })));
  });
}

// Déplace (jamais de suppression définitive depuis Locamp).
async function deplacer(compte, dossier, uid, vers) {
  return avecBoite(compte, async (c) => {
    const chemin = await cheminDossier(c, dossier); const cible = await cheminDossier(c, vers);
    if (!chemin || !cible) throw new ErreurBoite('Dossier introuvable dans cette boîte.', 404);
    if (chemin === cible) return false;
    return avecDossier(c, chemin, () => c.messageMove(String(uid), cible, { uid: true }));
  });
}

/* ---------- Envoi ---------- */
const echapper = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function transport({ adresse, mdp, serveur }) {
  return nodemailer.createTransport({ ...reglages.parametresServeur(serveur).smtp, auth: { user: adresse, pass: mdp },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 45000, disableFileAccess: true, disableUrlAccess: true });
}

// message : { a[], cc[], objet, corps, fichiers[{nom,type,contenu}], origine: { dossier, uid } | null }
async function envoyer(compte, message) {
  let suite = {};
  if (message.origine) {
    // Fil de discussion : on rattache la réponse à l'e-mail d'origine.
    suite = await avecBoite(compte, async (c) => {
      const chemin = await cheminDossier(c, message.origine.dossier);
      if (!chemin) return {};
      return avecDossier(c, chemin, async () => {
        const m = await c.fetchOne(String(message.origine.uid), { envelope: true, headers: ['references'] }, { uid: true });
        const id = m && m.envelope && m.envelope.messageId;
        if (!id) return {};
        const refs = (String(m.headers || '').replace(/\r?\n\s+/g, ' ').match(/<[^<>\s]+>/g) || []).filter((x) => x !== id).slice(-20);
        return { inReplyTo: id, references: [...refs, id] };
      });
    });
  }
  const brut = await new MailComposer({
    from: { name: compte.nom || '', address: compte.adresse }, to: message.a, cc: message.cc, subject: message.objet,
    text: message.corps,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${echapper(message.corps)}</div>`,
    attachments: (message.fichiers || []).map((f) => ({ filename: f.nom, contentType: f.type, content: f.contenu })),
    disableFileAccess: true, disableUrlAccess: true, ...suite,
  }).compile().build();

  const t = transport({ adresse: compte.adresse, mdp: motDePasse(compte), serveur: compte.serveur });
  try { await t.sendMail({ envelope: { from: compte.adresse, to: [...message.a, ...message.cc] }, raw: brut }); }
  catch (e) {
    const tr = traduire(e);
    if (tr.motif === 'connexion') {
      console.error('[boite-mail:envoi]', e.code || '', e.message);
      throw new ErreurBoite('L’e-mail n’a pas pu être confirmé par le serveur d’envoi. Vérifiez le dossier Envoyés avant de recommencer.', 502, 'envoi');
    }
    throw tr;
  } finally { t.close(); }

  // L'e-mail est parti : ce qui suit ne doit plus faire croire à un échec.
  let copie = true;
  try {
    await avecBoite(compte, async (c) => {
      const env = await cheminDossier(c, 'envoyes');
      if (env) await c.append(env, brut, ['\\Seen']); else copie = false;
      if (message.origine && suite.inReplyTo) {
        const chemin = await cheminDossier(c, message.origine.dossier);
        await avecDossier(c, chemin, () => c.messageFlagsAdd(String(message.origine.uid), ['\\Answered'], { uid: true }));
      }
    });
  } catch { copie = false; }
  return { envoye: true, copie };
}

/* ---------- Connexion d'une boîte ---------- */
// Vérifie les identifiants. La lecture est obligatoire ; l'envoi peut être
// bloqué par l'hébergeur de Locamp (Render gratuit), la boîte reste lisible.
async function verifier({ adresse, mdp, serveur }) {
  let c;
  try { c = await ouvrir({ adresse, mdp, serveur }); } catch (e) { throw traduire(e); }
  let repere;
  try { repere = await c.status('INBOX', { uidNext: true, uidValidity: true }); }
  catch (e) { throw traduire(e); }
  finally { c.logout().catch(() => c.close()); }
  const envoi_ok = await verifierEnvoi({ adresse, mdp, serveur });
  return { envoi_ok, dernier_uid: Math.max(0, Number(repere.uidNext || 1) - 1), uid_validite: String(repere.uidValidity || '') };
}
async function verifierEnvoi(cx) {
  const t = transport(cx);
  try { await t.verify(); return true; }
  catch (e) { console.error('[boite-mail:smtp]', e.code || '', e.message); return false; }
  finally { t.close(); }
}

/* ---------- Nouveaux e-mails -> notifications ---------- */
async function releverCamping(compte) {
  const maj = (champs) => supabase.from('email_comptes').update(champs).eq('camping_id', compte.camping_id);
  let nouveaux; let repere;
  try {
    ({ nouveaux, repere } = await avecBoite(compte, async (c) => {
      const s = await c.status('INBOX', { uidNext: true, uidValidity: true });
      const r = { dernier: Math.max(0, Number(s.uidNext || 1) - 1), validite: String(s.uidValidity || '') };
      // Boîte recréée chez l'hébergeur : on repart de maintenant, sans tout signaler.
      if (r.validite !== String(compte.uid_validite || '') || r.dernier <= Number(compte.dernier_uid)) return { nouveaux: [], repere: r };
      return avecDossier(c, 'INBOX', async () => {
        const uids = ((await c.search({ uid: `${Number(compte.dernier_uid) + 1}:*`, seen: false }, { uid: true })) || [])
          .filter((u) => u > Number(compte.dernier_uid) && u <= r.dernier);
        const l = [];
        if (uids.length) for await (const m of c.fetch(uids.slice(-20).join(','), { uid: true, envelope: true, flags: true }, { uid: true })) l.push(resume(m));
        return { nouveaux: l.filter((m) => m.de && m.de.adresse !== compte.adresse), nb: uids.length, repere: r };
      });
    }));
  } catch (e) {
    // Mot de passe changé : on arrête d'essayer, sinon OVH finit par bloquer l'adresse.
    if (e.motif === 'identifiants') await maj({ statut: 'erreur' });
    return { erreur: e.message };
  }
  if (repere.dernier === Number(compte.dernier_uid) && repere.validite === String(compte.uid_validite || '')) return { nouveaux: 0 };
  // Le repère avance AVANT de notifier, et une seule fois : deux relevés
  // simultanés ne peuvent pas signaler le même e-mail.
  const { data: pris, error } = await maj({ dernier_uid: repere.dernier, uid_validite: repere.validite })
    .eq('dernier_uid', compte.dernier_uid).select('camping_id').maybeSingle();
  if (error) return { erreur: error.message };
  if (!pris || !nouveaux.length) return { nouveaux: 0 };

  const { creerNotifsStaff } = require('./notifications');
  const base = { type: 'nouvel_email', lien: '#/emails', perm: 'messagerie' };
  const nom = (m) => m.de.nom || m.de.adresse;
  if (nouveaux.length <= 3) {
    for (const m of nouveaux) await creerNotifsStaff(compte.camping_id, { ...base, titre: `E-mail de ${nom(m)}`.slice(0, 120), corps: (m.objet || '(sans objet)').slice(0, 200) });
  } else {
    await creerNotifsStaff(compte.camping_id, { ...base, titre: `${nouveaux.length} nouveaux e-mails`,
      corps: [...new Set(nouveaux.map(nom))].slice(0, 4).join(', ').slice(0, 200) });
  }
  return { nouveaux: nouveaux.length };
}

let enCours = null; let dernierReleve = 0;
function releverTout() {
  if (enCours) return enCours;
  dernierReleve = Date.now();
  enCours = (async () => {
    const { data, error } = await supabase.from('email_comptes').select('*').eq('statut', 'ok');
    if (error) return { boites: 0 };   // db/30 absente
    const r = await Promise.all((data || []).map((c) => releverCamping(c).catch((e) => ({ erreur: e.message }))));
    return { boites: r.length, nouveaux: r.reduce((s, x) => s + (x.nouveaux || 0), 0), erreurs: r.filter((x) => x.erreur).length };
  })().finally(() => { enCours = null; });
  return enCours;
}
// Appelée par l'activité du serveur : au plus toutes les 10 minutes.
function verifierNouveaux() {
  if (Date.now() - dernierReleve < 10 * 60 * 1000) return;
  releverTout().catch((e) => console.error('[boite-mail:releve]', e.message));
}

module.exports = { ErreurBoite, SERVEUR_DEFAUT, reglages, parametresServeur, lireCompte, motDePasse, fermer, lister, nonLus, lire, piece,
  marquer, deplacer, envoyer, verifier, verifierEnvoi, releverCamping, releverTout, verifierNouveaux };
