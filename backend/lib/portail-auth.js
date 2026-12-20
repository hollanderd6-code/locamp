// ============================================================
//  Authentification du portail locataire (mot de passe + activation)
//  L'accès est réservé aux résidents créés par le camping (table residents,
//  actif = true) : seul un e-mail déjà enregistré peut recevoir un lien de
//  création de mot de passe. Aucune auto-inscription possible.
//
//  Une même adresse peut figurer sur PLUSIEURS fiches actives : un couple
//  qui loue deux emplacements, un locataire présent dans deux campings.
//  L'adresse identifie la personne ; le mot de passe vaut donc pour toutes
//  ses fiches, et la connexion lui fait choisir son espace s'il en a plusieurs.
// ============================================================
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { supabase } = require('./supabase');
const { sendEmail } = require('./email');

const JWT_SECRET = process.env.JWT_SECRET;

const norm = (e) => String(e || '').toLowerCase().trim();
// 8 caractères minimum, au moins une lettre et un chiffre (cohérent avec le front).
const mdpValide = (m) => typeof m === 'string' && /^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(m);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const baseUrl = () => (process.env.PUBLIC_APP_URL || '').replace(/\/$/, '');

function sessionToken(r) {
  return jwt.sign({ typ: 'resident', rid: r.id, cid: r.camping_id, email: r.email }, JWT_SECRET, { expiresIn: '7d' });
}
// Lien « mot de passe oublié » : 2 heures. Invitation envoyée par le camping :
// 7 jours, le locataire ne lit pas forcément ses e-mails le jour même.
function motDePasseToken(r, duree = '2h') {
  return jwt.sign({ typ: 'resident-pwd', rid: r.id, cid: r.camping_id, email: r.email }, JWT_SECRET, { expiresIn: duree });
}
function lirePwdJeton(jeton) {
  try { const p = jwt.verify(jeton, JWT_SECRET); return p.typ === 'resident-pwd' ? p : null; }
  catch { return null; }
}

const CH = 'id,camping_id,nom,prenom,email,actif,mot_de_passe_hash,emplacement_id';

// Toutes les fiches ACTIVES portant cette adresse, quelle que soit la casse
// ou les espaces saisis sur la fiche. ilike sert de pré-filtre (insensible à
// la casse) ; l'égalité exacte est vérifiée ensuite, ce qui neutralise les
// caractères joker (_ % *) qu'une adresse peut contenir.
async function parEmail(email) {
  const e = norm(email);
  if (!e || !e.includes('@')) return [];
  const { data, error } = await supabase.from('residents').select(CH)
    .ilike('email', e).eq('actif', true);
  if (error) throw error;
  return (data || []).filter((r) => norm(r.email) === e);
}
async function parId(id) {
  const { data } = await supabase.from('residents').select(CH).eq('id', id).maybeSingle();
  return data || null;
}

// Libellé lisible de chaque fiche (« Camping des Pins — emplacement 12 »),
// pour qu'un locataire à plusieurs espaces sache lequel il ouvre.
async function libelles(fiches) {
  const cids = [...new Set(fiches.map((f) => f.camping_id))];
  const eids = [...new Set(fiches.map((f) => f.emplacement_id).filter(Boolean))];
  const [{ data: camps }, { data: emps }] = await Promise.all([
    supabase.from('campings').select('id,nom,raison_sociale').in('id', cids),
    eids.length ? supabase.from('emplacements').select('id,numero').in('id', eids) : Promise.resolve({ data: [] }),
  ]);
  const cn = {}; (camps || []).forEach((c) => { cn[c.id] = c.nom || c.raison_sociale || 'Camping'; });
  const en = {}; (emps || []).forEach((e) => { en[e.id] = e.numero; });
  const out = {};
  for (const f of fiches) {
    const emp = f.emplacement_id && en[f.emplacement_id] ? ` — emplacement ${en[f.emplacement_id]}` : '';
    out[f.id] = `${cn[f.camping_id] || 'Camping'}${emp}`;
  }
  return out;
}

function htmlLien({ prenom, intro, lien, bouton, applis = false }) {
  return `<p>Bonjour ${esc(prenom || '')},</p>`
    + `<p>${intro}</p>`
    + `<p><a href="${lien}" style="display:inline-block;padding:12px 22px;background:#175243;color:#fff;`
    + `border-radius:8px;text-decoration:none;font-weight:600">${bouton}</a></p>`
    + `<p style="font-size:13px;color:#444">Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur :<br>`
    + `<span style="word-break:break-all">${lien}</span></p>`
    + (applis ? blocApplis() : '');
}

// Appli locataire « Mon camping » : liens des stores (surchargeables par variables d'environnement).
const APPLI_ANDROID = process.env.APPLI_LOCATAIRE_ANDROID_URL || 'https://play.google.com/store/apps/details?id=com.locamp.portail';
const APPLI_IOS = process.env.APPLI_LOCATAIRE_IOS_URL || '';
function blocApplis() {
  const btn = (url, txt) => `<a href="${url}" style="display:inline-block;margin:4px 8px 4px 0;padding:10px 16px;background:#fff;`
    + `color:#175243;border:1.5px solid #175243;border-radius:8px;text-decoration:none;font-weight:600">${txt}</a>`;
  const boutons = [APPLI_IOS ? btn(APPLI_IOS, 'Télécharger sur l’App Store (iPhone)') : '',
    APPLI_ANDROID ? btn(APPLI_ANDROID, 'Télécharger sur Google Play (Android)') : ''].join('');
  if (!boutons) return '';
  return `<div style="margin-top:22px;padding:16px 18px;background:#EAF3EE;border-radius:10px">`
    + `<p style="margin:0 0 6px;font-weight:700;color:#175243">📱 Installez l’application « Mon camping »</p>`
    + `<p style="margin:0 0 10px;font-size:14px;color:#333">Recevez une notification dès qu’une facture, un message ou un document `
    + `à signer vous attend. Connectez-vous dans l’application avec votre adresse e-mail et le mot de passe choisi ci-dessus.</p>`
    + `<p style="margin:0">${boutons}</p></div>`;
}

// Dates de suivi (db/24) : best-effort, sans effet si la migration n'est pas passée.
async function noterSuivi(ids, champs) {
  try {
    const liste = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
    if (!liste.length) return;
    const { error } = await supabase.from('residents').update(champs).in('id', liste);
    if (error && !/column/i.test(error.message)) console.error('[portail:suivi]', error.message);
  } catch (e) { console.error('[portail:suivi]', e.message); }
}

// Envoi du lien de création/réinitialisation. Réponse TOUJOURS générique
// (pas d'énumération d'e-mails). N'envoie un mail que si l'e-mail est enregistré.
// Un seul lien suffit même avec plusieurs fiches : le mot de passe choisi
// s'applique à toutes les fiches de la même adresse.
async function demanderReset(email) {
  const generic = {
    ok: true,
    message: 'Si votre adresse est enregistrée par le camping, vous allez recevoir un e-mail pour définir votre mot de passe.',
  };
  const fiches = await parEmail(email);
  if (!fiches.length) return generic;
  const r = fiches[0];

  const creer = !fiches.some((f) => f.mot_de_passe_hash);
  const tok = motDePasseToken(r);
  const lien = `${baseUrl()}/portail/?${creer ? 'activation' : 'reset'}=${tok}`;
  const html = htmlLien({
    prenom: r.prenom,
    intro: `Pour ${creer ? 'créer' : 'réinitialiser'} le mot de passe de votre espace locataire, `
      + 'cliquez sur le bouton ci-dessous (lien valable 2 heures) :',
    lien, bouton: 'Définir mon mot de passe',
  });

  const out = await sendEmail({
    to: norm(r.email),
    subject: creer ? 'Créez le mot de passe de votre espace locataire' : 'Réinitialisation de votre mot de passe',
    html,
  });
  if (process.env.PORTAIL_DEV === 'true' && out.skipped) return { ...generic, dev_lien: lien };
  return generic;
}

// Invitation envoyée par le camping (création du résident ou bouton « Renvoyer
// l'invitation »). Renvoie { ok, envoye_a, simule?, lien_dev? } ou { error }.
async function envoyerActivation(residentId, { renvoi = false } = {}) {
  const r = await parId(residentId);
  if (!r || !r.actif) return { error: 'Résident introuvable ou inactif' };
  const email = norm(r.email);
  if (!email || !email.includes('@')) return { error: 'Aucune adresse e-mail valide sur la fiche' };

  // Adresse déjà activée sur une autre fiche : pas de nouveau mot de passe à
  // créer, on le prévient simplement que ce nouvel espace est accessible.
  const fiches = await parEmail(email);
  const dejaActive = fiches.some((f) => f.mot_de_passe_hash);

  const { data: camp } = await supabase.from('campings').select('nom,raison_sociale').eq('id', r.camping_id).maybeSingle();
  const nomCamping = camp?.nom || camp?.raison_sociale || 'votre camping';

  let lien, html;
  if (dejaActive) {
    lien = `${baseUrl()}/portail/`;
    html = htmlLien({
      prenom: r.prenom,
      intro: `Votre espace locataire de <b>${esc(nomCamping)}</b> est accessible avec votre adresse `
        + `<b>${esc(email)}</b> et votre mot de passe habituel.`,
      lien, bouton: 'Ouvrir mon espace', applis: true,
    });
  } else {
    lien = `${baseUrl()}/portail/?activation=${motDePasseToken(r, '7d')}`;
    html = htmlLien({
      prenom: r.prenom,
      intro: `<b>${esc(nomCamping)}</b> vous ouvre un espace locataire : factures, paiements, documents et messages. `
        + 'Pour l’activer, choisissez votre mot de passe (lien valable 7 jours) :',
      lien, bouton: 'Activer mon espace', applis: true,
    });
  }

  const out = await sendEmail({
    to: email,
    subject: renvoi || !dejaActive ? `Votre espace locataire — ${nomCamping}` : `Nouvel espace locataire — ${nomCamping}`,
    html,
  });
  if (!out.skipped) await noterSuivi(r.id, { portail_invite_le: new Date().toISOString() });
  return {
    ok: true,
    envoye_a: email,
    simule: !!out.skipped,
    lien_dev: process.env.PORTAIL_DEV === 'true' && out.skipped ? lien : undefined,
  };
}

// Vérifie le lien avant d'afficher le formulaire (renvoie l'e-mail + statut).
async function verifierActivation(jeton) {
  const p = lirePwdJeton(jeton);
  if (!p) return { error: 'Lien invalide ou expiré. Redemandez-en un depuis « Mot de passe oublié ».' };
  const r = await parId(p.rid);
  if (!r || !r.actif) return { error: 'Compte introuvable.' };
  return { email: norm(r.email), deja_actif: !!r.mot_de_passe_hash };
}

// Définit (ou redéfinit) le mot de passe — sur TOUTES les fiches actives de
// la même adresse — puis ouvre la session.
async function definirMotDePasse(jeton, mot_de_passe) {
  const p = lirePwdJeton(jeton);
  if (!p) return { error: 'Lien invalide ou expiré. Redemandez-en un.', code: 410 };
  if (!mdpValide(mot_de_passe)) return { error: '8 caractères minimum, dont au moins une lettre et un chiffre.', code: 400 };
  const r = await parId(p.rid);
  if (!r || !r.actif) return { error: 'Compte introuvable.', code: 404 };

  const hash = await bcrypt.hash(mot_de_passe, 10);
  const fiches = await parEmail(r.email);
  const ids = [...new Set([r.id, ...fiches.map((f) => f.id)])];
  // Première activation (aucune fiche de cette adresse n'avait de mot de passe) ?
  const premiere = ![r, ...fiches].some((f) => f.mot_de_passe_hash);
  const { error } = await supabase.from('residents').update({ mot_de_passe_hash: hash }).in('id', ids);
  if (error) return { error: 'Enregistrement impossible. La migration db/15_portail_mdp.sql a-t-elle été exécutée ?', code: 500 };
  if (premiere) {
    const maintenant = new Date().toISOString();
    await noterSuivi(ids, { portail_active_le: maintenant, portail_derniere_visite: maintenant });
    // Le gérant de chaque camping concerné est prévenu (cloche + push).
    const { creerNotifsStaff } = require('./notifications');
    const parCamping = new Map();
    [r, ...fiches].forEach((f) => { if (f.actif !== false && !parCamping.has(f.camping_id)) parCamping.set(f.camping_id, f); });
    for (const [cid, f] of parCamping) {
      const nom = `${f.prenom || ''} ${f.nom || ''}`.trim() || f.email;
      creerNotifsStaff(cid, {
        type: 'espace_active', perm: 'gerer_residents',
        titre: `Espace locataire activé : ${nom}`,
        corps: `${nom} a créé son compte et peut maintenant consulter ses factures, documents et messages.`,
        entite: 'resident', entite_id: f.id, lien: `#/residents/${f.id}`,
      }).catch(() => {});
    }
  }
  return { token: sessionToken(r) };
}

// Connexion e-mail + mot de passe (le mode principal dans l'app).
// Une seule fiche correspond : { token }. Plusieurs : { espaces: [{ token, libelle }] },
// le portail demande alors lequel ouvrir.
async function connexion(email, mot_de_passe) {
  const fiches = await parEmail(email);
  if (!fiches.length) return { error: 'E-mail ou mot de passe incorrect.', code: 401 };
  const avecMdp = fiches.filter((f) => f.mot_de_passe_hash);
  if (!avecMdp.length) {
    return { error: 'Compte non activé. Cliquez sur « Mot de passe oublié » pour définir votre mot de passe.', code: 403, non_active: true };
  }
  const ok = [];
  for (const f of avecMdp) {
    if (await bcrypt.compare(mot_de_passe || '', f.mot_de_passe_hash)) ok.push(f);
  }
  if (!ok.length) return { error: 'E-mail ou mot de passe incorrect.', code: 401 };
  // Dans un même camping, toutes ses fiches s'ouvrent ensemble (un seul espace,
  // tous ses emplacements). Le choix ne reste que s'il loue dans plusieurs campings.
  const parCamping = new Map();
  for (const f of ok) {
    if (!parCamping.has(f.camping_id)) parCamping.set(f.camping_id, []);
    parCamping.get(f.camping_id).push(f);
  }
  if (parCamping.size === 1) return { token: sessionToken(ok[0]) };

  const noms = await libelles(ok);
  return { espaces: [...parCamping.values()].map((fs) => {
    const camping = noms[fs[0].id].split(' — ')[0];
    const nums = fs.map((f) => (noms[f.id].split(' — emplacement ')[1] || null)).filter(Boolean);
    const libelle = nums.length > 1 ? `${camping} — emplacements ${nums.join(', ')}`
      : nums.length ? `${camping} — emplacement ${nums[0]}` : camping;
    return { token: sessionToken(fs[0]), libelle };
  }) };
}

module.exports = {
  noterSuivi, blocApplis,
  norm,
  parEmail,
  libelles,
  demanderReset,
  envoyerActivation,
  verifierActivation,
  activerCompte: definirMotDePasse,
  reinitialiser: definirMotDePasse,
  connexion,
};
