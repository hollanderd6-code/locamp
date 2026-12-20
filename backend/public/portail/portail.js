/* ============ Portail locataire — logique ============ */
let RTOKEN = localStorage.getItem('lc_portail') || null;
const API = window.LOCAMP_API || '';   // '' en web (relatif) ; URL Render absolue en app mobile

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const eur = (n) => Number(n || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const dfr = (d) => d ? new Date(d).toLocaleDateString('fr-FR') : '—';

function toast(msg, err = false) {
  const t = $('#toast');
  t.innerHTML = `<span class="t-ic">${err ? '!' : '✓'}</span><span></span>`;
  t.lastElementChild.textContent = msg;
  t.className = 'toast ' + (err ? 'err' : 'ok');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), err ? 5000 : 4000);
}
const CHARGE = '<div class="chargement"><span class="spin"></span>Chargement…</div>';

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (!(opts.body instanceof FormData) && opts.body) headers['Content-Type'] = 'application/json';
  if (RTOKEN) headers['Authorization'] = 'Bearer ' + RTOKEN;
  const r = await fetch(API + path, { ...opts, headers, body: opts.body instanceof FormData ? opts.body : (opts.body ? JSON.stringify(opts.body) : undefined) });
  const data = await r.json().catch(() => ({}));
  // 401 sans session ouverte = mauvais identifiants : on montre le message du serveur.
  if (r.status === 401 && headers['Authorization']) { logout(); throw new Error('Session expirée, reconnectez-vous.'); }
  if (!r.ok) throw new Error(data.error || 'Erreur serveur');
  return data;
}

const ECRANS = ['#ecran-connexion', '#ecran-activation', '#ecran-oubli', '#ecran-email', '#ecran-envoye', '#ecran-espaces', '#espace'];
function show(id) {
  ECRANS.forEach((s) => $(s)?.classList.add('hidden'));
  $(id).classList.remove('hidden');
}
function showEmail() { show('#ecran-email'); }
window.showEmail = showEmail;

function logout() { RTOKEN = null; localStorage.removeItem('lc_portail'); show('#ecran-connexion'); }

/* ---------- entrée : lien magique dans l'URL ? ---------- */
let JETON_EN_COURS = null;   // activation ou réinitialisation

async function boot() {
  const p = new URLSearchParams(location.search);
  const activation = p.get('activation');
  const reset = p.get('reset');
  const magic = p.get('token');
  const paiement = p.get('paiement');   // retour de Stripe Checkout
  if (paiement) history.replaceState({}, '', '/portail/');

  // 1. Lien d'activation (première connexion) : le clic prouve que l'adresse est bien la sienne
  if (activation) {
    history.replaceState({}, '', '/portail/');
    try {
      const d = await api(`/api/portail/activation/${activation}`);
      JETON_EN_COURS = { type: 'activation', jeton: activation };
      $('#act-email').textContent = d.email || '';
      if (d.deja_actif) {
        $('#act-titre').textContent = 'Nouveau mot de passe';
        $('#act-intro').textContent = 'Choisissez un nouveau mot de passe pour votre espace.';
      }
      show('#ecran-activation');
      return;
    } catch (e) {
      show('#ecran-connexion');
      erreurCx(e.message);
      return;
    }
  }

  // 2. Lien de réinitialisation
  if (reset) {
    history.replaceState({}, '', '/portail/');
    JETON_EN_COURS = { type: 'reset', jeton: reset };
    $('#act-titre').textContent = 'Nouveau mot de passe';
    $('#act-intro').textContent = 'Choisissez votre nouveau mot de passe.';
    $('#act-email').textContent = '';
    show('#ecran-activation');
    return;
  }

  // 3. Lien magique (secours)
  if (magic) {
    history.replaceState({}, '', '/portail/');
    try {
      const data = await api('/api/portail/session', { method: 'POST', body: { token: magic } });
      RTOKEN = data.token; localStorage.setItem('lc_portail', RTOKEN);
    } catch (e) { toast(e.message, true); }
  }

  // 4. Session déjà ouverte
  if (RTOKEN) {
    try {
      await chargerEspace(); show('#espace');
      if (paiement === 'ok') toast('Paiement reçu, merci ! Il apparaîtra sur votre facture dans quelques instants.');
      else if (paiement === 'annule') toast('Paiement annulé : rien n\u2019a été débité.', true);
      return;
    }
    catch { logout(); }
  }
  if (paiement === 'ok') toast('Paiement reçu, merci ! Connectez-vous pour voir votre facture.');
  show('#ecran-connexion');
}

function erreurCx(msg) {
  const e = $('#cx-err');
  e.textContent = msg;
  e.classList.remove('hidden');
}

async function ouvrirSession(token) {
  RTOKEN = token;
  localStorage.setItem('lc_portail', RTOKEN);
  await chargerEspace();
  show('#espace');
}

/* ---------- connexion par mot de passe ---------- */
$('#form-connexion').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#btn-connexion');
  btn.disabled = true; btn.textContent = 'Connexion…';
  $('#cx-err').classList.add('hidden');
  try {
    const d = await api('/api/portail/connexion', {
      method: 'POST',
      body: { email: $('#cx-email').value.trim(), mot_de_passe: $('#cx-mdp').value },
    });
    if (d.espaces) {
      btn.disabled = false; btn.textContent = 'Se connecter';
      choisirEspace(d.espaces);
      return;
    }
    await ouvrirSession(d.token);
  } catch (err) {
    erreurCx(err.message);
    btn.disabled = false; btn.textContent = 'Se connecter';
  }
});

/* ---------- plusieurs espaces pour la même adresse ---------- */
function choisirEspace(espaces) {
  const liste = $('#liste-espaces');
  liste.innerHTML = espaces.map((e, i) =>
    `<button class="btn btn-primary btn-block" data-i="${i}" style="margin-top:10px">${esc(e.libelle)}</button>`).join('');
  liste.querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
    try { await ouvrirSession(espaces[Number(b.dataset.i)].token); }
    catch (err) { toast(err.message, true); }
  }));
  show('#ecran-espaces');
}
$('#lien-retour-cx3').addEventListener('click', (e) => { e.preventDefault(); show('#ecran-connexion'); });

/* ---------- activation / nouveau mot de passe ---------- */
$('#form-activation').addEventListener('submit', async (e) => {
  e.preventDefault();
  const mdp = $('#act-mdp').value;
  const mdp2 = $('#act-mdp2').value;
  const err = $('#act-err');
  err.classList.add('hidden');

  if (mdp !== mdp2) {
    err.textContent = 'Les deux mots de passe ne correspondent pas.';
    err.classList.remove('hidden');
    return;
  }
  const btn = $('#btn-activation');
  btn.disabled = true; btn.textContent = 'Enregistrement…';
  try {
    const route = JETON_EN_COURS.type === 'activation' ? '/api/portail/activation' : '/api/portail/mdp-reinit';
    const d = await api(route, {
      method: 'POST',
      body: { jeton: JETON_EN_COURS.jeton, mot_de_passe: mdp },
    });
    toast(d.message || 'Espace activé');
    await ouvrirSession(d.token);
  } catch (e2) {
    err.textContent = e2.message;
    err.classList.remove('hidden');
    btn.disabled = false; btn.textContent = 'Activer mon espace';
  }
});

/* ---------- mot de passe oublié ---------- */
$('#lien-oubli').addEventListener('click', (e) => { e.preventDefault(); show('#ecran-oubli'); });
$('#lien-magique').addEventListener('click', (e) => { e.preventDefault(); show('#ecran-email'); });
$('#lien-retour-cx').addEventListener('click', (e) => { e.preventDefault(); show('#ecran-connexion'); });
$('#lien-retour-cx2').addEventListener('click', (e) => { e.preventDefault(); show('#ecran-connexion'); });

$('#form-oubli').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#btn-oubli');
  btn.disabled = true; btn.textContent = 'Envoi…';
  try {
    const out = await api('/api/portail/mdp-oublie', { method: 'POST', body: { email: $('#ob-email').value.trim() } });
    const info = $('#ob-info');
    info.textContent = out.message;
    info.classList.remove('hidden');
  } catch (err) { toast(err.message, true); }
  btn.disabled = false; btn.textContent = 'Envoyer le lien';
});

/* ---------- écran e-mail ---------- */
$('#form-email').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#btn-email'); btn.disabled = true;
  try {
    const out = await api('/api/portail/demande-acces', { method: 'POST', body: { email: $('#email').value } });
    if (out.dev_lien) { // mode dev : lien direct
      const info = $('#email-info');
      info.innerHTML = `Mode test : <a href="${out.dev_lien}">cliquer ici pour vous connecter</a>`;
      info.classList.remove('hidden');
    } else {
      show('#ecran-envoye');
    }
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; }
});

/* ---------- espace ---------- */
async function chargerEspace() {
  const [moi, { factures }, { documents }, presta, msgs] = await Promise.all([
    api('/api/portail/moi'), api('/api/portail/factures'), api('/api/portail/documents'),
    api('/api/portail/prestations').catch(() => ({ prestations: [] })),
    api('/api/portail/messages').catch(() => ({ messages: [] })),
  ]);
  const { resident, emplacement, camping, paiement_en_ligne } = moi;
  window._taxeSejour = !!moi.taxe_sejour;
  // Plusieurs emplacements dans le même espace : chaque élément dit le sien.
  const empls = moi.emplacements || [];
  window._empl = {};
  if (empls.length > 1) empls.forEach((e) => { window._empl[e.resident_id] = e.numero; });
  if (window.absCharger) window.absCharger();
  if (window.annCharger) window.annCharger();
  // Paiement en ligne : masqué dans l'app mobile (conformité Apple Guideline 3.1.1), gardé sur le web.
  window._payok = !!paiement_en_ligne && !window.LOCAMP_NATIVE;

  /* Le pied ne parle de paiements que s'il y en a. Annoncer des paiements
     chiffres sur un portail qui n'encaisse pas fait chercher un bouton
     inexistant — et jette le doute sur le reste de la phrase. */
  majPied();

  $('#hello').textContent = `Bonjour ${resident.prenom || resident.nom}`;
  /* Deux lignes plutot qu'une ellipse : l'emplacement est la seule information
     qui distingue un resident d'un autre, et c'est justement lui que le
     troncage emportait. On construit deux lignes au lieu de joindre par « · » —
     redecouper la chaine apres coup casserait sur un nom contenant un point
     median. */
  {
    const bouts = [camping?.nom, empls.length > 1 ? `Emplacements ${empls.map((e) => e.numero).join(' · ')}`
      : (emplacement ? `Emplacement ${emplacement.numero}` : null)].filter(Boolean);
    const el = $('#sous-titre');
    el.innerHTML = '';
    if (bouts.length) {
      const l1 = document.createElement('span');
      l1.className = 'ctx-camping';
      l1.textContent = bouts[0];
      el.appendChild(l1);
    }
    if (bouts.length > 1) {
      const l2 = document.createElement('span');
      l2.className = 'ctx-empl';
      l2.textContent = bouts.slice(1).join(' · ');
      el.appendChild(l2);
    }
  }

  // hero solde = somme des restes dus + retard le plus ancien
  // + solde repris d'avant Locamp : reste dû (débiteur) ou avance (créditeur).
  const rep = moi.solde_repris || { reste: 0, avance: 0 };
  const dues = factures.filter((f) => !['avoir', 'annulee'].includes(f.statut) && f.reste > 0.004);
  const duFactures = dues.reduce((s, f) => s + f.reste, 0);
  const du = Math.max(0, Math.round((duFactures + rep.reste - rep.avance) * 100) / 100);
  const avanceRestante = Math.max(0, Math.round((rep.avance - duFactures - rep.reste) * 100) / 100);
  const maxRetard = Math.max(0, ...dues.map((f) => f.jours_retard || 0));
  const nbDus = (rep.reste > 0.004 ? 'Solde antérieur' + (dues.length ? ' + ' : '') : '')
    + (dues.length ? `${dues.length} facture${dues.length > 1 ? 's' : ''}` : '') + ' à régler';
  $('#hero-solde').innerHTML = `
    <div class="solde ${du > 0.004 ? 'du' : 'ok'}">
      <div class="solde-lib">${du > 0.004 ? 'Reste à régler' : 'Votre situation'}</div>
      <div class="solde-montant">${du > 0.004 ? eur(du) : 'À jour'}</div>
      <div class="solde-sous">${du > 0.004
    ? (maxRetard > 0 ? `En retard de ${maxRetard} jour${maxRetard > 1 ? 's' : ''}` : nbDus)
    : (avanceRestante > 0.004 ? `Avance en votre faveur : ${eur(avanceRestante)}` : 'Aucun paiement en attente. Merci !')}</div>
      ${du > 0.004 && dues.length && window._payok ? `<button class="btn solde-cta" onclick="payerPlusAncienne()">Payer en ligne</button>
        <div class="solde-note">Carte bancaire · paiement sécurisé</div>` : ''}
    </div>
    <div class="raccourcis">
      <button type="button" onclick="allerOnglet('messages')"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H8l-4 4z"/></svg>Écrire au camping</button>
      <button type="button" onclick="allerOnglet('documents')"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v4h16v-4"/></svg>Envoyer un document</button>
      <button type="button" onclick="allerOnglet('factures')"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/></svg>Mes factures</button>
    </div>`;

  window._factures = factures;

  // séjours & prestations en préparation
  const TYPELIB = { sejour: 'Séjour', vente: 'Vente', charge: 'Charges', caution: 'Caution' };
  const prestations = presta.prestations || [];
  if (prestations.length) {
    $('#sec-sejours').classList.remove('hidden');
    $('#liste-sejours').innerHTML = prestations.map((p) => `
      <div class="fac">
        <div>
          <div class="l1">${esc(p.designation)}</div>
          <div class="l2">${esc(TYPELIB[p.type] || p.type)}${empl(p)}${p.date_debut ? ` · du ${dfr(p.date_debut)}${p.date_fin ? ' au ' + dfr(p.date_fin) : ''}` : ''}</div>
        </div>
        <div class="actions"><span class="m">${eur(p.montant_ttc)}</span></div>
      </div>`).join('');
  } else {
    $('#sec-sejours').classList.add('hidden');
  }

  // factures
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const titreFacture = (f) => {
    const m = /^(\d{4})-(\d{2})$/.exec(f.periode || '');
    if (m) { const t = MOIS[Number(m[2]) - 1]; return t.charAt(0).toUpperCase() + t.slice(1) + ' ' + m[1]; }
    return f.statut === 'avoir' ? 'Avoir' : 'Facture du ' + dfr(f.date_emission);
  };
  const etatFacture = (f) => {
    if (f.statut === 'avoir') return { cls: 'gris', txt: 'Avoir' };
    if (f.statut === 'annulee') return { cls: 'gris', txt: 'Annulée' };
    if (f.reste <= 0.004) return { cls: 'vert', txt: 'Payée' };
    if (f.jours_retard > 0) return { cls: 'rouge', txt: `En retard · ${f.jours_retard} j` };
    return { cls: 'ambre', txt: f.date_echeance ? `À payer avant le ${dfr(f.date_echeance)}` : 'À payer' };
  };
  // Le solde repris n'est pas une facture : une ligne à part, sans PDF ni paiement en ligne.
  const ligneRepris = (rep.reste > 0.004 || rep.avance > 0.004) ? `
    <article class="fac">
      <div class="fac-l1"><div><h3>Solde antérieur</h3><div class="l2">Repris de votre compte au ${dfr(rep.date_reprise)}</div></div>
        <span class="m">${eur(rep.reste > 0.004 ? rep.reste : rep.avance)}</span></div>
      <div class="fac-l2"><span class="etiq ${rep.reste > 0.004 ? 'ambre' : 'vert'}">${rep.reste > 0.004 ? 'À régler auprès du camping' : 'Avance en votre faveur'}</span></div>
    </article>` : '';
  $('#liste-factures').innerHTML = ligneRepris + (factures.length ? factures.map((f) => {
    const e = etatFacture(f);
    const payable = window._payok && f.reste > 0.004 && !['avoir', 'annulee'].includes(f.statut);
    return `
    <article class="fac${e.cls === 'rouge' ? ' retard' : ''}">
      <div class="fac-l1"><div><h3>${esc(titreFacture(f))}</h3><div class="l2">${esc(f.numero)}${empl(f)}</div></div>
        <span class="m">${eur(f.total_ttc)}</span></div>
      <div class="fac-l2"><span class="etiq ${e.cls}">${esc(e.txt)}</span>
        <div class="actions">
          <button class="btn btn-ghost btn-sm" onclick="voirPdf('${f.id}')">PDF</button>
          ${payable ? `<button class="btn btn-primary btn-sm" onclick="payer('${f.id}')">Payer ${eur(f.reste)}</button>` : ''}
        </div></div>
    </article>`;
  }).join('') : (ligneRepris ? '' : '<p class="note">Aucune facture pour le moment.</p>'));

  // documents
  $('#liste-docs').innerHTML = documents.length ? documents.map((d) => `
    <div class="doc">
      <div><div class="t">${esc(libType(d.type))}</div><div class="d">${esc(d.nom_fichier || '')} · ${dfr(d.created_at)}${empl(d)}</div></div>
      <button class="btn btn-ghost btn-sm" onclick="voirDoc('${d.id}')">Ouvrir</button>
    </div>`).join('') : '<p class="note">Aucun document dans votre dossier.</p>';

  // messages
  renderMessages(msgs.messages || []);
  majOngletMessages();

  // documents à signer
  chargerSignatures();
}

/* « Echanges » plutot que « paiements » quand le camping n'a pas active le
   paiement en ligne, ou dans l'application mobile ou il est masque. Les
   messages passent bien par HTTPS : on ne retire pas l'assurance, on la porte
   sur ce qui existe. */
function majPied() {
  const el = $('#pied-securite');
  if (!el) return;
  el.textContent = window._payok
    ? 'Espace sécurisé — vos documents et vos paiements sont chiffrés.'
    : 'Espace sécurisé — vos documents et vos échanges sont chiffrés.';
}

/* Le fil, a la maniere d'une messagerie de telephone : un separateur par
   jour, les messages d'un meme auteur a moins de 3 minutes groupes (coins
   resserres, une seule heure en pied de groupe), « Lu » sous le dernier
   message envoye. On ne redessine que si le fil a change : le
   rafraichissement periodique ne doit ni clignoter ni faire sauter le
   defilement. */
let _filSignature = '';
function renderMessages(list) {
  const fil = $('#fil-messages');
  const signature = list.map((m) => m.id + (m.lu ? 'l' : '')).join(',');
  if (signature === _filSignature && fil.children.length) return;
  const enBas = fil.scrollHeight - fil.scrollTop - fil.clientHeight < 80;
  _filSignature = signature;
  if (!list.length) {
    fil.innerHTML = `<div class="msg-vide"><div class="msg-vide-ic"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12z"/></svg></div>
      <strong>Écrivez à votre camping</strong><span>Une question, une demande, un souci sur votre emplacement ? Le camping vous répond ici.</span></div>`;
    return;
  }
  const jour = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const auj = jour(new Date());
  const titreJour = (t) => {
    if (t === auj) return "Aujourd'hui";
    if (t === auj - 86400000) return 'Hier';
    const d = new Date(t);
    const s = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long',
      year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
    return s.charAt(0).toUpperCase() + s.slice(1);
  };
  const heure = (d) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const msgs = list.map((m) => ({ ...m, d: new Date(m.created_at), moi: m.auteur === 'resident' }));
  const dernierMoi = [...msgs].reverse().find((m) => m.moi);
  const meme = (a, b) => a && b && a.moi === b.moi && Math.abs(b.d - a.d) < 180000 && jour(a.d) === jour(b.d);
  let html = '';
  let jourPrec = null;
  msgs.forEach((m, i) => {
    const j = jour(m.d);
    if (j !== jourPrec) { html += `<div class="msg-jour">${esc(titreJour(j))}</div>`; jourPrec = j; }
    const debut = !meme(msgs[i - 1], m);
    const fin = !meme(m, msgs[i + 1]);
    const pied = !fin ? '' : (m === dernierMoi
      ? `${m.lu ? 'Lu' : 'Distribué'} · ${heure(m.d)}`
      : (m.moi ? heure(m.d) : `Le camping · ${heure(m.d)}`));
    html += `<div class="msg-row ${m.moi ? 'me' : 'them'}${debut ? ' debut' : ''}${fin ? ' fin' : ''}">
      <div class="msg-bubble">${esc(m.corps)}</div>${pied ? `<div class="msg-meta">${esc(pied)}</div>` : ''}</div>`;
  });
  fil.innerHTML = html;
  if (enBas || !fil.dataset.vu) { fil.scrollTop = fil.scrollHeight; fil.dataset.vu = '1'; }
}

/* Onglet Messages ouvert : les reponses du camping arrivent seules, sans
   recharger toute la page. Rien ne tourne quand l'onglet est ailleurs ou
   la page cachee. */
setInterval(async () => {
  if (!RTOKEN || document.hidden || document.body.getAttribute('data-onglet') !== 'messages') return;
  if ($('#espace').classList.contains('hidden')) return;
  try { const { messages } = await api('/api/portail/messages'); renderMessages(messages || []); } catch (e) {}
}, 8000);

// « · Emplacement 12 » quand l'espace regroupe plusieurs emplacements.
function empl(x) {
  const n = x && window._empl && window._empl[x.resident_id];
  return n ? ` · Emplacement ${esc(n)}` : '';
}
function libStatut(s) {
  return { emise: 'à régler', partielle: 'partiellement réglée', reglee: 'réglée', en_retard: 'en retard', avoir: 'avoir', annulee: 'annulée' }[s] || s;
}
function libType(t) {
  return { cni: "Pièce d'identité", piece_identite: "Pièce d'identité", attestation_assurance: "Attestation d'assurance",
    justificatif_domicile: 'Justificatif de domicile', depot_locataire: 'Document déposé', autre: 'Document' }[t] || (t || 'Document');
}

window.voirPdf = async (id) => {
  try { const { url } = await api(`/api/portail/factures/${id}/pdf`); window.open(url, '_blank'); }
  catch (e) { toast(e.message, true); }
};
window.voirDoc = async (id) => {
  try { const { url } = await api(`/api/portail/documents/${id}/url`); window.open(url, '_blank'); }
  catch (e) { toast(e.message, true); }
};
window.payer = async (id) => {
  try { const { url } = await api(`/api/portail/factures/${id}/payer`, { method: 'POST' }); location.href = url; }
  catch (e) { toast(e.message, true); }
};
window.payerPlusAncienne = () => {
  const f = (window._factures || []).filter((x) => x.reste > 0.004 && !['avoir', 'annulee'].includes(x.statut))
    .sort((a, b) => (a.date_emission || '').localeCompare(b.date_emission || ''))[0];
  if (f) window.payer(f.id); else toast('Aucune facture à régler');
};

/* ---------- upload document ---------- */
$('#doc-file').addEventListener('change', () => { $('#btn-doc').disabled = !$('#doc-file').files.length; 
  $('#doc-note').textContent = $('#doc-file').files.length ? `Fichier : ${$('#doc-file').files[0].name}` : ''; });
$('#form-doc').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = $('#doc-file').files[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  fd.append('type', $('#doc-type').value);
  const btn = $('#btn-doc'); btn.disabled = true;
  try {
    await api('/api/portail/documents', { method: 'POST', body: fd });
    toast('Document envoyé au camping');
    $('#doc-file').value = ''; $('#doc-note').textContent = '';
    await chargerEspace();
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; }
});

/* ---------- messages ---------- */

/* Le champ grandit jusqu'a six lignes, puis defile : sans plafond, un long
   message pousserait le fil de discussion hors de l'ecran. */
(function () {
  const t = $('#msg-corps');
  if (!t) return;
  const MAX = 6;
  function ajuster() {
    t.style.height = 'auto';
    const ligne = parseFloat(getComputedStyle(t).lineHeight) || 22;
    const bords = t.offsetHeight - t.clientHeight;
    t.style.height = Math.min(t.scrollHeight, ligne * MAX + bords) + 'px';
  }
  t.addEventListener('input', ajuster);
  /* Entree va a la ligne — c'est le sens attendu, et sur telephone la touche
     du clavier virtuel ne doit pas envoyer un message a moitie ecrit.
     Cmd+Entree envoie, pour qui travaille au clavier. */
  t.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      $('#form-msg').requestSubmit ? $('#form-msg').requestSubmit() : $('#btn-msg').click();
    }
  });
  window._msgAjuster = ajuster;
})();

/* Le compteur de l'onglet Messages.

   Il lit la liste de notifications DEJA en place plutot que de compter les
   messages lui-meme : deux comptages separes divergeraient au premier
   decalage, et la cloche du portail dirait autre chose que l'onglet. */
async function majOngletMessages() {
  const pastille = document.getElementById('ong-messages');
  if (!pastille || !RTOKEN) return;
  try {
    const { notifications } = await api('/api/portail/notifications');
    const n = (notifications || []).filter((x) => !x.lu && x.type === 'nouveau_message').length;
    pastille.textContent = n > 9 ? '9+' : n;
    pastille.classList.toggle('hidden', !n);
    window._msgNonLus = (notifications || []).filter((x) => !x.lu && x.type === 'nouveau_message');
  } catch (e) { /* silencieux : un compteur absent vaut mieux qu'une erreur */ }
}

/* Ouvrir l'onglet vaut lecture : un non-lu disparait quand on le lit, pas
   apres une action separee. On marque cote serveur, ce qui met aussi la
   cloche a jour. */
async function marquerMessagesLus() {
  const liste = window._msgNonLus || [];
  if (!liste.length) return;
  window._msgNonLus = [];
  document.getElementById('ong-messages')?.classList.add('hidden');
  for (const n of liste) {
    try { await api(`/api/portail/notifications/${n.id}/lu`, { method: 'POST' }); } catch (e) {}
  }
}

document.getElementById('onglets')?.addEventListener('click', (e) => {
  if (e.target.closest('[data-ong="messages"]')) setTimeout(marquerMessagesLus, 250);
});

$('#form-msg').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#msg-corps');
  const corps = input.value.trim();
  if (!corps) return;
  const btn = $('#btn-msg'); btn.disabled = true;
  try {
    await api('/api/portail/messages', { method: 'POST', body: { corps } });
    input.value = '';
    if (window._msgAjuster) window._msgAjuster();
    const { messages } = await api('/api/portail/messages');
    const fil = $('#fil-messages'); delete fil.dataset.vu;   // on vient d'ecrire : on descend
    renderMessages(messages || []);
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; }
});

$('#btn-mes-donnees').addEventListener('click', async () => {
  try {
    const r = await fetch(API + '/api/portail/mes-donnees', { headers: { Authorization: 'Bearer ' + RTOKEN } });
    if (!r.ok) throw new Error('Export indisponible');
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'mes_donnees.json';
    a.click(); URL.revokeObjectURL(a.href);
    toast('Vos données ont été téléchargées');
  } catch (e) { toast(e.message, true); }
});

$('#btn-logout').addEventListener('click', logout);
boot();

/* ==================== SIGNATURE ÉLECTRONIQUE ==================== */
let SIG = null;          // document en cours de signature
let sigTrace = false;    // le tracé manuscrit a-t-il commencé ?

async function chargerSignatures() {
  try {
    const { a_signer, signes } = await api('/api/portail/signatures');
    const sec = $('#sec-signer');
    if (!a_signer.length && !signes.length) { sec.classList.add('hidden'); return; }
    sec.classList.remove('hidden');
    /* Le bandeau ambre « Action requise » n'a de sens que s'il reste un
       document a signer. Sinon la section ne montre que l'historique des
       documents signes, sobrement, dans l'onglet Documents seulement. */
    const attente = a_signer.length > 0;
    sec.classList.toggle('a-signer', attente);
    sec.querySelector('.eyebrow').textContent = attente ? 'Action requise' : 'Signature électronique';
    sec.querySelector('h2').textContent = attente
      ? (a_signer.length > 1 ? 'Vos signatures sont attendues' : 'Votre signature est attendue')
      : 'Documents signés';

    $('#liste-signer').innerHTML = [
      ...a_signer.map((d) => `
        <div class="fac" data-a-signer>
          <div>
            <div class="l1">${esc(d.titre)}</div>
            <div class="l2">${d.nb_pages || 1} page(s)${empl(d)} · <strong style="color:var(--rouge)">signature requise</strong></div>
          </div>
          <div class="actions">
            <button class="btn btn-primary btn-sm" onclick="ouvrirSignature('${d.id}')">Lire et signer</button>
          </div>
        </div>`),
      ...signes.map((d) => `
        <div class="fac">
          <div>
            <div class="l1">${esc(d.titre)}</div>
            <div class="l2">Signé le ${dfr(d.date_signature)}${empl(d)} · <span class="badge reglee">signé</span></div>
          </div>
          <div class="actions">
            <button class="btn btn-ghost btn-sm" onclick="ouvrirSignature('${d.id}')">Consulter</button>
          </div>
        </div>`),
    ].join('');
  } catch (e) { /* table absente : section masquée */ }
}

window.ouvrirSignature = async (id) => {
  try {
    SIG = await api('/api/portail/signatures/' + id);
    sigTrace = false;

    document.querySelectorAll('.content > section').forEach((s) => s.classList.add('hidden'));
    $('#sec-signature').classList.remove('hidden');
    window.scrollTo({ top: 0 });

    $('#sig-titre').textContent = SIG.titre;
    $('#sig-message').textContent = SIG.message || '';
    $('#sig-message').style.display = SIG.message ? '' : 'none';
    $('#sig-consent-txt').textContent = SIG.consentement;

    const dejaSigne = SIG.statut === 'signe';
    ['#sig-scroll-hint', '#sig-legal-note', '#sig-champs', '#sig-bloc-pad', '#sig-consent-txt', '#sig-signer'].forEach((s) => {
      const el = $(s); if (el) el.style.display = dejaSigne ? 'none' : '';
    });
    const cons = $('#sig-consent')?.closest('label');
    if (cons) cons.style.display = dejaSigne ? 'none' : '';

    await afficherPdfSignature(SIG.url);
    if (!dejaSigne) {
      construireChampsSignature(SIG.champs || []);
      initPadSignature();
      majBoutonSignature();
    }
  } catch (e) { toast(e.message, true); }
};

$('#sig-retour').addEventListener('click', (e) => {
  e.preventDefault();
  $('#sec-signature').classList.add('hidden');
  document.querySelectorAll('.content > section').forEach((s) => {
    if (s.id !== 'sec-signature') s.classList.remove('hidden');
  });
  chargerEspace();
});

async function afficherPdfSignature(url) {
  const zone = $('#sig-pdf');
  zone.innerHTML = CHARGE;
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const pdf = await pdfjsLib.getDocument(url).promise;
    zone.innerHTML = '';
    const larg = Math.min(zone.clientWidth - 24, 720);
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: larg / base.width });
      const c = document.createElement('canvas');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      c.width = vp.width * dpr; c.height = vp.height * dpr;
      c.style.cssText = 'width:100%;height:auto;display:block;margin:0 auto 10px;background:#fff;border-radius:4px;box-shadow:var(--shadow-s)';
      zone.appendChild(c);
      const ctx = c.getContext('2d');
      ctx.scale(dpr, dpr);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    }
  } catch (e) {
    zone.innerHTML = `<p class="note" style="margin:0">Aperçu indisponible. <a href="${url}" target="_blank">Ouvrir le document</a></p>`;
  }
}

function construireChampsSignature(champs) {
  const box = $('#sig-champs');
  box.innerHTML = '';
  let sig = false;
  for (const c of champs) {
    if (c.type === 'signature') { sig = true; continue; }
    const d = document.createElement('div');
    d.style.marginBottom = '14px';
    if (c.type === 'case') {
      d.innerHTML = `<label style="display:flex;gap:11px;align-items:flex-start;background:#FDFBF7;
        border:1px solid var(--hairline);border-radius:11px;padding:13px">
        <input type="checkbox" data-id="${esc(c.id)}" ${c.requis ? 'data-requis="1"' : ''}
          style="width:20px;height:20px;accent-color:var(--sapin);margin-top:1px;flex-shrink:0">
        <span style="font-size:14px;line-height:1.5">${esc(c.label || 'J\u2019accepte')}${c.requis ? ' *' : ''}</span></label>`;
    } else {
      d.innerHTML = `<label style="display:block;font-size:11.5px;font-weight:700;letter-spacing:.07em;
        text-transform:uppercase;color:var(--brume);margin-bottom:6px">${esc(c.label || 'Votre réponse')}${c.requis ? ' *' : ''}</label>
        <input type="text" data-id="${esc(c.id)}" ${c.requis ? 'data-requis="1"' : ''} style="width:100%">`;
    }
    box.appendChild(d);
  }
  box.querySelectorAll('input').forEach((i) => i.addEventListener('input', majBoutonSignature));
  $('#sig-bloc-pad').classList.toggle('hidden', !sig);
}

function initPadSignature() {
  const c = $('#sig-pad');
  const ctx = c.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const dim = () => {
    const r = c.getBoundingClientRect();
    c.width = r.width * dpr; c.height = r.height * dpr;
    ctx.scale(dpr, dpr);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#17201C';
  };
  dim();

  let trace = false;
  const pos = (e) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  c.addEventListener('pointerdown', (e) => {
    e.preventDefault(); c.setPointerCapture(e.pointerId); trace = true;
    const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y);
    if (!sigTrace) { sigTrace = true; $('#sig-hint').style.display = 'none'; majBoutonSignature(); }
  });
  c.addEventListener('pointermove', (e) => {
    if (!trace) return; e.preventDefault();
    const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke();
  });
  const fin = () => { trace = false; };
  c.addEventListener('pointerup', fin);
  c.addEventListener('pointercancel', fin);

  $('#sig-effacer').onclick = () => {
    const r = c.getBoundingClientRect();
    ctx.clearRect(0, 0, r.width, r.height);
    sigTrace = false;
    $('#sig-hint').style.display = 'flex';
    majBoutonSignature();
  };
}

function majBoutonSignature() {
  const consent = $('#sig-consent').checked;
  const besoinSig = !$('#sig-bloc-pad').classList.contains('hidden');
  let ok = true;
  document.querySelectorAll('#sig-champs input[data-requis]').forEach((i) => {
    if (i.type === 'checkbox' ? !i.checked : !i.value.trim()) ok = false;
  });
  $('#sig-signer').disabled = !(consent && ok && (!besoinSig || sigTrace));
}
$('#sig-consent').addEventListener('change', majBoutonSignature);

$('#sig-signer').addEventListener('click', async () => {
  const btn = $('#sig-signer');
  btn.disabled = true; btn.textContent = 'Signature en cours…';
  $('#sig-err').classList.add('hidden');

  const valeurs = {};
  document.querySelectorAll('#sig-champs input[data-id]').forEach((i) => {
    valeurs[i.dataset.id] = i.type === 'checkbox' ? i.checked : i.value.trim();
  });
  const besoinSig = !$('#sig-bloc-pad').classList.contains('hidden');

  try {
    const r = await api(`/api/portail/signatures/${SIG.id}/signer`, {
      method: 'POST',
      body: {
        valeurs,
        signature_png: besoinSig ? $('#sig-pad').toDataURL('image/png') : null,
        consentement: true,
      },
    });
    toast(r.message || 'Document signé');
    $('#sig-retour').click();
  } catch (e) {
    $('#sig-err').textContent = e.message;
    $('#sig-err').classList.remove('hidden');
    btn.disabled = false; btn.textContent = 'Signer le document';
  }
});

/* ==================== CLOCHE DE NOTIFICATIONS (portail locataire) ==================== */
/* Cloche dans la barre du haut ; au clic, panneau plein écran centré (overlay). */
(function () {
  let built = false;
  const _ic = (d) => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICONES = {
    paiement_confirme: _ic('<circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.6 2.6L16 9.5"/>'),
    nouvelle_facture: _ic('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>'),
    nouveau_message: _ic('<path d="M4 5.5h16v11H9l-5 4z"/>'),
  };
  function tempsRelatif(iso) {
    const d = new Date(iso), diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return "à l'instant";
    if (diff < 3600) return `il y a ${Math.floor(diff / 60)} min`;
    if (diff < 86400) return `il y a ${Math.floor(diff / 3600)} h`;
    if (diff < 172800) return 'hier';
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
  }
  function scrollVers(sel) { const el = $(sel); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }

  function build() {
    if (built) return;
    const anchor = document.getElementById('btn-logout');
    if (!anchor) return;
    built = true;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.title = 'Notifications';
    btn.setAttribute('aria-label', 'Notifications');
    btn.className = 'btn btn-ghost btn-sm btn-cloche';
    btn.style.cssText = 'position:relative';
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8.5a6 6 0 1 0-12 0c0 6-2 7.5-2 7.5h16s-2-1.5-2-7.5z"/><path d="M13.7 20a2 2 0 0 1-3.4 0"/></svg><span id="pnotif-badge" class="hidden" style="position:absolute;top:-2px;right:-2px;min-width:16px;'
      + 'height:16px;padding:0 4px;border-radius:9px;background:#C2410C;color:#fff;font-size:10px;font-weight:700;'
      + 'display:flex;align-items:center;justify-content:center">0</span>';
    anchor.parentNode.insertBefore(btn, anchor);

    const ov = document.createElement('div');
    ov.id = 'pnotif-overlay';
    ov.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,25,20,.45);'
      + 'display:none;align-items:flex-start;justify-content:center;padding:64px 14px 14px';
    ov.innerHTML = '<div id="pnotif-card" style="width:100%;max-width:440px;max-height:80vh;background:#fff;'
      + 'border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.3);display:flex;flex-direction:column;overflow:hidden"></div>';
    document.body.appendChild(ov);

    btn.onclick = (e) => { e.stopPropagation(); ouvrir(); };
    ov.addEventListener('click', (e) => { if (e.target === ov) fermer(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') fermer(); });

    setInterval(majCompteur, 30000);
    majCompteur();
    window.majCompteurNotifs = majCompteur;
  }

  async function majCompteur() {
    if (!built || !RTOKEN) return;
    try {
      const { non_lues } = await api('/api/portail/notifications/compteur');
      const b = document.getElementById('pnotif-badge');
      if (!b) return;
      b.textContent = non_lues > 99 ? '99+' : non_lues;
      b.classList.toggle('hidden', !non_lues);
    } catch { /* silencieux */ }
  }

  function fermer() { const o = document.getElementById('pnotif-overlay'); if (o) o.style.display = 'none'; }

  async function ouvrir() {
    const o = document.getElementById('pnotif-overlay'); const card = document.getElementById('pnotif-card');
    if (!o || !card) return;
    o.style.display = 'flex';
    card.innerHTML = CHARGE;
    try {
      const { notifications } = await api('/api/portail/notifications?limit=40');
      rendre(notifications || []);
    } catch (e) {
      card.innerHTML = `<div style="padding:26px;color:#B3492F;font-size:14px">${esc(e.message)}</div>`;
    }
  }

  function rendre(list) {
    const card = document.getElementById('pnotif-card');
    const nonLues = list.filter((n) => !n.lu).length;
    let html = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;'
      + 'padding:16px 18px;border-bottom:1px solid var(--hairline);flex-shrink:0">'
      + '<strong style="font-size:16px">Notifications</strong>'
      + '<div style="display:flex;gap:14px;align-items:center">'
      + (nonLues ? '<a href="#" id="pnotif-tout-lu" style="font-size:13px;color:var(--sapin);text-decoration:none">Tout marquer lu</a>' : '')
      + '<button id="pnotif-close" aria-label="Fermer" style="background:none;border:none;font-size:24px;line-height:1;cursor:pointer;color:#999;padding:0 2px">×</button>'
      + '</div></div><div style="overflow:auto;flex:1;-webkit-overflow-scrolling:touch">';

    if (!list.length) {
      html += '<div style="padding:44px 20px;text-align:center;color:var(--brume);font-size:14px">Vous êtes à jour — aucune notification.</div>';
    } else {
      html += list.map((n) => `
        <div class="pnotif-item" data-id="${esc(n.id)}" style="display:flex;gap:12px;padding:14px 18px;cursor:pointer;
          border-bottom:1px solid var(--hairline);${n.lu ? '' : 'background:var(--sapin-pale)'}">
          <span style="flex-shrink:0;width:34px;height:34px;border-radius:10px;background:var(--sapin-pale);color:var(--sapin);display:flex;align-items:center;justify-content:center">${ICONES[n.type] || _ic('<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.8 2.5H4.2z"/><path d="M10 21a2 2 0 0 0 4 0"/>')}</span>
          <div style="min-width:0;flex:1">
            <div style="font-size:14.5px;font-weight:${n.lu ? '500' : '700'};color:var(--encre)">${esc(n.titre)}</div>
            ${n.corps ? `<div style="font-size:13px;color:var(--brume);margin-top:2px;line-height:1.45">${esc(n.corps)}</div>` : ''}
            <div style="font-size:11.5px;color:var(--brume);margin-top:4px">${tempsRelatif(n.created_at)}</div>
          </div>
          ${n.lu ? '' : '<span style="width:9px;height:9px;border-radius:50%;background:var(--sapin);flex-shrink:0;margin-top:6px"></span>'}
        </div>`).join('');
    }
    html += '</div>';
    card.innerHTML = html;

    document.getElementById('pnotif-close').onclick = fermer;
    const toutLu = document.getElementById('pnotif-tout-lu');
    if (toutLu) toutLu.onclick = async (e) => {
      e.preventDefault(); e.stopPropagation();
      try { await api('/api/portail/notifications/tout-lu', { method: 'POST' }); await ouvrir(); majCompteur(); } catch (err) { toast(err.message, true); }
    };
    card.querySelectorAll('.pnotif-item').forEach((el) => {
      el.onclick = () => activer(el.dataset.id, list.find((n) => String(n.id) === String(el.dataset.id)));
    });
  }

  async function activer(id, notif) {
    try { await api(`/api/portail/notifications/${id}/lu`, { method: 'POST' }); } catch { /* non bloquant */ }
    fermer(); majCompteur();
    if (!notif) return;
    if (notif.type === 'nouveau_message') scrollVers('#fil-messages');
    else if (notif.type === 'nouvelle_facture' || notif.type === 'paiement_confirme') scrollVers('#liste-factures');
    else if (notif.type === 'annonce') {
      if (typeof window.allerOnglet === 'function') window.allerOnglet('solde');
      setTimeout(() => scrollVers('#sec-annonces'), 150);
    }
    else if (notif.type === 'absence_traitee') {
      if (typeof window.allerOnglet === 'function') window.allerOnglet('documents');
      setTimeout(() => scrollVers('#sec-absence'), 150);
    }
    else if (notif.type === 'signature_demandee' || notif.type === 'document_signe') {
      if (typeof window.allerOnglet === 'function') window.allerOnglet('documents');
      setTimeout(() => scrollVers('#sec-signer'), 150);
    }
  }

  if (typeof chargerEspace === 'function') {
    const _charger = chargerEspace;
    // eslint-disable-next-line no-global-assign
    chargerEspace = async function () { const r = await _charger.apply(this, arguments); build(); majCompteur(); return r; };
  }
  [1000, 3000].forEach((t) => setTimeout(() => { build(); majCompteur(); }, t));
  setInterval(() => { build(); majCompteur(); }, 25000);
})();

/* ==================== NOTIFICATIONS PUSH (app locataire) ==================== */
/* Mode diagnostic : les étapes s'affichent à l'écran (toast) pour identifier
   où ça bloque sans console. À alléger une fois le push fonctionnel. */
(function () {
  const dbg = (m, err) => {
    // Ces etapes s'affichaient a l'ecran pour diagnostiquer sans console,
    // sur un appareil reel. Le push fonctionne : elles n'ont plus rien a
    // dire a un utilisateur, et « PUSH · OK » au lancement fait douter de
    // l'application. La trace reste dans la console, et le toast se
    // rallume par localStorage.setItem('locamp_debug_push', '1').
    try {
      if (localStorage.getItem('locamp_debug_push') === '1') toast('PUSH · ' + m, !!err);
    } catch { /* ignore */ }
    console.log('[push] ' + m);
  };

  const CAP = window.Capacitor;
  if (!CAP) return;                       // navigateur : aucun push natif, on sort en silence
  const FM = CAP.Plugins && CAP.Plugins.FirebaseMessaging;
  if (!FM) { setTimeout(() => dbg('plugin FirebaseMessaging introuvable (npx cap sync + rebuild ?)', true), 3000); return; }

  const plateforme = () => (CAP.getPlatform ? CAP.getPlatform() : 'ios');
  let dejaFait = false;
  let monToken = null;

  async function envoyerToken(token) {
    if (!token) { dbg('jeton vide renvoyé par Firebase', true); return; }
    monToken = token;
    try {
      await api('/api/portail/push/register', { method: 'POST', body: { token, platform: plateforme() } });
      dbg('OK — appareil enregistré');
    } catch (e) { dbg('serveur refuse : ' + (e && e.message), true); }
  }

  async function enregistrer() {
    if (dejaFait) return;
    if (!RTOKEN) { dbg('pas encore connecté, on attendra'); return; }
    dejaFait = true;
    try {
      dbg('1/3 demande de permission…');
      const perm = await FM.requestPermissions();
      if (perm.receive !== 'granted') { dbg('permission refusée (' + perm.receive + ')', true); return; }

      FM.addListener('tokenReceived', (e) => envoyerToken(e && e.token));
      FM.addListener('notificationReceived', () => {
        if (typeof chargerEspace === 'function') chargerEspace().catch(() => {});
      });
      FM.addListener('notificationActionPerformed', (action) => {
        const d = (action && action.notification && action.notification.data) || {};
        const cible = d.type === 'nouveau_message' ? '#fil-messages' : '#liste-factures';
        setTimeout(() => { const el = $(cible); if (el) el.scrollIntoView({ behavior: 'smooth' }); }, 400);
      });

      dbg('2/3 demande du jeton FCM…');
      const res = await FM.getToken();
      dbg('3/3 jeton obtenu');
      await envoyerToken(res && res.token);
    } catch (e) {
      dejaFait = false;
      dbg('ERREUR : ' + (e && (e.message || e.errorMessage || JSON.stringify(e))), true);
    }
  }

  const _logout = window.logout || logout;
  window.logout = function () {
    if (monToken && RTOKEN) {
      api('/api/portail/push/register', { method: 'DELETE', body: { token: monToken } }).catch(() => {});
    }
    dejaFait = false; monToken = null;
    return _logout.apply(this, arguments);
  };
  const btn = document.getElementById('btn-logout');
  if (btn) { btn.replaceWith(btn.cloneNode(true)); document.getElementById('btn-logout').addEventListener('click', window.logout); }

  if (typeof chargerEspace === 'function') {
    const _charger = chargerEspace;
    // eslint-disable-next-line no-global-assign
    chargerEspace = async function () { const r = await _charger.apply(this, arguments); enregistrer(); return r; };
  }
  setTimeout(enregistrer, 3000);
})();


/* ==================== Actualisation ==================== */
/* Bouton du header + rechargement automatique quand l'app revient au premier
   plan (notification poussée -> ouverture : les messages/documents sont à jour). */
(function () {
  let enCours = false, dernier = 0;
  async function actualiser(silencieux = false) {
    if (enCours || !RTOKEN || $('#espace').classList.contains('hidden')) return;
    enCours = true; dernier = Date.now();
    const btn = $('#btn-actualiser');
    btn?.classList.add('tourne');
    try {
      await chargerEspace();
      if (!silencieux) toast('Espace actualisé');
    } catch (e) {
      if (!silencieux) toast(e.message || 'Impossible d\u2019actualiser', true);
    } finally {
      enCours = false;
      btn?.classList.remove('tourne');
    }
  }
  $('#btn-actualiser')?.addEventListener('click', () => actualiser(false));
  // Retour au premier plan (webview Capacitor ou onglet navigateur) :
  // on recharge silencieusement, au plus une fois toutes les 10 s.
  const auRetour = () => {
    if (document.visibilityState === 'visible' && Date.now() - dernier > 10000) actualiser(true);
  };
  document.addEventListener('visibilitychange', auRetour);
  document.addEventListener('resume', auRetour);          // événement Capacitor
  window.addEventListener('focus', auRetour);
})();


/* ==================== ABSENCE — TAXE DE SÉJOUR ====================
   Attestation sur l'honneur d'absence du foyer, signée au doigt et envoyée
   au camping, qui la valide dans Locamp gestion. Visible seulement si le
   camping applique la taxe de séjour. */
(function () {
  const sec = $('#sec-absence');
  if (!sec) return;
  const ST = { envoyee: 'En attente du camping', acceptee: 'Acceptée', refusee: 'Refusée' };
  let trace = false;

  function nuitsEntre(a, b) {
    if (!a || !b) return 0;
    return Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 86400000);
  }

  async function charger() {
    if (!window._taxeSejour) { sec.classList.add('hidden'); return; }
    let r;
    try { r = await api('/api/portail/absences'); } catch { return; }
    if (r.indisponible) { sec.classList.add('hidden'); return; }
    sec.classList.remove('hidden');
    const l = r.absences || [];
    $('#abs-liste').innerHTML = l.map((a) => `
      <div class="fac">
        <div>
          <div class="l1">Du ${dfr(a.date_depart)} au ${dfr(a.date_retour)}</div>
          <div class="l2">${a.nuits} nuit${a.nuits > 1 ? 's' : ''}${empl(a)}${a.motif ? ' · ' + esc(a.motif) : ''} · signée le ${dfr(String(a.signe_le).slice(0, 10))}</div>
          ${a.statut === 'refusee' && a.reponse ? `<div class="l2" style="color:var(--rouge)">${esc(a.reponse)}</div>` : ''}
        </div>
        <div class="actions"><span class="badge ${a.statut}">${ST[a.statut] || a.statut}</span></div>
      </div>`).join('');
  }

  function majBouton() {
    const d = $('#abs-depart').value, r = $('#abs-retour').value;
    const n = nuitsEntre(d, r);
    $('#abs-nuits').textContent = d && r ? (n > 0 ? `Soit ${n} nuit${n > 1 ? 's' : ''} d'absence (la nuit du retour, vous dormez au camping).` : 'La date de retour doit être après la date de départ.') : '';
    $('#abs-envoyer').disabled = !(n > 0 && trace && $('#abs-honneur').checked);
  }

  function initPad() {
    const c = $('#abs-pad');
    const ctx = c.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = c.getBoundingClientRect();
    c.width = r.width * dpr; c.height = r.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#17201C';
    if (c.dataset.pret) return;
    c.dataset.pret = '1';
    let enCours = false;
    const pos = (e) => { const b = c.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    c.addEventListener('pointerdown', (e) => {
      e.preventDefault(); c.setPointerCapture(e.pointerId); enCours = true;
      const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y);
      if (!trace) { trace = true; $('#abs-hint').style.display = 'none'; majBouton(); }
    });
    c.addEventListener('pointermove', (e) => { if (!enCours) return; e.preventDefault(); const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); });
    c.addEventListener('pointerup', () => { enCours = false; });
    c.addEventListener('pointercancel', () => { enCours = false; });
  }
  function effacer() {
    const c = $('#abs-pad');
    c.getContext('2d').clearRect(0, 0, c.width, c.height);
    trace = false; $('#abs-hint').style.display = 'flex'; majBouton();
  }
  function fermer() {
    $('#abs-form').classList.add('hidden'); $('#abs-ouvrir').classList.remove('hidden');
    ['#abs-depart', '#abs-retour', '#abs-motif'].forEach((s) => { $(s).value = ''; });
    $('#abs-honneur').checked = false; $('#abs-err').classList.add('hidden');
    effacer();
  }

  $('#abs-ouvrir').addEventListener('click', () => {
    $('#abs-form').classList.remove('hidden'); $('#abs-ouvrir').classList.add('hidden');
    requestAnimationFrame(() => { initPad(); effacer(); });
  });
  $('#abs-annuler').addEventListener('click', fermer);
  $('#abs-effacer').addEventListener('click', effacer);
  ['#abs-depart', '#abs-retour'].forEach((s) => $(s).addEventListener('input', majBouton));
  $('#abs-depart').addEventListener('change', () => { if ($('#abs-depart').value) $('#abs-retour').min = $('#abs-depart').value; majBouton(); });
  $('#abs-honneur').addEventListener('change', majBouton);

  $('#abs-envoyer').addEventListener('click', async () => {
    const btn = $('#abs-envoyer');
    btn.disabled = true; btn.textContent = 'Envoi…';
    $('#abs-err').classList.add('hidden');
    try {
      await api('/api/portail/absences', { method: 'POST', body: {
        date_depart: $('#abs-depart').value, date_retour: $('#abs-retour').value,
        motif: $('#abs-motif').value.trim(), signature_png: $('#abs-pad').toDataURL('image/png'), consentement: true,
      } });
      toast('Déclaration envoyée au camping');
      fermer();
      charger();
    } catch (e) {
      $('#abs-err').textContent = e.message; $('#abs-err').classList.remove('hidden');
      majBouton();
    } finally { btn.textContent = 'Envoyer au camping'; }
  });

  // Appelée par chargerEspace() dès que l'on sait si le camping applique la taxe.
  window.absCharger = charger;
})();


/* ==================== ANNONCES DU CAMPING ====================
   Bandeau en haut de l'accueil : coupure d'eau, travaux, fermeture de
   l'accueil… tant que la date de fin n'est pas passée. */
window.annCharger = async function () {
  const sec = $('#sec-annonces');
  if (!sec) return;
  let r;
  try { r = await api('/api/portail/annonces'); } catch { return; }
  const l = (r && r.annonces) || [];
  if (!l.length) { sec.classList.add('hidden'); sec.innerHTML = ''; return; }
  const quand = (a) => {
    if (a.debut && a.fin && a.debut !== a.fin) return `Du ${dfr(a.debut)} au ${dfr(a.fin)}`;
    if (a.debut) return `Le ${dfr(a.debut)}`;
    if (a.fin) return `Jusqu\u2019au ${dfr(a.fin)}`;
    return '';
  };
  sec.innerHTML = l.map((a) => `<div class="ann">
    <div class="ann-titre"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>${esc(a.titre)}</div>
    ${quand(a) ? `<div class="ann-quand">${quand(a)}</div>` : ''}
    <div class="ann-corps">${esc(a.corps)}</div></div>`).join('');
  sec.classList.remove('hidden');
};
