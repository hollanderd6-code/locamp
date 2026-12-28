/* ============ Locamp — front admin (vanilla JS, hash routing) ============ */

/* ============================================================
   Actions déclarées — un seul écouteur pour toute l'application
   ============================================================
   Le HTML ne contient plus « onclick="voirDoc('…')" » mais
   « data-act="voirDoc" data-a1="…" ». Un écouteur posé sur le
   document lit l'intention et appelle la fonction.

   Ce n'est pas une préférence de style : tant qu'un attribut
   onclick existe dans la page, la politique de sécurité doit
   autoriser 'unsafe-inline', et n'est donc plus un filet contre
   l'injection de script. C'est ce que ce mécanisme permet de
   retirer.

   Ajouter une action : écrire la fonction, poser data-act sur le
   bouton. Rien à enregistrer.
   ============================================================ */
(function () {
  function lireArgs(el) {
    // Un attribut HTML ne contient que du texte. data-num et data-bool
    // disent quels arguments doivent redevenir un nombre ou un booléen :
    // passer « 0 » là où la fonction attend 0 inverserait un test, et
    // passer « false » là où elle attend false le rendrait vrai.
    const nums = (el.getAttribute('data-num') || '').split(',').filter(Boolean);
    const bools = (el.getAttribute('data-bool') || '').split(',').filter(Boolean);
    const out = [];
    for (let i = 1; i <= 6; i++) {
      let v = el.getAttribute('data-a' + i);
      if (v === null) break;
      // @value : la valeur du champ au moment du clic, et non au rendu.
      if (v === '@value') v = el.value;
      else if (nums.includes(String(i))) v = Number(v);
      else if (bools.includes(String(i))) v = (v === 'true' || v === '1');
      out.push(v);
    }
    return out;
  }

  function executer(el, evt) {
    const nom = el.getAttribute('data-act');
    const fn = window[nom];
    if (typeof fn !== 'function') {
      // Un bouton qui ne fait rien en silence est pire qu'une erreur :
      // on le dit, pour que ça se voie en test et pas en production.
      console.error('[action] fonction introuvable : ' + nom, el);
      return;
    }
    try { fn.apply(el, lireArgs(el)); }
    catch (e) { console.error('[action] ' + nom, e); }
  }

  document.addEventListener('click', function (e) {
    // data-stop : cet élément absorbe le clic, sans rien déclencher.
    // Sert aux cellules interactives dans une ligne elle-même cliquable.
    const stop = e.target.closest('[data-stop]');
    if (stop) { e.stopPropagation(); if (!stop.hasAttribute('data-act')) return; }

    const el = e.target.closest('[data-act]');
    if (!el) return;
    // Les éléments qui déclarent un autre événement ne réagissent pas au clic.
    if (el.getAttribute('data-evt')) return;
    if (el.tagName === 'A' && el.getAttribute('href')) e.preventDefault();
    executer(el, e);
  });

  // change / input / submit : même mécanisme, en capture pour attraper
  // les éléments créés après coup.
  ['change', 'input', 'submit'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      const el = e.target.closest('[data-act][data-evt="' + type + '"]');
      if (!el) return;
      if (type === 'submit') e.preventDefault();
      executer(el, e);
    }, true);
  });
})();

/* ---- Fonctions appelées par data-act ----------------------------
   Elles remplacent du code qui vivait dans des attributs HTML. */

/** Navigation interne. Remplace location.hash='…' écrit dans le HTML. */
function allerA(hash) { location.hash = hash; }

/** Retire la ligne à laquelle appartient le bouton.
    Appelée avec this = l'élément cliqué (voir l'écouteur).
    Sans sélecteur : le parent direct. Avec : le premier ancêtre qui
    correspond — pour une ligne de facture, par exemple. */
function retirerLigne(selecteur) {
  const cible = selecteur ? this.closest(selecteur) : this.parentElement;
  if (cible) cible.remove();
}

/** Onglets de la fiche camping : afficher l'onglet ET charger son
    contenu. C'étaient deux appels enchaînés dans le HTML, répétés
    quatre fois — ajouter un onglet demandait de ne pas oublier le
    second. Ici, un seul endroit. */
function ouvrirOngletParam(onglet) {
  switchFicheTab(onglet);
  const charge = {
    moyens: typeof chargerMoyens === 'function' ? chargerMoyens : null,
    journal: typeof chargerJournal === 'function' ? chargerJournal : null,
    fiscal: typeof chargerFiscal === 'function' ? chargerFiscal : null,
    rgpd: typeof chargerRgpd === 'function' ? chargerRgpd : null,
  }[onglet];
  if (charge) charge();
}

/** Exports comptables. L'URL était assemblée dans l'attribut onclick
    en lisant deux champs — donc sans pouvoir vérifier qu'ils sont
    remplis. Un export sur une période vide produisait un fichier vide
    sans rien dire. */
function exporterCompta(format) {
  const debut = ($('#exp-debut') || {}).value || '';
  const fin = ($('#exp-fin') || {}).value || '';
  if (!debut || !fin) {
    if (typeof toast === 'function') toast('Choisissez une date de début et une date de fin.');
    return;
  }
  if (debut > fin) {
    if (typeof toast === 'function') toast('La date de début est postérieure à la date de fin.');
    return;
  }
  const q = '?debut=' + encodeURIComponent(debut) + '&fin=' + encodeURIComponent(fin);
  if (format === 'ciel') {
    const per = debut.slice(0, 7) === fin.slice(0, 7) ? debut.slice(0, 7) : debut + '_' + fin;
    telechargerExport('/api/compta/export-logiciel' + q, 'XIMPORT_' + per + '.TXT');
  } else if (format === 'fec') telechargerExport('/api/compta/fec' + q, 'FEC_' + fin + '.txt');
  else telechargerExport('/api/compta/export.csv' + q, 'ecritures_' + debut + '_' + fin + '.csv');
}
const API = window.LOCAMP_API || '';   // '' en web (relatif) ; URL Render absolue en app mobile
let TOKEN = localStorage.getItem('lc_token') || null;
let CAMPINGS = [];
let ACTIVE_CAMPING = localStorage.getItem('lc_camping') || null;
let ACTIVE_EXERCICE = null;                 // annee de debut de l'exercice affiche (global)
let EX_DM = 1;                              // mois de debut d'exercice (parametres.exercice_debut_mois)
let USER = null;
let MES_DROITS = {};
let MON_ROLE = '';   // role sur le camping actif (admin, gestionnaire, comptabilite, lecture)

/* ---------- utilitaires ---------- */
const MOIS_FR = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
// Ajoute n mois à une date ISO (clamp fin de mois : 31/01 -> 28/02)
function addMoisISO(iso, n) {
  if (!iso) return iso;
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const total = (m - 1) + n;
  const ny = y + Math.floor(total / 12), nm = (total % 12 + 12) % 12;
  const last = new Date(ny, nm + 1, 0).getDate();
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
function addMoisPeriode(p, n) { return p ? addMoisISO(p + '-01', n).slice(0, 7) : p; }
// Décale les noms de mois français dans un libellé ("juillet 2026" -> "août 2026")
function shiftMoisTexte(txt, n) {
  if (!txt) return txt;
  return txt.replace(new RegExp(`(${MOIS_FR.join('|')})(\\s+)(\\d{4})`, 'gi'), (all, mois, sp, annee) => {
    const i = MOIS_FR.indexOf(mois.toLowerCase());
    if (i < 0) return all;
    const total = i + n;
    const ny = Number(annee) + Math.floor(total / 12);
    const nm = (total % 12 + 12) % 12;
    return MOIS_FR[nm] + sp + ny;
  });
}
const $ = (s) => document.querySelector(s);
/* Nom affiché d'un résident, co-titulaire compris (même règle que lib/nom-resident.js) :
   « M. et Mme Jean et Marie Dupont », ou « M. Jean Dupont et Mme Marie Martin ». */
function nomResident(r, { civilite = false } = {}) {
  if (!r) return '';
  const t = (x) => String(x == null ? '' : x).trim();
  const c1 = civilite ? t(r.civilite) : '', p1 = t(r.prenom), n1 = t(r.nom);
  if (!t(r.co_nom) && !t(r.co_prenom)) return [c1, p1, n1].filter(Boolean).join(' ');
  const c2 = civilite ? t(r.co_civilite) : '', p2 = t(r.co_prenom), n2 = t(r.co_nom) || n1;
  if (n2.toLowerCase() === n1.toLowerCase()) {
    const civ = !c1 || !c2 ? (c1 || c2) : c1 === c2 ? (c1 === 'Mme' ? 'Mmes' : c1 === 'M.' ? 'MM.' : c1) : `${c1} et ${c2}`;
    return [civ, [p1, p2].filter(Boolean).join(' et '), n1].filter(Boolean).join(' ');
  }
  return `${[c1, p1, n1].filter(Boolean).join(' ')} et ${[c2, p2, n2].filter(Boolean).join(' ')}`;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const eur = (n) => Number(n || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

/* ==================== Boîtes de dialogue (remplacent confirm/prompt natifs) ==================== */
/* askConfirm / askPrompt / askMois renvoient une Promise. Usage : if (!await askConfirm('…')) return; */
function _modalBase(innerHtml, { onMount, onSubmit } = {}) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'ask-overlay';
    ov.innerHTML = `<div class="ask-box" role="dialog" aria-modal="true">${innerHtml}</div>`;
    document.body.appendChild(ov);
    requestAnimationFrame(() => ov.classList.add('in'));

    const close = (val) => {
      ov.classList.remove('in');
      setTimeout(() => ov.remove(), 160);
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
      if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') {
        const ok = ov.querySelector('[data-ask-ok]');
        if (ok) { e.preventDefault(); ok.click(); }
      }
    };
    document.addEventListener('keydown', onKey);
    ov.addEventListener('click', (e) => { if (e.target === ov) close(null); });
    ov.querySelector('[data-ask-cancel]')?.addEventListener('click', () => close(null));
    ov.querySelector('[data-ask-ok]')?.addEventListener('click', () => close(onSubmit ? onSubmit(ov) : true));
    if (onMount) onMount(ov, close);
  });
}

window.askConfirm = (message, { titre = 'Confirmation', ok = 'Confirmer', danger = false, annuler = 'Annuler' } = {}) =>
  _modalBase(`
    <h3 class="ask-titre">${esc(titre)}</h3>
    <p class="ask-msg">${esc(message).replace(/\n/g, '<br>')}</p>
    <div class="ask-actions">
      <button class="btn btn-ghost" data-ask-cancel>${esc(annuler)}</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ask-ok>${esc(ok)}</button>
    </div>`, { onSubmit: () => true, onMount: (ov) => ov.querySelector('[data-ask-ok]')?.focus() })
    .then((v) => v === true);

window.askPrompt = (message, valeur = '', { titre = '', ok = 'Valider', placeholder = '', multiligne = false } = {}) =>
  _modalBase(`
    ${titre ? `<h3 class="ask-titre">${esc(titre)}</h3>` : ''}
    <p class="ask-msg">${esc(message).replace(/\n/g, '<br>')}</p>
    ${multiligne
      ? `<textarea class="ask-input" data-ask-input rows="10" placeholder="${esc(placeholder)}" style="width:100%;font:inherit;resize:vertical">${esc(valeur)}</textarea>`
      : `<input class="ask-input" data-ask-input value="${esc(valeur)}" placeholder="${esc(placeholder)}">`}
    <div class="ask-actions">
      <button class="btn btn-ghost" data-ask-cancel>Annuler</button>
      <button class="btn btn-primary" data-ask-ok>${esc(ok)}</button>
    </div>`, {
    onSubmit: (ov) => ov.querySelector('[data-ask-input]').value,
    onMount: (ov) => { const i = ov.querySelector('[data-ask-input]'); i.focus(); i.select(); },
  });

/* Sélecteur de mois — affiche « juillet 2026 », renvoie « 2026-07 ». */
window.askMois = (defaut = new Date().toISOString().slice(0, 7),
  { titre = 'Période à facturer', ok = 'Générer' } = {}) => {
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin',
    'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const [dy, dm] = defaut.split('-').map(Number);
  const annees = [];
  for (let a = dy - 2; a <= dy + 1; a++) annees.push(a);
  return _modalBase(`
    <h3 class="ask-titre">${esc(titre)}</h3>
    <div class="ask-mois">
      <select data-ask-m>${MOIS.map((n, i) =>
    `<option value="${i + 1}" ${i + 1 === dm ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <select data-ask-y>${annees.map((a) =>
    `<option value="${a}" ${a === dy ? 'selected' : ''}>${a}</option>`).join('')}</select>
    </div>
    <div class="ask-actions">
      <button class="btn btn-ghost" data-ask-cancel>Annuler</button>
      <button class="btn btn-primary" data-ask-ok>${esc(ok)}</button>
    </div>`, {
    onSubmit: (ov) => `${ov.querySelector('[data-ask-y]').value}-`
      + String(ov.querySelector('[data-ask-m]').value).padStart(2, '0'),
    onMount: (ov) => ov.querySelector('[data-ask-m]')?.focus(),
  });
};

(function injecterStylesAsk() {
  const css = `
  .ask-overlay{position:fixed;inset:0;z-index:10000;background:rgba(15,35,29,.42);
    display:flex;align-items:center;justify-content:center;padding:18px;
    opacity:0;transition:opacity .16s ease}
  .ask-overlay.in{opacity:1}
  .ask-box{background:#fff;border-radius:16px;max-width:420px;width:100%;
    padding:24px;box-shadow:0 24px 70px rgba(0,0,0,.28);
    transform:translateY(8px) scale(.98);transition:transform .16s cubic-bezier(.3,.9,.3,1)}
  .ask-overlay.in .ask-box{transform:none}
  .ask-titre{font-family:"Inter",system-ui,sans-serif;font-size:18px;font-weight:600;margin:0 0 8px;color:#14283F}
  .ask-msg{font-size:14.5px;line-height:1.55;color:#4A5A54;margin:0 0 18px;white-space:normal}
  .ask-input{width:100%;font:15px/1.4 "Inter",sans-serif;padding:11px 13px;margin-bottom:18px;
    border:1px solid #E7E1D4;border-radius:10px;background:#fff}
  .ask-input:focus{outline:none;border-color:#175243;box-shadow:0 0 0 3px rgba(23,82,67,.13)}
  .ask-mois{display:flex;gap:10px;margin-bottom:18px}
  .ask-mois select{flex:1;font:15px/1.4 "Inter",sans-serif;padding:11px 13px;
    border:1px solid #E7E1D4;border-radius:10px;background:#fff;cursor:pointer}
  .ask-actions{display:flex;gap:10px;justify-content:flex-end}
  .ask-actions .btn{min-width:104px}
  .btn-danger{background:#A8402A;color:#F7EDE9}
  .btn-danger:hover{background:#B94A32}
  @media (max-width:520px){.ask-actions{flex-direction:column-reverse}.ask-actions .btn{width:100%}}`;
  const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
})();

const dfr = (d) => d ? new Date(d).toLocaleDateString('fr-FR') : '—';

/* Libellés lisibles : jamais de code technique à l'écran. */
const STATUT_LIB = {
  emise: 'émise', partielle: 'partiellement réglée', reglee: 'réglée', en_retard: 'en retard',
  avoir: 'avoir', annulee: 'annulée', brouillon: 'brouillon',
  libre: 'libre', occupe: 'occupé', reserve: 'réservé', indisponible: 'indisponible',
  actif: 'actif', inactif: 'inactif', signe: 'signé', emis: 'émis',
  remise: 'remise', encaissee: 'encaissée',
  // moyens de paiement, quand le camping n'a pas renseigne leur libelle
  espece: 'Espèces', cheque: 'Chèque', virement: 'Virement', tpe: 'Carte bancaire',
  carte: 'Carte bancaire', stripe: 'Paiement en ligne', ancv: 'Chèques-vacances', autre: 'Autre',
};
const lib = (s) => STATUT_LIB[s] || String(s || '').replace(/_/g, ' ');
// « 2026-10 » -> « octobre 2026 » ; toute autre forme est rendue telle quelle
const periodeLisible = (p) => { const m = /^(\d{4})-(\d{2})$/.exec(String(p || '')); return m ? `${MOIS_FR[Number(m[2]) - 1]} ${m[1]}` : String(p || ''); };

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), 3500);
}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (!(opts.body instanceof FormData) && opts.body) headers['Content-Type'] = 'application/json';
  if (TOKEN) headers['Authorization'] = 'Bearer ' + TOKEN;
  if (ACTIVE_CAMPING) headers['x-camping-id'] = ACTIVE_CAMPING;
  const r = await fetch(API + path, { ...opts, headers, body: opts.body instanceof FormData ? opts.body : (opts.body ? JSON.stringify(opts.body) : undefined) });
  const data = await r.json().catch(() => ({}));
  /* 401 = session expiree seulement si on en avait une. A la connexion,
     c'est un mauvais mot de passe : on affiche le message du serveur
     (« Identifiants invalides ») au lieu de deconnecter en silence. */
  if (r.status === 401 && TOKEN && !path.startsWith('/api/auth/login')) { logout(); throw new Error('Session expirée, reconnectez-vous.'); }
  if (!r.ok) throw new Error(data.error || 'Erreur serveur');
  return data;
}

/* ---------- session ---------- */
function logout() {
  TOKEN = null; USER = null; localStorage.removeItem('lc_token');
  $('#app').classList.add('hidden'); $('#login-screen').classList.remove('hidden');
}

/* Se deconnecter est irreversible pour la saisie en cours : on demande.
   window.logout est enveloppee plus loin par le module push (pour
   desinscrire le jeton) — on appelle donc toujours la version courante,
   jamais une reference capturee. */
window.demanderDeconnexion = async () => {
  const carteSale = typeof carteState !== 'undefined' && carteState
    && carteState.mode === 'edit'
    && (carteState.dirty.size + carteState.dirtyElems.size) > 0;

  const ok = await askConfirm(
    carteSale
      ? 'Le plan comporte des modifications non enregistrées : elles seront perdues.\n\nSe déconnecter quand même ?'
      : 'Se déconnecter de Locamp ?',
    { titre: 'Déconnexion', ok: 'Se déconnecter', danger: !!carteSale }
  );
  if (!ok) return;
  (window.logout || logout)();
};

async function boot() {
  if (!TOKEN) { $('#login-screen').classList.remove('hidden'); return; }
  try {
    const me = await api('/api/auth/me');
    USER = me.user; CAMPINGS = me.campings || [];
    try { const d = await api('/api/admin/mes-droits'); MES_DROITS = d.droits || {}; MON_ROLE = d.role || ''; }
    catch { MES_DROITS = {}; MON_ROLE = ''; }
    if (!ACTIVE_CAMPING && me.activeCampingId) ACTIVE_CAMPING = me.activeCampingId;
    startApp();
  } catch { logout(); }
}

function startApp() {
  $('#login-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#user-name').textContent = `${USER.prenom || ''} ${USER.nom || ''}`.trim() || USER.email;
  renderCampingSwitch();
  initExerciceSelector();
  const navAdmin = $('#nav-admin');
  if (navAdmin) navAdmin.classList.toggle('hidden', !MES_DROITS.admin);
  if (!location.hash) location.hash = '#/dashboard';
  route();
  // Compte créé avec un mot de passe provisoire : le mail promet de le
  // changer à la première connexion, on le propose tout de suite.
  if (USER.doit_changer_mdp) ouvrirMotDePasse(true);
}

/** Changer son mot de passe. `obligatoire` : première connexion avec le
    mot de passe provisoire reçu par e-mail. */
function ouvrirMotDePasse(obligatoire = false) {
  openDrawer(`
    <h2>${obligatoire ? 'Choisissez votre mot de passe' : 'Changer mon mot de passe'}</h2>
    <p class="muted" style="margin-top:4px">${obligatoire
      ? 'Votre compte a été créé avec un mot de passe provisoire. Remplacez-le par le vôtre.'
      : 'Au moins 8 caractères.'}</p>
    <form id="f-mdp" class="form-grid" style="margin-top:14px">
      <label class="full">${obligatoire ? 'Mot de passe provisoire' : 'Mot de passe actuel'}
        <input name="actuel" type="password" autocomplete="current-password" required></label>
      <label class="full">Nouveau mot de passe
        <input name="nouveau" type="password" autocomplete="new-password" minlength="8" required></label>
      <label class="full">Confirmer le nouveau mot de passe
        <input name="confirmation" type="password" autocomplete="new-password" minlength="8" required></label>
      <div class="full"><button class="btn btn-primary btn-block">Enregistrer</button></div>
    </form>`);
  $('#f-mdp').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    if (fd.get('nouveau') !== fd.get('confirmation')) {
      toast('Les deux mots de passe ne correspondent pas', true);
      return;
    }
    try {
      await api('/api/auth/mot-de-passe', { method: 'POST',
        body: { actuel: fd.get('actuel'), nouveau: fd.get('nouveau') } });
      USER.doit_changer_mdp = false;
      closeDrawer();
      toast('Mot de passe modifié');
    } catch (err) { toast(err.message, true); }
  });
}
window.ouvrirMotDePasse = ouvrirMotDePasse;

/** Horaires de notification des messages : en dehors, pas de sonnerie ;
    un rappel à l'ouverture et une réponse automatique au résident
    (backend/lib/horaires.js). Réglage personnel. */
async function ouvrirHoraires() {
  let h = { actif: false, debut: '08:00', fin: '18:00' };
  let indisponible = false;
  try {
    const r = await api('/api/auth/preferences');
    indisponible = !!r.indisponible;
    if (r.preferences && r.preferences.horaires) h = { ...h, ...r.preferences.horaires };
  } catch (e) { toast(e.message, true); return; }
  openDrawer(`
    <h2>Horaires des notifications</h2>
    <p class="muted" style="margin-top:4px">Pour les messages des résidents et de l'équipe. En dehors de ces heures,
      les messages arrivent bien dans Locamp, mais votre téléphone ne sonne pas.</p>
    ${indisponible ? '<p class="muted" style="color:var(--rouille,#B3492F)">Réglage pas encore disponible : la mise à jour de la base (script 23) reste à appliquer.</p>' : ''}
    <form id="f-horaires" class="form-grid" style="margin-top:14px">
      <label class="full" style="display:flex;align-items:center;gap:10px;flex-direction:row">
        <input type="checkbox" name="actif" ${h.actif ? 'checked' : ''} style="width:auto"> Limiter mes notifications à un créneau</label>
      <label>De <input type="time" name="debut" value="${esc(h.debut)}" step="900" required></label>
      <label>À <input type="time" name="fin" value="${esc(h.fin)}" step="900" required></label>
      <div class="full muted" style="font-size:13px;line-height:1.5">
        • À l'heure de début, une seule notification résume les messages reçus pendant la pause.<br>
        • Si personne de l'équipe n'est joignable, le résident reçoit une réponse automatique :
          « Votre message est bien reçu. Le camping vous répondra dès 8h. »</div>
      <div class="full"><button class="btn btn-primary btn-block" ${indisponible ? 'disabled' : ''}>Enregistrer</button></div>
    </form>`);
  $('#f-horaires').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/auth/preferences', { method: 'PUT', body: { horaires: {
        actif: fd.get('actif') === 'on', debut: fd.get('debut'), fin: fd.get('fin') } } });
      closeDrawer();
      toast(fd.get('actif') === 'on' ? `Notifications de ${fd.get('debut')} à ${fd.get('fin')}` : 'Notifications à toute heure');
    } catch (err) { toast(err.message, true); }
  });
}
window.ouvrirHoraires = ouvrirHoraires;

// Sélecteur d'espace : toujours visible (les noms viennent de /api/auth/me).
// Changer d'espace recharge tout — aucune donnée d'un camping ne persiste sur l'autre.
function renderCampingSwitch() {
  const sel = $('#camping-select');
  if (!sel) return;
  if (!CAMPINGS.length) { $('#camping-switch').classList.add('hidden'); return; }

  const actif = CAMPINGS.find((c) => c.camping_id === ACTIVE_CAMPING) ? ACTIVE_CAMPING : CAMPINGS[0].camping_id;
  ACTIVE_CAMPING = actif;
  localStorage.setItem('lc_camping', ACTIVE_CAMPING);

  sel.innerHTML = CAMPINGS.map((c) => `<option value="${c.camping_id}">${esc(c.nom || 'Camping')}</option>`).join('')
    + '<option value="__new__">+ Nouvel espace camping…</option>';
  sel.value = ACTIVE_CAMPING;
  sel.onchange = () => {
    if (sel.value === '__new__') { sel.value = ACTIVE_CAMPING; formNouveauCamping(); return; }
    changerCamping(sel.value);
  };
  $('#camping-switch').classList.remove('hidden');
}

/* ---------- Exercice fiscal global (bascule d'annee) ---------- */
function exBornesAn(year, dm) {
  dm = Math.min(Math.max(Number(dm || 1), 1), 12);
  const debut = `${year}-${String(dm).padStart(2, '0')}-01`;
  const finYear = dm === 1 ? year : year + 1;
  const finMonth = dm === 1 ? 12 : dm - 1;
  const fd = new Date(finYear, finMonth, 0);
  const fin = `${fd.getFullYear()}-${String(fd.getMonth() + 1).padStart(2, '0')}-${String(fd.getDate()).padStart(2, '0')}`;
  return { debut, fin };
}
function exLabelAn(year, dm) {
  dm = Math.min(Math.max(Number(dm || 1), 1), 12);
  return dm === 1 ? String(year) : `${year}/${String((year + 1) % 100).padStart(2, '0')}`;
}
function exAnCourant(dm) {
  dm = Math.min(Math.max(Number(dm || 1), 1), 12);
  const now = new Date();
  let y = now.getFullYear();
  if (now.getMonth() + 1 < dm) y -= 1;
  return y;
}
function exerciceActif() {
  const y = Number(ACTIVE_EXERCICE) || exAnCourant(EX_DM);
  return { year: y, label: exLabelAn(y, EX_DM), ...exBornesAn(y, EX_DM) };
}
function exQS() { const e = exerciceActif(); return `?debut=${e.debut}&fin=${e.fin}`; }
function exQSand() { const e = exerciceActif(); return `&debut=${e.debut}&fin=${e.fin}`; }
async function initExerciceSelector() {
  try {
    const { camping } = await api('/api/camping');
    EX_DM = Math.min(Math.max(Number((camping && camping.parametres && camping.parametres.exercice_debut_mois) || 1), 1), 12);
  } catch (_) { EX_DM = 1; }
  const cur = exAnCourant(EX_DM);
  if (!ACTIVE_EXERCICE) ACTIVE_EXERCICE = cur;
  const sel = document.getElementById('exercice-select');
  const wrap = document.getElementById('exercice-switch');
  if (!sel || !wrap) return;
  const annees = [];
  for (let a = cur + 1; a >= cur - 5; a--) annees.push(a);
  sel.innerHTML = annees.map((a) =>
    `<option value="${a}">Exercice ${exLabelAn(a, EX_DM)}</option>`).join('');
  sel.value = String(ACTIVE_EXERCICE);
  sel.onchange = () => { ACTIVE_EXERCICE = Number(sel.value); route(); };
  wrap.classList.remove('hidden');
}

// Bascule d'espace : on repart du tableau de bord, état local vidé.
async function changerCamping(id) {
  if (id === ACTIVE_CAMPING) return;
  ACTIVE_CAMPING = id;
  localStorage.setItem('lc_camping', ACTIVE_CAMPING);
  carteState = null;
  // les droits sont propres à chaque camping : on les recharge avant d'afficher
  try { const d = await api('/api/admin/mes-droits'); MES_DROITS = d.droits || {}; MON_ROLE = d.role || ''; }
  catch { MES_DROITS = {}; MON_ROLE = ''; }
  const navAdmin = $('#nav-admin');
  if (navAdmin) navAdmin.classList.toggle('hidden', !MES_DROITS.admin);
  const c = CAMPINGS.find((x) => x.camping_id === id);
  location.hash = '#/dashboard';
  route();
  toast(`Espace : ${c?.nom || 'camping'}`);
}

window.formNouveauCamping = () => {
  openDrawer(`
    <h2>Nouvel espace camping</h2>
    <p class="muted" style="margin-top:4px">Un espace séparé, avec ses propres résidents, emplacements et factures. Vous en serez administrateur.</p>
    <form id="f-newcamp" class="form-grid" style="margin-top:14px">
      <label class="full">Nom *<input name="nom" required placeholder="Camping des Princes"></label>
      <label class="full">Raison sociale<input name="raison_sociale"></label>
      <label>SIRET<input name="siret"></label>
      <label>N° TVA<input name="tva"></label>
      <label class="full">Adresse<input name="adresse"></label>
      <label>E-mail<input name="email" type="email"></label>
      <label>Téléphone<input name="telephone"></label>
      <div class="full"><button class="btn btn-primary btn-block">Créer l'espace</button></div>
    </form>`);
  $('#f-newcamp').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    for (const k in body) if (!body[k]) delete body[k];
    try {
      const { camping } = await api('/api/camping', { method: 'POST', body });
      const me = await api('/api/auth/me');
      CAMPINGS = me.campings || [];
      closeDrawer();
      ACTIVE_CAMPING = camping.id;
      localStorage.setItem('lc_camping', ACTIVE_CAMPING);
      renderCampingSwitch();
      location.hash = '#/parametres';
      route();
      toast(`Espace « ${camping.nom} » créé — complète son identité`);
    } catch (err) { toast(err.message, true); }
  });
};


$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#login-btn'); btn.disabled = true;
  $('#login-error').classList.add('hidden');
  try {
    const data = await api('/api/auth/login', { method: 'POST', body: { email: $('#login-email').value, password: $('#login-password').value } });
    TOKEN = data.token; localStorage.setItem('lc_token', TOKEN);
    if (data.campings?.length) { ACTIVE_CAMPING = data.campings[0].camping_id; localStorage.setItem('lc_camping', ACTIVE_CAMPING); }
    await boot();
  } catch (err) {
    const el = $('#login-error'); el.textContent = err.message; el.classList.remove('hidden');
  } finally { btn.disabled = false; }
});
$('#logout-btn').addEventListener('click', demanderDeconnexion);
$('#password-btn')?.addEventListener('click', () => ouvrirMotDePasse(false));
// menu mobile
/* Le tiroir : un bouton l'ouvre depuis la barre haute, trois choses le
   ferment — la croix, le voile, et la touche Echap. Un panneau qui recouvre
   la page doit pouvoir se fermer sans viser. */
function fermerMenu() {
  document.body.classList.remove('nav-open');
  document.getElementById('topbar-burger')?.setAttribute('aria-expanded', 'false');
}
function ouvrirMenu() {
  document.body.classList.add('nav-open');
  document.getElementById('topbar-burger')?.setAttribute('aria-expanded', 'true');
}
document.getElementById('topbar-burger')?.addEventListener('click', () =>
  document.body.classList.contains('nav-open') ? fermerMenu() : ouvrirMenu());
document.getElementById('nav-burger')?.addEventListener('click', fermerMenu);
document.getElementById('nav-veil')?.addEventListener('click', fermerMenu);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('nav-open')) fermerMenu();
});
document.querySelectorAll('.nav a').forEach((a) => a.addEventListener('click', fermerMenu));

/* L'initiale, le role, et le camping actif dans la barre haute : sur mobile,
   il faudrait sinon ouvrir le tiroir pour savoir ou l'on travaille. */
let _majEnCours = false;
function majEnveloppe() {
  /* Garde de reentrance : la fonction ecrit dans le DOM, et c'est une
     mutation du DOM qui la declenche. Sans ce verrou, elargir la portee de
     l'observateur d'un cran suffit a figer la page — c'est arrive. */
  if (_majEnCours) return;
  _majEnCours = true;
  try { _majEnveloppe(); } finally { _majEnCours = false; }
}
function _majEnveloppe() {
  const nom = (document.getElementById('user-name')?.textContent || '').trim();
  const ini = nom ? nom.split(/[\s.]+/).filter(Boolean).slice(0, 2)
    .map((m) => m[0].toUpperCase()).join('') : '';
  const poser = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  poser('user-ini', ini);
  poser('topbar-ini', ini);
  /* Le role du compte sur ce camping. (L'ancien test lisait window.MES_DROITS,
     toujours vide : MES_DROITS est un « let », pas une propriete de window,
     et tout le monde s'affichait « Gestionnaire ».) */
  const ROLES = { admin: 'Administrateur', gestionnaire: 'Gestionnaire', comptabilite: 'Comptabilité', lecture: 'Lecture seule', salarie: 'Salarié' };
  poser('user-role', ROLES[MON_ROLE] || (MES_DROITS.admin ? 'Administrateur' : 'Gestionnaire'));

  const camping = document.getElementById('camping-select');
  const exercice = document.getElementById('exercice-select');
  const bouts = [];
  if (camping && camping.selectedOptions[0]) bouts.push(camping.selectedOptions[0].textContent.trim());
  if (exercice && exercice.selectedOptions[0]) bouts.push(exercice.selectedOptions[0].textContent.trim());
  poser('topbar-ctx', bouts.join(' · '));
}
document.getElementById('camping-select')?.addEventListener('change', majEnveloppe);
document.getElementById('exercice-select')?.addEventListener('change', majEnveloppe);
/* Le nom d'utilisateur et les selecteurs sont remplis apres coup, a des
   moments differents : on observe plutot que de deviner le bon instant. */
/* On observe #user-name SEUL : c'est le seul element rempli par ailleurs que
   majEnveloppe ne touche pas. Surveiller toute la barre laterale revenait a
   s'ecouter soi-meme, puisque #user-ini et #user-role y vivent aussi. */
const _cibleObs = document.getElementById('user-name');
if (_cibleObs) {
  new MutationObserver(majEnveloppe).observe(_cibleObs,
    { childList: true, subtree: true, characterData: true });
}
setTimeout(majEnveloppe, 600);

/* ---------- drawer ---------- */
function openDrawer(html) { $('#drawer-content').innerHTML = html; $('#drawer').classList.remove('hidden'); }
function closeDrawer() { $('#drawer').classList.add('hidden'); }
window.closeDrawer = closeDrawer;
// Échap ferme le tiroir, comme une fenêtre ; une boîte de confirmation ouverte passe d'abord.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('#drawer').classList.contains('hidden')) return;
  if (document.querySelector('.ask-overlay') || (document.getElementById('notif-overlay') || {}).style?.display === 'flex') return;
  closeDrawer();
});
// Changer d'écran ferme le tiroir : il parlait de l'écran qu'on quitte.
window.addEventListener('hashchange', () => closeDrawer());

/* ---------- routing ---------- */
// pdf.js (CDN) pour l'éditeur de zones de signature
function chargerPdfJs() {
  if (window.pdfjsLib) return Promise.resolve();
  return new Promise((ok, ko) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    sc.onload = () => {
      pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      ok();
    };
    sc.onerror = ko;
    document.head.appendChild(sc);
  });
}

const routes = { dashboard: vueDashboard, carte: vueCarte, residents: vueResidents, emplacements: vueEmplacements, contrats: vueContrats, factures: vueFactures, reglements: vueReglements, impayes: vueImpayes, compteurs: vueCompteurs, messagerie: vueMessagerie, emails: vueEmails, compta: vueCompta, banque: vueBanque, remises: vueRemises, absences: vueAbsences, signatures: vueSignatures, parametres: vueParametres, administration: vueAdministration,
  equipe: vueEquipe, stock: vueStock, 'equipe-messages': vueEquipeMessages, salaries: vueSalaries, caisse: vueCaisse, 'mes-messages': vueMesMessages,
  // registres.js, chargé avant ce fichier
  registres: () => vueRegistres(), 'registre-laverie': () => vueRegLaverie(), 'registre-securite': () => vueRegSecurite(), duer: () => vueDuer() };
/* ---- Menu a 8 entrees ----
   Chaque entree du menu regroupe des ecrans voisins, presentes en onglets
   en tete de page (.sous-nav). Les adresses ne changent pas : #/reglements
   reste #/reglements, il s'affiche simplement sous « Facturation ». */
const GROUPES_NAV = {
  carte: [['carte', 'Plan'], ['emplacements', 'Emplacements']],
  residents: [['residents', 'Résidents'], ['contrats', 'Contrats'], ['signatures', 'Signatures']],
  factures: [['factures', 'Factures'], ['reglements', 'Règlements'], ['remises', 'Remises en banque'], ['impayes', 'Impayés'], ['absences', 'Absences']],
  parametres: [['parametres', 'Camping'], ['administration', 'Utilisateurs', 'admin']],
  messagerie: [['messagerie', 'Résidents'], ['emails', 'E-mails', 'messagerie']],
  compta: [['compta', 'Compta & TVA'], ['banque', 'Rapprochement bancaire']],
  registres: [['registres', 'Contrôle'], ['registre-laverie', 'Laverie'], ['registre-securite', 'Sécurité'], ['duer', 'DUER']],
  equipe: [['equipe', 'Ventes'], ['stock', 'Stock'], ['equipe-messages', 'Messages'], ['salaries', 'Salariés']],
};
/* Dans les apps, l'onglet Messagerie est un écran natif qui masquerait la page
   des e-mails : elle s'y range sous Réglages (onglet « Plus »). Les registres
   aussi, leur entrée de menu n'existant pas dans les apps. */
const emailsSousReglages = () => !!window.LOCAMP_NATIF || document.documentElement.classList.contains('natif');
function ecransDuGroupe(g, ecran) {
  const ecrans = GROUPES_NAV[g];
  if (!ecrans || !emailsSousReglages()) return ecrans;
  if (g === 'messagerie') return null;
  if (g !== 'parametres') return ecrans;
  if (GROUPES_NAV.registres.some(([e]) => e === ecran)) return [...GROUPES_NAV.registres, ['parametres', 'Réglages']];
  return [...ecrans, ['emails', 'E-mails', 'messagerie'], ['registres', 'Registres']];
}
function groupeNav(name) {
  if ((name === 'emails' || GROUPES_NAV.registres.some(([e]) => e === name)) && emailsSousReglages()) return 'parametres';
  for (const [g, ecrans] of Object.entries(GROUPES_NAV)) {
    if (ecrans.some(([e]) => e === name)) return g;
  }
  return name;
}
function htmlSousNav(name) {
  const ecrans = ecransDuGroupe(groupeNav(name), name);
  if (!ecrans) return '';
  const nImp = ($('#nav-imp-badge')?.textContent || '').trim();
  return `<nav class="sous-nav" aria-label="Sous-navigation">${ecrans
    .filter(([, , droit]) => !droit || MES_DROITS[droit])
    .map(([e, lib]) => `<a href="#/${e}" class="${e === name ? 'active' : ''}"${e === name ? ' aria-current="page"' : ''}>${esc(lib)}${
      e === 'impayes' && nImp && nImp !== '0' ? ` <span class="n">${esc(nImp)}</span>` : ''}</a>`).join('')}</nav>`;
}
/* Les vues reecrivent #main a chaque filtre ou rechargement : la sous-
   navigation est reposee chaque fois qu'elle a disparu, plutot que de
   demander a chacune des vues de penser a l'inclure. */
let _sousNavEcran = null;
new MutationObserver(() => {
  const m = $('#main');
  if (!_sousNavEcran || !m || m.firstElementChild?.classList.contains('sous-nav')) return;
  if (!m.firstElementChild || m.querySelector(':scope > p.muted:only-child')) return;
  m.insertAdjacentHTML('afterbegin', htmlSousNav(_sousNavEcran));
}).observe(document.getElementById('main') || document.body, { childList: true });

let _hashPrec = location.hash;
function route() {
  const raw = (location.hash.replace('#/', '') || 'dashboard').split('?')[0];
  const [name, param] = raw.split('/');
  // on quitte la carte alors que des modifications ne sont pas enregistrées ?
  if (name !== 'carte' && carteState && carteState.mode === 'edit'
      && (carteState.dirty.size + carteState.dirtyElems.size) > 0) {
    // eslint-disable-next-line no-alert -- garde de navigation : doit rester synchrone
    if (!confirm('Le plan comporte des modifications non enregistrées. Quitter sans enregistrer ?')) {
      location.hash = '#/carte';
      return;
    }
    carteState = null;
  }
  _hashPrec = location.hash;
  appliquerModeEquipe();
  // Un salarié n'a que deux écrans ; toute autre adresse le ramène aux ventes.
  if (estModeSalarie() && !ecranSalarie(name)) {
    if (location.hash !== '#/caisse') { location.hash = '#/caisse'; return; }
  }
  const groupe = groupeNav(name);
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === groupe));
  _sousNavEcran = (ecransDuGroupe(groupe) && !(name === 'residents' && param)) ? name : null;
  ($('#main').innerHTML = '<p class="muted">Chargement…</p>');
  const fn = (name === 'residents' && param) ? () => vueFicheClient(param) : (routes[name] || vueDashboard);
  fn().catch((e) => { $('#main').innerHTML = `<p class="form-error">${esc(e.message)}</p>`; });
  majBadgesEquipe();
  if (estModeSalarie()) return;   // le salarié n'a accès ni aux messages des résidents ni aux impayés
  majBadgeMessagerie();
  majBadgeImpayes();
}

async function majBadgeImpayes() {
  try {
    const { impayes } = await api('/api/relances/impayes' + (typeof exQS === 'function' ? exQS() : ''));
    const b = $('#nav-imp-badge');
    if (!b) return;
    const n = (impayes || []).length;
    b.textContent = n;
    b.classList.toggle('hidden', !n);
  } catch { /* pas de badge en cas d'erreur */ }
}

async function majBadgeMessagerie() {
  try {
    const { total } = await api('/api/messages/non-lus');
    const b = $('#nav-msg-badge');
    if (!b) return;
    b.textContent = total;
    b.classList.toggle('hidden', !total);
  } catch { /* table absente ou erreur : pas de badge */ }
}
window.addEventListener('hashchange', route);

/* ================= VUES ================= */

/* ---------- Tableau de bord : ce qui demande une decision ---------- */
const DSH_AMBRE = '#7A5A22';
const dshEur = (n) => (Math.abs(Number(n || 0)) < 0.005 ? '—' : eur(n));

async function vueDashboard() {
  const [d, imp, presRes, msgRes, { residents }, echRes, empRes] = await Promise.all([
    api('/api/dashboard' + exQS()),
    api('/api/relances/impayes' + exQS()).catch(() => null),
    api('/api/prestations?statut=en_cours').catch(() => ({ prestations: [] })),
    api('/api/messages/non-lus').catch(() => ({ total: 0 })),
    api('/api/residents').catch(() => ({ residents: [] })),
    api('/api/echeances?horizon=60').catch(() => ({ echeances: [] })),
    api('/api/emplacements').catch(() => ({ emplacements: [] })),
  ]);
  const echeances = echRes.echeances || [];
  const rmap = {}; residents.forEach((r) => { rmap[r.id] = `${r.prenom || ''} ${r.nom}`.trim(); });
  const aFacturer = (presRes.prestations || []).filter((p) => p.type !== 'caution')
    .reduce((s, p) => s + Number(p.montant_ttc), 0);
  const nbAFacturer = (presRes.prestations || []).filter((p) => p.type !== 'caution').length;
  const enRetard = imp ? imp.impayes.filter((f) => f.en_retard) : [];
  const montantRetard = enRetard.reduce((s, f) => s + Number(f.reste || 0), 0);
  const pireRetard = enRetard.reduce((m, f) => Math.max(m, f.jours_retard || 0), 0);
  const debiteurs = new Set(enRetard.map((f) => f.resident_id)).size;

  /* Encaisse ce mois : la somme des encaissements par mode. Le compare
     au facture donne le reste a encaisser — ce qu'un « CA facture »
     seul ne disait pas. */
  const encaisse = Object.values(d.encaissements_mois || {})
    .reduce((s, v) => s + Number(v || 0), 0);
  const facture = Number(d.ca_mois || 0);
  const pc = facture > 0.005 ? Math.min(100, Math.round((encaisse / facture) * 100)) : 0;

  /* ---- A traiter : une seule liste, classee par urgence ----
     Chaque entree porte l'action qui existait deja dans les anciens
     tableaux. Rien d'invente : ce qui n'a pas d'action ouvre l'ecran
     qui en a une. */
  const aTraiter = [];

  if (enRetard.length) {
    aTraiter.push({
      pt: 'var(--rouge)',
      titre: `${enRetard.length} facture${enRetard.length > 1 ? 's' : ''} en retard · ${eur(montantRetard)}`,
      sous: `${debiteurs} débiteur${debiteurs > 1 ? 's' : ''}${pireRetard ? ' · la plus ancienne de ' + pireRetard + ' j' : ''}`,
      act: `<button class="btn btn-primary btn-sm" data-act="relancerImpayes">Relancer</button>
            <button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/impayes">Détail</button>`,
    });
  }

  const urgence = (x) => (x.statut === 'manquante' ? 0 : x.statut === 'expiree' ? 1
    : (x.jours_restants != null && x.jours_restants <= 7) ? 2 : 3);
  const ech = echeances.slice().sort((a, b) => urgence(a) - urgence(b)
    || Number(a.jours_restants || 0) - Number(b.jours_restants || 0));

  for (const x of ech.slice(0, 6)) {
    const quoi = x.type === 'assurance' ? 'Attestation d\u2019assurance'
      : x.type === 'document' ? `Document « ${esc((x.titre || '').slice(0, 34))} »`
        : `Contrat ${esc(x.contrat_numero || '')}`;
    const etat = x.statut === 'manquante' ? 'aucune attestation'
      : x.statut === 'expiree' ? 'expirée le ' + dfr(x.echeance)
        : `échéance dans ${x.jours_restants} j${x.echeance ? ' · ' + dfr(x.echeance) : ''}`;
    const act = x.type === 'contrat'
      ? `<button class="btn btn-ghost btn-sm" data-act="renouvelerContrat" data-a1="${x.contrat_id}" title="Duplique le contrat pour la période suivante puis l\u2019envoie en signature">Renouveler</button>`
      : x.type === 'document'
        ? '<button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/signatures" title="Déposer la nouvelle version à signer">Voir / refaire</button>'
        : (x.resident_id ? `<button class="btn btn-ghost btn-sm" data-act="ouvrirConversation" data-a1="${x.resident_id}">Écrire</button>` : '');
    aTraiter.push({
      pt: urgence(x) <= 1 ? 'var(--rouge)' : DSH_AMBRE,
      titre: `${quoi} — ${esc(x.resident_nom || rmap[x.resident_id] || 'résident')}`,
      sous: etat,
      act,
    });
  }

  if (msgRes.total) {
    aTraiter.push({
      pt: DSH_AMBRE,
      titre: `${msgRes.total} message${msgRes.total > 1 ? 's' : ''} non lu${msgRes.total > 1 ? 's' : ''}`,
      sous: 'des résidents attendent une réponse',
      act: '<button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/messagerie">Lire</button>',
    });
  }

  if (aFacturer > 0.005) {
    aTraiter.push({
      pt: 'var(--sapin)',
      titre: `${eur(aFacturer)} de prestations à facturer`,
      sous: `${nbAFacturer} ligne${nbAFacturer > 1 ? 's' : ''} en cours — relevés, ventes, charges`,
      act: '<button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/factures">Facturer</button>',
    });
  }

  if (d.alertes.documents_expirant) {
    aTraiter.push({
      pt: DSH_AMBRE,
      titre: `${d.alertes.documents_expirant} document${d.alertes.documents_expirant > 1 ? 's' : ''} à renouveler sous 30 jours`,
      sous: 'attestations et pièces des résidents',
      act: '<button class="btn btn-ghost btn-sm" data-act="echRappels" title="Notifie le staff et écrit aux résidents concernés (paliers 60/30/7/0 j, jamais deux fois le même rappel)">Envoyer les rappels</button>',
    });
  }

  /* ---- Occupation par secteur : lue sur les emplacements reels ---- */
  const secteurs = new Map();
  for (const e of (empRes.emplacements || [])) {
    const k = e.secteur || 'Sans secteur';
    const s = secteurs.get(k) || { nom: k, total: 0, occ: 0 };
    s.total += 1;
    if (typeof statutReel === 'function' ? statutReel(e) === 'occupe' : !!e.resident) s.occ += 1;
    secteurs.set(k, s);
  }
  const parSecteur = [...secteurs.values()].sort((a, b) => b.total - a.total).slice(0, 6);

  const o = d.occupation;
  const pcOcc = o.total ? Math.round((o.occupes / o.total) * 100) : 0;
  const detailOcc = [o.libres ? `${o.libres} libre${o.libres > 1 ? 's' : ''}` : '',
    o.reserves ? `${o.reserves} réservé${o.reserves > 1 ? 's' : ''}` : '',
    o.hors_service ? `${o.hors_service} hors service` : ''].filter(Boolean).join(' · ');
  const du = Number(d.impayes.total_du || 0);
  const barre = (pct) => `<div class="dsh-barre"><div style="width:${Math.max(0, Math.min(100, pct))}%"></div></div>`;

  const prenom = (typeof USER !== 'undefined' && USER && USER.prenom) ? USER.prenom : '';
  const dateStr = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const modes = Object.entries(d.encaissements_mois || {}).sort((a, b) => b[1] - a[1]);

  $('#main').innerHTML = `
    <div class="page-head">
      <div>
        <div class="eyebrow">${dateStr.charAt(0).toUpperCase() + dateStr.slice(1)}</div>
        <h1>${prenom ? 'Bonjour ' + esc(prenom) : 'Accueil'}</h1>
      </div>
      <div class="toolbar">
        <button class="btn btn-ghost" data-act="messageGroupe">Faire une annonce</button>
        <button class="btn btn-ghost" data-act="messageRapide">Message à un résident</button>
        <button class="btn btn-primary" data-act="allerEncaisser">Encaisser un paiement</button>
      </div>
    </div>

    <div class="dsh-kpis">
      <a class="dsh-kpi" href="#/carte">
        <span class="k">Occupation</span>
        <span class="v">${o.occupes} <small>/ ${o.total}</small></span>
        ${barre(pcOcc)}
        <span class="n">${pcOcc} %${detailOcc ? ' · ' + detailOcc : ''}</span>
      </a>
      <a class="dsh-kpi" href="#/reglements">
        <span class="k">${d.scoped ? 'Encaissé sur l’exercice' : 'Encaissé ce mois-ci'}</span>
        <span class="v">${dshEur(encaisse)}</span>
        ${facture > 0.005 ? barre(pc) : ''}
        <span class="n">${facture > 0.005 ? `${pc} % des ${eur(facture)} facturés` : 'rien de facturé sur la période'}</span>
      </a>
      <a class="dsh-kpi" href="#/impayes">
        <span class="k">Impayés</span>
        <span class="v"${du > 0.005 ? ' style="color:var(--rouge)"' : ''}>${dshEur(du)}</span>
        <span class="n">${d.impayes.nombre ? `${d.impayes.nombre} facture${d.impayes.nombre > 1 ? 's' : ''}${montantRetard > 0.005 ? ' · dont ' + eur(montantRetard) + ' en retard' : ''}` : 'rien à recouvrer'}</span>
      </a>
      <a class="dsh-kpi" href="#/factures">
        <span class="k">À facturer</span>
        <span class="v">${dshEur(aFacturer)}</span>
        <span class="n">${nbAFacturer ? `${nbAFacturer} prestation${nbAFacturer > 1 ? 's' : ''} en cours` : 'rien en attente'}</span>
      </a>
    </div>

    <div class="dsh-grille">
      <section class="card dsh-large" style="padding:0;overflow:hidden" aria-labelledby="dsh-todo">
        <div class="dsh-tete">
          <h2 id="dsh-todo">À faire</h2>
          <span class="muted">${aTraiter.length ? `${aTraiter.length} action${aTraiter.length > 1 ? 's' : ''}` : ''}</span>
        </div>
        ${aTraiter.length ? aTraiter.map((t) => `
          <div class="dsh-ligne">
            <span class="dsh-pt" style="background:${t.pt}"></span>
            <div class="dsh-txt"><div class="t">${t.titre}</div><div class="s">${t.sous}</div></div>
            <div class="dsh-act">${t.act}</div>
          </div>`).join('')
    : `<div class="vide" style="padding:28px 20px"><h3>Rien à faire pour l’instant</h3><p class="muted" style="margin:0">Les loyers sont encaissés, les contrats à jour et les messages lus.</p></div>`}
      </section>

      <div class="dsh-cote">
      ${parSecteur.length ? `
      <section class="card" aria-labelledby="dsh-sect">
        <h2 id="dsh-sect" style="margin-bottom:14px">Occupation par secteur</h2>
        <div style="display:flex;flex-direction:column;gap:14px">
          ${parSecteur.map((x) => `
            <div>
              <div style="display:flex;justify-content:space-between;font-size:13px">
                <span style="font-weight:500">${esc(x.nom)}</span>
                <span class="muted" style="font-variant-numeric:tabular-nums">${x.occ} / ${x.total}</span>
              </div>
              ${barre(x.total ? Math.round((x.occ / x.total) * 100) : 0)}
            </div>`).join('')}
        </div>
      </section>` : ''}

      ${modes.length ? `
      <section class="card" aria-labelledby="dsh-modes">
        <h2 id="dsh-modes" style="margin-bottom:10px">Par moyen de paiement</h2>
        ${modes.map(([k, v]) => `
          <div style="display:flex;justify-content:space-between;font-size:13.5px;padding:6px 0">
            <span>${esc(lib(k))}</span><span style="font-weight:600;font-variant-numeric:tabular-nums">${eur(v)}</span>
          </div>`).join('')}
      </section>` : ''}
      </div>
    </div>`;
}

window.echRappels = async () => {
  if (!await askConfirm('Envoyer les rappels d\u2019échéance dus (assurances et contrats) ?\nLe staff est notifié et les résidents concernés reçoivent un e-mail. Un même rappel n\u2019est jamais envoyé deux fois.', { titre: 'Rappels d\u2019échéances', ok: 'Envoyer' })) return;
  try {
    const r = await api('/api/echeances/rappels', { method: 'POST' });
    toast(r.rappels_envoyes ? `${r.rappels_envoyes} rappel(s) envoyé(s)` : 'Aucun rappel à envoyer (déjà tous notifiés)');
  } catch (e) { toast(e.message || 'Erreur', true); }
};

window.renouvelerContrat = async (id) => {
  if (!await askConfirm('Créer le contrat de la période suivante (mêmes conditions, dates décalées d\u2019un an) puis préparer son envoi en signature ?', { titre: 'Renouveler le contrat', ok: 'Renouveler' })) return;
  try {
    const { contrat } = await api(`/api/contrats/${id}/renouveler`, { method: 'POST' });
    toast(`Contrat ${contrat.numero} créé`);
    await contratVersSignature(contrat.id);
  } catch (e) { toast(e.message || 'Erreur', true); }
};

window.contratVersSignature = async (id) => {
  try {
    const { document: doc } = await api(`/api/contrats/${id}/envoyer-signature`, { method: 'POST' });
    toast('Contrat prêt — placez la zone de signature puis envoyez');
    editeurZones(doc.id);
  } catch (e) { toast(e.message || 'Erreur', true); }
};

window.relancerImpayes = async () => {
  if (!await askConfirm('Envoyer un rappel par e-mail à tous les clients en retard de paiement ?')) return;
  try {
    const r = await api('/api/relances/run', { method: 'POST' });
    toast(`Relances : ${r.envoyees} envoyée(s), ${r.ignorees} ignorée(s) (à échoir ou déjà relancées récemment)`);
    route();
  } catch (e) { toast(e.message, true); }
};

/* --- messages rapides & groupés --- */
/* Annonce à tout le camping ou à des secteurs : coupure d'eau, travaux,
   fermeture de l'accueil… Elle arrive dans la messagerie de chacun (cloche +
   notification sur le téléphone, e-mail si coché) et reste en bandeau sur
   l'accueil de l'espace locataire jusqu'à sa date de fin. */
const ANNONCE_MODELES = {
  eau: { titre: 'Coupure d\u2019eau', corps: 'L\u2019eau sera coupée pour des travaux sur le réseau. Pensez à faire des réserves. Merci de votre compréhension.' },
  electricite: { titre: 'Coupure d\u2019électricité', corps: 'L\u2019électricité sera coupée pour une intervention sur le réseau. Merci de votre compréhension.' },
  travaux: { titre: 'Travaux dans le camping', corps: 'Des travaux auront lieu dans le camping. La circulation pourra être perturbée. Merci de votre compréhension.' },
  accueil: { titre: 'Fermeture de l\u2019accueil', corps: 'L\u2019accueil sera fermé. En cas d\u2019urgence, vous pouvez nous écrire depuis votre espace locataire.' },
  info: { titre: '', corps: '' },
};
window.messageGroupe = async () => {
  let sec = { total: null, secteurs: [] };
  try { sec = await api('/api/messages/groupe/secteurs'); } catch (e) { /* le compte manque, l'envoi reste possible */ }
  let hist = { annonces: [] };
  try { hist = await api('/api/messages/annonces'); } catch (e) { /* pas d'historique */ }
  const enCours = (hist.annonces || []).filter((a) => a.active);
  const auj = new Date().toLocaleDateString('sv-SE');

  openDrawer(`
    <h2>Faire une annonce</h2>
    <p class="muted" style="margin-top:4px">Reçue dans la messagerie de chaque résident visé, avec notification sur son téléphone, et affichée en haut de son espace locataire jusqu\u2019à la date de fin.</p>
    <form id="f-groupe" style="margin-top:14px">
      <div class="enc-modes" id="ann-modeles" style="flex-wrap:wrap">
        ${[['eau', 'Coupure d\u2019eau'], ['electricite', 'Coupure d\u2019électricité'], ['travaux', 'Travaux'], ['accueil', 'Fermeture accueil'], ['info', 'Autre']]
          .map(([k, l]) => `<button type="button" class="enc-mode" data-modele="${k}">${l}</button>`).join('')}
      </div>
      <label style="display:block;margin-top:12px">Titre<input name="titre" required maxlength="120" style="width:100%" placeholder="Ex. : Coupure d\u2019eau"></label>
      <label style="display:block;margin-top:10px">Message<textarea name="corps" required rows="4" style="width:100%;resize:vertical" placeholder="Ex. : L\u2019eau sera coupée de 9 h à 12 h…"></textarea></label>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px">
        <label>Du<input type="date" name="debut" min="${auj}"></label>
        <label>Au<input type="date" name="fin" min="${auj}"></label>
      </div>
      <p class="muted" style="font-size:12.5px;margin:4px 0 0">Dates facultatives. Sans date de fin, le bandeau reste 14 jours.</p>
      <div class="enc-lab" style="margin-top:14px">Destinataires</div>
      <label class="enc-ligne" style="margin-top:6px"><input type="radio" name="cible" value="tout" checked><span>Tout le camping</span><span class="muted">${sec.total ?? ''}</span></label>
      ${sec.secteurs.length ? `<label class="enc-ligne" style="margin-top:6px"><input type="radio" name="cible" value="secteurs"><span>Certains secteurs</span><span></span></label>
      <div id="ann-secteurs" style="display:none;padding-left:26px">
        ${sec.secteurs.map((s) => `<label class="enc-ligne" style="margin-top:6px"><input type="checkbox" name="secteur" value="${esc(s.secteur)}" data-n="${s.residents}"><span>${esc(s.secteur)}</span><span class="muted">${s.residents} résident${s.residents > 1 ? 's' : ''}</span></label>`).join('')}
      </div>` : ''}
      <label class="enc-ligne" style="margin-top:14px"><input type="checkbox" name="email" checked><span>Envoyer aussi par e-mail</span><span></span></label>
      <button class="btn btn-primary btn-block" id="ann-envoyer" style="margin-top:14px">Envoyer</button>
    </form>
    ${enCours.length ? `<div class="enc-lab" style="margin-top:22px">Annonces affichées en ce moment</div>
      ${enCours.map((a) => `<div class="enc-ligne" style="margin-top:6px;align-items:flex-start">
        <span style="flex:1"><strong>${esc(a.titre)}</strong><br><span class="muted" style="font-size:12.5px">${a.fin ? 'jusqu\u2019au ' + dfr(a.fin) : 'envoyée le ' + dfr(String(a.created_at).slice(0, 10))} · ${a.nb_destinataires} résident${a.nb_destinataires > 1 ? 's' : ''}${(a.secteurs || []).length ? ' · ' + esc(a.secteurs.join(', ')) : ''}</span></span>
        <button type="button" class="btn btn-ghost btn-sm" data-act="retirerAnnonce" data-a1="${a.id}">Retirer</button></div>`).join('')}` : ''}`);

  const f = $('#f-groupe');
  const nb = () => {
    if (f.cible.value !== 'secteurs') return sec.total;
    return [...f.querySelectorAll('input[name=secteur]:checked')].reduce((s, x) => s + Number(x.dataset.n), 0);
  };
  const maj = () => {
    const n = nb();
    const zone = $('#ann-secteurs'); if (zone) zone.style.display = f.cible.value === 'secteurs' ? 'block' : 'none';
    $('#ann-envoyer').textContent = n == null ? 'Envoyer' : `Envoyer à ${n} résident${n > 1 ? 's' : ''}`;
    $('#ann-envoyer').disabled = n === 0;
  };
  f.addEventListener('change', maj);
  $('#ann-modeles').addEventListener('click', (e) => {
    const b = e.target.closest('[data-modele]'); if (!b) return;
    $('#ann-modeles').querySelectorAll('.enc-mode').forEach((x) => x.classList.toggle('on', x === b));
    const m = ANNONCE_MODELES[b.dataset.modele];
    f.titre.value = m.titre; f.corps.value = m.corps;
    (m.titre ? f.corps : f.titre).focus();
  });
  maj();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const secteurs = f.cible.value === 'secteurs' ? [...f.querySelectorAll('input[name=secteur]:checked')].map((x) => x.value) : [];
    const n = nb();
    const qui = secteurs.length ? `${n} résident${n > 1 ? 's' : ''} (${secteurs.join(', ')})` : (n == null ? 'tous les résidents actifs' : `${n} résident${n > 1 ? 's' : ''}`);
    if (!await askConfirm(`Envoyer « ${f.titre.value.trim()} » à ${qui} ?\n\nIl ne pourra pas être rappelé des messageries${f.email.checked ? ' ni des boîtes e-mail' : ''}.`,
      { titre: 'Envoyer l\u2019annonce', ok: 'Envoyer' })) return;
    try {
      const r = await api('/api/messages/groupe', { method: 'POST', body: {
        titre: f.titre.value, corps: f.corps.value, debut: f.debut.value || null, fin: f.fin.value || null,
        categorie: $('#ann-modeles .on')?.dataset.modele || 'info', secteurs, email: f.email.checked,
      } });
      closeDrawer(); toast(`Annonce envoyée à ${r.destinataires} résident${r.destinataires > 1 ? 's' : ''}`);
    } catch (err) { toast(err.message, true); }
  });
};
window.retirerAnnonce = async (id) => {
  if (!await askConfirm('Retirer cette annonce de l\u2019accueil des espaces locataires ?\n\nLe message reste dans leur messagerie.', { titre: 'Retirer l\u2019annonce', ok: 'Retirer' })) return;
  try { await api(`/api/messages/annonces/${id}/retirer`, { method: 'POST' }); toast('Annonce retirée'); messageGroupe(); } catch (e) { toast(e.message, true); }
};

window.messageRapide = async (presetResidentId) => {
  const [{ residents }, { emplacements }] = await Promise.all([
    api('/api/residents'), api('/api/emplacements').catch(() => ({ emplacements: [] })),
  ]);
  const numEmpl = {}; (emplacements || []).forEach((e) => { numEmpl[e.id] = e.numero; });
  const actifs = residents.filter((r) => r.actif !== false)
    .map((r) => ({ ...r, parcelle: numEmpl[r.emplacement_id] || '' }))
    .sort((a, b) => (!a.parcelle - !b.parcelle) || String(a.parcelle).localeCompare(String(b.parcelle), 'fr', { numeric: true }) || (a.nom || '').localeCompare(b.nom || '', 'fr'));
  const choisis = new Set(presetResidentId ? [presetResidentId] : []);
  const MODELES = {
    colis: 'Bonjour, un colis est arrivé pour vous à l\u2019accueil. Vous pouvez venir le récupérer aux horaires d\u2019ouverture.',
    courrier: 'Bonjour, du courrier vous attend à l\u2019accueil.',
    visite: 'Bonjour, merci de passer à l\u2019accueil quand vous aurez un moment.',
    libre: '',
  };
  const nomDe = (r) => `${r.prenom || ''} ${r.nom || ''}`.trim();
  const sansAccent = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  openDrawer(`
    <h2>Message à un ou plusieurs résidents</h2>
    <form id="f-rapide" class="form-grid" style="margin-top:14px">
      <div class="full">
        <label for="rapide-cherche" style="display:block;margin-bottom:6px">Résidents *</label>
        <div id="rapide-choisis" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px"></div>
        <input id="rapide-cherche" type="search" placeholder="Nom ou n° de parcelle…" autocomplete="off" style="width:100%">
        <div id="rapide-liste" style="max-height:230px;overflow:auto;border:1px solid var(--bord, #E2E5E1);border-radius:10px;margin-top:6px"></div>
      </div>
      <label class="full">Modèle
        <select id="modele-rapide">
          <option value="colis">📦 Colis à l'accueil</option>
          <option value="courrier">✉️ Courrier à l'accueil</option>
          <option value="visite">🛎 Passer à l'accueil</option>
          <option value="libre">Message libre</option>
        </select></label>
      <div class="full"><textarea name="corps" required rows="4" style="width:100%;resize:vertical">${MODELES.colis}</textarea></div>
      <div class="full"><button class="btn btn-primary btn-block" id="rapide-envoyer">Envoyer</button></div>
    </form>`);

  const majChoisis = () => {
    const l = actifs.filter((r) => choisis.has(r.id));
    $('#rapide-choisis').innerHTML = l.map((r) => `
      <span class="etiq vert" style="display:inline-flex;align-items:center;gap:6px">${r.parcelle ? esc(r.parcelle) + ' · ' : ''}${esc(nomDe(r))}
        <button type="button" data-retirer="${r.id}" aria-label="Retirer" style="border:0;background:none;cursor:pointer;font-size:14px;line-height:1;padding:0">×</button></span>`).join('');
    $('#rapide-envoyer').textContent = l.length > 1 ? `Envoyer aux ${l.length} résidents` : 'Envoyer';
  };
  const majListe = () => {
    const q = sansAccent($('#rapide-cherche').value.trim());
    const l = actifs.filter((r) => !q || sansAccent(`${r.parcelle} ${r.nom} ${r.prenom}`).includes(q)
      || sansAccent(`${r.prenom} ${r.nom}`).includes(q) || sansAccent(r.parcelle) === q);
    $('#rapide-liste').innerHTML = l.length ? l.slice(0, 200).map((r) => `
      <label style="display:flex;flex-direction:row;justify-content:flex-start;text-align:left;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid var(--bord, #EEF0ED);cursor:pointer;font-weight:400;margin:0">
        <input type="checkbox" data-id="${r.id}"${choisis.has(r.id) ? ' checked' : ''} style="width:auto">
        <span style="min-width:52px;font-weight:600">${esc(r.parcelle || '—')}</span>
        <span>${esc(nomDe(r))}</span>
      </label>`).join('') : '<p class="muted" style="padding:10px 12px;margin:0">Aucun résident trouvé.</p>';
  };
  majChoisis(); majListe();
  $('#rapide-cherche').addEventListener('input', majListe);
  $('#rapide-cherche').addEventListener('keydown', (e) => {
    // Entrée : coche le premier résultat (pratique en tapant un n° de parcelle).
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const cb = $('#rapide-liste input[type=checkbox]:not(:checked)');
    if (cb) { choisis.add(cb.dataset.id); majChoisis(); e.target.value = ''; majListe(); }
  });
  $('#rapide-liste').addEventListener('change', (e) => {
    const id = e.target.dataset && e.target.dataset.id;
    if (!id) return;
    if (e.target.checked) choisis.add(id); else choisis.delete(id);
    majChoisis();
  });
  $('#rapide-choisis').addEventListener('click', (e) => {
    const id = e.target.dataset && e.target.dataset.retirer;
    if (!id) return;
    choisis.delete(id); majChoisis(); majListe();
  });
  $('#modele-rapide').addEventListener('change', (e) => {
    $('#f-rapide').corps.value = MODELES[e.target.value] ?? '';
  });
  $('#f-rapide').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ids = [...choisis];
    const corps = e.target.corps.value.trim();
    if (!ids.length) { toast('Choisissez au moins un résident', true); return; }
    if (!corps) return;
    const btn = $('#rapide-envoyer'); btn.disabled = true;
    let ok = 0; const ratés = [];
    for (const resident_id of ids) {
      try { await api('/api/messages', { method: 'POST', body: { resident_id, corps } }); ok++; }
      catch { const r = actifs.find((x) => x.id === resident_id); ratés.push(r ? nomDe(r) : resident_id); }
    }
    btn.disabled = false;
    if (ratés.length) { toast(`Envoyé à ${ok} ; échec pour : ${ratés.join(', ')}`, true); return; }
    closeDrawer(); toast(ok > 1 ? `Message envoyé à ${ok} résidents (portail + e-mail)` : 'Message envoyé (portail + e-mail)');
  });
};

/* ---------- Carte du camping (plan réel : emplacements + décor) ---------- */
/* Refonte 2026 : chaque etat differe aussi par la CLARTE, pas seulement par
   la teinte (lisible par un daltonien, et a l'impression en gris) :
   occupe = aplat fonce, impaye = aplat orange, libre = blanc en pointille,
   reserve = bleu pale cerne, hors service = gris. */
const STATUT_STYLE = {
  occupe:       { fill: '#2F6B57', stroke: '#2F6B57', texte: '#FFFFFF', dash: '' },
  impaye:       { fill: '#C2410C', stroke: '#C2410C', texte: '#FFFFFF', dash: '' },
  libre:        { fill: '#FFFFFF', stroke: '#8FA699', texte: '#3A4640', dash: '4 3' },
  reserve:      { fill: '#DCE6FB', stroke: '#3B6FD8', texte: '#1E3F94', dash: '' },
  indisponible: { fill: '#E4E6E3', stroke: '#C9CDC8', texte: '#5B665F', dash: '' },
};
// conserve pour l'impression et les legendes qui ne lisent qu'une couleur
const STATUT_COLOR = { libre: '#FFFFFF', occupe: '#2F6B57', reserve: '#DCE6FB', indisponible: '#E4E6E3', impaye: '#C2410C' };
const ETATS_CARTE = [
  ['occupe', 'Occupés'], ['impaye', 'Impayés'], ['libre', 'Libres'],
  ['reserve', 'Réservés'], ['indisponible', 'Hors service'],
];
const CARTE_W = 1000, CARTE_H = 620, CARTE_PAD = 20;
const SNAP = 10;                       // aimantation à la grille
let carteState = null;

const ELEM_DEFS = {
  accueil:    { lib: 'Accueil',      grp: 'Bâtiments', forme: 'bati', w: 120, h: 76, fill: '#FFFFFF', fg: '#17201C', icone: 'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' },
  sanitaires: { lib: 'Sanitaires',   grp: 'Bâtiments', forme: 'bati', w: 96,  h: 64, fill: '#E5ECFB', fg: '#2347A3', icone: 'M7 3v6m0 0a3 3 0 0 0 6 0M7 9H4m13-6v18M4 9v12' },
  piscine:    { lib: 'Piscine',      grp: 'Bâtiments', forme: 'bati', w: 140, h: 86, fill: '#D6ECF3', fg: '#1D5A70', icone: 'M2 16c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2M2 20c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2' },
  restaurant: { lib: 'Restaurant',   grp: 'Bâtiments', forme: 'bati', w: 106, h: 70, fill: '#FBE7DC', fg: '#8A3010', icone: 'M5 3v8m0 0v10M3 3v5a2 2 0 0 0 4 0V3M15 3c-1 3-1 5 0 7v11' },
  laverie:    { lib: 'Laverie',      grp: 'Bâtiments', forme: 'bati', w: 90,  h: 62, fill: '#EFEAF8', fg: '#5B3FA0', icone: 'M4 3h16v18H4zM12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8' },
  aire_jeux:  { lib: 'Aire de jeux', grp: 'Bâtiments', forme: 'bati', w: 106, h: 70, fill: '#FDF1D8', fg: '#7A4E08', icone: 'M4 20V6l16 14V6M4 6h16' },
  local:      { lib: 'Local',        grp: 'Bâtiments', forme: 'bati', w: 86,  h: 60, fill: '#EEF0ED', fg: '#3A4640', icone: 'M4 8h16v12H4zM4 8l8-5 8 5' },
  parking:    { lib: 'Parking',      grp: 'Bâtiments', forme: 'bati', w: 116, h: 76, fill: '#EEF0ED', fg: '#3A4640', icone: 'M8 20V5h4a4 4 0 0 1 0 8H8' },
  allee:      { lib: 'Allée',        grp: 'Tracés',    forme: 'ligne', long: 260 },
  barriere:   { lib: 'Barrière',     grp: 'Tracés',    forme: 'ligne', long: 180 },
  zone:       { lib: 'Zone',         grp: 'Surfaces',  forme: 'zone', w: 210, h: 150, fill: '#DCE8DF' },
  eau:        { lib: 'Plan d’eau',   grp: 'Surfaces',  forme: 'zone', w: 180, h: 120, fill: '#CFE6EF' },
  arbre:      { lib: 'Arbre',        grp: 'Décor',     forme: 'arbre' },
  texte:      { lib: 'Texte',        grp: 'Décor',     forme: 'texte' },
};

const snap = (v) => Math.round(v / SNAP) * SNAP;
const carteClamp = (v, min, max) => Math.max(min, Math.min(max, v));

/* Copie du plan pour l'impression, styles compris. Le plan est mis en forme
   par la feuille de style du site (couleurs, polices, étiquettes d'allées),
   absente de la fenêtre d'impression : imprimé tel quel, il sortait avec
   des fonds noirs et des textes démesurés. On recopie donc, élément par
   élément, le style réellement appliqué à l'écran. */
const PROPS_SVG = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'opacity', 'display', 'visibility', 'font-family', 'font-size',
  'font-weight', 'font-style', 'letter-spacing', 'text-anchor', 'dominant-baseline', 'paint-order',
  'text-transform', 'rx', 'ry'];   // les transformations restent en attributs, inchangées
function svgPourImpression(svg) {
  const copie = svg.cloneNode(true);
  const src = [svg, ...svg.querySelectorAll('*')];
  const dst = [copie, ...copie.querySelectorAll('*')];
  src.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const d = dst[i];
    const decl = PROPS_SVG.map((k) => {
      const v = cs.getPropertyValue(k);
      if (!v || v === 'auto') return '';
      return `${k}:${v}`;
    }).filter(Boolean).join(';');
    d.setAttribute('style', decl);
  });
  // Sélection, recherche et poignées d'édition n'ont rien à faire sur papier.
  copie.classList.remove('filtre');
  copie.querySelectorAll('.selected').forEach((n) => n.classList.remove('selected'));
  copie.removeAttribute('width'); copie.removeAttribute('height');
  copie.setAttribute('style', 'width:100%;height:auto;display:block;background:#F4F2EC');
  return copie.outerHTML;
}

window.imprimerCarte = () => {
  const svg = document.querySelector('.map-svg');
  if (!svg) { toast('Ouvre la carte avant d\u2019imprimer', true); return; }
  const legend = document.querySelector('.map-legend');
  const nom = (CAMPINGS.find((c) => c.camping_id === ACTIVE_CAMPING) || {}).nom || 'Camping';
  const dateStr = new Date().toLocaleDateString('fr-FR');
  const w = window.open('', '_blank', 'width=1200,height=850');
  if (!w) { toast('Autorise les pop-ups pour imprimer le plan', true); return; }
  w.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Plan \u2014 ${esc(nom)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
    <style>
      @page{size:A4 landscape;margin:8mm}
      *{box-sizing:border-box}
      body{margin:0;padding:14px;font-family:system-ui,-apple-system,sans-serif;color:#2b2b26}
      .hd{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px}
      .hd h1{font-size:17px;margin:0}
      .hd .dt{font-size:12px;color:#777}
      svg{width:100%;height:auto;max-height:165mm;border:1px solid #e3ddcf;border-radius:8px;
        -webkit-print-color-adjust:exact;print-color-adjust:exact}
      .legend{-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .legend{display:flex;gap:18px;flex-wrap:wrap;font-size:12px;margin-top:12px;color:#444}
      .legend>span{display:inline-flex;align-items:center}
      .legend .dot{display:inline-block;width:11px;height:11px;border-radius:50%;margin-right:6px}
      @media print{body{padding:0}.legend{margin-top:8px}}
    </style></head><body>
    <div class="hd"><h1>${esc(nom)} \u2014 plan du camping</h1><span class="dt">${dateStr}</span></div>
    ${svgPourImpression(svg)}
    ${legend ? `<div class="legend">${legend.innerHTML}</div>` : ''}
  </body></html>`);
  w.document.close();
  const go = () => { try { w.focus(); w.print(); } catch (_) { /* ignore */ } };
  const img = w.document.querySelector('svg image');
  if (img) {
    let done = false; const once = () => { if (done) return; done = true; go(); };
    img.addEventListener('load', once); img.addEventListener('error', once);
    setTimeout(once, 1500);
  } else {
    w.onload = go;
  }
};

async function vueCarte() {
  const [{ emplacements }, imp, elemRes] = await Promise.all([
    api('/api/emplacements/carte'),
    api('/api/relances/impayes'),
    api('/api/carte-elements').catch(() => ({ elements: [], migration_manquante: true })),
  ]);
  const enRetard = new Set();
  for (const f of imp.impayes || []) if (f.en_retard) enRetard.add(f.resident_id);

  const num = (v) => (v == null ? null : Number(v));
  carteState = {
    emplacements: emplacements.map((e) => ({ ...e, coord_x: num(e.coord_x), coord_y: num(e.coord_y) })),
    elements: (elemRes.elements || []).map((el) => ({
      ...el, x: Number(el.x), y: Number(el.y),
      largeur: num(el.largeur), hauteur: num(el.hauteur), x2: num(el.x2), y2: num(el.y2),
    })),
    migrationManquante: !!elemRes.migration_manquante,
    enRetard,
    mode: 'view',
    dirty: new Map(),
    dirtyElems: new Map(),
    selected: null,
    drag: null,
  };
  renderCarte();
}

/* Le statut reel d'un emplacement.

   La colonne « statut » ne se met pas a jour toute seule : personne ne la
   passe a « occupe » quand un resident arrive. S'y fier affichait un camping
   complet comme entierement libre. Un emplacement est occupe parce qu'un
   resident y habite — c'est une consequence, pas une saisie.

   Les deux etats qui ne se deduisent de rien (travaux, reservation a venir)
   restent saisis a la main et sont respectes, mais jamais au point de nier
   un resident present. */
function statutReel(e) {
  if (e.resident) return 'occupe';
  if (e.statut === 'indisponible' || e.statut === 'reserve') return e.statut;
  return 'libre';
}

function etatCarte(e) {
  if (e.resident && carteState.enRetard.has(e.resident.id)) return 'impaye';
  return statutReel(e);
}
function carteColor(e) {
  return STATUT_COLOR[etatCarte(e)] || '#999';
}
const initiales = (r) => r ? `${(r.prenom || '').trim().charAt(0)}${(r.nom || '').trim().charAt(0)}`.toUpperCase() : '';

/* Les secteurs se dessinent tout seuls : un cadre autour des emplacements
   qui le partagent, nomme et compte. Rien a saisir dans l'editeur. */
function zonesSecteurs(placed) {
  const par = new Map();
  for (const e of placed) {
    if (!e.secteur) continue;
    const c = carteCoords(e);
    const z = par.get(e.secteur) || { nom: e.secteur, x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity, n: 0, occ: 0 };
    z.x1 = Math.min(z.x1, c.coord_x); z.y1 = Math.min(z.y1, c.coord_y);
    z.x2 = Math.max(z.x2, c.coord_x); z.y2 = Math.max(z.y2, c.coord_y);
    z.n += 1; if (statutReel(e) === 'occupe') z.occ += 1;
    par.set(e.secteur, z);
  }
  return [...par.values()].filter((z) => z.n > 1).map((z) => {
    const x = Math.max(4, z.x1 - 34), y = Math.max(4, z.y1 - 46);
    const w = Math.min(CARTE_W - 4, z.x2 + 34) - x, h = Math.min(CARTE_H - 4, z.y2 + 30) - y;
    return `<g class="zone-secteur" aria-hidden="true">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14"></rect>
      <text x="${x + 14}" y="${y + 19}">${esc(z.nom.toUpperCase())}<tspan dx="6" class="zs-n">${z.occ} / ${z.n}</tspan></text>
    </g>`;
  }).join('');
}
function carteCoords(e) {
  if (carteState.dirty.has(e.id)) return carteState.dirty.get(e.id);
  return e.coord_x == null || e.coord_y == null ? null : { coord_x: e.coord_x, coord_y: e.coord_y };
}
function elemVals(el) {
  const d = carteState.dirtyElems.get(el.id);
  return d ? { ...el, ...d } : el;
}
const nbModifs = () => carteState.dirty.size + carteState.dirtyElems.size;

/* ------------------------------- rendu ------------------------------- */

/* Le nom d'une allee, sans son trace. Dessine dans une couche posee apres les
   pastilles : en SVG le dernier dessine passe au-dessus, et les pastilles
   hachaient les noms d'allees des zones denses. Rend une chaine vide pour
   tout ce qui n'est pas une allee nommee. */
function dessinerLibelleAllee(el) {
  const v = elemVals(el);
  const def = ELEM_DEFS[v.type] || {};
  if (def.forme !== 'ligne' || v.type !== 'allee') return '';
  const lib = v.libelle || def.lib || '';
  if (!lib) return '';

  const x2 = v.x2 ?? v.x + (def.long || 200), y2 = v.y2 ?? v.y;
  const mx = v.x + (x2 - v.x) * 0.32, my = v.y + (y2 - v.y) * 0.32;
  const angle = Math.atan2(y2 - v.y, x2 - v.x) * 180 / Math.PI;
  const larg = lib.length * 6.6 + 18;

  return `<g transform="rotate(${angle} ${mx} ${my})">
    <rect class="celem-allee-bg" x="${mx - larg / 2}" y="${my - 8}" width="${larg}" height="16" rx="8"></rect>
    <text class="celem-allee" x="${mx}" y="${my}">${esc(lib)}</text></g>`;
}

function dessinerElement(el, edit) {
  const v = elemVals(el);
  const def = ELEM_DEFS[v.type] || {};
  const sel = carteState.selected?.kind === 'elem' && carteState.selected.id === v.id;
  const cls = `celem${sel ? ' selected' : ''}`;
  const lib = v.libelle || def.lib || '';

  if (def.forme === 'ligne') {
    const x2 = v.x2 ?? v.x + (def.long || 200), y2 = v.y2 ?? v.y;
    const allee = v.type === 'allee';
    const mx = v.x + (x2 - v.x) * 0.32, my = v.y + (y2 - v.y) * 0.32;
    const angle = Math.atan2(y2 - v.y, x2 - v.x) * 180 / Math.PI;
    const larg = lib.length * 6.6 + 18;
    return `<g class="${cls}" data-id="${v.id}" data-kind="elem">
      <line class="hit" x1="${v.x}" y1="${v.y}" x2="${x2}" y2="${y2}" stroke="transparent" stroke-width="26"></line>
      <line x1="${v.x}" y1="${v.y}" x2="${x2}" y2="${y2}" stroke="${allee ? '#FFFFFF' : '#8A948E'}"
        stroke-width="${allee ? 20 : 3}" stroke-linecap="round" ${allee ? '' : 'stroke-dasharray="8 6"'}></line>
      ${/* le libelle est dessine par dessinerLibelleAllee, dans une couche
            posee APRES les pastilles — sinon elles le recouvrent */ ''}
      ${edit && sel ? `<circle class="handle" data-h="a" cx="${v.x}" cy="${v.y}" r="7"></circle>
                       <circle class="handle" data-h="b" cx="${x2}" cy="${y2}" r="7"></circle>` : ''}
    </g>`;
  }

  if (def.forme === 'arbre') {
    return `<g class="${cls}" data-id="${v.id}" data-kind="elem" transform="translate(${v.x},${v.y})">
      <circle class="hit" r="18" fill="transparent"></circle>
      <circle cx="0" cy="-4" r="13" fill="#5B8C63" opacity=".92"></circle>
      <circle cx="-7" cy="2" r="9" fill="#4E7C56" opacity=".9"></circle>
      <circle cx="7" cy="2" r="9" fill="#6B9E72" opacity=".9"></circle>
      <rect x="-2" y="6" width="4" height="9" rx="1.5" fill="#7A5C3E"></rect>
    </g>`;
  }

  if (def.forme === 'texte') {
    /* Le texte lui-même ne capte pas les clics (pointer-events:none, pour ne
       pas gêner la sélection du texte des étiquettes) : sans cette surface
       invisible, un texte posé sur le plan ne pouvait plus être sélectionné,
       déplacé ni supprimé. */
    const txt = lib || 'Texte';
    const lw = txt.length * 9 + 20;
    return `<g class="${cls}" data-id="${v.id}" data-kind="elem" transform="translate(${v.x},${v.y})">
      <rect class="celem-hit" x="${-lw / 2}" y="-13" width="${lw}" height="26" rx="6" fill="transparent"></rect>
      <text class="celem-libre">${esc(txt)}</text>
    </g>`;
  }

  const w = v.largeur ?? def.w ?? 100, h = v.hauteur ?? def.h ?? 70;
  const zone = def.forme === 'zone';
  const fill = v.couleur || def.fill || '#ccc';
  return `<g class="${cls}" data-id="${v.id}" data-kind="elem" transform="translate(${v.x},${v.y})">
    <rect x="0" y="0" width="${w}" height="${h}" rx="${zone ? 22 : 10}" fill="${fill}"
      ${zone ? 'opacity=".7" stroke="#B9CDBF" stroke-dasharray="7 6"' : 'stroke="rgba(23,32,28,.14)"'} stroke-width="1"></rect>
    ${!zone && def.icone ? `<path d="${def.icone}" transform="translate(${w / 2 - 12}, ${h / 2 - 21})"
      fill="none" stroke="${def.fg}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" opacity=".9"></path>` : ''}
    <text class="celem-lib" x="${w / 2}" y="${zone ? h / 2 : h / 2 + 20}" fill="${zone ? '#3A4640' : def.fg}">${esc(lib)}</text>
    ${edit && sel ? `<circle class="handle" data-h="size" cx="${w}" cy="${h}" r="7"></circle>` : ''}
  </g>`;
}

/* Une parcelle : rectangle arrondi, numero, et les initiales de l'occupant
   (l'infobulle et le panneau donnent le nom entier). */
const PIN_W = 42, PIN_H = 30, PIN_JEU = 2;   // taille d'une parcelle, écart minimal entre deux

/* Taille de chaque parcelle sur le plan. Une rangée posée plus serrée que
   la taille d'une parcelle (le plan suit la disposition réelle) faisait
   chevaucher les pastilles, numéros illisibles. On garde la position
   choisie et on rétrécit les parcelles qui se touchent, dans le sens où
   elles sont alignées : en hauteur pour une colonne, en largeur pour une
   ligne. */
function taillesPastilles(points) {
  const t = new Map(points.map((p) => [p.id, { w: PIN_W, h: PIN_H }]));
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const a = points[i], b = points[j];
      const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      if (dx >= PIN_W || dy >= PIN_H) continue;          // pas de chevauchement
      if (dy / PIN_H >= dx / PIN_W) {                     // empilées : on réduit la hauteur
        const h = Math.max(12, dy - PIN_JEU);
        [a, b].forEach((p) => { const z = t.get(p.id); z.h = Math.min(z.h, h); });
      } else {                                            // côte à côte : on réduit la largeur
        const w = Math.max(18, dx - PIN_JEU);
        [a, b].forEach((p) => { const z = t.get(p.id); z.w = Math.min(z.w, w); });
      }
    }
  }
  return t;
}

function pastille(e, { w = PIN_W, h = PIN_H } = {}) {
  const S = STATUT_STYLE[etatCarte(e)] || STATUT_STYLE.libre;
  const ini = initiales(e.resident);
  const rect = `<rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="${Math.min(7, h / 3)}" fill="${S.fill}" stroke="${S.stroke}"
      stroke-width="${S.dash ? 1.5 : 1}"${S.dash ? ` stroke-dasharray="${S.dash}"` : ''}></rect>`;
  // Pleine taille : numéro et initiales sur deux lignes.
  if (h >= 26 && w >= 34) {
    return `${rect}
    <text y="${ini ? -3 : 0}" style="fill:${S.texte}">${esc(e.numero)}</text>
    ${ini ? `<text class="pin-ini" y="8" style="fill:${S.texte}">${esc(ini)}</text>` : ''}`;
  }
  // Parcelle rétrécie : une seule ligne, police ajustée à la place disponible.
  const ligne = ini && w >= 34 ? `${e.numero} ${ini}` : String(e.numero);
  const fs = Math.max(6.5, Math.min(10, h - 6, (w - 4) / (ligne.length * 0.62)));
  return `${rect}
    <text y="0" style="fill:${S.texte};font-size:${fs.toFixed(1)}px">${esc(ligne)}</text>`;
}

function renderCarte() {
  const st = carteState;
  const edit = st.mode === 'edit';
  const placed = [], unplaced = [];
  st.emplacements.forEach((e) => (carteCoords(e) ? placed : unplaced).push(e));

  // Ordre de dessin : surfaces, tracés, bâtiments, arbres, puis textes, pour
  // qu'un texte posé sur une zone reste visible ET cliquable.
  const COUCHE = { zone: 0, ligne: 1, bati: 2, arbre: 3, texte: 4 };
  const couche = (el) => COUCHE[(ELEM_DEFS[el.type] || {}).forme] ?? 2;
  const decor = st.elements.map((el, i) => [el, i])
    .sort((a, b) => couche(a[0]) - couche(b[0]) || a[1] - b[1])
    .map(([el]) => dessinerElement(el, edit)).join('');
  const alleeLibelles = st.elements.map((el) => dessinerLibelleAllee(el)).join('');
  const pos = placed.map((e) => {
    const c = carteCoords(e);
    return { id: e.id, x: carteClamp(c.coord_x, CARTE_PAD, CARTE_W - CARTE_PAD), y: carteClamp(c.coord_y, CARTE_PAD, CARTE_H - CARTE_PAD) };
  });
  const tailles = taillesPastilles(pos);
  const pins = placed.map((e, i) => {
    const { x, y } = pos[i];
    const sel = st.selected?.kind === 'emp' && st.selected.id === e.id ? ' selected' : '';
    /* Numero et occupant, normalises une fois au rendu : la recherche n'a
       plus qu'a comparer des chaines, sans retraiter 124 fiches par frappe. */
    const occ = e.resident ? `${e.resident.prenom || ''} ${e.resident.nom || ''}` : '';
    return `<g class="pin${sel}" data-id="${e.id}" data-kind="emp" transform="translate(${x},${y})"
      data-cherche="${esc(sansAccents(`${e.numero} ${occ}`))}"
      data-num="${esc(e.numero)}" data-occ="${esc(occ.trim())}"
      data-etat="${esc(libelleEtat(e))}" data-code="${etatCarte(e)}">
      ${pastille(e, tailles.get(e.id))}</g>`;
  }).join('');

  const n = nbModifs();
  const groupes = {};
  Object.entries(ELEM_DEFS).forEach(([k, d]) => { (groupes[d.grp] ||= []).push([k, d]); });

  if (!edit) {
    const compte = {}; st.emplacements.forEach((e) => { const c = etatCarte(e); compte[c] = (compte[c] || 0) + 1; });
    const filtre = st.filtre || '';
    const puce = (code) => { const S = STATUT_STYLE[code]; return `<span class="cf-puce" style="background:${S.fill};border:${S.dash ? '1.5px dashed' : '1px solid'} ${S.stroke}"></span>`; };
    const parSecteur = new Map();
    st.emplacements.slice().sort((a, b) => String(a.numero).localeCompare(String(b.numero), 'fr', { numeric: true }))
      .forEach((e) => { const k = e.secteur || 'Sans secteur'; (parSecteur.get(k) || parSecteur.set(k, []).get(k)).push(e); });
    $('#main').innerHTML = `
    <div class="page-head">
      <div><h1>Carte du camping</h1>
        <div class="muted">${st.emplacements.length} emplacements · ${(compte.occupe || 0) + (compte.impaye || 0)} occupés</div></div>
      <div class="toolbar">
        <button class="btn btn-ghost" data-act="imprimerCarte">Imprimer</button>
        <button class="btn btn-ghost" data-act="toggleCarteEdit">Modifier le plan</button>
      </div>
    </div>
    <div class="carte-outils">
      <input id="map-q" class="search" type="search" placeholder="Emplacement ou résident" autocomplete="off" aria-label="Rechercher un emplacement">
      <div class="carte-filtres" role="group" aria-label="Filtrer par état">
        <button class="cf${filtre ? '' : ' actif'}" data-act="filtrerEtatCarte" data-a1="" aria-pressed="${!filtre}">Tous <span>${st.emplacements.length}</span></button>
        ${ETATS_CARTE.filter(([c]) => compte[c]).map(([c, l]) => `
          <button class="cf${filtre === c ? ' actif' : ''}" data-act="filtrerEtatCarte" data-a1="${c}" aria-pressed="${filtre === c}">${puce(c)}${l} <span>${compte[c]}</span></button>`).join('')}
      </div>
      <span class="muted" id="map-q-info"></span>
      ${unplaced.length ? `<button class="btn btn-ghost btn-sm" data-act="toggleCarteEdit" title="${esc(unplaced.map((e) => e.numero).join(', '))}">${unplaced.length} sans position — les placer</button>` : ''}
    </div>
    <div class="carte-bascule" role="tablist" aria-label="Affichage">
      <button role="tab" class="${st.vueMobile === 'plan' ? '' : 'actif'}" aria-selected="${st.vueMobile !== 'plan'}" data-act="basculeCarte" data-a1="secteurs">Par secteur</button>
      <button role="tab" class="${st.vueMobile === 'plan' ? 'actif' : ''}" aria-selected="${st.vueMobile === 'plan'}" data-act="basculeCarte" data-a1="plan">Plan</button>
    </div>
    <div class="carte-vue ${st.vueMobile === 'plan' ? 'mob-plan' : 'mob-secteurs'}">
      <div class="map-wrap">
        <svg class="map-svg${filtre ? ' filtre' : ''}" viewBox="0 0 ${CARTE_W} ${CARTE_H}" role="img" aria-label="Plan du camping">
          <g class="layer-zones">${zonesSecteurs(placed)}</g>
          <g class="layer-decor">${decor}</g>
          <g class="layer-pins">${pins}</g>
          <g class="layer-allees">${alleeLibelles}</g>
        </svg>
        <div class="map-tip" id="map-tip" aria-hidden="true"></div>
      </div>
      <div class="carte-secteurs">
        ${[...parSecteur.entries()].map(([nom, liste]) => `
          <section>
            <div class="cs-tete"><h2>${esc(nom)}</h2><span class="muted">${liste.filter((e) => statutReel(e) === 'occupe').length} occupés sur ${liste.length}</span></div>
            <div class="cs-grille">${liste.map((e) => {
    const S = STATUT_STYLE[etatCarte(e)];
    return `<button class="cs-tuile${filtre && etatCarte(e) !== filtre ? ' estompe' : ''}" data-act="ficheEmplacement" data-a1="${e.id}"
                aria-label="${esc(e.numero)}, ${esc(libelleEtat(e))}" data-cherche="${esc(sansAccents(`${e.numero} ${e.resident ? (e.resident.prenom || '') + ' ' + (e.resident.nom || '') : ''}`))}"
                style="background:${S.fill};color:${S.texte};border:${S.dash ? '1.5px dashed' : '1px solid'} ${S.stroke}">${esc(e.numero)}</button>`;
  }).join('')}</div>
          </section>`).join('')}
      </div>
      <aside class="carte-panneau" id="carte-panneau" aria-label="Emplacement sélectionné" aria-live="polite"></aside>
    </div>`;
  } else {
  $('#main').innerHTML = `
    <div class="page-head">
      <div><div class="eyebrow">Modification du plan</div><h1>Carte du camping</h1></div>
      <div class="map-tools">
          <span class="map-dirty ${n ? '' : 'hidden'}">${n} modif.</span>
          <button class="btn btn-ghost btn-sm" data-act="imprimerCarte">Imprimer</button>
          <button class="btn btn-ghost btn-sm" data-act="cancelCarteEdit">Annuler</button>
          <button class="btn btn-primary btn-sm" data-act="saveCarte" ${n ? '' : 'disabled'}>Enregistrer le plan</button>
        </div>
    </div>
    ${st.migrationManquante ? '<p class="form-error" style="margin-bottom:12px">Table « carte_elements » absente — exécutez la migration db/11_echanges_carte_suivi.sql.</p>' : ''}
    <div class="map-edit-layout">
      <div>
        <div class="map-wrap editing">
          <svg class="map-svg" viewBox="0 0 ${CARTE_W} ${CARTE_H}" role="img" aria-label="Plan du camping">
            <g class="layer-zones">${zonesSecteurs(placed)}</g>
            <g class="layer-decor">${decor}</g>
            <g class="layer-pins">${pins}</g>
            <g class="layer-allees">${alleeLibelles}</g>
          </svg>
          <div class="map-tip" id="map-tip" aria-hidden="true"></div>
        </div>
      </div>
      <aside class="map-panel">
        <div id="map-props"></div>
        <div class="map-panel-sec">
          <h3>Ajouter</h3>
          ${Object.entries(groupes).map(([g, items]) => `
            <div class="map-grp">${esc(g)}</div>
            <div class="map-chips">${items.map(([k, d]) => `<button class="map-chip" data-act="ajouterElement" data-a1="${k}">${esc(d.lib)}</button>`).join('')}</div>`).join('')}
        </div>
        ${unplaced.length ? `<div class="map-panel-sec">
          <h3>Emplacements à placer <span class="map-count">${unplaced.length}</span></h3>
          <div class="map-chips">${unplaced.map((e) => `<button class="map-chip" data-act="placeEmplacement" data-a1="${e.id}">${esc(e.numero)}</button>`).join('')}</div>
        </div>` : ''}
        <p class="map-aide">Glissez pour déplacer · poignée pour redimensionner · <kbd>Suppr</kbd> pour retirer · <kbd>Échap</kbd> pour désélectionner. Aimantation automatique.</p>
      </aside>
    </div>`;
  }

  wireCarte();
  renderProps();
  if (!edit) panneauCarte(st.selected?.kind === 'emp' ? st.selected.id : null);

  carteInfobulle();

  if (!edit) filtrerCarte('');
  const champ = $('#map-q');
  if (champ) {
    champ.addEventListener('input', () => filtrerCarte(champ.value));
    champ.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') { champ.value = ''; filtrerCarte(''); }
    });
  }
}

window.filtrerEtatCarte = (code) => { carteState.filtre = code || ''; renderCarte(); };
window.basculeCarte = (v) => { carteState.vueMobile = v; renderCarte(); };

/* Le panneau de droite : ce qu'on vient chercher en cliquant une parcelle,
   sans quitter le plan. Les montants viennent des factures (une requete),
   le reste est deja charge avec la carte. */
async function panneauCarte(id) {
  const box = $('#carte-panneau');
  if (!box) return;
  if (!id) {
    const st = carteState;
    const dus = st.emplacements.filter((e) => etatCarte(e) === 'impaye');
    box.innerHTML = `<div class="cp-vide">
      <h2>Choisissez un emplacement</h2>
      <p class="muted">Cliquez une parcelle pour voir son occupant, ce qu’il reste à payer et agir.</p>
      ${dus.length ? `<h3>Impayés</h3><div class="cp-liste">${dus.map((e) => `
        <button data-act="choisirSurCarte" data-a1="${e.id}"><strong>${esc(e.numero)}</strong><span>${esc(`${e.resident?.prenom || ''} ${e.resident?.nom || ''}`.trim())}</span></button>`).join('')}</div>` : ''}
    </div>`;
    return;
  }
  const e = carteState.emplacements.find((x) => x.id === id);
  if (!e) return;
  const code = etatCarte(e);
  const S = STATUT_STYLE[code];
  const r = e.resident;
  box.innerHTML = `<div class="cp-tete">
      <div class="cp-ligne"><span class="muted">Emplacement${e.secteur ? ' · ' + esc(e.secteur) : ''}</span>
        <span class="cp-etat" style="background:${code === 'occupe' ? 'var(--sapin-pale)' : code === 'impaye' ? 'var(--rouge-pale)' : S.fill};color:${code === 'occupe' ? '#143D30' : code === 'impaye' ? 'var(--rouge)' : S.texte}">${esc(libelleEtat(e))}</span></div>
      <div class="cp-num">${esc(e.numero)}</div>
      <div class="muted">${esc(e.type || 'Emplacement')}</div>
    </div>
    ${r ? `<div class="cp-res">
        <span class="cp-av">${esc(initiales(r))}</span>
        <div><strong>${esc(nomResident(r))}</strong><div class="muted" id="cp-contact">…</div></div>
      </div>
      <dl class="cp-dl" id="cp-chiffres"><div><dt>Reste à payer</dt><dd>…</dd></div></dl>
      <div class="cp-actions">
        <button class="btn btn-primary btn-block" id="cp-encaisser" data-act="encaisserClient" data-a1="${r.id}">Encaisser</button>
        <div class="cp-2">
          <button class="btn btn-ghost" data-act="allerA" data-a1="#/residents/${r.id}">Ouvrir la fiche</button>
          <button class="btn btn-ghost" data-act="messageRapide" data-a1="${r.id}">Message</button>
        </div>
      </div>`
    : `<p class="muted cp-libre">${code === 'indisponible' ? 'Emplacement hors service.' : code === 'reserve' ? 'Emplacement réservé, sans résident pour l’instant.' : 'Aucun résident : l’emplacement est libre.'}</p>
      <div class="cp-actions">
        <button class="btn btn-ghost btn-block" data-act="modifierEmplacement" data-a1="${e.id}">Modifier l’emplacement</button>
      </div>`}`;
  if (!r) return;
  try {
    const [{ residents }, { factures }] = await Promise.all([
      api('/api/emplacements/' + id),
      api('/api/factures?resident_id=' + r.id + exQSand()),
    ]);
    if (carteState?.selected?.id !== id && $('#carte-panneau') !== box) return;
    const fiche = (residents || [])[0] || {};
    const dues = (factures || []).filter((f) => ['emise', 'partielle', 'en_retard'].includes(f.statut));
    const reste = dues.reduce((t, f) => t + Number(f.total_ttc || 0) - Number(f.montant_regle || 0), 0);
    const retard = dues.filter((f) => f.statut === 'en_retard');
    const contact = [fiche.telephone, fiche.email].filter(Boolean).map(esc).join(' · ');
    const c = $('#cp-contact'); if (c) c.innerHTML = contact || 'aucun contact renseigné';
    const d = $('#cp-chiffres');
    if (d) d.innerHTML = `
      <div><dt>Reste à payer</dt><dd style="${reste > 0.005 ? 'color:var(--rouge);font-weight:700' : ''}">${reste > 0.005 ? eur(reste) : 'À jour'}</dd></div>
      <div><dt>Factures en attente</dt><dd>${dues.length || 'aucune'}${retard.length ? ` · ${retard.length} en retard` : ''}</dd></div>
      ${fiche.assurance_expire_le !== undefined ? `<div><dt>Assurance</dt><dd>${fiche.assurance_expire_le ? 'jusqu’au ' + dfr(fiche.assurance_expire_le) : 'non renseignée'}</dd></div>` : ''}`;
    const b = $('#cp-encaisser'); if (b && reste > 0.005) b.textContent = `Encaisser ${eur(reste)}`;
  } catch (err) { /* le panneau garde l'essentiel */ }
}
window.choisirSurCarte = (id) => {
  const g = document.querySelector(`.pin[data-id="${CSS.escape(id)}"]`);
  if (g) g.dispatchEvent(new MouseEvent('click', { bubbles: true }));
};

/* Le mot qui accompagne la couleur. Meme deduction que carteColor : les
   deux doivent dire la meme chose, sinon l'infobulle contredit la pastille. */
function libelleEtat(e) {
  if (e.resident && carteState.enRetard.has(e.resident.id)) return 'impayé';
  /* lib() lit STATUT_LIB, la table des libelles du fichier. L'infobulle
     doit nommer l'etat comme le reste du produit — et il n'existe qu'une
     table, meme si j'en avais invente une seconde sous un autre nom. */
  return lib(statutReel(e));
}

/* --------------------- recherche sur le plan --------------------- */

/* Minuscules sans accents : « BERTHIER », « Berthier » et « berthier »
   doivent se valoir. Sur le numero c'est sans effet, sur les noms c'est
   ce qui fait la difference entre trouver et ne pas trouver. */
function sansAccents(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/* On pose des classes sur le SVG en place plutot que de redessiner : un
   nouveau rendu par frappe recalculerait 124 pastilles et tout le decor. */
function filtrerCarte(q) {
  const svg  = document.querySelector('.map-svg');
  const info = $('#map-q-info');
  if (!svg) return;

  // deux filtres se combinent : l'etat choisi (puces) et le texte saisi
  const etat = carteState?.mode === 'edit' ? '' : (carteState?.filtre || '');
  const terme = sansAccents(q);
  const pins = svg.querySelectorAll('.pin');
  const tuiles = document.querySelectorAll('.cs-tuile');

  if (!terme && !etat) {
    svg.classList.remove('filtre');
    pins.forEach((p) => p.classList.remove('trouve'));
    tuiles.forEach((t) => t.classList.remove('estompe'));
    if (info) info.textContent = '';
    return;
  }

  let n = 0;
  pins.forEach((p) => {
    const ok = (!etat || p.dataset.code === etat) && (!terme || (p.dataset.cherche || '').includes(terme));
    p.classList.toggle('trouve', ok);
    if (ok) n += 1;
  });
  tuiles.forEach((t) => {
    const pin = svg.querySelector(`.pin[data-cherche="${CSS.escape(t.dataset.cherche || '')}"]`);
    const okEtat = !etat || !pin || pin.dataset.code === etat;
    t.classList.toggle('estompe', !(okEtat && (!terme || (t.dataset.cherche || '').includes(terme))));
  });
  svg.classList.add('filtre');

  if (info) {
    info.textContent = !terme ? ''
      : n === 0 ? `Aucun emplacement ne correspond à « ${q.trim()} »`
        : n === 1 ? '1 emplacement trouvé' : `${n} emplacements trouvés`;
  }
}

/* L'infobulle de survol. L'occupant est deja charge — le clic ne devrait pas
   etre le seul moyen de savoir qui habite le 87.

   Rien sur ecran tactile : le toucher ouvre la fiche, qui dit tout, et une
   infobulle accrochee au doigt masque ce qu'on regarde. */
function carteInfobulle() {
  const wrap = document.querySelector('.map-wrap');
  const tip  = $('#map-tip');
  if (!wrap || !tip || carteState.mode === 'edit') return;
  if (!window.matchMedia || !window.matchMedia('(hover: hover)').matches) return;

  const cacher = () => { tip.classList.remove('on'); };

  wrap.addEventListener('mousemove', (ev) => {
    const pin = ev.target.closest?.('.pin');
    if (!pin) { cacher(); return; }

    const num = pin.dataset.num || '';
    const occ = pin.dataset.occ || '';
    tip.innerHTML = `<strong>${esc(num)}</strong>${occ ? ' · ' + esc(occ) : ''}`
      + `<span class="map-tip-etat">${esc(pin.dataset.etat || '')}</span>`;
    tip.classList.add('on');

    /* Ancree dans le cadre, pas dans la page : le plan defile, l'infobulle
       doit rester avec lui. Et elle bascule a gauche pres du bord droit,
       sinon elle sortirait du cadre sur la derniere colonne. */
    const r = wrap.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    const large = tip.offsetWidth || 160;
    tip.style.left = (x + large + 24 > r.width ? x - large - 14 : x + 14) + 'px';
    tip.style.top  = Math.max(4, y - 38) + 'px';
  });

  wrap.addEventListener('mouseleave', cacher);
}

/* --------------------- panneau de propriétés --------------------- */

function renderProps() {
  const box = $('#map-props');
  if (!box) return;
  const st = carteState;
  const s = st.selected;

  if (!s) {
    box.innerHTML = `<div class="map-panel-sec map-empty">Sélectionnez un élément du plan pour le modifier.</div>`;
    return;
  }

  if (s.kind === 'emp') {
    const e = st.emplacements.find((x) => x.id === s.id);
    box.innerHTML = `<div class="map-panel-sec">
      <h3>Emplacement ${esc(e.numero)}</h3>
      <p class="muted" style="margin:0 0 10px">${esc(e.secteur || '')} ${e.type ? '· ' + esc(e.type) : ''}</p>
      <button class="btn btn-ghost btn-sm btn-block" data-act="retirerSelection">Retirer du plan</button>
    </div>`;
    return;
  }

  const el = st.elements.find((x) => x.id === s.id);
  if (!el) { box.innerHTML = ''; return; }
  const v = elemVals(el);
  const def = ELEM_DEFS[v.type] || {};
  box.innerHTML = `<div class="map-panel-sec">
    <h3>${esc(def.lib || v.type)}</h3>
    <label style="margin-bottom:10px">Nom affiché
      <input id="prop-lib" value="${esc(v.libelle || '')}" placeholder="${esc(def.lib || '')}"></label>
    ${def.forme === 'bati' || def.forme === 'zone' ? `
      <div style="display:flex;gap:8px">
        <label>Largeur<input id="prop-w" type="number" step="10" value="${Math.round(v.largeur ?? def.w)}"></label>
        <label>Hauteur<input id="prop-h" type="number" step="10" value="${Math.round(v.hauteur ?? def.h)}"></label>
      </div>` : ''}
    <div style="display:flex;gap:8px;margin-top:12px">
      <button class="btn btn-ghost btn-sm" style="flex:1" data-act="dupliquerElement">Dupliquer</button>
      <button class="btn btn-ghost btn-sm" style="flex:1" data-act="supprimerElement">Supprimer</button>
    </div>
  </div>`;

  const maj = (patch) => {
    const prev = st.dirtyElems.get(el.id) || {};
    st.dirtyElems.set(el.id, { ...prev, ...patch });
    redessinerDecor();
    majOutils();
  };
  $('#prop-lib').addEventListener('input', (e) => maj({ libelle: e.target.value }));
  $('#prop-w')?.addEventListener('input', (e) => maj({ largeur: Math.max(40, Number(e.target.value) || 40) }));
  $('#prop-h')?.addEventListener('input', (e) => maj({ hauteur: Math.max(30, Number(e.target.value) || 30) }));
}

function majOutils() {
  const n = nbModifs();
  const badge = document.querySelector('.map-dirty');
  const save = document.querySelector('.map-tools .btn-primary');
  if (badge) { badge.textContent = n + ' modif.'; badge.classList.toggle('hidden', !n); }
  if (save) save.disabled = !n;
}

// redessine la couche décor SANS toucher au nœud en cours de glisser
function redessinerDecor() {
  const layer = document.querySelector('.layer-decor');
  if (!layer) return;
  layer.innerHTML = carteState.elements.map((el) => dessinerElement(el, carteState.mode === 'edit')).join('');
  wireDecor();
}

/* ---------------------------- interactions ---------------------------- */

function svgPoint(svg, evt) {
  const pt = svg.createSVGPoint();
  pt.x = evt.clientX; pt.y = evt.clientY;
  return pt.matrixTransform(svg.getScreenCTM().inverse());
}

function wireCarte() {
  const st = carteState;
  const svg = document.querySelector('.map-svg');
  if (!svg) return;

  if (st.mode !== 'edit') {
    svg.querySelectorAll('.pin').forEach((g) => g.addEventListener('click', () => {
      if (window.matchMedia('(max-width:880px)').matches) { ficheEmplacement(g.dataset.id); return; }
      st.selected = { kind: 'emp', id: g.dataset.id };
      svg.querySelectorAll('.pin.selected').forEach((x) => x.classList.remove('selected'));
      g.classList.add('selected');
      panneauCarte(g.dataset.id);
    }));
    return;
  }

  // clic dans le vide -> désélection
  svg.addEventListener('pointerdown', (e) => {
    if (e.target === svg && st.selected) { st.selected = null; renderCarte(); }
  });

  // pastilles
  svg.querySelectorAll('.pin').forEach((g) => attacherDrag(g, svg));
  wireDecor();

  // clavier : Suppr / Échap
  if (!window._carteKeys) {
    window._carteKeys = (e) => {
      if (!carteState || carteState.mode !== 'edit' || !carteState.selected) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.key === 'Escape') { carteState.selected = null; renderCarte(); }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (carteState.selected.kind === 'elem') supprimerElement();
        else retirerSelection();
      }
    };
    document.addEventListener('keydown', window._carteKeys);
  }
}

function wireDecor() {
  const svg = document.querySelector('.map-svg');
  if (!svg || carteState.mode !== 'edit') return;
  svg.querySelectorAll('.celem').forEach((g) => attacherDrag(g, svg));
  svg.querySelectorAll('.handle').forEach((h) => attacherHandle(h, svg));
}

// Glisser : on modifie le nœud DOM en place, sans jamais re-render pendant le drag.
function attacherDrag(g, svg) {
  if (g._wired) return;
  g._wired = true;
  const st = carteState;
  const id = g.dataset.id;
  const kind = g.dataset.kind;

  g.addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('handle')) return;
    e.preventDefault();
    const p = svgPoint(svg, e);
    const base = kind === 'elem'
      ? elemVals(st.elements.find((x) => x.id === id))
      : (carteCoords(st.emplacements.find((x) => x.id === id)) || { coord_x: p.x, coord_y: p.y });
    const ox = kind === 'elem' ? p.x - base.x : p.x - base.coord_x;
    const oy = kind === 'elem' ? p.y - base.y : p.y - base.coord_y;
    st.drag = { kind, id, moved: false, ox, oy, base, node: g };
    g.classList.add('dragging');
    try { g.setPointerCapture(e.pointerId); } catch (_) {}
  });

  g.addEventListener('pointermove', (e) => {
    const d = st.drag;
    if (!d || d.id !== id || d.node !== g) return;
    const p = svgPoint(svg, e);
    d.moved = true;

    if (kind === 'emp') {
      const x = snap(carteClamp(p.x - d.ox, CARTE_PAD, CARTE_W - CARTE_PAD));
      const y = snap(carteClamp(p.y - d.oy, CARTE_PAD, CARTE_H - CARTE_PAD));
      g.setAttribute('transform', `translate(${x},${y})`);
      d.next = { coord_x: x, coord_y: y };
      return;
    }

    const b = d.base;
    const nx = snap(carteClamp(p.x - d.ox, -10, CARTE_W - 20));
    const ny = snap(carteClamp(p.y - d.oy, -10, CARTE_H - 20));
    const patch = { x: nx, y: ny };
    const def = ELEM_DEFS[b.type] || {};
    if (def.forme === 'ligne') {
      const x2 = b.x2 ?? b.x + (def.long || 200), y2 = b.y2 ?? b.y;
      patch.x2 = Math.round(x2 + (nx - b.x));
      patch.y2 = Math.round(y2 + (ny - b.y));
      // les lignes ne sont pas en translate() : on décale le groupe visuellement
      g.setAttribute('transform', `translate(${nx - b.x},${ny - b.y})`);
    } else {
      g.setAttribute('transform', `translate(${nx},${ny})`);
    }
    d.next = patch;
  });

  const fin = (e) => {
    const d = st.drag;
    if (!d || d.id !== id || d.node !== g) return;
    st.drag = null;
    g.classList.remove('dragging');
    try { g.releasePointerCapture(e.pointerId); } catch (_) {}

    if (d.moved && d.next) {
      if (kind === 'emp') st.dirty.set(id, d.next);
      else st.dirtyElems.set(id, { ...(st.dirtyElems.get(id) || {}), ...d.next });
      st.selected = { kind, id };
      renderCarte();           // re-render UNE FOIS, après le drag
    } else {
      st.selected = { kind, id };
      renderCarte();
    }
  };
  g.addEventListener('pointerup', fin);
  g.addEventListener('pointercancel', fin);
}

function attacherHandle(h, svg) {
  if (h._wired) return;
  h._wired = true;
  const st = carteState;
  const g = h.closest('.celem');
  const id = g.dataset.id;
  const mode = h.dataset.h;

  h.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    st.drag = { kind: 'handle', id, mode, base: elemVals(st.elements.find((x) => x.id === id)) };
    try { h.setPointerCapture(e.pointerId); } catch (_) {}
  });

  h.addEventListener('pointermove', (e) => {
    const d = st.drag;
    if (d?.kind !== 'handle' || d.id !== id) return;
    const p = svgPoint(svg, e);
    const b = d.base;
    const prev = st.dirtyElems.get(id) || {};
    if (mode === 'size') {
      st.dirtyElems.set(id, { ...prev,
        largeur: Math.max(40, snap(p.x - b.x)), hauteur: Math.max(30, snap(p.y - b.y)) });
    } else if (mode === 'a') {
      st.dirtyElems.set(id, { ...prev, x: snap(carteClamp(p.x, 0, CARTE_W)), y: snap(carteClamp(p.y, 0, CARTE_H)) });
    } else {
      st.dirtyElems.set(id, { ...prev, x2: snap(carteClamp(p.x, 0, CARTE_W)), y2: snap(carteClamp(p.y, 0, CARTE_H)) });
    }
    d.moved = true;
    redessinerDecor();
  });

  const fin = (e) => {
    const d = st.drag;
    if (d?.kind !== 'handle') return;
    st.drag = null;
    try { h.releasePointerCapture(e.pointerId); } catch (_) {}
    if (d.moved) { majOutils(); renderProps(); }
  };
  h.addEventListener('pointerup', fin);
  h.addEventListener('pointercancel', fin);
}

/* ------------------------------ actions ------------------------------ */

window.toggleCarteEdit = () => {
  carteState.mode = 'edit';
  renderCarte();
};

window.cancelCarteEdit = async () => {
  if (nbModifs() && !await askConfirm('Abandonner les modifications non enregistrées ?')) return;
  vueCarte();
};

window.placeEmplacement = (id) => {
  const st = carteState;
  const off = (st.dirty.size % 8) * 30;
  st.dirty.set(id, { coord_x: snap(80 + off), coord_y: snap(80 + off) });
  st.selected = { kind: 'emp', id };
  renderCarte();
};

window.retirerSelection = () => {
  const st = carteState;
  if (st.selected?.kind !== 'emp') return;
  st.dirty.set(st.selected.id, null);
  st.selected = null;
  renderCarte();
};

window.ajouterElement = async (type) => {
  const def = ELEM_DEFS[type];
  const body = { type, libelle: def.lib, x: 140, y: 140 };
  if (def.forme === 'ligne') { body.x2 = 140 + (def.long || 200); body.y2 = 140; }
  if (def.forme === 'bati' || def.forme === 'zone') { body.largeur = def.w; body.hauteur = def.h; }
  try {
    const { element } = await api('/api/carte-elements', { method: 'POST', body });
    const num = (v) => (v == null ? null : Number(v));
    carteState.elements.push({ ...element, x: Number(element.x), y: Number(element.y),
      largeur: num(element.largeur), hauteur: num(element.hauteur), x2: num(element.x2), y2: num(element.y2) });
    carteState.selected = { kind: 'elem', id: element.id };
    renderCarte();
    toast(`${def.lib} ajouté — glisse-le à sa place`);
  } catch (e) { toast(e.message, true); }
};

window.dupliquerElement = async () => {
  const st = carteState;
  if (st.selected?.kind !== 'elem') return;
  const v = elemVals(st.elements.find((x) => x.id === st.selected.id));
  const body = { type: v.type, libelle: v.libelle, x: v.x + 30, y: v.y + 30,
    largeur: v.largeur, hauteur: v.hauteur, couleur: v.couleur };
  if (v.x2 != null) { body.x2 = v.x2 + 30; body.y2 = v.y2 + 30; }
  try {
    const { element } = await api('/api/carte-elements', { method: 'POST', body });
    const num = (n) => (n == null ? null : Number(n));
    st.elements.push({ ...element, x: Number(element.x), y: Number(element.y),
      largeur: num(element.largeur), hauteur: num(element.hauteur), x2: num(element.x2), y2: num(element.y2) });
    st.selected = { kind: 'elem', id: element.id };
    renderCarte();
    toast('Élément dupliqué');
  } catch (e) { toast(e.message, true); }
};

window.supprimerElement = async () => {
  const st = carteState;
  if (st.selected?.kind !== 'elem') return;
  const el = st.elements.find((x) => x.id === st.selected.id);
  const nom = elemVals(el).libelle || ELEM_DEFS[el.type]?.lib || 'cet élément';
  if (!await askConfirm(`Supprimer « ${nom} » du plan ?`)) return;
  try {
    await api(`/api/carte-elements/${el.id}`, { method: 'DELETE' });
    st.elements = st.elements.filter((x) => x.id !== el.id);
    st.dirtyElems.delete(el.id);
    st.selected = null;
    renderCarte();
    toast('Élément supprimé');
  } catch (e) { toast(e.message, true); }
};

window.saveCarte = async () => {
  const st = carteState;
  if (!nbModifs()) return;
  try {
    if (st.dirty.size) {
      const positions = [...st.dirty.entries()].map(([id, v]) => ({
        id, coord_x: v ? v.coord_x : null, coord_y: v ? v.coord_y : null }));
      await api('/api/emplacements/positions', { method: 'PUT', body: { positions } });
      positions.forEach(({ id, coord_x, coord_y }) => {
        const e = st.emplacements.find((x) => x.id === id);
        if (e) { e.coord_x = coord_x; e.coord_y = coord_y; }
      });
    }
    if (st.dirtyElems.size) {
      const elements = [...st.dirtyElems.entries()].map(([id, v]) => ({ id, ...v }));
      await api('/api/carte-elements/batch', { method: 'PUT', body: { elements } });
      elements.forEach((e) => {
        const el = st.elements.find((x) => x.id === e.id);
        if (el) Object.assign(el, e);
      });
    }
    st.dirty.clear(); st.dirtyElems.clear();
    toast('Plan enregistré');
    renderCarte();
  } catch (err) { toast(err.message, true); }
};

window.messageDepuisFiche = (id) => { closeDrawer(); window.ouvrirConversation(id); };
window.allerResident = (id) => { closeDrawer(); location.hash = '#/residents/' + id; };
window.ficheEmplacement = async (id) => {
  const { emplacement: e, residents } = await api('/api/emplacements/' + id);
  const r = residents[0];
  let dues = [];
  if (r) {
    const { factures } = await api('/api/factures?resident_id=' + r.id + exQSand()).catch(() => ({ factures: [] }));
    dues = (factures || []).filter((f) => facReste(f) > 0.005);
  }
  const du = dues.reduce((t, f) => t + facReste(f), 0);
  const retard = dues.some((f) => f.statut === 'en_retard');
  // Meme regle que la carte : l'etat se deduit du resident et des retards, pas du champ saisi.
  const etat = r && retard ? 'impaye' : statutReel({ ...e, resident: r });
  const ETAT_TXT = { occupe: 'Occupé', impaye: 'Impayé', libre: 'Libre', reserve: 'Réservé', indisponible: 'Hors service' };
  const ETAT_CLS = { occupe: 'occupe', impaye: 'en_retard', libre: 'libre', reserve: 'reserve', indisponible: 'indisponible' };
  openDrawer(`
    <div style="display:flex;align-items:center;gap:12px;padding-right:44px">
      <div style="width:48px;height:48px;border-radius:12px;flex:none;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;
        background:${STATUT_COLOR[etat] || '#E4E6E3'};color:${['occupe', 'impaye'].includes(etat) ? '#fff' : 'var(--encre)'};${etat === 'libre' ? 'border:1.5px dashed #8FA699;' : ''}">${esc(e.numero)}</div>
      <div style="min-width:0;flex:1">
        <h2 style="margin:0">${r ? esc(nomResident(r)) : 'Emplacement ' + esc(e.numero)}</h2>
        <p class="muted" style="margin:2px 0 0">${[e.secteur, e.type].filter(Boolean).map(esc).join(' · ')}${e.secteur || e.type ? ' · ' : ''}<span class="badge ${ETAT_CLS[etat]}">${ETAT_TXT[etat]}</span></p>
      </div>
    </div>
    ${r ? `
    <div style="margin-top:16px;padding:14px 16px;border-radius:12px;border:1px solid var(--hairline);display:flex;justify-content:space-between;align-items:baseline;gap:12px">
      <span class="muted">Reste dû</span>
      <strong style="font-size:18px;color:${du > 0.005 ? (retard ? 'var(--rouge)' : 'var(--encre)') : 'var(--sapin)'}">${du > 0.005 ? eur(du) : 'À jour'}</strong>
    </div>
    <div style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:8px;margin-top:12px">
      <button class="btn btn-primary" data-act="encaisserClient" data-a1="${r.id}">Encaisser</button>
      <button class="btn btn-ghost" data-act="allerResident" data-a1="${r.id}">Fiche</button>
      <button class="btn btn-ghost" data-act="messageDepuisFiche" data-a1="${r.id}">Message</button>
    </div>
    ${dues.length ? `<h2 style="margin-top:20px">Factures en attente</h2>
      <ul class="list-tight">${dues.map((f) => `<li><span>${esc(f.numero)} <span class="muted">${esc(periodeLisible(f.periode) || '')}</span></span><span>${eur(facReste(f))}</span></li>`).join('')}</ul>` : ''}
    <ul class="list-tight" style="margin-top:16px">
      ${r.telephone ? `<li><span>Téléphone</span><a href="tel:${esc(r.telephone)}">${esc(r.telephone)}</a></li>` : ''}
      ${r.email ? `<li><span>E-mail</span><a href="mailto:${esc(r.email)}">${esc(r.email)}</a></li>` : ''}
      <li><span>Loyer de base</span><span>${eur(e.loyer_base)}</span></li>
    </ul>` : `
    <ul class="list-tight" style="margin-top:16px"><li><span>Loyer de base</span><span>${eur(e.loyer_base)}</span></li></ul>
    <p class="muted" style="margin-top:14px">Aucun résident sur cet emplacement.</p>`}
    <button class="btn btn-ghost btn-block" style="margin-top:16px" data-act="modifierEmplacement" data-a1="${e.id}">Modifier l\u2019emplacement</button>
  `);
};

/* ---------- Résidents ---------- */
/* ---------- Residents : liste dense, etats en mots ----------
   L'etat de l'ecran (filtre, recherche) vit ici : on revient sur le
   meme filtre apres un aller-retour vers une fiche. */
let RES_FILTRE = 'tous';
let RES_Q = '';
let RES_CACHE = { residents: [], empNum: {} };
/* Tri de la liste : colonne et sens (1 croissant, -1 decroissant), garde
   d'une visite a l'autre sur cet appareil. */
let RES_TRI = (() => {
  try { const t = JSON.parse(localStorage.getItem('lc_res_tri') || ''); if (t && t.col) return t; } catch (e) { /* defaut */ }
  return { col: 'nom', sens: 1 };
})();

const RES_J = 86400000;
const resJours = (d) => (d ? Math.floor((new Date(d) - new Date()) / RES_J) : null);

/* L'ambre des avertissements : c'est la couleur de texte deja utilisee
   par l'avis « prix non configure » des compteurs. Le laiton de marque
   reste un accent, il ne dit jamais un etat. */
const RES_AMBRE = '#7A5A22';

function resAssurance(r) {
  if (!r.assurance_expire_le) return { txt: 'Manquante', col: 'var(--rouge)', ko: true };
  const j = resJours(r.assurance_expire_le);
  if (j < 0) return { txt: 'Expirée le ' + dfr(r.assurance_expire_le), col: 'var(--rouge)', ko: true };
  if (j <= 60) return { txt: `Expire dans ${j} j`, col: RES_AMBRE, ko: true };
  return { txt: 'À jour', col: 'var(--brume)', ko: false };
}

function resContrat(r) {
  const c = r.contrat;
  if (!c) return { txt: 'Aucun contrat', col: 'var(--rouge)', ko: true };
  if (!c.date_fin) {
    return c.signe
      ? { txt: 'Sans échéance', col: 'var(--brume)', ko: false }
      : { txt: 'Non signé', col: RES_AMBRE, ko: true };
  }
  const j = resJours(c.date_fin);
  if (j < 0) return { txt: 'Expiré le ' + dfr(c.date_fin), col: 'var(--rouge)', ko: true };
  if (!c.signe) return { txt: 'Non signé · fin ' + dfr(c.date_fin), col: RES_AMBRE, ko: true };
  if (j <= 30) return { txt: `Fin dans ${j} j`, col: RES_AMBRE, ko: true };
  return { txt: 'Jusqu\u2019au ' + dfr(c.date_fin), col: 'var(--brume)', ko: false };
}

const resDu = (r) => Number(r.solde || 0) > 0.005;

const RES_FILTRES = [
  ['tous', 'Tous', (r) => r.actif !== false],
  ['impayes', 'Solde dû', (r) => resDu(r)],
  ['completer', 'À compléter', (r) => r.actif !== false && (resContrat(r).ko || resAssurance(r).ko)],
  ['sans_espace', 'Sans espace locataire', (r) => r.actif !== false && !r.portail_active],
  ['inactifs', 'Anciens', (r) => r.actif === false],
];

/* Espace locataire : activé (date, dernière visite), invité, ou pas encore. */
function resEspace(r) {
  if (r.portail_active) {
    const vu = r.portail_derniere_visite ? `Dernière visite le ${dfr(r.portail_derniere_visite)}` : '';
    return { txt: 'Activé', cls: 'vert', sous: vu,
      titre: [r.portail_active_le ? `Activé le ${dfr(r.portail_active_le)}` : 'Espace activé', vu].filter(Boolean).join(' · ') };
  }
  if (!r.email) return { txt: 'Sans e-mail', cls: 'gris', sous: '', titre: 'Ajoutez une adresse e-mail pour pouvoir l\u2019inviter' };
  if (r.portail_invite_le) return { txt: 'Invité', cls: 'bleu', sous: `le ${dfr(r.portail_invite_le)}`, titre: `Invitation envoyée le ${dfr(r.portail_invite_le)}, pas encore activée` };
  return { txt: 'Pas activé', cls: 'ambre', sous: '', titre: 'Pas encore d\u2019espace locataire : « Inviter au portail » sur sa fiche' };
}

/* L'etat du dossier en un mot : ce qui manque d'abord, le plus grave en
   premier. Le detail (dates) reste dans l'infobulle et sur la fiche. */
function resDossier(r) {
  const ct = resContrat(r), as = resAssurance(r);
  const out = [];
  if (ct.ko) {
    const txt = !r.contrat ? 'Sans contrat' : /Expir/.test(ct.txt) ? 'Contrat expiré' : /Non sign/.test(ct.txt) ? 'Contrat à signer' : 'Contrat à renouveler';
    out.push({ txt, cls: /expir|Sans/i.test(txt) ? 'rouge' : 'bleu', titre: ct.txt });
  }
  if (as.ko) out.push({ txt: as.txt === 'Manquante' ? 'Assurance manquante' : /Expir/.test(as.txt) && !/dans/.test(as.txt) ? 'Assurance expirée' : 'Assurance à renouveler', cls: 'ambre', titre: 'Assurance : ' + as.txt });
  if (!out.length) out.push({ txt: 'Complet', cls: 'vert', titre: `Contrat : ${ct.txt} · Assurance : ${as.txt}` });
  return out;
}

function resVisibles() {
  const f = (RES_FILTRES.find((x) => x[0] === RES_FILTRE) || RES_FILTRES[0])[2];
  const q = RES_Q.trim().toLowerCase();
  return RES_CACHE.residents.filter((r) => {
    if (!f(r)) return false;
    if (!q) return true;
    const emp = r.emplacement_id ? (RES_CACHE.empNum[r.emplacement_id] || '') : '';
    return `${r.nom || ''} ${r.prenom || ''} ${r.co_nom || ''} ${r.co_prenom || ''} ${r.email || ''} ${r.telephone || ''} ${r.compte_comptable || ''} ${emp}`
      .toLowerCase().includes(q);
  });
}

const RES_TRIS = [
  ['nom', 'Nom'], ['emplacement', 'Emplacement'], ['dossier', 'Dossier'], ['espace', 'Espace locataire'], ['solde', 'Solde'],
];
const resRangEspace = (r) => (r.portail_active ? 3 : r.portail_invite_le ? 2 : r.email ? 1 : 0);
const resCmpTexte = (a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base', numeric: true });
/* Gravite du dossier : rouge (sans contrat, expire) > bleu (a signer, a
   renouveler) > ambre (assurance) > complet. */
const resGravite = (r) => resDossier(r).reduce((m, d) => Math.max(m, { rouge: 3, bleu: 2, ambre: 1 }[d.cls] || 0), 0);
function resTrier(liste) {
  const { col, sens } = RES_TRI;
  const nom = (r) => `${r.nom || ''} ${r.prenom || ''}`.trim();
  const emp = (r) => (r.emplacement_id && RES_CACHE.empNum[r.emplacement_id] || '').split(' · ')[0];
  const parNom = (a, b) => resCmpTexte(nom(a), nom(b));
  return [...liste].sort((a, b) => {
    let d = 0;
    if (col === 'emplacement') {
      const ea = emp(a), eb = emp(b);
      // Sans emplacement : toujours en fin de liste, quel que soit le sens.
      if (!ea || !eb) return (!ea) - (!eb) || parNom(a, b);
      d = resCmpTexte(ea, eb);
    } else if (col === 'dossier') d = resGravite(b) - resGravite(a);
    else if (col === 'espace') d = resRangEspace(a) - resRangEspace(b);
    else if (col === 'solde') d = Number(b.solde || 0) - Number(a.solde || 0);
    else d = parNom(a, b);
    return d * sens || parNom(a, b);
  });
}

function resEnteteTri(col, libelle, cls = '') {
  const actif = RES_TRI.col === col;
  const fleche = actif ? (RES_TRI.sens === 1 ? '\u25B2' : '\u25BC') : '';
  return `<th class="${cls}" aria-sort="${actif ? (RES_TRI.sens === 1 ? 'ascending' : 'descending') : 'none'}">
    <button type="button" class="th-tri${actif ? ' actif' : ''}" data-act="trierResidents" data-a1="${col}"
      title="Trier par ${esc(libelle.toLowerCase())}">${esc(libelle)}<span class="th-fleche" aria-hidden="true">${fleche}</span></button></th>`;
}

window.trierResidents = (col, sens) => {
  // Clic sur la colonne deja triee : on inverse le sens.
  if (sens) RES_TRI = { col, sens: Number(sens) };
  else RES_TRI = { col, sens: RES_TRI.col === col ? -RES_TRI.sens : 1 };
  try { localStorage.setItem('lc_res_tri', JSON.stringify(RES_TRI)); } catch (e) { /* stockage plein */ }
  const tete = $('#res-tete');
  if (tete) tete.innerHTML = resEntetes();
  const sel = $('#res-tri');
  if (sel) sel.value = `${RES_TRI.col}:${RES_TRI.sens}`;
  majListeResidents();
};
window.trierResidentsMenu = (v) => { const [c, s2] = String(v).split(':'); trierResidents(c, s2); };

function resEntetes() {
  return resEnteteTri('nom', 'Résident') + resEnteteTri('emplacement', 'Emplacement')
    + resEnteteTri('dossier', 'Dossier') + resEnteteTri('espace', 'Espace locataire') + resEnteteTri('solde', 'Solde', 'right');
}

function resLigne(r) {
  const emp = r.emplacement_id ? RES_CACHE.empNum[r.emplacement_id] : null;
  const du = resDu(r);
  const ini = `${(r.prenom || '').trim().charAt(0)}${(r.nom || '').trim().charAt(0)}`.toUpperCase();
  return `
    <tr class="row-click" data-act="allerA" data-a1="#/residents/${r.id}">
      <td>
        <div class="res-qui">
          <span class="res-av" aria-hidden="true">${esc(ini)}</span>
          <div style="min-width:0">
            <div class="res-nom">${esc(nomResident(r))}</div>
            <div class="muted res-sous">${esc(r.telephone || r.email || '—')}</div>
          </div>
        </div>
      </td>
      <td data-l="Emplacement"><span>${emp ? `<strong>${esc(emp.split(' · ')[0])}</strong>${emp.includes(' · ') ? ` <span class="muted">· ${esc(emp.split(' · ').slice(1).join(' · '))}</span>` : ''}` : '<span class="muted">—</span>'}</span></td>
      <td data-l="Dossier"><div class="res-dossier">${resDossier(r).map((d) => `<span class="etiq ${d.cls}" title="${esc(d.titre)}">${esc(d.txt)}</span>`).join('')}</div></td>
      <td data-l="Espace locataire">${(() => { const e = resEspace(r); return `<span class="etiq ${e.cls}" title="${esc(e.titre)}">${esc(e.txt)}</span>${e.sous ? `<div class="muted" style="font-size:11.5px;margin-top:3px">${esc(e.sous)}</div>` : ''}`; })()}</td>
      <td class="right" data-l="Solde" style="font-variant-numeric:tabular-nums;${du ? 'color:var(--rouge);font-weight:600' : 'color:var(--brume)'}">${du ? eur(r.solde) : Number(r.solde || 0) < -0.005 ? 'Avance ' + eur(-Number(r.solde)) : 'À jour'}</td>
    </tr>`;
}

function majListeResidents() {
  const body = $('#res-body');
  if (!body) return;
  const v = resTrier(resVisibles());
  body.innerHTML = v.length ? v.map(resLigne).join('')
    : `<tr><td colspan="5" class="muted" style="padding:18px">Aucun résident ne correspond${RES_FILTRE === 'tous' && !RES_Q ? '. Créer le premier avec « Nouveau résident ».' : '.'}</td></tr>`;
  const c = $('#res-compte');
  if (c) c.textContent = v.length + (v.length > 1 ? ' résidents affichés' : ' résident affiché');
}

window.filtrerResidents = (k) => {
  RES_FILTRE = k;
  const box = $('#res-puces');
  if (box) {
    box.querySelectorAll('[data-a1]').forEach((b) => {
      const on = b.getAttribute('data-a1') === k;
      b.style.background = on ? 'var(--nuit)' : 'transparent';
      b.style.color = on ? 'var(--ivoire)' : '#5D6E66';
      b.style.borderColor = on ? 'var(--nuit)' : 'var(--hairline)';
      b.style.fontWeight = on ? '600' : '400';
    });
  }
  majListeResidents();
};
window.chercherResidents = (v) => { RES_Q = v; majListeResidents(); };

async function vueResidents() {
  const [{ residents }, { emplacements }] = await Promise.all([
    api('/api/residents'), api('/api/emplacements'),
  ]);
  const empNum = {};
  (emplacements || []).forEach((e) => { empNum[e.id] = e.numero + (e.secteur ? ' · ' + e.secteur : ''); });
  RES_CACHE = { residents: residents || [], empNum };

  const actifs = RES_CACHE.residents.filter((r) => r.actif !== false);
  const compte = (k) => RES_CACHE.residents.filter((RES_FILTRES.find((x) => x[0] === k) || RES_FILTRES[0])[2]).length;
  if (!RES_FILTRES.some(([k]) => k === RES_FILTRE)) RES_FILTRE = 'tous';
  const resume = [
    `${actifs.length} résident${actifs.length > 1 ? 's' : ''}`,
    compte('impayes') ? `${compte('impayes')} avec un solde dû` : '',
    compte('completer') ? `${compte('completer')} dossier${compte('completer') > 1 ? 's' : ''} à compléter` : '',
  ].filter(Boolean).join(' · ');

  $('#main').innerHTML = `
      <div class="page-head"><div><h1>Résidents</h1><div class="muted">${resume}</div></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-ghost" data-act="inviterResidents" title="Envoyer l\u2019invitation à l\u2019espace locataire à tous les résidents qui ne l\u2019ont pas encore activé">Inviter au portail</button>
          <button class="btn btn-primary" data-act="formResident">Nouveau résident</button>
        </div></div>

      <div class="liste-outils">
        <input class="search" id="res-search" data-act="chercherResidents" data-evt="input" data-a1="@value"
               placeholder="Nom, emplacement, e-mail, téléphone" value="${esc(RES_Q)}" aria-label="Rechercher un résident">
        <div class="seg" role="tablist" aria-label="Filtres">
          ${RES_FILTRES.map(([k, l]) => `<button role="tab" aria-selected="${k === RES_FILTRE}" class="${k === RES_FILTRE ? 'actif' : ''}"
            data-act="filtrerResidents" data-a1="${k}">${l} <span>${compte(k)}</span></button>`).join('')}
        </div>
        <select id="res-tri" class="res-tri-mobile" data-act="trierResidentsMenu" data-evt="change" data-a1="@value" aria-label="Trier la liste">
          ${RES_TRIS.map(([k, l]) => [1, -1].map((sn) => {
            const v = `${k}:${sn}`;
            const sensLib = k === 'nom' || k === 'emplacement' ? (sn === 1 ? 'A → Z' : 'Z → A')
              : k === 'dossier' ? (sn === 1 ? 'à compléter d\u2019abord' : 'complets d\u2019abord')
              : (sn === 1 ? 'dû le plus élevé' : 'avance la plus élevée');
            return `<option value="${v}"${v === `${RES_TRI.col}:${RES_TRI.sens}` ? ' selected' : ''}>Trier : ${l} (${sensLib})</option>`;
          }).join('')).join('')}
        </select>
        <span id="res-compte" class="muted" style="margin-left:auto;font-size:12.5px"></span>
      </div>

      <div class="card" style="padding:0;overflow:hidden">
        <table class="table-res">
          <thead><tr id="res-tete">${resEntetes()}</tr></thead>
          <tbody id="res-body"></tbody>
        </table>
      </div>`;

  majListeResidents();
}

/* ---------- Fiche client (pleine page) ---------- */
async function vueFicheClient(id) {
  const [{ resident: r, emplacement, documents }, { factures }, { reglements }, presRes, synRes, msgRes, cfgRes, ctrRes, absRes, achRes] = await Promise.all([
    api('/api/residents/' + id),
    api('/api/factures?resident_id=' + id + exQSand()),
    api('/api/reglements?resident_id=' + id + exQSand()),
    api('/api/prestations?resident_id=' + id + exQSand()).catch(() => ({ prestations: null })),
    api('/api/prestations/synthese/' + id).catch(() => ({ synthese: null })),
    api('/api/messages?resident_id=' + id).catch(() => ({ messages: null })),
    api('/api/factures/config/' + id).catch(() => ({ facturation: {} })),
    api('/api/contrats?resident_id=' + id).catch(() => ({ contrats: [] })),
    api('/api/absences?resident_id=' + id).catch(() => ({ absences: [] })),
    MES_DROITS.equipe ? api('/api/equipe/ventes?resident_id=' + id).catch(() => ({ ventes: [] })) : { ventes: [] },
  ]);
  const achats = achRes.ventes || [];
  const absRappels = (absRes.absences || []).filter((a) => a.a_reporter || a.statut === 'envoyee');
  const lesContrats = (ctrRes.contrats || []).filter((c) => c.statut !== 'annule');
  // Sans montant propre : le tarif du camping (selon le foyer) s'applique.
  const parTarifCamping = cfgRes.source === 'camping';
  const fact = (parTarifCamping ? cfgRes.effective : cfgRes.facturation) || {};
  const factLignes = fact.lignes || [];
  const aConfig = Number(fact.loyer_mensuel || 0) > 0 || factLignes.length > 0;
  const messages = msgRes.messages;
  const nbNonLus = (messages || []).filter((m) => m.auteur === 'resident' && !m.lu).length;
  const prestations = presRes.prestations;
  const syn = synRes.synthese;
  const facNum = {}; factures.forEach((f) => { facNum[f.id] = f.numero; });
  // Détail des paiements imputés à chaque facture (sous-lignes).
  const _modeLib = { especes: 'Espèces', cheque: 'Chèque', cb: 'CB', virement: 'Virement', prelevement: 'Prélèvement', stripe: 'CB' };
  const payParFacture = {};
  (reglements || []).forEach((g) => {
    (g.affectations || []).forEach((a) => {
      if (!a || !a.facture_id) return;
      (payParFacture[a.facture_id] ||= []).push({
        mode: _modeLib[g.mode] || lib(g.mode), montant: Number(a.montant || 0), date: g.date_reglement, reference: g.reference || null,
      });
    });
  });

  const PTYPE = { sejour: 'Séjour', vente: 'Vente', charge: 'Charge', caution: 'Caution' };
  const etatBadge = (p) => {
    if (p.statut === 'annulee') return '<span class="badge indisponible">annulée</span>';
    if (p.statut === 'facturee') return `<span class="badge reglee">${esc(facNum[p.facture_id] || 'facturée')}</span>`;
    return '<span class="badge emise">en cours</span>';
  };
  const pillType = (t) => `<span class="ptype ${t}">${PTYPE[t] || t}</span>`;
  const banItem = (v, l, cls) => `
    <div class="synth-item${cls ? ' ' + cls : ''}"><div class="v">${v}</div><div class="l">${l}</div></div>`;
  const tabBtn = (key, label, active) => `
    <button class="fiche-tab${active ? ' active' : ''}" data-tab="${key}" data-act="switchFicheTab" data-a1="${key}">${label}</button>`;

  const migrationManquante = prestations === null;
  const nbEnCours = (prestations || []).filter((p) => p.statut === 'en_cours').length;

  $('#main').innerHTML = `
    <div class="eyebrow"><a href="#/residents">← Résidents</a></div>
    <div class="fiche-tete">
      <span class="fiche-av" aria-hidden="true">${esc(`${(r.prenom || '').trim().charAt(0)}${(r.nom || '').trim().charAt(0)}`.toUpperCase())}</span>
      <div class="fiche-id">
        <h1>${esc(nomResident(r, { civilite: true }))}</h1>
        <div class="muted">
          ${emplacement ? `<strong style="color:var(--encre)">${esc(emplacement.numero)}</strong>${emplacement.secteur ? ' · ' + esc(emplacement.secteur) : ''}` : 'Aucun emplacement'}
          ${r.telephone ? ' · ' + esc(r.telephone) : (r.email ? '' : ' · <span style="color:var(--rouge)">aucun contact</span>')}
          ${r.email ? ' · ' + esc(r.email) : ''}
          ${r.compte_comptable ? ' · compte ' + esc(r.compte_comptable) : ''}
        </div>
        ${r.adresse ? `<div class="muted">${esc(r.adresse)}</div>` : ''}
        <div class="fiche-etiqs">
          ${(() => { if (!r.assurance_expire_le) return '<span class="etiq rouge" title="Aucune attestation d\u2019assurance enregistrée">assurance manquante</span>';
            const jr = Math.floor((new Date(r.assurance_expire_le) - new Date()) / 86400000);
            if (jr < 0) return `<span class="etiq rouge" title="Attestation expirée le ${dfr(r.assurance_expire_le)}">assurance expirée</span>`;
            if (jr <= 60) return `<span class="etiq ambre" title="${r.assurance_ref ? esc(r.assurance_ref) + ' — ' : ''}expire le ${dfr(r.assurance_expire_le)}">assurance : ${jr} j</span>`;
            return `<span class="etiq vert" title="${r.assurance_ref ? esc(r.assurance_ref) + ' — ' : ''}valable jusqu\u2019au ${dfr(r.assurance_expire_le)}">assurance OK</span>`; })()}
          ${(() => { if (!lesContrats.length) return '<span class="etiq rouge" title="Aucun contrat de location enregistré">contrat manquant</span>';
            // contrat de référence : celui qui finit le plus tard (sans date_fin = illimité)
            const sansFin = lesContrats.find((c) => !c.date_fin);
            if (sansFin) return `<span class="etiq vert" title="Contrat ${esc(sansFin.numero || '')} sans date de fin">contrat OK</span>`;
            const ref = lesContrats.reduce((m, c) => (!m || c.date_fin > m.date_fin ? c : m), null);
            const jr = Math.floor((new Date(ref.date_fin) - new Date()) / 86400000);
            const sig = ref.statut === 'signe' ? ' · signé' : ' · à faire signer';
            if (jr < 0) return `<span class="etiq rouge" title="Contrat ${esc(ref.numero || '')} expiré le ${dfr(ref.date_fin)} — pensez au renouvellement">contrat expiré</span>`;
            if (jr <= 60) return `<span class="etiq ambre" title="Contrat ${esc(ref.numero || '')}${sig} — expire le ${dfr(ref.date_fin)}">contrat : ${jr} j${ref.statut !== 'signe' ? ' · non signé' : ''}</span>`;
            return `<span class="etiq ${ref.statut === 'signe' ? 'vert' : 'ambre'}" title="Contrat ${esc(ref.numero || '')}${sig} — jusqu\u2019au ${dfr(ref.date_fin)}">${ref.statut === 'signe' ? 'contrat OK' : 'contrat non signé'}</span>`; })()}
        </div>
      </div>
      <div class="fiche-actions">
        <button class="btn btn-primary" data-act="encaisserClient" data-a1="${id}">Encaisser</button>
        <button class="btn btn-ghost" data-act="messageRapide" data-a1="${id}">Message</button>
        <button class="btn btn-ghost" data-act="formResident" data-a1="${id}">Modifier</button>
        <button class="btn btn-ghost" data-act="nouveauContrat" data-a1="${id}">Nouveau contrat</button>
        ${r.actif === false
          ? `<button class="btn btn-ghost" data-act="reactiverResident" data-a1="${id}">Réactiver</button>`
          : ''}
        <button class="btn btn-ghost" style="color:var(--rouge)" data-act="supprimerResident" data-a1="${id}">Supprimer</button>
        ${r.email && r.actif !== false
          ? (r.portail_active
            ? `<span class="etiq vert" title="${esc(resEspace({ ...r, portail_active: true }).titre)}">espace locataire activé${r.portail_active_le ? ' le ' + dfr(r.portail_active_le) : ''}</span>${r.portail_derniere_visite ? `<span class="muted" style="font-size:12px;align-self:center">dernière visite le ${dfr(r.portail_derniere_visite)}</span>` : ''}`
            : `<button class="btn btn-ghost" data-act="inviterResident" data-a1="${id}" data-a2="${esc(r.email)}" title="Envoie un e-mail avec un bouton pour activer son espace locataire">${r.portail_invite_le ? 'Renvoyer l\u2019invitation' : 'Inviter au portail'}</button>${r.portail_invite_le ? `<span class="muted" style="font-size:12px;align-self:center">invité le ${dfr(r.portail_invite_le)}</span>` : ''}`)
          : ''}
      </div>
    </div>

    ${absRappels.map((a) => {
      const mois = Object.entries(a.mois || {}).map(([p, k]) => `${k} nuit${k > 1 ? 's' : ''} en ${moisLib(p)}`).join(', ');
      const cadre = 'border-left:3px solid #B7791F;padding:12px 16px;margin-bottom:12px;display:flex;gap:12px;align-items:center;flex-wrap:wrap';
      return a.statut === 'envoyee'
        ? `<div class="card" style="${cadre}">
            <span style="flex:1;min-width:240px"><strong>Absence déclarée</strong> du ${dfr(a.date_depart)} au ${dfr(a.date_retour)} (${mois}) — à accepter ou refuser.</span>
            <a class="btn btn-ghost btn-sm" href="#/absences">Voir la déclaration</a></div>`
        : `<div class="card" style="${cadre}">
            <span style="flex:1;min-width:240px"><strong>Taxe de séjour : nuits à retirer.</strong> Absence acceptée du ${dfr(a.date_depart)} au ${dfr(a.date_retour)} — ${mois}.
              <span class="muted">À faire dans Tarif du camping › Taxe de séjour › Nuits du mois.</span></span>
            <a class="btn btn-ghost btn-sm" href="#/parametres">Nuits du mois</a>
            <button class="btn btn-primary btn-sm" data-act="absFait" data-a1="${a.id}" data-a2="${id}">Nuits retirées ✓</button></div>`;
    }).join('')}

    ${syn ? `
    <div class="synth">
      ${banItem(eur(syn.a_facturer), 'À facturer', syn.a_facturer > 0 ? 'warn' : '')}
      ${banItem(eur(syn.a_regler), 'À régler', syn.a_regler > 0 ? 'bad' : '')}
      ${banItem(eur(syn.regle_total), 'Réglé (total)')}
      ${/* passage seulement — vocabulaire d'hotellerie : sur un resident a
            l'annee ces deux cases afficheraient « 0 » et « — » pendant toute
            la vie du dossier, et devalueraient les chiffres voisins. C'est la
            donnee qui decide, pas un reglage. */
        (Number(syn.nb_sejours) > 0 || syn.dernier_sejour)
          ? banItem(`${syn.nb_sejours} <small>(${syn.nb_nuits} nuits)</small>`, 'Séjours')
            + banItem(syn.dernier_sejour ? `${dfr(syn.dernier_sejour.du)} <small>→ ${dfr(syn.dernier_sejour.au)}</small>` : '—', 'Dernier séjour')
          : ''}
      ${banItem(eur(syn.cautions_en_cours), 'Cautions')}
    </div>` : ''}

    <div class="fiche-tabs">
      ${tabBtn('factures', `Factures${factures.length ? ` (${factures.length})` : ''}`, true)}
      ${tabBtn('prestations', `Prestations${nbEnCours ? ` (${nbEnCours})` : ''}`, false)}
      ${tabBtn('compte', 'Compte', false)}
      ${tabBtn('messages', `Messages${nbNonLus ? ` (${nbNonLus})` : ''}`, false)}
      ${tabBtn('documents', 'Documents', false)}
    </div>

    <section data-panel="prestations" class="hidden">
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
          <h2 style="margin:0">Prestations</h2>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm" data-act="formPrestation" data-a1="${id}" data-a2="sejour">+ Séjour</button>
            <button class="btn btn-ghost btn-sm" data-act="formPrestation" data-a1="${id}" data-a2="vente">+ Vente</button>
            <button class="btn btn-ghost btn-sm" data-act="formPrestation" data-a1="${id}" data-a2="charge">+ Charge</button>
            <button class="btn btn-ghost btn-sm" data-act="formPrestation" data-a1="${id}" data-a2="caution">+ Caution</button>
          </div>
        </div>
        ${migrationManquante
          ? '<p class="form-error" style="margin-top:12px">Table « prestations » absente — exécutez la migration db/07_catalogue_facturation.sql dans Supabase.</p>'
          : `<table style="margin-top:12px"><thead><tr><th style="width:30px"></th><th></th><th>Intitulé</th><th>Du</th><th>Au</th><th class="right">Montant TTC</th><th>État</th><th></th></tr></thead>
        <tbody>${(prestations || []).map((p) => `
          <tr>
            <td>${p.statut === 'en_cours' ? `<input type="checkbox" class="presta-check" data-pid="${p.id}" data-type="${p.type}" data-ttc="${p.montant_ttc}" data-act="majSelectionPresta" data-evt="change" data-a1="${id}">` : ''}</td>
            <td>${pillType(p.type)}</td>
            <td><strong>${esc(p.designation)}</strong>${Number(p.quantite) !== 1 ? ` <span class="muted">× ${Number(p.quantite)}</span>` : ''}</td>
            <td class="muted" data-l="Du">${p.date_debut ? dfr(p.date_debut) : '—'}</td>
            <td class="muted" data-l="Au">${p.date_fin ? dfr(p.date_fin) : '—'}</td>
            <td class="right" data-l="Montant TTC"><strong>${eur(p.montant_ttc)}</strong></td>
            <td data-l="État">${etatBadge(p)}</td>
            <td class="right">${p.statut === 'en_cours' ? `<button class="btn btn-ghost btn-sm" data-act="supprimerPrestation" data-a1="${p.id}" data-a2="${id}">Annuler</button>` : ''}</td>
          </tr>`).join('') || '<tr><td colspan="8" class="muted">Aucune prestation. Ajoute un séjour, une vente, une charge ou une caution.</td></tr>'}</tbody></table>
        <div id="presta-actionbar" class="selbar hidden">
          <span id="presta-selinfo" style="font-weight:600"></span>
          <div class="selbar-actions">
            <button class="btn btn-ghost btn-sm" data-act="proformaSelection" data-a1="${id}">Proforma</button>
            <button class="btn btn-primary btn-sm" data-act="facturerSelection" data-a1="${id}">Facturer la sélection</button>
          </div>
        </div>`}
      </div>
      ${MES_DROITS.equipe ? `<div class="card" style="margin-top:16px"><h2>Achats au camping</h2>
        <div class="muted" style="margin:-6px 0 10px">Ventes enregistrées par l’équipe. Un article à payer plus tard s’ajoute à la facture du résident ; « Encaisser » l’en retire.</div>
        ${eqTableVentes(achats, { acheteur: false, encaisser: true, vide: 'Aucun achat enregistré.' })}</div>` : ''}
    </section>

    <section data-panel="factures">
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
          <h2 style="margin:0">Factures</h2>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <button class="btn btn-primary btn-sm" data-act="genererFactureMois" data-a1="${id}" title="Loyer + lignes récurrentes + taxe de séjour">Générer la facture du mois</button>
            ${syn && syn.credit_a_affecter > 0 ? `<button class="btn btn-ghost btn-sm" data-act="lettrerCredit" data-a1="${id}" title="Affecter les paiements non lettrés aux factures ouvertes, des plus anciennes aux plus récentes">Affecter les paiements (${eur(syn.credit_a_affecter)})</button>` : ''}
          </div>
        </div>
        <table style="margin-top:12px"><thead><tr><th>N°</th><th>Date</th><th>Statut</th><th class="right">TTC</th><th class="right">Réglé</th><th class="right">Reste</th><th></th></tr></thead>
        <tbody>${(factures || []).map((f) => {
          const reste = Math.round((Number(f.total_ttc) - Number(f.montant_regle || 0)) * 100) / 100;
          const brouillon = f.statut === 'brouillon';
          const payable = !brouillon && !['avoir', 'annulee'].includes(f.statut) && reste > 0.004;
          return `<tr${brouillon ? ' style="background:#FDFBF4"' : ''}>
            <td data-l="N°">${brouillon
              ? '<em class="muted">à émettre</em>'
              : `<strong>${esc(f.numero)}</strong>`}</td>
            <td class="muted" data-l="Date">${dfr(f.date_emission)}</td>
            <td data-l="Statut"><span class="badge ${f.statut}">${lib(f.statut)}</span></td>
            <td class="right" data-l="TTC">${eur(f.total_ttc)}</td>
            <td class="right" data-l="Réglé">${brouillon ? '—' : eur(f.montant_regle)}</td>
            <td class="right" data-l="Reste">${brouillon ? '—'
              : (reste > 0.004 ? eur(reste) : '<span class="badge reglee">soldée</span>')}</td>
            <td class="right">
              <button class="btn btn-ghost btn-sm" data-act="pdfFacture" data-a1="${f.id}">PDF</button>
              ${!brouillon && r.siret ? `<button class="btn btn-ghost btn-sm" data-act="facturxFacture" data-a1="${f.id}" title="Facture électronique (PDF + XML EN 16931)">Factur-X</button>` : ''}
              ${!brouillon && r.siret ? `<button class="btn btn-ghost btn-sm" data-act="envoyerFacturePA" data-a1="${f.id}" title="Transmettre à la plateforme agréée">Envoyer à la PA</button>` : ''}
              ${f.efacture_statut ? `<span class="badge reglee" title="Statut plateforme agréée">PA · ${esc(f.efacture_statut)}</span>` : ''}
              ${brouillon ? `
                <button class="btn btn-ghost btn-sm" data-act="ajouterPrestationsFacture" data-a1="${f.id}" data-a2="${id}">+ Prestations</button>
                <button class="btn btn-ghost btn-sm" data-act="editerLignesFacture" data-a1="${f.id}">Modifier</button>
                <button class="btn btn-ghost btn-sm" data-act="supprimerBrouillon" data-a1="${f.id}">Supprimer</button>
                <button class="btn btn-primary btn-sm" data-act="emettreFacture" data-a1="${f.id}">Émettre</button>` : ''}
              ${payable ? `<button class="btn btn-primary btn-sm" data-act="encaisserFacture" data-a1="${f.id}" data-a2="${id}" data-a3="${reste}" data-num="3">Encaisser</button>` : ''}
            </td>
          </tr>
          ${!brouillon && (payParFacture[f.id] || []).length ? `<tr class="pay-detail"><td colspan="7" style="padding:2px 8px 8px">
            ${payParFacture[f.id].map((pp) => `<div style="display:flex;justify-content:space-between;font-size:12px;color:var(--brume,#8a8778)"><span>↳ Paiement · ${esc(pp.mode)}${pp.reference ? ' · ' + esc(pp.reference) : ''} · ${dfr(pp.date)}</span><span>${eur(pp.montant)}</span></div>`).join('')}
          </td></tr>` : ''}`;
        }).join('') || '<tr><td colspan="7" class="muted">Aucune facture pour ce résident.</td></tr>'}</tbody></table>
      </div>

      <div class="card" style="margin-top:14px">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
          <div>
            <h2 style="margin:0">Facturation récurrente</h2>
            <p class="muted" style="margin:2px 0 0;font-size:12.5px">${parTarifCamping
              ? (fact._loyer_parcelle
                ? 'Loyer de sa parcelle et tarif du camping, selon le foyer (Réglages › Loyer de chaque parcelle). « Configurer » donne à ce résident un tarif particulier.'
                : 'Tarif du camping, selon le foyer (Réglages › Tarif du camping). « Configurer » donne à ce résident un tarif particulier.')
              : fact.periodicite === 'annuel'
                ? `<strong>Forfait annuel</strong>, facturé une fois par an en ${['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'][(Number(fact.mois_annuel) || 1) - 1]} (montants pour l'année).`
                : 'Tarif particulier de ce résident, facturé chaque mois. Modifiable à tout moment (révision de tarif).'}</p>
          </div>
          <button class="btn btn-ghost btn-sm" data-act="formFacturation" data-a1="${id}">Configurer</button>
        </div>
        ${aConfig ? `
          <table style="margin-top:12px"><thead><tr><th>Désignation</th><th class="right">Qté</th><th class="right">PU TTC</th><th class="right">TVA</th><th>Prorata</th></tr></thead>
          <tbody>
            ${Number(fact.loyer_mensuel || 0) > 0 ? `<tr>
              <td data-l="Désignation"><strong>${fact.periodicite === 'annuel' ? 'Forfait annuel' : 'Loyer emplacement'}</strong></td>
              <td class="right" data-l="Qté">1</td>
              <td class="right" data-l="PU TTC"><strong>${eur(fact.loyer_mensuel)}</strong></td>
              <td class="right" data-l="TVA">${Number(fact.loyer_tva || 0)} %</td>
              <td data-l="Prorata">${fact.loyer_prorata === false || fact.periodicite === 'annuel' ? '<span class="muted">fixe</span>' : '<span class="badge emise">au prorata</span>'}</td>
            </tr>` : ''}
            ${factLignes.map((l) => `
            <tr>
              <td data-l="Désignation">${esc(l.designation)}</td>
              <td class="right" data-l="Qté">${l.quantite || 1}</td>
              <td class="right" data-l="PU TTC">${eur(l.pu_ttc)}</td>
              <td class="right" data-l="TVA">${Number(l.taux_tva || 0)} %</td>
              <td data-l="Prorata">${l.prorata ? '<span class="badge emise">au prorata</span>' : '<span class="muted">fixe</span>'}</td>
            </tr>`).join('')}
            ${cfgRes.taxe ? `<tr>
              <td data-l="Désignation">Taxe de séjour <span class="muted">(${cfgRes.taxe.personnes} adulte${cfgRes.taxe.personnes > 1 ? 's' : ''} × nuits du mois${fact.periodicite === 'annuel' ? ', sur l\u2019année' : ''})</span></td>
              <td class="right" data-l="Qté">${cfgRes.taxe.personnes}</td>
              <td class="right" data-l="PU TTC">${eur(cfgRes.taxe.tarif)} <span class="muted">/ nuit</span></td>
              <td class="right" data-l="TVA">—</td>
              <td data-l="Prorata"><span class="muted">selon les nuits</span></td>
            </tr>` : ''}
          </tbody></table>`
          : '<p class="muted" style="margin-top:10px">Aucun montant configuré. Cliquez sur « Configurer » pour saisir le loyer et les lignes qui reviennent chaque mois (forfait, redevance OM…).</p>'}
      </div>
    </section>

    <section data-panel="compte" class="hidden">
      <div id="releve-zone"><p class="muted">Chargement du relevé…</p></div>
    </section>

    <section data-panel="messages" class="hidden">
      <div class="card">
        <h2>Messages</h2>
        ${messages === null
          ? '<p class="form-error" style="margin-top:12px">Table « messages » absente — exécutez la migration db/11_echanges_carte_suivi.sql dans Supabase.</p>'
          : `<div id="fil-messages" class="msg-fil">
          ${(messages || []).map((m) => `
            <div class="msg-row ${m.auteur === 'camping' ? 'me' : 'them'}">
              <div class="msg-bubble">${esc(m.corps)}</div>
              <div class="msg-meta">${m.auteur === 'camping' ? 'Camping' : esc(r.prenom || r.nom)} · ${new Date(m.created_at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div>
            </div>`).join('') || '<p class="muted" style="margin:0">Aucun message. Écrivez le premier ci-dessous — le client le verra sur son portail et sera notifié par e-mail.</p>'}
        </div>
        <form id="f-msg" class="msg-form">
          <input name="corps" placeholder="Écrire un message au client…" required>
          <button class="btn btn-primary">Envoyer</button>
        </form>`}
      </div>
    </section>

    <section data-panel="documents" class="hidden">
      <div class="card">
        <div class="card-actions">
          <div>
            <h2 style="margin:0">Données personnelles (RGPD)</h2>
            <p class="muted" style="margin:4px 0 0">Droit d'accès et à la portabilité (art. 15 et 20) ; droit à l'effacement (art. 17).</p>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-ghost btn-sm" data-act="exportDonneesResident" data-a1="${id}" data-a2="${esc((r.prenom || '') + ' ' + r.nom)}">Exporter ses données</button>
            ${r.anonymise_at ? '<span class="badge indisponible">anonymisé</span>'
              : `<button class="btn btn-ghost btn-sm" data-act="anonymiserResident" data-a1="${id}" data-a2="${esc((r.prenom || '') + ' ' + r.nom)}">Anonymiser</button>`}
          </div>
        </div>
      </div>
      <div class="card" style="margin-top:16px">
        <div class="card-actions"><h2 style="margin:0">Contrats</h2>
          ${/* « Nouveau contrat » est deja dans le bandeau, visible des l'ouverture.
             Un second exemplaire pose contre la liste laisse croire qu'il agit
             sur elle. */ ''}</div>
        ${lesContrats.length ? `<table style="margin-top:10px"><thead><tr><th>N°</th><th>Période</th><th>Statut</th><th></th></tr></thead>
        <tbody>${lesContrats.map((c) => `<tr>
          <td style="white-space:nowrap"><strong>${esc(c.numero || '—')}</strong></td>
          <td class="muted">${c.date_debut ? dfr(c.date_debut) : '—'} → ${c.date_fin ? dfr(c.date_fin) : 'illimité'}</td>
          <td><span class="badge ${ctrBadge(c)}">${esc(ctrStatut(c))}</span>${ctrSuivi(c) ? `<div class="muted" style="font-size:12px;margin-top:3px">${esc(ctrSuivi(c))}</div>` : ''}</td>
          <td class="right">
            <button class="btn btn-ghost btn-sm" data-act="telechargerContrat" data-a1="${c.id}" title="Télécharger le PDF (pour impression et signature papier)">Télécharger</button>
            ${c.statut !== 'signe' && c.statut !== 'brouillon' ? `
              ${ctrActionsEmis(c)}
              <button class="btn btn-ghost btn-sm" data-act="signerContratPapier" data-a1="${c.id}" title="Le résident a signé sur papier : marquer signé (scan facultatif)">Signé (papier)</button>` : ''}
            ${/* Un brouillon est un contrat dont le PDF n'a pas abouti : sans lui
                 aucune suite n'est possible. Deux issues, reprendre ou jeter. */
              c.statut === 'brouillon' ? `
              <button class="btn btn-ghost btn-sm" data-act="regenererContrat" data-a1="${c.id}" title="Le PDF n'a pas été généré : réessayer">Réessayer</button>
              <button class="btn btn-ghost btn-sm" data-act="supprimerContrat" data-a1="${c.id}" data-a2="${esc(c.numero || '')}" title="Supprimer ce brouillon">Supprimer</button>` : ''}
          </td></tr>`).join('')}</tbody></table>` : '<p class="muted" style="margin-top:8px">Aucun contrat. « Nouveau contrat » le génère depuis un modèle, puis signature en ligne ou sur papier.</p>'}
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-actions"><h2 style="margin:0">Documents</h2>
          <button class="btn btn-ghost btn-sm" data-act="ajouterDocResident" data-a1="${id}" title="Attestation d\u2019assurance, contrat papier scanné, pièce d\u2019identité…">Ajouter un document</button></div>
        ${documents.length ? `<ul class="list-tight">${documents.map((d) => `<li><span>${esc(d.type || 'document')} — ${esc(d.nom_fichier || '')}</span><a href="#" data-act="voirDoc" data-a1="${d.id}">ouvrir</a></li>`).join('')}</ul>` : '<p class="muted">Aucun document.</p>'}
      </div>
    </section>`;

  window._ficheClientId = id;
  const fil = $('#fil-messages');
  if (fil) fil.scrollTop = fil.scrollHeight;
  if (window._openTab) { switchFicheTab(window._openTab); window._openTab = null; }
  const fmsg = $('#f-msg');
  if (fmsg) fmsg.addEventListener('submit', async (e) => {
    e.preventDefault();
    const corps = e.target.corps.value.trim();
    if (!corps) return;
    try {
      await api('/api/messages', { method: 'POST', body: { resident_id: id, corps } });
      toast('Message envoyé');
      route();
      setTimeout(() => switchFicheTab('messages'), 60);
    } catch (err) { toast(err.message, true); }
  });
}

window.switchFicheTab = (key) => {
  document.querySelectorAll('[data-panel]').forEach((s) => s.classList.toggle('hidden', s.dataset.panel !== key));
  document.querySelectorAll('.fiche-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === key));
  if (key === 'compte' && window._ficheClientId) chargerReleve(window._ficheClientId);
};

/* ---------- Relevé de compte (historique + solde) ---------- */
window.chargerReleve = async (id, annee) => {
  const zone = $('#releve-zone');
  if (!zone) return;
  zone.innerHTML = '<p class="muted">Chargement du relevé…</p>';
  try {
    const d = await api(`/api/residents/${id}/releve?annee=${annee || exerciceActif().year}`);
    const du = d.solde_total > 0.004;
    const credit = d.solde_total < -0.004;

    zone.innerHTML = `
      <div class="card">
        <div class="card-actions">
          <div>
            <h2 style="margin:0">Relevé de compte</h2>
            <p class="muted" style="margin:4px 0 0">Historique chronologique : factures, avoirs et paiements, avec le solde après chaque opération.</p>
          </div>
          <div class="toolbar">
            <select id="rel-annee" style="width:auto" data-act="chargerReleve" data-evt="change" data-a1="${id}" data-a2="@value">
              ${d.annees.map((a) => `<option value="${a}"${a === d.annee ? ' selected' : ''}>${a}</option>`).join('') || `<option>${d.annee}</option>`}
            </select>
            <button class="btn btn-primary btn-sm" data-act="relevePdf" data-a1="${id}">Relevé PDF</button>
          </div>
        </div>

        <div class="kpis" style="margin-top:14px">
          <div class="kpi"><div class="v">${eur(d.report_a_nouveau)}</div><div class="l">Report au 1ᵉʳ janvier</div></div>
          <div class="kpi"><div class="v">${eur(d.totaux.facture)}</div><div class="l">Facturé en ${d.annee}</div></div>
          <div class="kpi"><div class="v">${eur(d.totaux.regle)}</div><div class="l">Réglé en ${d.annee}</div></div>
          <div class="kpi ${du ? 'bad' : ''}"><div class="v">${eur(d.solde_total)}</div>
            <div class="l">${du ? 'Reste dû aujourd\u2019hui' : credit ? 'Avoir en sa faveur' : 'Compte soldé ✓'}</div></div>
        </div>

        <table style="margin-top:14px">
          <thead><tr><th>Date</th><th>Opération</th><th class="right">Débit</th><th class="right">Crédit</th><th class="right">Solde</th><th></th></tr></thead>
          <tbody>
            <tr class="rel-report">
              <td class="muted">01/01/${d.annee}</td>
              <td class="muted"><em>Report à nouveau</em></td>
              <td></td><td></td>
              <td class="right"><strong>${eur(d.report_a_nouveau)}</strong></td><td></td>
            </tr>
            ${d.lignes.map((l) => `
            <tr>
              <td class="muted" data-l="Date">${dfr(l.date)}</td>
              <td data-l="Opération">${l.type === 'reglement'
                    ? `<span class="ptype sejour">Paiement</span> ${esc(l.libelle.replace(/^Paiement — /, ''))}`
                    : l.type === 'avoir'
                      ? `<span class="ptype caution">Avoir</span> ${esc(l.libelle)}`
                      : l.type === 'reprise'
                        ? `<span class="ptype vente">Reprise</span> ${esc(l.libelle)}`
                      : `<span class="ptype charge">Facture</span> ${esc(l.libelle.replace(/^Facture /, ''))}`}</td>
              <td class="right" data-l="Débit">${l.debit ? eur(l.debit) : ''}</td>
              <td class="right" data-l="Crédit" style="color:var(--sapin)">${l.credit ? eur(l.credit) : ''}</td>
              <td class="right" data-l="Solde"><strong>${eur(l.solde)}</strong></td>
              <td class="right">${l.facture_id ? `<button class="btn btn-ghost btn-sm" data-act="pdfFacture" data-a1="${l.facture_id}">PDF</button>` : ''}</td>
            </tr>`).join('') || '<tr><td colspan="6" class="muted">Aucun mouvement sur cette année.</td></tr>'}
          </tbody>
          <tfoot><tr class="rel-total">
            <td colspan="2"><strong>Total ${d.annee}</strong></td>
            <td class="right"><strong>${eur(d.totaux.facture)}</strong></td>
            <td class="right"><strong>${eur(d.totaux.regle)}</strong></td>
            <td class="right"><strong>${eur(d.totaux.solde_fin)}</strong></td><td></td>
          </tr></tfoot>
        </table>
      </div>

      ${Object.keys(d.par_annee).length > 1 ? `
      <div class="card">
        <h2>Situation par année</h2>
        <table style="margin-top:10px"><thead><tr><th>Année</th><th class="right">Facturé</th><th class="right">Réglé</th><th class="right">Solde fin d'année</th></tr></thead>
        <tbody>${Object.keys(d.par_annee).sort().reverse().map((a) => {
          const v = d.par_annee[a];
          return `<tr class="row-click" data-act="chargerReleve" data-a1="${id}" data-a2="${a}">
            <td><strong>${a}</strong></td>
            <td class="right">${eur(v.facture)}</td>
            <td class="right">${eur(v.regle)}</td>
            <td class="right"><strong style="${v.solde > 0.004 ? 'color:var(--rouge)' : ''}">${eur(v.solde)}</strong></td>
          </tr>`;
        }).join('')}</tbody></table>
      </div>` : ''}`;
  } catch (e) { zone.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
};

window.relevePdf = (id) => {
  const a = $('#rel-annee')?.value || new Date().getFullYear();
  telechargerExport(`/api/residents/${id}/releve.pdf?annee=${a}`, `releve_${a}.pdf`);
};

window.majSelectionPresta = () => {
  const checks = [...document.querySelectorAll('.presta-check:checked')];
  const bar = $('#presta-actionbar');
  if (!bar) return;
  if (!checks.length) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  const total = checks.reduce((s, c) => s + Number(c.dataset.ttc), 0);
  const nbCautions = checks.filter((c) => c.dataset.type === 'caution').length;
  $('#presta-selinfo').innerHTML = `${checks.length} prestation(s) — <strong>${eur(total)}</strong>` +
    (nbCautions ? ' <span class="muted">(les cautions ne seront pas facturées)</span>' : '');
};

function selectionPresta() {
  return [...document.querySelectorAll('.presta-check:checked')].map((c) => ({ id: c.dataset.pid, type: c.dataset.type }));
}

window.facturerSelection = async (residentId) => {
  const sel = selectionPresta();
  const facturables = sel.filter((s) => s.type !== 'caution');
  if (!facturables.length) { toast('Sélectionnez au moins une prestation facturable', true); return; }
  if (!await askConfirm(`Créer une facture avec ${facturables.length} prestation(s) ?`)) return;
  try {
    const r = await api('/api/prestations/facturer', {
      method: 'POST',
      body: { resident_id: residentId, prestation_ids: facturables.map((s) => s.id) },
    });
    toast(`Facture ${r.facture.numero} créée (${r.prestations_facturees} prestation(s))`);
    route();
  } catch (err) { toast(err.message, true); }
};

window.proformaSelection = async (residentId) => {
  const sel = selectionPresta().filter((s) => s.type !== 'caution');
  if (!sel.length) { toast('Sélectionnez au moins une prestation facturable', true); return; }
  try {
    const { url } = await api('/api/prestations/proforma', {
      method: 'POST',
      body: { resident_id: residentId, prestation_ids: sel.map((s) => s.id) },
    });
    window.open(url, '_blank');
  } catch (err) { toast(err.message, true); }
};

/* --- formulaire d'ajout de prestation (séjour / vente / charge / caution) --- */
window.formPrestation = async (residentId, type) => {
  const TITRES = { sejour: 'Nouveau séjour', vente: 'Nouvelle vente', charge: 'Nouvelle charge', caution: 'Nouvelle caution' };
  const needDates = type === 'sejour' || type === 'charge';
  const [empRes, artRes] = await Promise.all([
    type === 'sejour' ? api('/api/emplacements') : Promise.resolve({ emplacements: [] }),
    type === 'vente' ? api('/api/articles').catch(() => ({ articles: [] })) : Promise.resolve({ articles: [] }),
  ]);
  const emplacements = empRes.emplacements || [];
  const articles = artRes.articles || [];
  const artMap = {}; articles.forEach((a) => { artMap[a.id] = a; });

  const lbl = 'display:flex;flex-direction:column;gap:3px';
  openDrawer(`
    <h2>${TITRES[type]}</h2>
    <form id="f-presta" class="form-grid" style="margin-top:14px">
      ${type === 'vente' && articles.length ? `
        <label class="full">Article du catalogue
          <select id="presta-article"><option value="">— saisie libre —</option>
            ${articles.map((a) => `<option value="${a.id}">${esc(a.designation)} — ${eur(Number(a.prix_ht) * (1 + Number(a.taux_tva || 0) / 100))} TTC</option>`).join('')}
          </select></label>` : ''}
      ${type === 'charge' ? `
        <label class="full" style="${lbl}">Nature de la charge *
          <select name="nature_charge" id="nature-charge" required>
            <option value="">— choisir —</option>
            ${['Électricité', 'Eau', 'Ordures ménagères'].map((n) => `<option value="${n}">${n}</option>`).join('')}
            <option value="__autre">Autre…</option>
          </select></label>
        <label class="full hidden" id="nature-autre-wrap" style="${lbl}">Préciser la nature *
          <input name="nature_autre" id="nature-autre" placeholder="Ex : Gaz, Internet, Assainissement…"></label>`
      : `<label class="full" style="${lbl}">Désignation *<input name="designation" required placeholder="${type === 'sejour' ? 'Séjour MH 1 chambre' : type === 'caution' ? 'Caution location' : 'Bouteille de gaz'}"></label>`}
      ${type === 'sejour' ? `
        <label>Emplacement
          <select name="emplacement_id"><option value="">—</option>
            ${emplacements.map((e) => `<option value="${e.id}">${esc(e.numero)}${e.secteur ? ' · ' + esc(e.secteur) : ''}</option>`).join('')}
          </select></label>` : ''}
      ${needDates ? `
        <label>Du<input name="date_debut" type="date"></label>
        <label>Au<input name="date_fin" type="date"></label>` : type === 'caution' ? `
        <label>Date<input name="date_debut" type="date" value="${new Date().toISOString().slice(0, 10)}"></label>` : ''}
      <label>Qté<input name="quantite" type="number" step="0.01" value="1"></label>
      <label>PU TTC (€) *<input name="pu_ttc" type="number" step="0.01" required></label>
      <label>TVA (%)<input name="taux_tva" type="number" step="0.1" value="${type === 'caution' ? 0 : ''}" ${type === 'caution' ? 'readonly' : ''} placeholder="0"></label>
      <label class="full">Notes<input name="notes"></label>
      <div class="full"><button class="btn btn-primary btn-block">Ajouter la prestation</button></div>
    </form>`);

  const natSel = $('#nature-charge');
  if (natSel) natSel.addEventListener('change', () => {
    const autre = natSel.value === '__autre';
    const wrap = $('#nature-autre-wrap');
    if (wrap) wrap.classList.toggle('hidden', !autre);
    const inp = $('#nature-autre'); if (inp) inp.required = autre;
  });

  const sel = $('#presta-article');
  if (sel) sel.addEventListener('change', () => {
    const a = artMap[sel.value];
    if (!a) return;
    const f = $('#f-presta');
    f.designation.value = a.designation;
    f.taux_tva.value = a.taux_tva;
    f.pu_ttc.value = (Number(a.prix_ht) * (1 + Number(a.taux_tva || 0) / 100)).toFixed(2);
  });

  $('#f-presta').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target).entries());
    b.resident_id = residentId; b.type = type;
    if (type === 'charge') {
      const nat = b.nature_charge === '__autre' ? (b.nature_autre || '').trim() : (b.nature_charge || '').trim();
      if (!nat) { toast('Choisis la nature de la charge', true); return; }
      b.designation = `Charges — ${nat}`;
      delete b.nature_charge; delete b.nature_autre;
    }
    b.quantite = Number(b.quantite || 1); b.pu_ttc = Number(b.pu_ttc || 0); b.taux_tva = Number(b.taux_tva || 0);
    for (const k in b) if (b[k] === '') delete b[k];
    try {
      await api('/api/prestations', { method: 'POST', body: b });
      closeDrawer(); toast('Prestation ajoutée'); route();
    } catch (err) { toast(err.message, true); }
  });
};

window.supprimerPrestation = async (pid, residentId) => {
  if (!await askConfirm('Annuler cette prestation ?')) return;
  try { await api(`/api/prestations/${pid}`, { method: 'DELETE' }); toast('Prestation annulée'); route(); }
  catch (err) { toast(err.message, true); }
};

window.encaisserClient = (id) => encaisserRapide(id);
/* --- Facturation récurrente : loyer + lignes du "montant type" (sur le RÉSIDENT) --- */
window.formFacturation = async (residentId) => {
  const cfg = await api('/api/factures/config/' + residentId).catch(() => ({ facturation: {} }));
  // Sans tarif propre, on part du tarif du camping de ce résident : il n'y a
  // plus qu'à ajuster le montant.
  const depuisCamping = cfg.source === 'camping';
  const f = (depuisCamping ? cfg.effective : cfg.facturation) || {};
  const annuel = f.periodicite === 'annuel';
  const MOIS_NOMS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const ligne = (l = {}) => `
    <div class="rec-ligne" style="display:flex;gap:6px;margin-bottom:8px;align-items:center;flex-wrap:wrap">
      <input name="designation" placeholder="Désignation (ex : Forfait Confort)" value="${esc(l.designation || '')}" style="flex:1;min-width:160px">
      <input name="quantite" type="number" step="0.01" placeholder="Qté" value="${l.quantite != null ? l.quantite : 1}" style="width:66px" title="Quantité">
      <input name="pu_ttc" type="number" step="0.01" placeholder="PU TTC" value="${l.pu_ttc != null ? l.pu_ttc : ''}" style="width:96px" title="Prix unitaire TTC">
      <input name="taux_tva" type="number" step="0.1" placeholder="TVA %" value="${l.taux_tva != null ? l.taux_tva : ''}" style="width:76px" title="Taux de TVA">
      <label style="display:flex;align-items:center;gap:5px;font-size:12px;text-transform:none;letter-spacing:0;font-weight:500" title="Ajuster au nombre de jours de présence (mois partiel)">
        <input name="prorata" type="checkbox" ${l.prorata ? 'checked' : ''} style="width:16px;height:16px"> prorata</label>
      <button type="button" class="btn btn-ghost btn-sm" data-act="retirerLigne">✕</button>
    </div>`;
  openDrawer(`
    <h2>Tarif particulier</h2>
    <p class="muted" style="margin-top:4px">Ce qui est facturé à ce résident, à la place du tarif du camping. Indépendant du contrat :
      vous pouvez réviser les tarifs ici sans refaire le contrat signé.</p>
    ${depuisCamping ? '<p class="muted" style="margin-top:6px"><strong>Prérempli avec le tarif du camping de ce résident</strong> : ajustez, puis enregistrez.</p>' : ''}

    <form id="f-fact" style="margin-top:16px">
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
        <label style="flex:1;min-width:160px">Facturé<select name="periodicite">
          <option value="mensuel"${annuel ? '' : ' selected'}>Chaque mois</option>
          <option value="annuel"${annuel ? ' selected' : ''}>Une fois par an (forfait annuel)</option></select></label>
        <label id="fact-mois" style="flex:1;min-width:160px${annuel ? '' : ';display:none'}">Mois de facturation<select name="mois_annuel">
          ${MOIS_NOMS.map((n, i) => `<option value="${i + 1}"${Number(f.mois_annuel || 1) === i + 1 ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
      </div>
      <p id="fact-aide-annuel" class="muted" style="margin:-4px 0 14px;font-size:12.5px${annuel ? '' : ';display:none'}">
        Une seule facture par an, ce mois-là, pour les 12 mois qui suivent (taxe de séjour de l'année comprise). Les autres mois : rien.</p>
      <div style="background:#FBF9F4;border:1px solid var(--hairline);border-radius:11px;padding:14px;margin-bottom:16px">
        <div id="fact-titre-loyer" style="font-size:13px;font-weight:600;color:var(--encre);margin-bottom:10px">${annuel ? 'Forfait annuel' : 'Loyer emplacement'}</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input name="loyer_mensuel" type="number" step="0.01" placeholder="${annuel ? 'Montant TTC / an' : 'Montant TTC / mois'}" value="${f.loyer_mensuel != null ? f.loyer_mensuel : ''}" style="flex:1;min-width:140px">
          <input name="loyer_tva" type="number" step="0.1" placeholder="TVA %" value="${f.loyer_tva != null ? f.loyer_tva : ''}" style="width:86px">
          <label style="display:flex;align-items:center;gap:5px;font-size:12px;text-transform:none;letter-spacing:0;font-weight:500">
            <input name="loyer_prorata" type="checkbox" ${f.loyer_prorata === false ? '' : 'checked'} style="width:16px;height:16px"> prorata</label>
        </div>
      </div>

      <div id="fact-titre-lignes" style="font-size:13px;font-weight:600;color:var(--encre);margin-bottom:8px">${annuel ? 'Autres lignes (montants pour l\u2019année)' : 'Lignes récurrentes'}</div>
      <div id="rec-lignes">${(f.lignes || []).map(ligne).join('') || ligne()}</div>
      <button type="button" class="btn btn-ghost btn-sm" id="rec-add">+ Ajouter une ligne</button>
      <div style="margin-top:16px"><button class="btn btn-primary btn-block">Enregistrer</button></div>
    </form>`);
  $('#rec-add').addEventListener('click', () => $('#rec-lignes').insertAdjacentHTML('beforeend', ligne()));
  $('#f-fact [name=periodicite]').addEventListener('change', (e) => {
    const an = e.target.value === 'annuel';
    $('#fact-mois').style.display = an ? '' : 'none';
    $('#fact-aide-annuel').style.display = an ? '' : 'none';
    $('#fact-titre-loyer').textContent = an ? 'Forfait annuel' : 'Loyer emplacement';
    $('#fact-titre-lignes').textContent = an ? 'Autres lignes (montants pour l\u2019année)' : 'Lignes récurrentes';
    $('#f-fact [name=loyer_mensuel]').placeholder = an ? 'Montant TTC / an' : 'Montant TTC / mois';
  });
  $('#f-fact').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const lignes = [...document.querySelectorAll('#rec-lignes .rec-ligne')].map((el) => ({
      designation: el.querySelector('[name=designation]').value.trim(),
      quantite: Number(el.querySelector('[name=quantite]').value || 1),
      pu_ttc: Number(el.querySelector('[name=pu_ttc]').value || 0),
      taux_tva: Number(el.querySelector('[name=taux_tva]').value || 0),
      prorata: el.querySelector('[name=prorata]').checked,
    })).filter((l) => l.designation && l.pu_ttc !== 0);
    try {
      await api('/api/factures/config/' + residentId, { method: 'PUT', body: {
        loyer_mensuel: Number(fd.get('loyer_mensuel') || 0),
        loyer_tva: Number(fd.get('loyer_tva') || 0),
        loyer_prorata: !!e.target.querySelector('[name=loyer_prorata]').checked,
        lignes,
        periodicite: fd.get('periodicite'),
        mois_annuel: Number(fd.get('mois_annuel') || 1),
      } });
      closeDrawer(); toast('Facturation enregistrée'); route();
    } catch (err) { toast(err.message, true); }
  });
};

/* --- Brouillons : éditer les lignes, émettre, supprimer --- */
window.editerLignesFacture = async (factureId) => {
  const { facture } = await api('/api/factures/' + factureId);
  const ligne = (l = {}) => `
    <div class="fl-ligne" data-meta="${esc(JSON.stringify({ date_debut: l.date_debut || null, date_fin: l.date_fin || null, nuits: l.nuits ?? null, origine: l.origine || null, prestation_id: l.prestation_id || null, vente: !!l.vente }))}" style="display:flex;gap:6px;margin-bottom:8px;align-items:center;flex-wrap:wrap">
      <input name="designation" placeholder="Désignation" value="${esc(l.designation || '')}" style="flex:1;min-width:160px">
      <input name="quantite" type="number" step="0.01" value="${l.quantite != null ? l.quantite : 1}" style="width:66px" title="Quantité">
      <input name="pu_ttc" type="number" step="0.01" placeholder="PU TTC" value="${l.pu_ttc != null ? l.pu_ttc : ''}" style="width:96px" title="Prix unitaire TTC">
      <input name="taux_tva" type="number" step="0.1" placeholder="TVA %" value="${l.taux_tva != null ? l.taux_tva : 0}" style="width:76px" title="Taux de TVA">
      <button type="button" class="btn btn-ghost btn-sm" data-act="retirerLigne">✕</button>
    </div>`;
  // le PDF stocke pu_ht ; on réaffiche le TTC pour l'édition
  const enTtc = (l) => ({ ...l, pu_ttc: l.pu_ttc != null ? l.pu_ttc
    : Math.round(Number(l.pu_ht || 0) * (1 + Number(l.taux_tva || 0) / 100) * 100) / 100 });
  openDrawer(`
    <h2>Modifier le brouillon</h2>
    <p class="muted" style="margin-top:4px">Ajustez les lignes avant émission. Une fois émise, la facture est figée
      (elle ne se corrige plus que par un avoir).</p>
    <form id="f-lignes" style="margin-top:14px">
      <div id="fl-lignes">${(facture.lignes || []).map((l) => ligne(enTtc(l))).join('')}</div>
      <button type="button" class="btn btn-ghost btn-sm" id="fl-add">+ Ajouter une ligne</button>
      <div style="margin-top:16px"><button class="btn btn-primary btn-block">Enregistrer le brouillon</button></div>
    </form>`);
  $('#fl-add').addEventListener('click', () => $('#fl-lignes').insertAdjacentHTML('beforeend', ligne()));
  $('#f-lignes').addEventListener('submit', async (e) => {
    e.preventDefault();
    // Dates, nuits et marqueurs (ligne périodique, charge reprise) suivent la ligne.
    const meta = (el) => { try { return JSON.parse(el.dataset.meta || '{}'); } catch (_) { return {}; } };
    const lignes = [...document.querySelectorAll('#fl-lignes .fl-ligne')].map((el) => ({
      ...meta(el),
      designation: el.querySelector('[name=designation]').value.trim(),
      quantite: Number(el.querySelector('[name=quantite]').value || 1),
      pu_ttc: Number(el.querySelector('[name=pu_ttc]').value || 0),
      taux_tva: Number(el.querySelector('[name=taux_tva]').value || 0),
    })).filter((l) => l.designation);
    if (!lignes.length) return toast('Au moins une ligne est requise', true);
    try {
      await api(`/api/factures/${factureId}/lignes`, { method: 'PUT', body: { lignes } });
      closeDrawer(); toast('Brouillon enregistré'); route();
    } catch (err) { toast(err.message, true); }
  });
};

window.ajouterPrestationsFacture = async (factureId, residentId) => {
  const { prestations } = await api('/api/prestations?resident_id=' + residentId).catch(() => ({ prestations: [] }));
  const dispo = (prestations || []).filter((p) =>
    p.type !== 'caution' && p.statut !== 'facturee' && p.statut !== 'annulee');
  if (!dispo.length) {
    return toast('Aucune prestation à facturer pour ce résident', true);
  }
  openDrawer(`
    <h2>Ajouter des prestations</h2>
    <p class="muted" style="margin-top:4px">Cochez ce que vous voulez ajouter à ce brouillon.</p>
    <form id="f-addp" style="margin-top:14px">
      ${dispo.map((p) => `
        <label style="display:flex;gap:10px;align-items:center;padding:11px 2px;border-bottom:1px solid #F1EDE2;
          text-transform:none;letter-spacing:0;font-weight:400;font-size:14px">
          <input type="checkbox" value="${esc(p.id)}" checked style="width:17px;height:17px;flex-shrink:0">
          <span style="flex:1;min-width:0">
            <span style="font-weight:600">${esc(p.designation)}</span>
            ${p.quantite && Number(p.quantite) !== 1 ? `<span class="muted"> × ${p.quantite}</span>` : ''}
          </span>
          <strong style="white-space:nowrap">${eur(Number(p.pu_ttc || 0) * Number(p.quantite || 1))}</strong>
        </label>`).join('')}
      <div style="margin-top:16px"><button class="btn btn-primary btn-block">Ajouter au brouillon</button></div>
    </form>`);
  $('#f-addp').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ids = [...e.target.querySelectorAll('input[type=checkbox]:checked')].map((i) => i.value);
    if (!ids.length) return toast('Sélectionnez au moins une prestation', true);
    try {
      const r = await api(`/api/factures/${factureId}/prestations`, { method: 'POST', body: { prestation_ids: ids } });
      closeDrawer(); toast(`${r.ajoutees} prestation(s) ajoutée(s) — total ${eur(r.facture.total_ttc)}`); route();
    } catch (err) { toast(err.message, true); }
  });
};

window.emettreFacture = async (factureId) => {
  if (!await askConfirm(
    "L'émission est définitive : un numéro de facture est attribué, la pièce entre dans la chaîne fiscale "
    + 'et la facture est envoyée au locataire par e-mail.\n\nVérifiez le brouillon avant de continuer.',
    { titre: 'Émettre la facture', ok: 'Émettre' })) return;
  try {
    const r = await api(`/api/factures/${factureId}/emettre`, { method: 'POST' });
    toast(`Facture ${r.facture.numero} émise — ${eur(r.facture.total_ttc)}`);
    route();
  } catch (e) { toast(e.message, true); }
};

window.supprimerBrouillon = async (factureId) => {
  if (!await askConfirm('Supprimer ce brouillon ? Les prestations qu\'il reprend redeviendront facturables.',
    { titre: 'Supprimer le brouillon', ok: 'Supprimer', danger: true })) return;
  try {
    await api('/api/factures/' + factureId, { method: 'DELETE' });
    toast('Brouillon supprimé'); route();
  } catch (e) { toast(e.message, true); }
};

/* --- Facture du mois en un clic (loyer + lignes récurrentes + taxe de séjour) --- */
window.genererFactureMois = async (residentId) => {
  const periode = await askMois(new Date().toISOString().slice(0, 7),
    { titre: 'Générer la facture du mois', ok: 'Générer la facture' });
  if (!periode) return;
  try {
    const r = await api('/api/factures/run-resident', { method: 'POST', body: { resident_id: residentId, periode } });
    toast(`Brouillon créé — ${eur(r.facture.total_ttc)}${r.prestations ? ` (${r.prestations} prestation(s) reprise(s))` : ''}. Vérifiez puis émettez.`);
    route();
  } catch (e) { toast(e.message, true); }
};

/* Facture électronique Factur-X (PDF + XML EN 16931) — clients entreprise */
window.facturxFacture = async (id) => {
  try {
    const headers = { Authorization: 'Bearer ' + TOKEN };
    if (ACTIVE_CAMPING) headers['x-camping-id'] = ACTIVE_CAMPING;
    const r = await fetch(API + `/api/factures/${id}/facturx`, { headers });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Factur-X indisponible'); }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'facture_facturx.pdf'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast('Factur-X généré');
  } catch (e) { toast(e.message, true); }
};

window.envoyerFacturePA = async (id) => {
  if (!await askConfirm('Transmettre cette facture à la plateforme agréée ?', { titre: 'Envoyer à la PA', ok: 'Envoyer' })) return;
  try {
    const r = await api(`/api/factures/${id}/emettre-pa`, { method: 'POST' });
    toast(`Transmise à la PA (${r.statut || 'déposée'})`);
    route();
  } catch (e) { toast(e.message || 'Échec de la transmission', true); }
};

window.lettrerCredit = async (residentId) => {
  try {
    const r = await api('/api/reglements/lettrer', { method: 'POST', body: { resident_id: residentId } });
    toast(r.factures ? `${r.factures} facture(s) soldée(s) par le crédit — ${eur(r.affecte)}` : 'Aucun crédit d\'avance à appliquer');
    route();
  } catch (e) { toast(e.message, true); }
};
window.encaisserFacture = async (factureId, residentId, reste, surReprise = false) => {
  const { moyens } = await api('/api/moyens-paiement').catch(() => ({ moyens: [] }));
  const opts = moyens.length
    ? moyens.map((m) => `<option value="${esc(m.code)}">${esc(m.libelle)}</option>`).join('')
    : '<option value="espece">Espèces</option><option value="cheque">Chèque</option><option value="virement">Virement</option><option value="tpe">Carte bancaire</option>';
  const ligne = (montant = '') => `
    <div class="enc-ligne" style="display:flex;gap:8px;margin-bottom:8px;align-items:center">
      <select name="mode" style="flex:1">${opts}</select>
      <input name="montant" type="number" step="0.01" placeholder="Montant" value="${montant}" style="width:120px">
      <input name="reference" placeholder="Réf." style="width:100px">
      <button type="button" class="btn btn-ghost btn-sm" data-act="retirerLigne">✕</button>
    </div>`;
  openDrawer(`
    <h2>${surReprise ? 'Encaisser sur le solde repris' : 'Encaisser sur la facture'}</h2>
    <p class="muted" style="margin-top:4px">Reste dû : <strong>${eur(reste)}</strong></p>
    <form id="f-encf" style="margin-top:12px">
      <div id="enc-lignes">${ligne(reste != null ? Number(reste).toFixed(2) : '')}</div>
      <button type="button" class="btn btn-ghost btn-sm" id="enc-add">+ Ajouter un règlement (paiement mixte)</button>
      <div style="margin-top:16px"><button class="btn btn-primary btn-block">${surReprise ? 'Encaisser sur ce solde' : 'Encaisser sur cette facture'}</button></div>
    </form>`);
  $('#enc-add').addEventListener('click', () => $('#enc-lignes').insertAdjacentHTML('beforeend', ligne()));
  $('#f-encf').addEventListener('submit', async (e) => {
    e.preventDefault();
    const lignes = [...document.querySelectorAll('#enc-lignes .enc-ligne')].map((el) => ({
      mode: el.querySelector('[name=mode]').value,
      montant: Number(el.querySelector('[name=montant]').value),
      reference: el.querySelector('[name=reference]').value || null,
    })).filter((l) => l.montant > 0);
    if (!lignes.length) return toast('Indiquez au moins un montant', true);
    try {
      for (const l of lignes) {
        await api('/api/reglements', { method: 'POST', body: {
          resident_id: residentId, mode: l.mode, montant: l.montant, reference: l.reference,
          affectations: [{ [surReprise ? 'reprise_id' : 'facture_id']: factureId, montant: l.montant }],
        } });
      }
      closeDrawer(); toast('Encaissement enregistré'); route();
    } catch (err) { toast(err.message, true); }
  });
};
window.voirDoc = async (id) => {
  try { const { url } = await api(`/api/documents/${id}/url`); window.open(url, '_blank'); }
  catch (e) { toast(e.message, true); }
};

/* Création ET modification d'un résident (un seul formulaire).
   Au moins un moyen de contact est requis : e-mail OU téléphone (l'un ou
   l'autre suffit). Le serveur applique la même règle. */
window.formResident = async (id = null) => {
  const [{ emplacements }, fiche, prochain] = await Promise.all([
    api('/api/emplacements'),
    id ? api('/api/residents/' + id) : Promise.resolve(null),
    id ? Promise.resolve(null) : api('/api/residents/prochain-compte').catch(() => null),
  ]);
  const r = fiche ? fiche.resident : null;
  const rep = fiche ? fiche.reprise : null;
  const admin = MON_ROLE === 'admin';
  /* Meme deduction que sur la carte : la colonne « statut » ne dit pas qui
     habite ou. S'y fier proposait des emplacements deja occupes, et ecartait
     des emplacements libres mal etiquetes. On garde l'emplacement actuel du
     resident a la modification — il n'est plus libre, mais c'est le sien. */
  const dispo = emplacements.filter((e) => statutReel(e) === 'libre' || (r && e.id === r.emplacement_id));
  const v = (k) => esc((r && r[k]) || '');
  openDrawer(`
    <h2>${r ? 'Modifier le résident' : 'Nouveau résident'}</h2>
    <form id="f-res" class="form-grid" style="margin-top:14px">
      <label>Civilité<select name="civilite">
        <option value="">—</option>
        <option ${r && r.civilite === 'M.' ? 'selected' : ''}>M.</option>
        <option ${r && r.civilite === 'Mme' ? 'selected' : ''}>Mme</option></select></label>
      <label>Nom *<input name="nom" required value="${v('nom')}"></label>
      <label>Prénom<input name="prenom" value="${v('prenom')}"></label>
      <div class="full" id="co-bloc" style="${r && (r.co_nom || r.co_prenom) ? '' : 'display:none;'}margin-top:4px;padding:12px 14px;border:1px solid var(--hairline);border-radius:11px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px">
          <strong style="font-size:13px">Co-titulaire</strong>
          <button type="button" class="btn btn-ghost btn-sm" data-act="retirerCoTitulaire">Retirer</button>
        </div>
        <div class="form-grid">
          <label>Civilité<select name="co_civilite">
            <option value="">—</option>
            <option ${r && r.co_civilite === 'M.' ? 'selected' : ''}>M.</option>
            <option ${r && r.co_civilite === 'Mme' ? 'selected' : ''}>Mme</option></select></label>
          <label>Nom<input name="co_nom" value="${v('co_nom')}" placeholder="vide = même nom"></label>
          <label>Prénom<input name="co_prenom" value="${v('co_prenom')}"></label>
        </div>
        <p class="muted" style="margin:8px 0 0;font-size:12.5px">Figure sur le contrat, les factures et les e-mails : « M. et Mme Jean et Marie Dupont ».</p>
      </div>
      <div class="full" id="co-ajout" style="${r && (r.co_nom || r.co_prenom) ? 'display:none;' : ''}margin-top:-4px">
        <button type="button" class="btn btn-ghost btn-sm" data-act="ajouterCoTitulaire">+ Ajouter un co-titulaire (couple)</button>
      </div>
      <label>E-mail<input name="email" type="email" value="${v('email')}"></label>
      <label>Téléphone<input name="telephone" type="tel" placeholder="06 12 34 56 78" value="${v('telephone')}"></label>
      <label>Emplacement<select name="emplacement_id"><option value="">— aucun —</option>${dispo
        // Ordre des numéros (9 avant 10), secteur seulement s'il existe.
        .sort((a, b) => String(a.numero).localeCompare(String(b.numero), 'fr', { numeric: true, sensitivity: 'base' }))
        .map((e) => `<option value="${e.id}" ${r && r.emplacement_id === e.id ? 'selected' : ''}>${esc(e.numero)}${e.secteur ? ` · ${esc(e.secteur)}` : ''}</option>`).join('')}</select></label>
      <label class="full">Adresse<input name="adresse" value="${v('adresse')}"></label>
      <label>Date de naissance<input name="date_naissance" type="date" value="${v('date_naissance')}"></label>
      <label>Nationalité<input name="nationalite" value="${v('nationalite')}"></label>
      <label class="full">Notes internes<input name="notes_internes" value="${v('notes_internes')}"></label>
      <p class="muted full" id="res-contact-aide" style="margin:-4px 0 2px;font-size:12.5px">Renseignez au moins l\u2019un des deux : e-mail ou téléphone. L\u2019e-mail permet l\u2019invitation à l\u2019espace locataire, le téléphone l\u2019envoi de SMS.</p>

            <div class="full" style="margin-top:6px"><strong>Assurance</strong>
        <p class="muted" style="margin:4px 0 0;font-size:12.5px">Date de fin de l\u2019attestation en cours : des rappels automatiques partent avant l\u2019échéance (60/30/7 jours).</p>
      </div>
      <label>Attestation valable jusqu\u2019au<input type="date" name="assurance_expire_le" value="${v('assurance_expire_le')}"></label>
      <label>Assureur / n° de police<input name="assurance_ref" value="${v('assurance_ref')}" placeholder="MAIF n° 1234567"></label>
      <div class="full" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--hairline)">
        <div style="font-size:13px;font-weight:600;color:var(--encre)">Client entreprise (facultatif)</div>
        <p class="muted" style="margin:4px 0 0;font-size:12.5px">À remplir uniquement pour une société, un CE ou une association.
          Le SIRET déclenche la facturation électronique (Factur-X) ; sans lui, le client est un particulier.</p>
      </div>
      <label class="full">Raison sociale<input name="raison_sociale" value="${v('raison_sociale')}" placeholder="CE Renault"></label>
      <label>SIRET<input name="siret" value="${v('siret')}" placeholder="552 100 555 00013"></label>
      <label>N° TVA intracom.<input name="tva_intra" value="${v('tva_intra')}" placeholder="FR12552100555"></label>
      <label>Code postal<input name="adresse_cp" value="${v('adresse_cp')}"></label>
      <label>Ville<input name="adresse_ville" value="${v('adresse_ville')}"></label>
      <div class="full" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--hairline)">
        <div style="font-size:13px;font-weight:600;color:var(--encre)">Comptabilité</div>
        <p class="muted" style="margin:4px 0 0;font-size:12.5px">Le numéro de compte client est proposé automatiquement.
          Vous pouvez le remplacer par celui que le résident a déjà chez votre comptable : deux résidents ne peuvent pas avoir le même.</p>
      </div>
      <label>Compte client<input name="compte_comptable" id="res-compte" autocomplete="off"
        value="${esc((r && r.compte_comptable) || (prochain && prochain.compte) || '')}"
        data-initial="${esc((r && r.compte_comptable) || (prochain && prochain.compte) || '')}"></label>
      <p class="muted" id="res-compte-aide" style="margin:0;align-self:end;font-size:12.5px"></p>
      ${admin ? `
      <div class="full" style="margin-top:6px"><strong>Solde de reprise</strong>
        <p class="muted" style="margin:4px 0 0;font-size:12.5px">Ce que le résident devait (ou avait payé d\u2019avance) avant Locamp, d\u2019après votre ancien logiciel ou votre cahier.
          Ce n\u2019est pas une facture : pas de TVA, pas de chiffre d\u2019affaires. Laissez 0 s\u2019il n\u2019y a rien à reprendre.</p>
      </div>
      <label>Montant (€)<input name="rep_montant" type="number" step="0.01" min="0" inputmode="decimal"
        value="${rep ? Math.abs(rep.montant).toFixed(2) : ''}" placeholder="0,00"></label>
      <label>Sens<select name="rep_sens">
        <option value="debiteur" ${!rep || rep.montant > 0 ? 'selected' : ''}>Débiteur (il doit)</option>
        <option value="crediteur" ${rep && rep.montant < 0 ? 'selected' : ''}>Créditeur (avance)</option></select></label>
      <label>Solde arrêté au<input name="rep_date" type="date" value="${esc(rep ? rep.date_reprise : dateRepriseDefaut())}"></label>
      <label>Libellé (facultatif)<input name="rep_libelle" value="${esc((rep && rep.libelle) || '')}" placeholder="Solde ancien logiciel"></label>` : ''}
      <div class="full"><button class="btn btn-primary btn-block">${r ? 'Enregistrer' : 'Créer le résident'}</button></div>
    </form>`);
  window.ajouterCoTitulaire = () => { $('#co-bloc').style.display = ''; $('#co-ajout').style.display = 'none'; $('#co-bloc [name=co_prenom]').focus(); };
  window.retirerCoTitulaire = () => {
    $('#co-bloc').querySelectorAll('input, select').forEach((el) => { el.value = ''; });
    $('#co-bloc').style.display = 'none'; $('#co-ajout').style.display = '';
  };
  // Contrôle immédiat du numéro de compte : on prévient avant l'enregistrement.
  const champCompte = $('#res-compte');
  champCompte.addEventListener('change', async () => {
    const aide = $('#res-compte-aide');
    const val = champCompte.value.trim();
    aide.textContent = ''; aide.style.color = '';
    if (!val || val === champCompte.dataset.initial) return;
    try {
      const c = await api('/api/residents/compte-libre?compte=' + encodeURIComponent(val) + (r ? '&sauf=' + r.id : ''));
      aide.textContent = c.libre ? 'Numéro libre.' : c.error;
      aide.style.color = c.libre ? 'var(--sapin)' : 'var(--rouge)';
    } catch { /* le contrôle sera refait à l'enregistrement */ }
  });
  $('#f-res').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    // Le solde de reprise s'enregistre à part, une fois le résident créé.
    const repSaisie = admin ? {
      montant: Number(String(body.rep_montant || '0').replace(',', '.')) || 0,
      sens: body.rep_sens, date_reprise: body.rep_date, libelle: body.rep_libelle,
    } : null;
    for (const k of ['rep_montant', 'rep_sens', 'rep_date', 'rep_libelle']) delete body[k];
    // Numéro proposé et laissé tel quel : le serveur l'attribue (et avance la séquence).
    if (!r && body.compte_comptable === champCompte.dataset.initial) delete body.compte_comptable;
    if (r && !String(body.compte_comptable || '').trim()) delete body.compte_comptable;
    if (!String(body.email || '').trim() && !String(body.telephone || '').trim()) {
      const aide = $('#res-contact-aide');
      if (aide) aide.style.color = 'var(--rouge)';
      toast('Indiquez au moins une adresse e-mail ou un numéro de téléphone.', true);
      e.target.querySelector('[name=email]').focus();
      return;
    }
    // en modification, un champ vidé doit être effacé -> on n'élague qu'à la création
    if (!r) { for (const k in body) if (body[k] === '') delete body[k]; }
    else { for (const k in body) if (body[k] === '') body[k] = null; }
    let rid = id;
    try {
      if (r) await api('/api/residents/' + id, { method: 'PUT', body });
      else rid = (await api('/api/residents', { method: 'POST', body })).resident.id;
    } catch (err) { toast(err.message, true); return; }
    const repAvant = rep ? Math.abs(rep.montant) : 0;
    const repChange = repSaisie && (repSaisie.montant !== repAvant
      || (rep && ((rep.montant < 0 ? 'crediteur' : 'debiteur') !== repSaisie.sens
        || rep.date_reprise !== repSaisie.date_reprise || (rep.libelle || '') !== (repSaisie.libelle || ''))));
    if (repChange) {
      try { await api('/api/residents/' + rid + '/reprise', { method: 'PUT', body: repSaisie }); }
      catch (err) {
        toast((r ? 'Résident modifié' : 'Résident créé') + ', mais le solde de reprise n\u2019a pas été enregistré : ' + err.message, true);
        closeDrawer(); route(); return;
      }
    }
    closeDrawer(); toast(r ? 'Résident modifié' : 'Résident créé'); route();
  });
};

// Date proposée pour un solde de reprise : la veille du premier jour de l'exercice
// qui commence (en décembre : le 31 décembre), sinon la veille d'aujourd'hui.
function dateRepriseDefaut() {
  const d = new Date();
  if (d.getMonth() === 11) return d.getFullYear() + '-12-31';
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
}

/* ---------- Emplacements ---------- */
/* ---------- Emplacements : liste + fiche ----------
   L'etat de l'ecran (selection, filtre, recherche) vit ici : on
   revient sur le meme emplacement apres une modification, qui passe
   par route(). */
let EMP_SEL = null;
let EMP_FILTRE = 'tous';
let EMP_Q = '';
let EMP_CACHE = { emplacements: [], retard: new Set() };

const EMP_AMBRE = '#7A5A22';

const empTriNaturel = (a, b) => String(a.numero || '')
  .localeCompare(String(b.numero || ''), 'fr', { numeric: true, sensitivity: 'base' });

const EMP_FILTRES = [
  ['tous', 'Tous', () => true],
  ['occupes', 'Occupés', (e) => statutReel(e) === 'occupe'],
  ['libres', 'Libres', (e) => statutReel(e) === 'libre'],
  ['impayes', 'Impayés', (e) => e.resident && EMP_CACHE.retard.has(e.resident.id)],
  ['horsplan', 'Hors plan', (e) => e.coord_x == null || e.coord_y == null],
];

function empEtat(e) {
  const s = statutReel(e);
  if (e.resident && EMP_CACHE.retard.has(e.resident.id)) return { txt: 'Impayé', col: 'var(--rouge)' };
  if (s === 'occupe') return { txt: 'Occupé', col: 'var(--brume)' };
  if (s === 'libre') return { txt: 'Libre', col: 'var(--sapin)' };
  return { txt: lib(s), col: EMP_AMBRE };
}

const empEur = (n) => (Math.abs(Number(n || 0)) < 0.005 ? '—' : eur(n));

function empVisibles() {
  const f = (EMP_FILTRES.find((x) => x[0] === EMP_FILTRE) || EMP_FILTRES[0])[2];
  const q = EMP_Q.trim().toLowerCase();
  return EMP_CACHE.emplacements.filter((e) => {
    if (!f(e)) return false;
    if (!q) return true;
    const r = e.resident ? `${e.resident.prenom || ''} ${e.resident.nom || ''}` : '';
    return `${e.numero || ''} ${e.secteur || ''} ${e.type || ''} ${r}`.toLowerCase().includes(q);
  });
}

function empLigneListe(e) {
  const et = empEtat(e);
  const sel = e.id === EMP_SEL;
  const r = e.resident;
  return `
    <div data-act="ouvrirEmplacement" data-a1="${e.id}"
         style="display:flex;align-items:center;gap:12px;padding:0 18px;height:62px;cursor:pointer;
                border-bottom:1px solid var(--hairline);
                background:${sel ? 'var(--sapin-pale)' : 'transparent'};
                box-shadow:${sel ? 'inset 3px 0 0 var(--sapin)' : 'none'}">
      <div style="width:38px;height:38px;flex:none;border-radius:var(--r-s);display:flex;align-items:center;
                  justify-content:center;font-size:13.5px;font-weight:600;
                  background:${sel ? 'var(--sapin)' : 'var(--ivoire)'};
                  color:${sel ? 'var(--ivoire)' : '#5D6E66'}">${esc(e.numero)}</div>
      <div style="min-width:0;flex:1">
        <div style="font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${r ? esc(`${r.prenom || ''} ${r.nom || ''}`.trim()) : '<span style="font-weight:400;color:#5D6E66">Libre</span>'}</div>
        <div class="muted" style="font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${esc(e.type || 'type non renseigné')}${e.secteur ? ' · ' + esc(e.secteur) : ''}</div>
      </div>
      <div style="text-align:right;flex:none">
        <div style="font-size:13.5px;font-variant-numeric:tabular-nums">${empEur(e.loyer_base)}</div>
        <div style="font-size:11.5px;font-weight:600;margin-top:2px;color:${et.col}">${et.txt}</div>
      </div>
    </div>`;
}

function majListeEmplacements() {
  const box = $('#emp-liste');
  if (!box) return;
  const v = empVisibles();
  box.innerHTML = v.length ? v.map(empLigneListe).join('')
    : '<p class="muted" style="padding:18px">Aucun emplacement ne correspond.</p>';
  const c = $('#emp-compte');
  if (c) c.textContent = v.length + (v.length > 1 ? ' emplacements' : ' emplacement');
}

window.ouvrirEmplacement = (id) => { EMP_SEL = id; vueEmplacements(); };
/* La suppression d'un emplacement efface aussi son historique de
   releves (ON DELETE CASCADE cote base) : la confirmation doit le dire
   avant, pas la surprise apres. */
window.supprimerEmplacement = async (id, numero) => {
  const ok = await askConfirm(
    `Supprimer l\u2019emplacement ${numero} ?\n\n`
    + 'Son historique de relevés d\u2019eau et d\u2019électricité sera supprimé avec lui, '
    + 'définitivement. Les factures et prestations déjà émises sont conservées.',
    { titre: 'Supprimer l\u2019emplacement', ok: 'Supprimer', danger: true }
  );
  if (!ok) return;
  try {
    await api('/api/emplacements/' + id, { method: 'DELETE' });
    EMP_SEL = null;
    toast(`Emplacement ${numero} supprimé`);
    /* Le plan garde les emplacements en memoire : on le fait relire. */
    if (typeof carteState !== 'undefined' && carteState) carteState = null;
    route();
  } catch (err) { toast(err.message, true); }
};

window.filtrerEmplacements = (k) => { EMP_FILTRE = k; EMP_SEL = null; vueEmplacements(); };
window.chercherEmplacements = (v) => { EMP_Q = v; majListeEmplacements(); };

async function empFiche(id) {
  const { emplacement: e, residents } = await api('/api/emplacements/' + id);
  const r = (residents || [])[0];
  const et = empEtat({ ...e, resident: r });

  let factures = [];
  if (r) {
    const d = await api('/api/factures?resident_id=' + r.id + exQSand()).catch(() => ({ factures: [] }));
    factures = (d.factures || []).filter((f) => ['emise', 'partielle', 'en_retard'].includes(f.statut));
  }
  const du = factures.reduce((s, f) => s + (Number(f.total_ttc || 0) - Number(f.montant_regle || 0)), 0);

  const infos = [
    ['Type', e.type ? esc(e.type) : '<span class="muted">non renseigné</span>'],
    ['Secteur', e.secteur ? esc(e.secteur) : '<span class="muted">—</span>'],
    ['Loyer de base', empEur(e.loyer_base)],
    ['Statut saisi', `<span class="badge ${esc(e.statut)}">${lib(e.statut)}</span>`],
    ['Sur le plan', e.coord_x != null && e.coord_y != null
      ? `oui · x ${Math.round(e.coord_x)} · y ${Math.round(e.coord_y)}`
      : '<span style="color:' + EMP_AMBRE + '">non placé</span>'],
  ];

  return `
    <div style="background:var(--carte);border-bottom:1px solid var(--hairline);padding:22px 26px 18px;
                display:flex;align-items:flex-start;gap:18px;flex-wrap:wrap">
      <div style="width:52px;height:52px;flex:none;border-radius:var(--r-s);background:var(--sapin-pale);
                  color:var(--sapin);display:flex;align-items:center;justify-content:center;
                  font-size:19px;font-weight:600">${esc(e.numero)}</div>
      <div style="flex:1;min-width:200px">
        <h1 style="margin:0;font-size:24px;line-height:1.15">Emplacement ${esc(e.numero)}</h1>
        <div class="muted" style="font-size:13.5px;margin-top:4px">
          ${esc(e.type || 'type non renseigné')}${e.secteur ? ' · ' + esc(e.secteur) : ''} ·
          <span style="color:${et.col};font-weight:600">${et.txt}</span>
        </div>
      </div>
      <div style="flex:none;display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
        <button class="btn btn-ghost btn-sm" data-act="supprimerEmplacement" data-a1="${e.id}" data-a2="${esc(e.numero)}">Supprimer</button>
        <button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/carte">Voir sur le plan</button>
        <button class="btn btn-primary btn-sm" data-act="modifierEmplacement" data-a1="${e.id}">Modifier</button>
      </div>
    </div>

    <div style="padding:20px 26px;display:flex;flex-direction:column;gap:16px">
      <div class="card" style="padding:0;overflow:hidden">
        ${infos.map(([k, v]) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;
                      padding:0 18px;height:46px;border-bottom:1px solid var(--hairline)">
            <span class="muted" style="font-size:13px">${k}</span>
            <span style="font-size:13.5px;text-align:right">${v}</span>
          </div>`).join('')}
      </div>

      <div class="card" style="padding:0;overflow:hidden">
        <div style="padding:13px 18px;border-bottom:1px solid var(--hairline);display:flex;
                    align-items:center;justify-content:space-between;gap:12px">
          <div style="font-size:14px;font-weight:600">Résident</div>
          ${r ? `<button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/residents/${r.id}">Ouvrir la fiche</button>` : ''}
        </div>
        ${r ? `
          <div style="padding:16px 18px;display:flex;flex-direction:column;gap:4px">
            <div style="font-size:15px;font-weight:600">${esc(`${r.prenom || ''} ${r.nom || ''}`.trim())}</div>
            <div class="muted" style="font-size:13px">${esc(r.email || '—')}${r.telephone ? ' · ' + esc(r.telephone) : ''}</div>
          </div>
          <div style="display:flex;border-top:1px solid var(--hairline)">
            <div style="flex:1;padding:13px 18px">
              <div class="muted" style="font-size:13px;font-weight:500">Reste dû</div>
              <div style="font-size:20px;margin-top:4px;font-variant-numeric:tabular-nums;${du > 0.005 ? 'color:var(--rouge);font-weight:600' : ''}">${empEur(du)}</div>
            </div>
            <div style="flex:1;padding:13px 18px;border-left:1px solid var(--hairline)">
              <div class="muted" style="font-size:13px;font-weight:500">Factures en attente</div>
              <div style="font-size:20px;margin-top:4px;font-variant-numeric:tabular-nums">${factures.length || '—'}</div>
            </div>
          </div>
          ${factures.length ? factures.map((f) => `
            <div data-act="ouvrirFacture" data-a1="${f.id}" style="display:grid;grid-template-columns:1fr 110px 96px;
                        gap:12px;align-items:center;padding:0 18px;height:46px;cursor:pointer;
                        border-top:1px solid var(--hairline)">
              <div style="font-size:13.5px">${esc(f.numero || 'brouillon')}</div>
              <div><span class="badge ${esc(f.statut)}">${lib(f.statut)}</span></div>
              <div style="text-align:right;font-size:13.5px;font-variant-numeric:tabular-nums;color:var(--rouge)">${eur(f.total_ttc - f.montant_regle)}</div>
            </div>`).join('') : ''}`
  : `<div style="padding:16px 18px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap">
               <span class="muted" style="font-size:13.5px">Aucun résident rattaché — cet emplacement est libre.</span>
               <button class="btn btn-ghost btn-sm" data-act="formResident">Installer un résident</button>
             </div>`}
      </div>
    </div>`;
}

async function vueEmplacements() {
  const [{ emplacements }, facD] = await Promise.all([
    api('/api/emplacements'),
    api('/api/factures' + exQS()).catch(() => ({ factures: [] })),
  ]);
  /* Meme regle que le plan : « en retard » se lit dans les factures
     echues, pas dans un champ du resident. */
  const retard = new Set();
  for (const f of (facD.factures || [])) {
    if (!['emise', 'partielle', 'en_retard'].includes(f.statut)) continue;
    if (Number(f.total_ttc || 0) - Number(f.montant_regle || 0) < 0.005) continue;
    if (f.date_echeance && new Date(f.date_echeance) >= new Date()) continue;
    if (f.resident_id) retard.add(f.resident_id);
  }
  const liste = (emplacements || []).slice().sort(empTriNaturel);
  EMP_CACHE = { emplacements: liste, retard };

  const visibles = empVisibles();
  if (EMP_SEL && !liste.some((e) => e.id === EMP_SEL)) EMP_SEL = null;
  if (!EMP_SEL && visibles.length) EMP_SEL = visibles[0].id;

  const compte = (k) => liste.filter((EMP_FILTRES.find((x) => x[0] === k) || EMP_FILTRES[0])[2]).length;
  const puces = EMP_FILTRES.map(([k, l]) => {
    const on = k === EMP_FILTRE;
    return `<button data-act="filtrerEmplacements" data-a1="${k}"
      style="padding:4px 11px;border-radius:20px;font-size:12.5px;cursor:pointer;font-family:inherit;
             border:1px solid ${on ? 'var(--nuit)' : 'var(--hairline)'};
             background:${on ? 'var(--nuit)' : 'transparent'};color:${on ? 'var(--ivoire)' : '#5D6E66'};
             font-weight:${on ? '600' : '400'}">${l} ${compte(k)}</button>`;
  }).join('');

  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Emplacements</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">
        ${liste.length} emplacement${liste.length > 1 ? 's' : ''} · ${compte('occupes')} occupé${compte('occupes') > 1 ? 's' : ''} · ${compte('libres')} libre${compte('libres') > 1 ? 's' : ''}
      </div></div>
      <button class="btn btn-primary" data-act="formEmplacement">Nouvel emplacement</button></div>

    <div class="card duo" style="padding:0;overflow:hidden;display:flex;align-items:stretch;min-height:560px">
      <div class="duo-liste" style="width:380px;flex:none;border-right:1px solid var(--hairline);display:flex;flex-direction:column;min-width:0">
        <div style="padding:16px 18px 13px;border-bottom:1px solid var(--hairline);display:flex;flex-direction:column;gap:11px">
          <input id="emp-q" data-act="chercherEmplacements" data-evt="input" data-a1="@value"
                 placeholder="Numéro, type, secteur, résident" value="${esc(EMP_Q)}" style="width:100%">
          <div style="display:flex;gap:6px;flex-wrap:wrap">${puces}</div>
          <div id="emp-compte" class="muted" style="font-size:12px"></div>
        </div>
        <div id="emp-liste" style="flex:1;overflow:auto"></div>
      </div>
      <div id="emp-fiche" class="duo-fiche" style="flex:1;min-width:0;background:var(--ivoire)"></div>
    </div>`;

  majListeEmplacements();
  const fiche = $('#emp-fiche');
  if (!EMP_SEL) {
    fiche.innerHTML = `<p class="muted" style="padding:26px">${liste.length
      ? 'Aucun emplacement dans ce filtre.'
      : 'Aucun emplacement. « Nouvel emplacement » crée le premier.'}</p>`;
    return;
  }
  fiche.innerHTML = '<p class="muted" style="padding:26px">Chargement…</p>';
  try { fiche.innerHTML = await empFiche(EMP_SEL); }
  catch (err) { fiche.innerHTML = `<p class="form-error" style="margin:26px">${esc(err.message)}</p>`; }
}

window.formEmplacement = async () => {
  const types = await typesEmplacement();
  openDrawer(`
    <h2>Nouvel emplacement</h2>
    <form id="f-emp" class="form-grid" style="margin-top:14px">
      <label>Numéro *<input name="numero" required></label>
      <label>Secteur<input name="secteur"></label>
      <label class="full">Type
        <input name="type" list="liste-types-emp" autocomplete="off" placeholder="MH 2 chambres, chalet, parcelle nue…">
      </label>
      ${datalistTypesEmp(types)}
      <label>Loyer de base TTC (€)<input name="loyer_base" type="number" step="0.01"></label>
      <label>Coord. X (carte)<input name="coord_x" type="number" step="1"></label>
      <label>Coord. Y (carte)<input name="coord_y" type="number" step="1"></label>
      <div class="full"><button class="btn btn-primary btn-block">Créer l'emplacement</button></div>
    </form>`);
  $('#f-emp').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    for (const k of ['loyer_base', 'coord_x', 'coord_y']) body[k] = body[k] === '' ? undefined : Number(body[k]);
    for (const k in body) if (body[k] === '' || body[k] === undefined) delete body[k];
    try { await api('/api/emplacements', { method: 'POST', body }); closeDrawer(); toast('Emplacement créé'); route(); }
    catch (err) { toast(err.message, true); }
  });
};

/* ---------- Contrats (ecran dedie) ----------
   Les contrats vivaient au fond de la fiche resident. Ici, la seule
   question qui compte : lesquels reclament une action. */
let CTR_SEL = null;
let CTR_FILTRE = 'tous';
let CTR_Q = '';
let CTR_CACHE = { contrats: [], res: {}, emp: {} };

const CTR_AMBRE = '#7A5A22';
const CTR_J = 86400000;
const ctrJours = (d) => (d ? Math.floor((new Date(d) - new Date()) / CTR_J) : null);

/* Un contrat « en attente » est emis mais pas signe : c'est le seul
   etat ou l'action attend quelqu'un d'autre que nous. */
const ctrAEnvoyer = (c) => c.statut === 'emis' && c.signature?.statut !== 'envoye';
const ctrEnAttente = (c) => !['signe', 'brouillon', 'annule'].includes(c.statut) && !ctrAEnvoyer(c);
// « émis » ne disait pas si le résident avait reçu le contrat.
const ctrStatut = (c) => (ctrAEnvoyer(c) ? 'à envoyer' : c.statut === 'emis' ? 'en attente de signature' : lib(c.statut));
const ctrBadge = (c) => (c.statut === 'signe' ? 'reglee' : c.statut === 'brouillon' || ctrAEnvoyer(c) ? 'brouillon' : 'emise');
const ctrSuivi = (c) => (c.statut === 'emis' && c.signature?.statut === 'envoye'
  ? `Envoyé le ${dfr(c.signature.date_envoi)}${c.signature.dernier_rappel ? ` · dernier rappel le ${dfr(c.signature.dernier_rappel)}` : ' · rappel tous les 7 jours'}` : '');
function ctrActionsEmis(c, principal = 'ghost') {
  if (c.statut !== 'emis') return '';
  const doc = c.signature;
  return (doc?.statut === 'envoye'
    ? `<button class="btn btn-${principal} btn-sm" data-act="renvoyerSignature" data-a1="${doc.id}" title="Renvoyer l’e-mail et la notification maintenant">Relancer</button>`
    : `<button class="btn btn-ghost btn-sm" data-act="supprimerContrat" data-a1="${c.id}" data-a2="${esc(c.numero || '')}" data-a3="1">Supprimer</button>
       ${doc?.zones ? `<button class="btn btn-${principal} btn-sm" data-act="envoyerSignature" data-a1="${doc.id}" title="Les zones sont placées : envoyer au résident">Envoyer au résident</button>`
    : `<button class="btn btn-${principal} btn-sm" data-act="contratVersSignature" data-a1="${c.id}" title="Signature électronique par e-mail">Envoyer en signature</button>`}`);
}

function ctrEtat(c) {
  if (c.statut === 'brouillon') return { txt: 'Brouillon', col: CTR_AMBRE, rang: 3 };
  if (c.statut === 'annule') return { txt: 'Annulé', col: 'var(--brume)', rang: 5 };
  const j = ctrJours(c.date_fin);
  if (c.date_fin && j < 0) return { txt: 'Échu le ' + dfr(c.date_fin), col: 'var(--rouge)', rang: 0 };
  if (ctrAEnvoyer(c)) return { txt: 'À envoyer', col: CTR_AMBRE, rang: 1 };
  if (ctrEnAttente(c)) return { txt: 'En attente de signature', col: CTR_AMBRE, rang: 1 };
  if (c.date_fin && j <= 60) return { txt: `Fin dans ${j} j`, col: CTR_AMBRE, rang: 2 };
  return { txt: 'Signé', col: 'var(--sapin)', rang: 4 };
}

const ctrEur = (n) => (Math.abs(Number(n || 0)) < 0.005 ? '—' : eur(n));
const ctrNom = (c) => CTR_CACHE.res[c.resident_id] || 'Résident supprimé';

const CTR_FILTRES = [
  ['tous', 'Tous', (c) => c.statut !== 'annule'],
  ['renouveler', 'À renouveler', (c) => {
    if (['brouillon', 'annule'].includes(c.statut) || !c.date_fin) return false;
    return ctrJours(c.date_fin) <= 60;
  }],
  ['envoyer', 'À envoyer', (c) => ctrAEnvoyer(c)],
  ['attente', 'En attente', (c) => ctrEnAttente(c)],
  ['signes', 'Signés', (c) => c.statut === 'signe'],
  ['brouillons', 'Brouillons', (c) => c.statut === 'brouillon'],
];

function ctrVisibles() {
  const f = (CTR_FILTRES.find((x) => x[0] === CTR_FILTRE) || CTR_FILTRES[0])[2];
  const q = CTR_Q.trim().toLowerCase();
  return CTR_CACHE.contrats.filter((c) => {
    if (!f(c)) return false;
    if (!q) return true;
    return `${c.numero || ''} ${ctrNom(c)}`.toLowerCase().includes(q);
  });
}

function ctrLigneListe(c) {
  const e = ctrEtat(c);
  const sel = c.id === CTR_SEL;
  return `
    <div data-act="ouvrirContrat" data-a1="${c.id}"
         style="display:flex;align-items:center;gap:12px;padding:0 18px;height:62px;cursor:pointer;
                border-bottom:1px solid var(--hairline);
                background:${sel ? 'var(--sapin-pale)' : 'transparent'};
                box-shadow:${sel ? 'inset 3px 0 0 var(--sapin)' : 'none'}">
      <div style="min-width:0;flex:1">
        <div style="font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${esc(ctrNom(c))}</div>
        <div class="muted" style="font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${esc(c.numero || 'sans numéro')}${c.date_fin ? ' · fin ' + dfr(c.date_fin) : ''}</div>
      </div>
      <div style="text-align:right;flex:none">
        <div style="font-size:13.5px;font-variant-numeric:tabular-nums">${ctrEur(c.montant_mensuel)}</div>
        <div style="font-size:11.5px;font-weight:600;margin-top:2px;color:${e.col}">${e.txt}</div>
      </div>
    </div>`;
}

function majListeContrats() {
  const box = $('#ctr-liste');
  if (!box) return;
  const v = ctrVisibles();
  box.innerHTML = v.length ? v.map(ctrLigneListe).join('')
    : '<p class="muted" style="padding:18px">Aucun contrat ne correspond.</p>';
  const n = $('#ctr-compte');
  if (n) n.textContent = v.length + (v.length > 1 ? ' contrats' : ' contrat');
}

window.ouvrirContrat = (id) => { CTR_SEL = id; vueContrats(); };
window.filtrerContrats = (k) => { CTR_FILTRE = k; CTR_SEL = null; vueContrats(); };
window.chercherContrats = (v) => { CTR_Q = v; majListeContrats(); };

function ctrFiche(c) {
  const e = ctrEtat(c);
  const nom = ctrNom(c);
  const emp = CTR_CACHE.emp[c.resident_id];
  const brouillon = c.statut === 'brouillon';
  const signe = c.statut === 'signe';

  const boutons = [];
  if (brouillon) {
    boutons.push(`<button class="btn btn-ghost btn-sm" data-act="supprimerContrat" data-a1="${c.id}" data-a2="${esc(c.numero || '')}">Supprimer</button>`);
    boutons.push(`<button class="btn btn-primary btn-sm" data-act="regenererContrat" data-a1="${c.id}">Réessayer le PDF</button>`);
  } else {
    boutons.push(`<button class="btn btn-ghost btn-sm" data-act="telechargerContrat" data-a1="${c.id}">PDF</button>`);
    if (!signe) {
      boutons.push(`<button class="btn btn-ghost btn-sm" data-act="signerContratPapier" data-a1="${c.id}">Signé (papier)</button>`);
      boutons.push(ctrActionsEmis(c, 'primary'));
    } else if (c.date_fin && ctrJours(c.date_fin) <= 60) {
      boutons.push(`<button class="btn btn-primary btn-sm" data-act="renouvelerContrat" data-a1="${c.id}">Renouveler</button>`);
    }
  }

  const infos = [
    ['Période', `${c.date_debut ? dfr(c.date_debut) : '—'} → ${c.date_fin ? dfr(c.date_fin) : 'illimité'}`],
    ['Loyer mensuel', ctrEur(c.montant_mensuel)],
    ['Emplacement', emp ? esc(emp) : '<span class="muted">non rattaché</span>'],
    ['Statut', `<span class="badge ${ctrBadge(c)}">${esc(ctrStatut(c))}</span>`],
    ['Signature', signe
      ? 'signé' + (c.date_signature ? ' le ' + dfr(c.date_signature) : '')
      : brouillon
        ? '<span style="color:' + CTR_AMBRE + '">PDF non généré</span>'
        : `<span style="color:${CTR_AMBRE}">${ctrAEnvoyer(c) ? 'pas encore envoyé au résident' : esc(ctrSuivi(c) || 'en attente du résident')}</span>`],
  ];

  return `
    <div style="background:var(--carte);border-bottom:1px solid var(--hairline);padding:22px 26px 18px;
                display:flex;align-items:flex-start;gap:18px;flex-wrap:wrap">
      <div style="flex:1;min-width:220px">
        <h1 style="margin:0;font-size:24px;line-height:1.15">${esc(c.numero || 'Brouillon')}</h1>
        <div class="muted" style="font-size:13.5px;margin-top:4px">
          ${esc(nom)}${emp ? ' · emplacement ' + esc(emp) : ''}
        </div>
        <div style="display:flex;gap:7px;margin-top:11px;flex-wrap:wrap">
          <span style="font-size:12.5px;font-weight:600;padding:3px 9px;border-radius:var(--r-s);
                       background:${e.col === 'var(--rouge)' ? 'var(--rouge-pale)' : e.col === 'var(--sapin)' ? 'var(--sapin-pale)' : 'var(--laiton-pale)'};
                       color:${e.col}">${e.txt}</span>
        </div>
      </div>
      <div style="flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:5px">
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">${boutons.join('')}</div>
        ${brouillon
  ? '<div class="muted" style="font-size:12px">Un brouillon est un contrat dont le PDF n\'a pas abouti.</div>'
  : signe ? '' : '<div class="muted" style="font-size:12px">La signature papier accepte un scan, facultatif.</div>'}
      </div>
    </div>

    <div style="padding:20px 26px;display:flex;flex-direction:column;gap:16px">
      <div class="card" style="padding:0;overflow:hidden">
        ${infos.map(([k, v]) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;
                      padding:8px 18px;min-height:46px;border-bottom:1px solid var(--hairline)">
            <span class="muted" style="font-size:13px">${k}</span>
            <span style="font-size:13.5px;text-align:right">${v}</span>
          </div>`).join('')}
      </div>
      <div class="card" style="padding:0;overflow:hidden">
        <div style="padding:13px 18px;border-bottom:1px solid var(--hairline);display:flex;
                    align-items:center;justify-content:space-between;gap:12px">
          <div style="font-size:14px;font-weight:600">Résident</div>
          ${c.resident_id ? `<button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/residents/${c.resident_id}">Ouvrir la fiche</button>` : ''}
        </div>
        <div style="padding:16px 18px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap">
          <div style="font-size:15px;font-weight:600">${esc(nom)}</div>
          ${c.resident_id ? `<button class="btn btn-ghost btn-sm" data-act="nouveauContrat" data-a1="${c.resident_id}">Nouveau contrat</button>` : ''}
        </div>
      </div>
    </div>`;
}

async function vueContrats() {
  const [ctrD, resD, empD] = await Promise.all([
    api('/api/contrats'),
    api('/api/residents').catch(() => ({ residents: [] })),
    api('/api/emplacements').catch(() => ({ emplacements: [] })),
  ]);
  const res = {}; const emp = {};
  const numEmp = {};
  (empD.emplacements || []).forEach((x) => { numEmp[x.id] = x.numero; });
  (resD.residents || []).forEach((r) => {
    res[r.id] = `${r.prenom ? r.prenom + ' ' : ''}${r.nom || ''}`.trim() || '—';
    if (r.emplacement_id && numEmp[r.emplacement_id]) emp[r.id] = numEmp[r.emplacement_id];
  });

  /* Tri par urgence : ce qui reclame une action remonte. A rang egal,
     la fin la plus proche d'abord. */
  const liste = (ctrD.contrats || []).slice().sort((a, b) => {
    const ra = ctrEtat(a).rang; const rb = ctrEtat(b).rang;
    if (ra !== rb) return ra - rb;
    const ja = a.date_fin ? new Date(a.date_fin).getTime() : Infinity;
    const jb = b.date_fin ? new Date(b.date_fin).getTime() : Infinity;
    return ja - jb;
  });
  CTR_CACHE = { contrats: liste, res, emp };

  const visibles = ctrVisibles();
  if (CTR_SEL && !liste.some((c) => c.id === CTR_SEL)) CTR_SEL = null;
  if (!CTR_SEL && visibles.length) CTR_SEL = visibles[0].id;

  const compte = (k) => liste.filter((CTR_FILTRES.find((x) => x[0] === k) || CTR_FILTRES[0])[2]).length;
  const puces = CTR_FILTRES.map(([k, l]) => {
    const on = k === CTR_FILTRE;
    return `<button data-act="filtrerContrats" data-a1="${k}"
      style="padding:4px 11px;border-radius:20px;font-size:12.5px;cursor:pointer;font-family:inherit;
             border:1px solid ${on ? 'var(--nuit)' : 'var(--hairline)'};
             background:${on ? 'var(--nuit)' : 'transparent'};color:${on ? 'var(--ivoire)' : '#5D6E66'};
             font-weight:${on ? '600' : '400'}">${l} ${compte(k)}</button>`;
  }).join('');

  const urgents = compte('renouveler');
  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Contrats</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">
        ${compte('tous')} contrat${compte('tous') > 1 ? 's' : ''} en cours${urgents ? ' · ' + urgents + ' à renouveler' : ''}${compte('attente') ? ' · ' + compte('attente') + ' en attente de signature' : ''}
      </div></div>
      <button class="btn btn-ghost" data-act="allerA" data-a1="#/residents"
              title="Un contrat se crée depuis la fiche du résident">Créer depuis un résident</button></div>

    <div class="card duo" style="padding:0;overflow:hidden;display:flex;align-items:stretch;min-height:560px">
      <div class="duo-liste" style="width:380px;flex:none;border-right:1px solid var(--hairline);display:flex;flex-direction:column;min-width:0">
        <div style="padding:16px 18px 13px;border-bottom:1px solid var(--hairline);display:flex;flex-direction:column;gap:11px">
          <input id="ctr-q" data-act="chercherContrats" data-evt="input" data-a1="@value"
                 placeholder="Numéro, résident" value="${esc(CTR_Q)}" style="width:100%">
          <div style="display:flex;gap:6px;flex-wrap:wrap">${puces}</div>
          <div id="ctr-compte" class="muted" style="font-size:12px"></div>
        </div>
        <div id="ctr-liste" style="flex:1;overflow:auto"></div>
      </div>
      <div id="ctr-fiche" class="duo-fiche" style="flex:1;min-width:0;background:var(--ivoire)"></div>
    </div>`;

  majListeContrats();
  const fiche = $('#ctr-fiche');
  const c = liste.find((x) => x.id === CTR_SEL);
  fiche.innerHTML = c ? ctrFiche(c)
    : `<p class="muted" style="padding:26px">${liste.length
      ? 'Aucun contrat dans ce filtre.'
      : 'Aucun contrat. Ouvrez la fiche d\'un résident et utilisez « Nouveau contrat ».'}</p>`;
}

/* ---------- Factures ---------- */
/* ---------- Factures : liste + fiche ----------
   L'etat de l'ecran (facture ouverte, filtre, recherche) vit ici et
   non dans l'URL : on revient sur la meme facture apres un
   encaissement, qui passe par route(). */
let FAC_SEL = null;
let FAC_FILTRE = 'toutes';
let FAC_Q = '';
let FAC_CACHE = { factures: [], noms: {} };

const FAC_FILTRES = [
  ['toutes', 'Toutes', () => true],
  ['impayees', 'Impayées', (f) => ['emise', 'partielle', 'en_retard'].includes(f.statut) && facReste(f) > 0.005],
  ['brouillons', 'Brouillons', (f) => f.statut === 'brouillon'],
  ['reglees', 'Réglées', (f) => f.statut === 'reglee'],
];

// Une facture annulee par un avoir, un avoir ou un brouillon ne doivent rien.
const facReste = (f) => (['avoir', 'annulee', 'brouillon'].includes(f.statut) ? 0
  : Math.round((Number(f.total_ttc || 0) - Number(f.montant_regle || 0)) * 100) / 100);
/* Un montant nul s'ecrit « — » : le mur de zeros comptables donne
   l'impression que rien n'est calcule. */
const facEur = (n) => (Math.abs(Number(n || 0)) < 0.005 ? '—' : eur(n));

function facEtat(f) {
  if (f.statut === 'brouillon') return { txt: 'Brouillon', col: 'var(--brume)', cls: 'gris' };
  if (f.statut === 'avoir') return { txt: 'Avoir', col: 'var(--brume)', cls: 'gris' };
  if (f.statut === 'annulee') return { txt: 'Annulée', col: 'var(--brume)', cls: 'gris' };
  if (facReste(f) > 0.005) {
    if (f.statut === 'en_retard') return { txt: 'En retard', col: 'var(--rouge)', cls: 'rouge' };
    if (Number(f.montant_regle || 0) > 0.005) return { txt: 'Partiellement réglée', col: '#7A4E08', cls: 'ambre' };
    return { txt: 'À payer', col: '#7A4E08', cls: 'ambre' };
  }
  return { txt: 'Réglée', col: 'var(--sapin)', cls: 'vert' };
}

function facVisibles() {
  const f = (FAC_FILTRES.find((x) => x[0] === FAC_FILTRE) || FAC_FILTRES[0])[2];
  const q = FAC_Q.trim().toLowerCase();
  return FAC_CACHE.factures.filter((x) => {
    if (!f(x)) return false;
    if (!q) return true;
    return (String(x.numero || '') + ' ' + (FAC_CACHE.noms[x.resident_id] || '') + ' '
      + String(x.periode || '')).toLowerCase().includes(q);
  });
}

function facLigneListe(f) {
  const e = facEtat(f);
  const sel = f.id === FAC_SEL;
  return `
    <div data-act="ouvrirFacture" data-a1="${f.id}"
         style="display:flex;align-items:center;gap:12px;padding:0 18px;height:62px;cursor:pointer;
                border-bottom:1px solid var(--hairline);
                background:${sel ? 'var(--sapin-pale)' : 'transparent'};
                box-shadow:${sel ? 'inset 3px 0 0 var(--sapin)' : 'none'}">
      <div style="min-width:0;flex:1">
        <div style="font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${esc(FAC_CACHE.noms[f.resident_id] || 'Résident supprimé')}</div>
        <div style="font-size:12.5px;color:var(--brume);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${esc(f.numero || 'brouillon')}${f.periode ? ' · ' + esc(periodeLisible(f.periode)) : ''}</div>
      </div>
      <div style="text-align:right;flex:none">
        <div style="font-variant-numeric:tabular-nums;font-size:14px">${eur(f.total_ttc)}</div>
        <div style="font-size:11.5px;font-weight:600;margin-top:2px;color:${e.col}">${e.txt}</div>
      </div>
    </div>`;
}

function majListeFactures() {
  const box = $('#fac-liste');
  if (!box) return;
  const v = facVisibles();
  box.innerHTML = v.length
    ? v.map(facLigneListe).join('')
    : `<p class="muted" style="padding:18px">Aucune facture ne correspond.</p>`;
  const c = $('#fac-compte');
  if (c) c.textContent = v.length + (v.length > 1 ? ' factures' : ' facture');
}

window.ouvrirFacture = (id) => { FAC_SEL = id; vueFactures(); };
window.filtrerFactures = (k) => { FAC_FILTRE = k; FAC_SEL = null; vueFactures(); };
window.chercherFactures = (v) => { FAC_Q = v; majListeFactures(); };

async function facFiche(id) {
  const { facture: f } = await api('/api/factures/' + id);
  const { reglements } = await api('/api/reglements?resident_id=' + f.resident_id + exQSand())
    .catch(() => ({ reglements: [] }));

  const reste = facReste(f);
  const e = facEtat(f);
  const nom = FAC_CACHE.noms[f.resident_id] || 'Résident supprimé';
  const brouillon = f.statut === 'brouillon';
  const fige = ['avoir', 'annulee'].includes(f.statut);

  /* Le montant d'une ligne : le TTC stocke est la source de verite ;
     a defaut on le rededuit, comme le fait le PDF. */
  const ligneTtc = (l) => {
    const q = Number(l.quantite || 1);
    if (l.montant_ttc != null) return Number(l.montant_ttc);
    if (l.total_ttc != null) return Number(l.total_ttc);
    if (l.pu_ttc != null) return Number(l.pu_ttc) * q;
    return Number(l.pu_ht || 0) * q * (1 + Number(l.taux_tva || 0) / 100);
  };
  const pu = (l) => {
    const q = Number(l.quantite || 1) || 1;
    return l.pu_ttc != null ? Number(l.pu_ttc) : ligneTtc(l) / q;
  };

  const postes = (f.lignes || []).map((l) => `
    <div style="display:grid;grid-template-columns:1fr 68px 96px 108px;gap:12px;align-items:center;
                padding:0 18px;height:52px;border-bottom:1px solid var(--hairline)">
      <div style="font-size:13.5px;min-width:0">${esc(l.designation || '—')}</div>
      <div style="text-align:right;font-size:13px;color:var(--brume);font-variant-numeric:tabular-nums">${Number(l.quantite || 1)}</div>
      <div style="text-align:right;font-size:13px;color:var(--brume);font-variant-numeric:tabular-nums">${eur(pu(l))}</div>
      <div style="text-align:right;font-size:14px;font-variant-numeric:tabular-nums">${eur(ligneTtc(l))}</div>
    </div>`).join('') || '<p class="muted" style="padding:16px 18px;margin:0">Aucune ligne.</p>';

  /* Suivi : ce qui est arrive a cette facture, du plus recent au plus
     ancien. Les reglements sont lus dans leurs affectations : un
     encaissement peut couvrir plusieurs factures. */
  const suivi = [];
  for (const g of (reglements || [])) {
    for (const a of (g.affectations || [])) {
      if (!a || a.facture_id !== f.id) continue;
      suivi.push({ d: g.date_reglement, txt: `Règlement ${lib(g.mode) || esc(g.mode)} — ${eur(a.montant)}${g.reference ? ' · réf. ' + esc(g.reference) : ''}` });
    }
  }
  if (f.date_emission) suivi.push({ d: f.date_emission, txt: brouillon ? 'Brouillon créé' : f.statut === 'avoir' ? 'Avoir émis' : 'Facture émise' });
  // le lien entre une facture annulee et son avoir, dans les deux sens
  const avoirDe = (FAC_CACHE.factures || []).find((x) => x.avoir_de === f.id);
  if (avoirDe) suivi.push({ d: avoirDe.date_emission, txt: `Annulée par l\u2019avoir <a href="#" data-act="ouvrirFacture" data-a1="${avoirDe.id}">${esc(avoirDe.numero)}</a>` });
  const origine = f.avoir_de ? (FAC_CACHE.factures || []).find((x) => x.id === f.avoir_de) : null;
  if (origine) suivi.push({ d: f.date_emission, txt: `Annule la facture <a href="#" data-act="ouvrirFacture" data-a1="${origine.id}">${esc(origine.numero)}</a>` });
  suivi.sort((a, b) => String(b.d).localeCompare(String(a.d)));

  const boutons = [];
  if (brouillon) {
    boutons.push(`<button class="btn btn-ghost btn-sm" data-act="editerLignesFacture" data-a1="${f.id}">Modifier les lignes</button>`);
    boutons.push(`<button class="btn btn-ghost btn-sm" data-act="supprimerBrouillon" data-a1="${f.id}">Supprimer</button>`);
    boutons.push(`<button class="btn btn-primary btn-sm" data-act="emettreFacture" data-a1="${f.id}">Émettre</button>`);
  } else {
    boutons.push(`<button class="btn btn-ghost btn-sm" data-act="pdfFacture" data-a1="${f.id}">PDF</button>`);
    if (!fige) boutons.push(`<button class="btn btn-ghost btn-sm" data-act="emailFacture" data-a1="${f.id}">E-mail</button>`);
    if (!fige) boutons.push(`<button class="btn btn-ghost btn-sm" data-act="faireAvoir" data-a1="${f.id}">Avoir</button>`);
    if (!fige && reste > 0.005) {
      boutons.push(`<button class="btn btn-primary btn-sm" data-act="encaisserFacture" data-a1="${f.id}" data-a2="${f.resident_id}" data-a3="${reste}" data-num="3">Encaisser</button>`);
    }
  }

  return `
    <div style="background:var(--carte);border-bottom:1px solid var(--hairline);padding:22px 26px 18px;
                display:flex;align-items:flex-start;gap:18px;flex-wrap:wrap">
      <div style="flex:1;min-width:240px">
        <h1 style="margin:0;font-size:24px;line-height:1.15">${esc(f.numero || 'Brouillon')}</h1>
        <div class="muted" style="font-size:13.5px;margin-top:4px">
          ${esc(nom)}${f.periode ? ' · ' + esc(periodeLisible(f.periode)) : ''} · ${brouillon ? 'créé' : 'émise'} le ${dfr(f.date_emission)}
        </div>
        <div style="display:flex;gap:7px;margin-top:11px;flex-wrap:wrap">
          <span class="etiq ${e.cls}">${e.txt}</span>
        </div>
      </div>
      <div style="flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:5px">
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">${boutons.join('')}</div>
        ${!brouillon && reste > 0.005
  ? '<div class="muted" style="font-size:12px">Le lettrage se fait tout seul.</div>'
  : brouillon ? '<div class="muted" style="font-size:12px">L\'émission attribue le numéro définitif.</div>' : ''}
      </div>
    </div>

    <div style="padding:20px 26px;display:flex;flex-direction:column;gap:16px">
      <div class="card" style="padding:0;overflow:hidden">
        <div style="display:grid;grid-template-columns:1fr 68px 96px 108px;gap:12px;padding:10px 18px;
                    border-bottom:1px solid var(--hairline);font-size:12.5px;font-weight:500;
                    color:var(--brume)">
          <div>Poste</div><div style="text-align:right">Qté</div>
          <div style="text-align:right">PU</div><div style="text-align:right">Total</div>
        </div>
        ${postes}
        <div style="padding:14px 18px;display:flex;flex-direction:column;gap:6px;align-items:flex-end">
          <div style="display:flex;gap:26px;font-size:13px;color:var(--brume)"><span>Total HT</span><span style="font-variant-numeric:tabular-nums;min-width:92px;text-align:right">${eur(f.total_ht)}</span></div>
          <div style="display:flex;gap:26px;font-size:13px;color:var(--brume)"><span>TVA</span><span style="font-variant-numeric:tabular-nums;min-width:92px;text-align:right">${eur(f.total_tva)}</span></div>
          <div style="display:flex;gap:26px;font-size:15px;font-weight:600;align-items:baseline"><span>Total TTC</span><span style="font-variant-numeric:tabular-nums;min-width:92px;text-align:right;font-size:19px">${eur(f.total_ttc)}</span></div>
${fige || brouillon ? '' : `
          <div style="display:flex;gap:26px;font-size:13px;color:var(--brume)"><span>Déjà réglé</span><span style="font-variant-numeric:tabular-nums;min-width:92px;text-align:right">${facEur(f.montant_regle)}</span></div>
          <div style="display:flex;gap:26px;font-size:13px;font-weight:600;color:${reste > 0.005 ? 'var(--rouge)' : 'var(--sapin)'}"><span>Reste dû</span><span style="font-variant-numeric:tabular-nums;min-width:92px;text-align:right">${facEur(reste)}</span>`}
</div>
        </div>
      </div>

      <div class="card" style="padding:0;overflow:hidden">
        <div style="padding:13px 18px;border-bottom:1px solid var(--hairline);font-size:14px;font-weight:600">Suivi</div>
        ${suivi.length ? suivi.map((s) => `
          <div style="display:grid;grid-template-columns:92px 1fr;gap:14px;align-items:center;
                      padding:0 18px;height:46px;border-bottom:1px solid var(--hairline)">
            <div style="font-size:12.5px;color:var(--brume);font-variant-numeric:tabular-nums">${dfr(s.d)}</div>
            <div style="font-size:13.5px">${s.txt}</div>
          </div>`).join('')
  : '<p class="muted" style="padding:16px 18px;margin:0">Rien à signaler pour l\'instant.</p>'}
      </div>
    </div>`;
}

async function vueFactures() {
  const mois = new Date().toISOString().slice(0, 7);
  const [{ factures }, resD] = await Promise.all([
    api('/api/factures' + exQS()),
    api('/api/residents').catch(() => ({ residents: [] })),
  ]);
  const noms = {};
  for (const r of (resD.residents || [])) {
    noms[r.id] = `${r.prenom ? r.prenom + ' ' : ''}${r.nom || ''}`.trim() || '—';
  }
  FAC_CACHE = { factures: factures || [], noms };

  const visibles = facVisibles();
  if (FAC_SEL && !FAC_CACHE.factures.some((f) => f.id === FAC_SEL)) FAC_SEL = null;
  if (!FAC_SEL && visibles.length) FAC_SEL = visibles[0].id;

  const compte = (k) => FAC_CACHE.factures.filter((FAC_FILTRES.find((x) => x[0] === k) || FAC_FILTRES[0])[2]).length;
  const puces = FAC_FILTRES.map(([k, l]) => {
    const n = compte(k);
    const on = k === FAC_FILTRE;
    return `<button data-act="filtrerFactures" data-a1="${k}"
      style="padding:4px 11px;border-radius:20px;font-size:12.5px;cursor:pointer;font-family:inherit;
             ${on ? 'background:var(--nuit);color:var(--ivoire);border:1px solid var(--nuit);font-weight:600'
  : 'background:transparent;color:#5D6E66;border:1px solid var(--hairline)'}">${l} ${n}</button>`;
  }).join('');

  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Factures</h1></div>
      <div class="toolbar">
        <input id="fac-periode" type="month" value="${mois}">
        <button class="btn btn-ghost" data-act="formFacture">Nouvelle facture</button>
        <button class="btn btn-primary" data-act="runFacturation">Générer la facturation du mois</button>
      </div></div>

    <div class="card duo" style="padding:0;overflow:hidden;display:flex;align-items:stretch;min-height:560px">
      <div class="duo-liste" style="width:380px;flex:none;border-right:1px solid var(--hairline);display:flex;flex-direction:column;min-width:0">
        <div style="padding:16px 18px 13px;border-bottom:1px solid var(--hairline);display:flex;flex-direction:column;gap:11px">
          <input id="fac-q" data-act="chercherFactures" data-evt="input" data-a1="@value"
                 placeholder="Numéro, résident, période" value="${esc(FAC_Q)}" style="width:100%">
          <div style="display:flex;gap:6px;flex-wrap:wrap">${puces}</div>
          <div id="fac-compte" class="muted" style="font-size:12px">${visibles.length} facture${visibles.length > 1 ? 's' : ''}</div>
        </div>
        <div id="fac-liste" style="flex:1;overflow:auto"></div>
      </div>
      <div id="fac-fiche" class="duo-fiche" style="flex:1;min-width:0;background:var(--ivoire)"></div>
    </div>`;

  majListeFactures();
  const fiche = $('#fac-fiche');
  if (!FAC_SEL) {
    fiche.innerHTML = `<p class="muted" style="padding:26px">${FAC_CACHE.factures.length
      ? 'Aucune facture dans ce filtre.'
      : 'Aucune facture. « Générer la facturation du mois » crée les brouillons du mois pour tous les résidents.'}</p>`;
    return;
  }
  fiche.innerHTML = '<p class="muted" style="padding:26px">Chargement…</p>';
  try { fiche.innerHTML = await facFiche(FAC_SEL); }
  catch (err) { fiche.innerHTML = `<p class="form-error" style="margin:26px">${esc(err.message)}</p>`; }
}

/* ---------- Messagerie (boîte de réception) ---------- */
/* ---------- Messagerie : conversations + fil ----------
   La conversation ouverte vit ici : on revient sur le meme fil apres
   un envoi, qui passe par un rechargement du fil seul. */
let MSG_SEL = null;
let MSG_FILTRE = 'toutes';
let MSG_Q = '';
let MSG_CACHE = { conversations: [] };

const MSG_FILTRES = [
  ['toutes', 'Toutes', () => true],
  ['nonlus', 'Non lus', (c) => c.non_lus > 0],
];

const msgQuand = (d) => {
  const t = new Date(d);
  const jours = Math.floor((Date.now() - t.getTime()) / 86400000);
  if (jours < 1) return t.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (jours < 7) return t.toLocaleDateString('fr-FR', { weekday: 'short' });
  return t.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
};

function msgVisibles() {
  const f = (MSG_FILTRES.find((x) => x[0] === MSG_FILTRE) || MSG_FILTRES[0])[2];
  const q = MSG_Q.trim().toLowerCase();
  return MSG_CACHE.conversations.filter((c) => {
    if (!f(c)) return false;
    if (!q) return true;
    return `${c.resident_nom} ${c.dernier_message.corps}`.toLowerCase().includes(q);
  });
}

function msgLigneConv(c) {
  const sel = c.resident_id === MSG_SEL;
  const nonLu = c.non_lus > 0;
  return `
    <div data-act="ouvrirConversation" data-a1="${c.resident_id}"
         style="display:flex;align-items:center;gap:12px;padding:0 18px;height:70px;cursor:pointer;
                border-bottom:1px solid var(--hairline);
                background:${sel ? 'var(--sapin-pale)' : 'transparent'};
                box-shadow:${sel ? 'inset 3px 0 0 var(--sapin)' : 'none'}">
      <div style="min-width:0;flex:1">
        <div style="font-size:14px;font-weight:${nonLu ? '700' : '600'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${esc(c.resident_nom)}</div>
        <div style="font-size:12.5px;color:${nonLu ? '#3C4E47' : 'var(--brume)'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${c.dernier_message.auteur === 'camping' ? '<span class="muted">Vous : </span>' : ''}${esc(c.dernier_message.corps)}</div>
      </div>
      <div style="flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:5px">
        <span class="muted" style="font-size:11.5px">${msgQuand(c.dernier_message.date)}</span>
        ${nonLu ? `<span style="min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--sapin);
                     color:var(--ivoire);font-size:11px;font-weight:600;display:flex;align-items:center;
                     justify-content:center">${c.non_lus}</span>` : ''}
      </div>
    </div>`;
}

function majListeConversations() {
  const box = $('#msg-liste');
  if (!box) return;
  const v = msgVisibles();
  box.innerHTML = v.length ? v.map(msgLigneConv).join('')
    : '<p class="muted" style="padding:18px">Aucune conversation ne correspond.</p>';
}

window.filtrerMessagerie = (k) => { MSG_FILTRE = k; MSG_SEL = null; vueMessagerie(); };
window.chercherMessagerie = (v) => { MSG_Q = v; majListeConversations(); };

/* Appelee aussi depuis le tableau de bord, les impayes et les
   notifications : elle ouvre la conversation dans la messagerie. */
window.ouvrirConversation = (residentId) => {
  MSG_SEL = residentId;
  const dansMessagerie = (location.hash || '').indexOf('#/messagerie') === 0;
  if (dansMessagerie) { majListeConversations(); chargerFil(); }
  else location.hash = '#/messagerie';
};

function msgBulle(m) {
  const moi = m.auteur === 'camping';
  return `
    <div style="display:flex;justify-content:${moi ? 'flex-end' : 'flex-start'}">
      <div style="max-width:74%;padding:10px 14px;border-radius:var(--r-m, 14px);
                  background:${moi ? 'var(--sapin)' : 'var(--carte)'};
                  color:${moi ? 'var(--ivoire)' : 'inherit'};
                  border:1px solid ${moi ? 'var(--sapin)' : 'var(--hairline)'}">
        <div style="font-size:13.5px;line-height:1.5;white-space:pre-wrap">${esc(m.corps || '')}</div>
        <div style="font-size:11px;margin-top:5px;opacity:.72;text-align:right">
          ${new Date(m.created_at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
        </div>
      </div>
    </div>`;
}

async function chargerFil() {
  const box = $('#msg-fiche');
  if (!box) return;
  const conv = MSG_CACHE.conversations.find((c) => c.resident_id === MSG_SEL);
  if (!MSG_SEL) {
    box.innerHTML = `<p class="muted" style="padding:26px">${MSG_CACHE.conversations.length
      ? 'Choisissez une conversation.'
      : 'Aucune conversation. Les échanges apparaissent ici dès qu\'un client écrit depuis son portail, ou que vous écrivez à un résident.'}</p>`;
    return;
  }
  box.innerHTML = '<p class="muted" style="padding:26px">Chargement…</p>';
  let messages = [];
  try { ({ messages } = await api('/api/messages?resident_id=' + MSG_SEL)); }
  catch (err) { box.innerHTML = `<p class="form-error" style="margin:26px">${esc(err.message)}</p>`; return; }

  box.innerHTML = `
    <div style="height:100%;display:flex;flex-direction:column;min-height:0">
      <div style="background:var(--carte);border-bottom:1px solid var(--hairline);padding:16px 22px;
                  display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap">
        <div style="min-width:0">
          <div style="font-size:17px;font-weight:600">${esc(conv ? conv.resident_nom : 'Résident')}</div>
          <div class="muted" style="font-size:12.5px;margin-top:2px">${messages.length} message${messages.length > 1 ? 's' : ''}</div>
        </div>
        <button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/residents/${MSG_SEL}">Ouvrir la fiche</button>
      </div>

      <div id="msg-fil" style="flex:1;overflow:auto;padding:20px 22px;display:flex;flex-direction:column;gap:10px">
        ${messages.length ? messages.map(msgBulle).join('')
  : '<p class="muted" style="margin:0">Aucun message dans ce fil.</p>'}
      </div>

      <form id="msg-form" data-act="envoyerMessageFil" data-evt="submit" data-a1="${MSG_SEL}"
            style="border-top:1px solid var(--hairline);background:var(--carte);padding:14px 22px;
                   display:flex;gap:10px;align-items:flex-end">
        <textarea id="msg-corps" rows="2" placeholder="Écrire à ${esc(conv ? conv.resident_nom : 'ce résident')}…"
                  style="flex:1;resize:vertical;min-height:44px"></textarea>
        <button class="btn btn-primary" type="submit">Envoyer</button>
      </form>
      <div class="muted" style="padding:0 22px 12px;font-size:12px;background:var(--carte)">
        Le résident reçoit une notification et un e-mail.
      </div>
    </div>`;

  const fil = $('#msg-fil');
  if (fil) fil.scrollTop = fil.scrollHeight;
  /* La lecture du fil marque les messages lus cote serveur : le badge
     de la barre laterale doit suivre. */
  if (typeof majBadgeMessagerie === 'function') majBadgeMessagerie();
  if (conv && conv.non_lus) {
    conv.non_lus = 0;
    majListeConversations();
  }
}

window.envoyerMessageFil = async (residentId) => {
  const zone = $('#msg-corps');
  const corps = zone ? zone.value.trim() : '';
  if (!corps) { if (zone) zone.focus(); return; }
  const bouton = $('#msg-form') ? $('#msg-form').querySelector('button[type="submit"]') : null;
  if (bouton) { bouton.disabled = true; bouton.textContent = 'Envoi…'; }
  try {
    await api('/api/messages', { method: 'POST', body: { resident_id: residentId, corps } });
    if (zone) zone.value = '';
    /* La liste doit refleter le nouveau dernier message : on recharge
       les deux, sans quitter la conversation. */
    await vueMessagerie();
  } catch (err) {
    toast(err.message, true);
    if (bouton) { bouton.disabled = false; bouton.textContent = 'Envoyer'; }
  }
};

async function vueMessagerie() {
  const { conversations } = await api('/api/messages/conversations')
    .catch(() => ({ conversations: null }));

  if (conversations === null) {
    $('#main').innerHTML = `
      <div class="page-head"><div><h1>Messagerie</h1></div></div>
      <p class="form-error">Table « messages » absente — exécutez la migration db/11_echanges_carte_suivi.sql dans Supabase.</p>`;
    return;
  }

  MSG_CACHE = { conversations };
  const nonLus = conversations.reduce((s, c) => s + (c.non_lus || 0), 0);
  const avecNonLus = conversations.filter((c) => c.non_lus > 0).length;

  /* Non lus d'abord : c'est ce qui attend une reponse. A egalite, le
     message le plus recent. */
  conversations.sort((a, b) => {
    if ((b.non_lus > 0) !== (a.non_lus > 0)) return (b.non_lus > 0) ? 1 : -1;
    return String(b.dernier_message.date).localeCompare(String(a.dernier_message.date));
  });

  const visibles = msgVisibles();
  if (MSG_SEL && !conversations.some((c) => c.resident_id === MSG_SEL)) MSG_SEL = null;
  if (!MSG_SEL && visibles.length) MSG_SEL = visibles[0].resident_id;

  const compte = (k) => conversations.filter((MSG_FILTRES.find((x) => x[0] === k) || MSG_FILTRES[0])[2]).length;
  const puces = MSG_FILTRES.map(([k, l]) => {
    const on = k === MSG_FILTRE;
    return `<button data-act="filtrerMessagerie" data-a1="${k}"
      style="padding:4px 11px;border-radius:20px;font-size:12.5px;cursor:pointer;font-family:inherit;
             border:1px solid ${on ? 'var(--nuit)' : 'var(--hairline)'};
             background:${on ? 'var(--nuit)' : 'transparent'};color:${on ? 'var(--ivoire)' : '#5D6E66'};
             font-weight:${on ? '600' : '400'}">${l} ${compte(k)}</button>`;
  }).join('');

  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Messagerie</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">
        ${conversations.length} conversation${conversations.length > 1 ? 's' : ''}${nonLus ? ` · ${nonLus} message${nonLus > 1 ? 's' : ''} non lu${nonLus > 1 ? 's' : ''} chez ${avecNonLus} résident${avecNonLus > 1 ? 's' : ''}` : ' · tout est lu'}
      </div></div>
      <div class="toolbar">
        ${/* Le vert plein va a l'action courante. Ecrire a un resident se fait
             tous les jours ; diffuser a tout le camping quelques fois par an,
             et ne se rattrape pas. */ ''}
        <button class="btn btn-ghost" data-act="messageGroupe">Faire une annonce</button>
        <button class="btn btn-primary" data-act="messageRapide">Message à un résident</button>
      </div></div>

    <div class="card duo" style="padding:0;overflow:hidden;display:flex;align-items:stretch;height:620px">
      <div class="duo-liste" style="width:380px;flex:none;border-right:1px solid var(--hairline);display:flex;flex-direction:column;min-width:0">
        <div style="padding:16px 18px 13px;border-bottom:1px solid var(--hairline);display:flex;flex-direction:column;gap:11px">
          <input id="msg-q" data-act="chercherMessagerie" data-evt="input" data-a1="@value"
                 placeholder="Résident, contenu du message" value="${esc(MSG_Q)}" style="width:100%">
          <div style="display:flex;gap:6px;flex-wrap:wrap">${puces}</div>
        </div>
        <div id="msg-liste" style="flex:1;overflow:auto"></div>
      </div>
      <div id="msg-fiche" class="duo-fiche" style="flex:1;min-width:0;background:var(--ivoire);display:flex;flex-direction:column;min-height:0"></div>
    </div>`;

  majListeConversations();
  await chargerFil();
}

/* ---------- E-mails du camping (boîte OVH, routes/emails.js) ---------- */
const EM_DOSSIERS = [['reception', 'Réception'], ['envoyes', 'Envoyés'], ['indesirables', 'Indésirables'], ['corbeille', 'Corbeille']];
let EM = { compte: null, dossier: 'reception', q: '', emails: [], residents: {}, suite: null, total: 0, sel: null, email: null, demande: 0 };

const emNom = (p) => (p ? (p.nom || p.adresse) : '—');
function emDate(iso, long = false) {
  if (!iso) return '';
  const d = new Date(iso);
  if (long) return d.toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: d.getFullYear() === new Date().getFullYear() ? undefined : '2-digit' });
}
const emTaille = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round((n || 0) / 1024))} Ko`);
const emResident = (p, residents) => {
  const r = p && residents[p.adresse];
  return r ? `<a class="etiq vert" href="#/residents/${r.id}">${r.emplacement ? esc(r.emplacement) + ' · ' : ''}${esc(r.nom)}</a>` : '';
};

async function vueEmails() {
  const { compte, migration } = await api('/api/emails/compte');
  EM = { compte, dossier: 'reception', q: '', emails: [], residents: {}, suite: null, total: 0, sel: null, email: null, demande: EM.demande + 1 };
  const tete = (actions, sous) => `<div class="page-head"><div><h1>E-mails</h1><div class="muted" style="font-size:13.5px;margin-top:4px">${sous}</div></div><div class="toolbar">${actions}</div></div>`;
  if (!compte || compte.statut === 'erreur') {
    const refus = compte && compte.statut === 'erreur';
    $('#main').innerHTML = tete('', refus ? esc(compte.adresse) : 'La boîte e-mail du camping, dans Locamp.') + `<div class="card" style="max-width:640px">
      <h2>${refus ? 'La boîte est à reconnecter' : 'Connecter la boîte du camping'}</h2>
      ${migration ? '<p class="form-error">La base n’est pas prête : exécutez db/30_emails_campings.sql dans Supabase.</p>'
        : `<p style="margin:0 0 14px">${refus ? 'OVH refuse le mot de passe enregistré. Il a peut-être été changé.'
          : 'Lisez et envoyez les e-mails de l’adresse OVH du camping sans quitter Locamp. Les e-mails restent chez OVH : vous les retrouvez aussi dans votre messagerie habituelle.'}</p>
        ${MES_DROITS.admin ? `<button class="btn btn-primary" data-act="reglerEmails">${refus ? 'Reconnecter' : 'Connecter la boîte'}</button>` : '<p class="muted">Demandez à un administrateur du camping de la connecter.</p>'}`}</div>`;
    return;
  }
  $('#main').innerHTML = tete(`${MES_DROITS.admin ? '<button class="btn btn-ghost" data-act="reglerEmails">Régler la boîte</button>' : ''}
      <button class="btn btn-primary" data-act="ecrireEmail">Nouvel e-mail</button>`, `${esc(compte.adresse)}<span id="em-nonlus"></span>`)
    + `${compte.envoi_ok ? '' : `<div class="card em-alerte"><span>La lecture fonctionne, mais l’envoi n’a pas pu être vérifié.</span>${MES_DROITS.admin ? '<button class="btn btn-ghost btn-sm" data-act="essaiEnvoiEmails">Réessayer</button>' : ''}</div>`}
    <div class="card em" id="em">
      <div class="em-gauche">
        <div class="em-outils">
          <form data-act="chercherEmails" data-evt="submit"><input type="search" id="em-q" placeholder="Chercher un e-mail" aria-label="Chercher un e-mail" autocomplete="off"></form>
          <div class="em-dossiers">${EM_DOSSIERS.map(([k, l]) => `<button data-act="dossierEmails" data-a1="${k}" class="${k === EM.dossier ? 'on' : ''}">${l}</button>`).join('')}</div>
        </div>
        <div id="em-liste" class="em-liste"></div>
      </div>
      <div id="em-lecture" class="em-lecture"></div>
    </div>`;
  emLecture();
  $('#em-q').addEventListener('search', () => { if (!$('#em-q').value && EM.q) window.chercherEmails(); });
  await emCharger();
  emNonLus();
}

async function emNonLus() {
  try {
    const { total } = await api('/api/emails/non-lus');
    const n = $('#em-nonlus'); if (n) n.textContent = total ? ` · ${total} non lu${total > 1 ? 's' : ''}` : ' · tout est lu';
  } catch { /* facultatif */ }
}

async function emCharger(plus = false) {
  const liste = $('#em-liste');
  if (!liste) return;
  const demande = ++EM.demande;   // une réponse en retard n'écrase pas la suivante
  if (!plus) liste.innerHTML = '<p class="muted em-vide">Chargement…</p>';
  try {
    const qs = new URLSearchParams({ dossier: EM.dossier, ...(EM.q ? { q: EM.q } : {}), ...(plus && EM.suite ? { avant: EM.suite } : {}) });
    const r = await api('/api/emails?' + qs);
    if (demande !== EM.demande) return;
    EM.emails = plus ? [...EM.emails, ...r.emails] : r.emails;
    EM.residents = { ...(plus ? EM.residents : {}), ...r.residents };
    EM.suite = r.suite; EM.total = r.total;
    emListe();
  } catch (e) {
    if (demande !== EM.demande || !$('#em-liste')) return;
    if (plus) { toast(e.message, true); emListe(); return; }
    $('#em-liste').innerHTML = `<p class="form-error em-vide">${esc(e.message)}</p><p class="em-vide"><button class="btn btn-ghost btn-sm" data-act="rechargerEmails">Réessayer</button></p>`;
  }
}

function emListe() {
  const envoyes = EM.dossier === 'envoyes';
  const box = $('#em-liste'); if (!box) return;
  box.innerHTML = EM.emails.length ? EM.emails.map((m) => {
    const p = envoyes ? m.a[0] : m.de;
    const r = p && EM.residents[p.adresse];
    return `<button class="em-ligne${m.lu ? '' : ' nonlu'}${m.uid === EM.sel ? ' on' : ''}" data-act="ouvrirEmail" data-a1="${m.uid}">
      <span class="em-l1"><span class="em-qui">${envoyes ? 'À ' : ''}${esc(r ? r.nom : emNom(p))}${envoyes && m.a.length > 1 ? ` +${m.a.length - 1}` : ''}</span><span class="em-quand">${emDate(m.date)}</span></span>
      <span class="em-objet">${m.lu ? '' : '<span class="em-point" aria-label="Non lu"></span>'}${esc(m.objet || '(sans objet)')}</span>
      ${r || m.piece_jointe || m.repondu ? `<span class="em-infos">${[r && r.emplacement ? 'Parcelle ' + esc(r.emplacement) : r ? 'Résident' : '', m.piece_jointe ? 'Pièce jointe' : '', m.repondu ? 'Répondu' : ''].filter(Boolean).join(' · ')}</span>` : ''}
    </button>`;
  }).join('') + (EM.suite ? '<p class="em-vide"><button class="btn btn-ghost btn-sm" data-act="plusEmails">Voir plus</button></p>' : '')
    : `<p class="muted em-vide">${EM.q ? 'Aucun e-mail trouvé.' : 'Aucun e-mail.'}</p>`;
}

window.dossierEmails = (d) => {
  EM.dossier = d; EM.sel = null; EM.email = null;
  document.querySelectorAll('.em-dossiers button').forEach((b) => b.classList.toggle('on', b.dataset.a1 === d));
  emLecture(); emCharger();
};
window.chercherEmails = () => { EM.q = $('#em-q').value.trim(); EM.sel = null; EM.email = null; emLecture(); emCharger(); };
window.rechargerEmails = () => emCharger();
window.plusEmails = () => emCharger(true);
window.fermerEmail = () => { EM.sel = null; EM.email = null; emLecture(); emListe(); };

window.ouvrirEmail = async (uid) => {
  uid = Number(uid);
  EM.sel = uid; EM.email = null;
  const dossier = EM.dossier;
  emListe(); emLecture();
  try {
    const { email, residents } = await api(`/api/emails/${dossier}/${uid}`);
    if (EM.sel !== uid || EM.dossier !== dossier) return;
    EM.email = email; Object.assign(EM.residents, residents);
    const l = EM.emails.find((m) => m.uid === uid);
    if (l && !l.lu) { l.lu = true; emNonLus(); }
    emListe(); emLecture();
  } catch (e) {
    if (EM.sel !== uid) return;
    toast(e.message, true); window.fermerEmail();
  }
};

/* Le contenu d'un e-mail vient de n'importe qui : il s'affiche dans un cadre
   isolé, sans scripts ni formulaires, et sans charger d'images extérieures
   (elles servent souvent à savoir si l'e-mail a été ouvert). */
function emCadre(html) {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.title = 'Contenu de l’e-mail';
  f.className = 'em-cadre';
  const taille = () => { try { f.style.height = Math.min(20000, f.contentDocument.documentElement.scrollHeight + 4) + 'px'; } catch { /* cadre fermé */ } };
  f.addEventListener('load', () => {
    try {
      f.contentDocument.querySelectorAll('a[href], area[href]').forEach((a) => {
        if (!/^(https?:|mailto:|tel:)/i.test(a.getAttribute('href').trim())) { a.removeAttribute('href'); return; }
        a.target = '_blank'; a.rel = 'noopener noreferrer';
      });
    } catch { /* cadre fermé */ }
    taille(); setTimeout(taille, 400);
  });
  f.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
    <meta name="viewport" content="width=device-width"><style>body{margin:0;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b2420;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${html}</body></html>`;
  return f;
}

function emLecture() {
  const box = $('#em-lecture'); if (!box) return;
  $('#em').classList.toggle('lecture', !!EM.sel);
  const m = EM.email;
  if (!m) { box.innerHTML = `<p class="muted em-vide">${EM.sel ? 'Ouverture…' : 'Choisissez un e-mail pour le lire.'}</p>`; return; }
  const qui = m.dossier === 'envoyes' ? m.a[0] : m.de;
  const autres = [...m.a, ...m.cc].filter((p) => p.adresse !== EM.compte.adresse);
  box.innerHTML = `
    <div class="em-barre"><button class="btn btn-ghost btn-sm em-retour" data-act="fermerEmail">← Liste</button>
      <button class="btn btn-primary btn-sm" data-act="repondreEmail">Répondre</button>
      ${m.dossier !== 'envoyes' && autres.length ? '<button class="btn btn-ghost btn-sm" data-act="repondreEmail" data-a1="tous">Répondre à tous</button>' : ''}
      ${m.dossier === 'envoyes' ? '' : '<button class="btn btn-ghost btn-sm" data-act="nonLuEmail">Marquer non lu</button>'}
      ${m.dossier === 'corbeille' || m.dossier === 'indesirables' ? '<button class="btn btn-ghost btn-sm" data-act="deplacerEmail" data-a1="reception">Remettre en réception</button>' : ''}
      ${m.dossier === 'corbeille' ? '' : '<button class="btn btn-ghost btn-sm" data-act="deplacerEmail" data-a1="corbeille">Corbeille</button>'}</div>
    <h2 class="em-titre">${esc(m.objet || '(sans objet)')}</h2>
    <div class="em-entete"><div><strong>${esc(emNom(m.de))}</strong>${m.de && m.de.nom ? ` <span class="muted">${esc(m.de.adresse)}</span>` : ''} ${emResident(qui, EM.residents)}</div>
      <div class="muted">À ${m.a.map((p) => esc(emNom(p))).join(', ') || '—'}${m.cc.length ? ` · Copie : ${m.cc.map((p) => esc(emNom(p))).join(', ')}` : ''}</div>
      <div class="muted">${esc(emDate(m.date, true))}</div></div>
    ${m.pieces.length ? `<div class="em-pieces">${m.pieces.map((p) => `<button class="btn btn-ghost btn-sm" data-act="pieceEmail" data-a1="${p.n}" data-num="1">${esc(p.nom)} <span class="muted">${emTaille(p.taille)}</span></button>`).join('')}</div>` : ''}
    <div id="em-corps"></div>`;
  if (m.html) {
    if (/<img[^>]+src\s*=\s*["']?https?:/i.test(m.html)) $('#em-corps').innerHTML = '<p class="muted" style="font-size:12.5px;margin:0 0 10px">Les images venues d’Internet sont masquées, pour votre confidentialité.</p>';
    $('#em-corps').appendChild(emCadre(m.html));
  } else { const d = document.createElement('div'); d.className = 'em-texte'; d.textContent = m.texte || '(message vide)'; $('#em-corps').appendChild(d); }
}

window.pieceEmail = (n) => {
  const m = EM.email; const p = m && m.pieces.find((x) => x.n === Number(n));
  if (p) return telechargerExport(`/api/emails/${m.dossier}/${m.uid}/pieces/${p.n}`, p.nom);
};
window.nonLuEmail = async () => {
  const m = EM.email; if (!m) return;
  try {
    await api(`/api/emails/${m.dossier}/${m.uid}/lu`, { method: 'POST', body: { lu: false } });
    const l = EM.emails.find((x) => x.uid === m.uid); if (l) l.lu = false;
    window.fermerEmail(); emNonLus();
  } catch (e) { toast(e.message, true); }
};
window.deplacerEmail = async (vers) => {
  const m = EM.email; if (!m) return;
  try {
    await api(`/api/emails/${m.dossier}/${m.uid}/deplacer`, { method: 'POST', body: { vers } });
    EM.emails = EM.emails.filter((x) => x.uid !== m.uid);
    toast(vers === 'corbeille' ? 'E-mail mis à la corbeille' : 'E-mail remis en réception');
    window.fermerEmail(); emNonLus();
  } catch (e) { toast(e.message, true); }
};

window.repondreEmail = (tous) => {
  const m = EM.email; if (!m) return;
  const envoye = m.dossier === 'envoyes';
  const a = envoye ? m.a : [m.repondre_a].filter(Boolean);
  const pris = new Set([EM.compte.adresse, ...a.map((p) => p.adresse)]);
  const cc = tous === 'tous' ? [...m.a, ...m.cc].filter((p) => !pris.has(p.adresse)) : [];
  let texte = m.texte;
  if (!texte && m.html) texte = new DOMParser().parseFromString(m.html, 'text/html').body.textContent.replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
  window.ecrireEmail({ a: a.map((p) => p.adresse).join(', '), cc: cc.map((p) => p.adresse).join(', '),
    objet: /^re\s*:/i.test(m.objet) ? m.objet : `Re: ${m.objet}`, origine: { dossier: m.dossier, uid: m.uid },
    corps: `\n\n\nLe ${emDate(m.date, true)}, ${emNom(m.de)} a écrit :\n${String(texte || '').split('\n').map((l) => '> ' + l).join('\n')}` });
};

window.ecrireEmail = (o) => {
  const v = (o && o.a !== undefined) ? o : { a: '', cc: '', objet: '', corps: '', origine: null };
  openDrawer(`<h2>${v.origine ? 'Répondre' : 'Nouvel e-mail'}</h2>
    <form id="f-email" class="form-grid" style="margin-top:14px">
      <div class="full muted" style="font-size:13px">De : ${esc(EM.compte.nom ? `${EM.compte.nom} (${EM.compte.adresse})` : EM.compte.adresse)}</div>
      <label class="full">À *<input name="a" required list="em-dest" autocomplete="off" autocapitalize="none" value="${esc(v.a)}" placeholder="Nom d’un résident ou adresse e-mail"></label>
      <datalist id="em-dest"></datalist>
      <label class="full">Copie<input name="cc" autocomplete="off" autocapitalize="none" value="${esc(v.cc)}" placeholder="Facultatif, séparer par des virgules"></label>
      <label class="full">Objet<input name="objet" maxlength="250" value="${esc(v.objet)}"></label>
      <label class="full">Message<textarea name="corps" rows="12" style="width:100%;resize:vertical"></textarea></label>
      <label class="full">Pièces jointes<input type="file" name="fichiers" multiple></label>
      <div class="full"><button class="btn btn-primary btn-block" id="em-envoyer">Envoyer</button></div>
    </form>`);
  const f = $('#f-email');
  f.corps.value = v.corps;
  if (v.origine) { f.corps.focus(); f.corps.setSelectionRange(0, 0); f.corps.scrollTop = 0; } else f.a.focus();
  api('/api/emails/destinataires').then(({ destinataires }) => {
    const d = $('#em-dest'); if (d) d.innerHTML = destinataires.map((r) => `<option value="${esc(`${r.nom.replace(/[<>,;]/g, ' ')} <${r.adresse}>`)}">`).join('');
  }).catch(() => {});
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const objet = f.objet.value.trim();
    if (!objet && !await askConfirm('Envoyer cet e-mail sans objet ?', { titre: 'Sans objet', ok: 'Envoyer' })) return;
    const fd = new FormData();
    fd.append('a', f.a.value); fd.append('cc', f.cc.value); fd.append('objet', objet); fd.append('corps', f.corps.value);
    if (v.origine) { fd.append('dossier', v.origine.dossier); fd.append('uid', v.origine.uid); }
    [...f.fichiers.files].forEach((x) => fd.append('fichiers', x));
    const btn = $('#em-envoyer'); btn.disabled = true; btn.textContent = 'Envoi…';
    try {
      const r = await api('/api/emails/envoyer', { method: 'POST', body: fd });
      closeDrawer(); toast(r.copie ? 'E-mail envoyé' : 'E-mail envoyé, mais sans copie dans Envoyés');
      if (v.origine) { const l = EM.emails.find((x) => x.uid === v.origine.uid && EM.dossier === v.origine.dossier); if (l) { l.repondu = true; emListe(); } }
      if (EM.dossier === 'envoyes') emCharger();
    } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Envoyer'; }
  });
};

window.reglerEmails = () => {
  const c = EM.compte;
  openDrawer(`<h2>Boîte e-mail du camping</h2>
    <form id="f-boite" class="form-grid" style="margin-top:14px" autocomplete="off">
      <label class="full">Adresse e-mail OVH *<input name="adresse" type="email" required autocapitalize="none" value="${esc(c?.adresse || '')}" placeholder="contact@votre-camping.fr"></label>
      <label class="full">Mot de passe de cette adresse *<input name="mot_de_passe" type="password" required autocomplete="new-password"></label>
      <p class="full muted" style="font-size:13px;margin:0">Celui que vous utilisez pour lire vos e-mails, pas celui de votre espace client OVH. Il est enregistré chiffré et n’est jamais affiché.</p>
      <label class="full">Nom affiché aux destinataires<input name="nom" maxlength="120" value="${esc(c?.nom || (CAMPINGS.find((x) => x.camping_id === ACTIVE_CAMPING) || {}).nom || '')}"></label>
      <details class="full"${c && c.serveur !== 'ssl0.ovh.net' ? ' open' : ''}><summary>Offre Email Pro ou Exchange</summary>
        <label style="margin-top:10px">Serveur<input name="serveur" autocapitalize="none" value="${esc(c?.serveur || 'ssl0.ovh.net')}"></label>
        <p class="muted" style="font-size:13px">Laissez ssl0.ovh.net pour une adresse OVH classique. Sinon, le nom est dans votre espace client OVH, par exemple pro1.mail.ovh.net.</p></details>
      <div class="full"><button class="btn btn-primary btn-block" id="boite-ok">Vérifier et connecter</button></div>
      ${c ? '<div class="full"><button type="button" class="btn btn-ghost btn-block" data-act="deconnecterEmails">Déconnecter cette boîte</button></div>' : ''}
    </form>`);
  $('#f-boite').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#boite-ok'); btn.disabled = true; btn.textContent = 'Vérification…';
    try {
      const { compte } = await api('/api/emails/compte', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) });
      closeDrawer(); toast(compte.envoi_ok ? 'Boîte connectée' : 'Boîte connectée en lecture ; envoi à vérifier'); route();
    } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Vérifier et connecter'; }
  });
};
window.deconnecterEmails = async () => {
  if (!await askConfirm('Déconnecter cette boîte de Locamp ? Vos e-mails restent chez OVH.', { titre: 'Déconnecter la boîte', ok: 'Déconnecter' })) return;
  try { await api('/api/emails/compte', { method: 'DELETE' }); closeDrawer(); toast('Boîte déconnectée'); route(); }
  catch (e) { toast(e.message, true); }
};
window.essaiEnvoiEmails = async () => {
  try {
    const { envoi_ok } = await api('/api/emails/compte/essai-envoi', { method: 'POST' });
    toast(envoi_ok ? 'L’envoi fonctionne' : 'L’envoi est toujours bloqué. Il l’est sur l’offre gratuite de Render, qui héberge Locamp.', !envoi_ok);
    if (envoi_ok) route();
  } catch (e) { toast(e.message, true); }
};

/* ---------- Compteurs (tournée de relevés) ---------- */
let COMPTEUR_TYPE = 'elec';   // fluide affiché : 'elec' | 'eau'

/* ---------- Compteurs : la tournee de saisie ----------
   Un ecran de frappe, pas de lecture : l'etat qui compte est
   « lesquels restent a relever » et « ou est le curseur ». */
let CPT_FILTRE = 'restants';
let CPT_Q = '';
let CPT_FOCUS = null;      // emplacement a re-focaliser apres un releve
let CPT_CACHE = { emps: [], unite: '', prix: 0, tva: 0, prixOk: false };

const CPT_AMBRE = '#7A5A22';
const CPT_MOIS = 31 * 86400000;

function cptEtat(e) {
  if (!e.dernier_releve) return { cle: 'jamais', txt: 'Jamais relevé', col: CPT_AMBRE };
  const vieux = new Date(e.dernier_releve.date_releve) < new Date(Date.now() - CPT_MOIS);
  if (vieux) return { cle: 'retard', txt: 'Relevé le ' + dfr(e.dernier_releve.date_releve), col: 'var(--rouge)' };
  return { cle: 'ok', txt: 'Relevé le ' + dfr(e.dernier_releve.date_releve), col: 'var(--brume)' };
}

const CPT_FILTRES = [
  ['restants', 'À relever', (e) => cptEtat(e).cle !== 'ok'],
  ['tous', 'Tous', () => true],
  ['jamais', 'Jamais relevés', (e) => cptEtat(e).cle === 'jamais'],
  ['ok', 'À jour', (e) => cptEtat(e).cle === 'ok'],
];

function cptVisibles() {
  const f = (CPT_FILTRES.find((x) => x[0] === CPT_FILTRE) || CPT_FILTRES[0])[2];
  const q = CPT_Q.trim().toLowerCase();
  return CPT_CACHE.emps.filter((e) => {
    if (!f(e)) return false;
    if (!q) return true;
    const r = e.resident ? `${e.resident.prenom || ''} ${e.resident.nom || ''}` : '';
    return `${e.numero || ''} ${e.secteur || ''} ${r}`.toLowerCase().includes(q);
  });
}

/* Le nombre saisi, tolerant a la virgule francaise. */
function cptVal(v) {
  const n = Number(String(v == null ? '' : v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/* Apercu pendant la frappe : la conso et son montant, ou l'alerte si
   l'index recule. C'est le seul moment ou une faute de frappe se
   rattrape sans effacer une charge. */
window.apercuConso = (empId) => {
  const input = $('#idx-' + empId);
  const cible = $('#cs-' + empId);
  if (!input || !cible) return;
  const e = CPT_CACHE.emps.find((x) => x.id === empId);
  const U = CPT_CACHE.unite;
  const v = cptVal(input.value);
  if (v == null || input.value === '') { cible.innerHTML = ''; return; }
  const ancien = e && e.dernier_releve ? Number(e.dernier_releve.index_kwh) : null;
  if (ancien == null) {
    cible.innerHTML = `<span class="muted">index initial — aucune charge créée</span>`;
    return;
  }
  if (v < ancien) {
    cible.innerHTML = `<span style="color:var(--rouge);font-weight:600">inférieur à ${ancien} — vérifiez</span>`;
    return;
  }
  const conso = Math.round((v - ancien) * 100) / 100;
  const montant = CPT_CACHE.prixOk ? conso * Number(CPT_CACHE.prix) : null;
  cible.innerHTML = `<span style="color:#3C4E47">${conso} ${U}</span>`
    + (montant != null ? ` <span class="muted">· ${eur(montant)}</span>` : '');
};

window.filtrerCompteurs = (k) => { CPT_FILTRE = k; vueCompteurs(); };
window.chercherCompteurs = (v) => { CPT_Q = v; vueCompteurs(); };

/* Apres un releve, le curseur va au compteur suivant qui en attend un :
   une tournee se tape sans quitter le clavier. */
window.apresReleve = (empId) => {
  const v = cptVisibles();
  const i = v.findIndex((x) => x.id === empId);
  const suivant = v.slice(i + 1).find((x) => cptEtat(x).cle !== 'ok') || v[i + 1];
  CPT_FOCUS = suivant ? suivant.id : null;
  route();
};

function cptLigne(e) {
  const et = cptEtat(e);
  const U = CPT_CACHE.unite;
  const ancien = e.dernier_releve ? Number(e.dernier_releve.index_kwh) : null;
  const derConso = e.dernier_releve && e.dernier_releve.conso_kwh != null
    ? Number(e.dernier_releve.conso_kwh) : null;
  return `
    <tr>
      <td style="padding:7px 12px;white-space:nowrap">
        <strong>${esc(e.numero)}</strong>${e.secteur ? ` <span class="muted">· ${esc(e.secteur)}</span>` : ''}
      </td>
      <td style="padding:7px 12px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
        ${e.resident ? esc(`${e.resident.prenom || ''} ${e.resident.nom || ''}`.trim()) : '<span class="muted">libre</span>'}
      </td>
      <td style="padding:7px 12px;font-size:12.5px;color:${et.col};white-space:nowrap">${et.txt}</td>
      <td class="right" style="padding:7px 12px;font-variant-numeric:tabular-nums;white-space:nowrap">
        ${ancien != null ? ancien : '<span class="muted">—</span>'}
        ${derConso != null ? `<div class="muted" style="font-size:11.5px">dernière : ${derConso} ${U}</div>` : ''}
      </td>
      <td style="padding:7px 12px">
        <form data-act="releverCompteur" data-evt="submit" data-a1="${e.id}"
              style="display:flex;align-items:center;gap:8px;justify-content:flex-end">
          <input type="number" step="0.01" min="0" id="idx-${e.id}"
                 data-act="apercuConso" data-evt="input" data-a1="${e.id}"
                 placeholder="${ancien != null ? ancien : 'index initial'}"
                 style="width:124px;text-align:right">
          <button class="btn btn-primary btn-sm" type="submit">Relever</button>
        </form>
        <div id="cs-${e.id}" style="text-align:right;font-size:12px;margin-top:3px;min-height:15px"></div>
      </td>
    </tr>`;
}

async function vueCompteurs() {
  const t = COMPTEUR_TYPE;
  const d = await api('/api/compteurs?type=' + t);
  d.emplacements.sort((a, b) => String(a.numero || '')
    .localeCompare(String(b.numero || ''), 'fr', { numeric: true, sensitivity: 'base' }));
  window._tourneeData = d.emplacements;
  window._tourneeUnite = d.unite;
  window._tourneeType = t;

  const prixOk = d.prix != null && d.prix > 0;
  const U = d.unite;
  CPT_CACHE = { emps: d.emplacements, unite: U, prix: d.prix || 0, tva: d.taux_tva, prixOk };

  const compte = (k) => d.emplacements.filter((CPT_FILTRES.find((x) => x[0] === k) || CPT_FILTRES[0])[2]).length;
  const total = d.emplacements.length;
  const faits = compte('ok');
  const pc = total ? Math.round((faits / total) * 100) : 0;

  /* Un prix se saisit a quatre decimales : eur() arrondirait a deux et
     afficherait 0,39 € pour 0,3912 €. */
  const prixTexte = Number(d.prix || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

  const puces = CPT_FILTRES.map(([k, l]) => {
    const on = k === CPT_FILTRE;
    return `<button data-act="filtrerCompteurs" data-a1="${k}"
      style="padding:4px 11px;border-radius:20px;font-size:12.5px;cursor:pointer;font-family:inherit;
             border:1px solid ${on ? 'var(--nuit)' : 'var(--hairline)'};
             background:${on ? 'var(--nuit)' : 'transparent'};color:${on ? 'var(--ivoire)' : '#5D6E66'};
             font-weight:${on ? '600' : '400'}">${l} ${compte(k)}</button>`;
  }).join('');

  const visibles = cptVisibles();

  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Compteurs</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">
        ${prixOk ? `Prix du ${U} : <strong>${prixTexte} € TTC</strong> · TVA ${d.taux_tva} %`
  : `<span style="color:${CPT_AMBRE}">prix du ${U} non configuré</span>`}
      </div></div>
      <div class="toolbar">
        <button class="btn btn-ghost" data-act="imprimerTournee" title="Feuille papier pour relever sur le terrain">Feuille de tournée</button>
      </div></div>

    <div class="fiche-tabs" style="margin-bottom:14px">
      <button class="fiche-tab ${t === 'elec' ? 'active' : ''}" data-act="switchCompteurType" data-a1="elec">Électricité (kWh)</button>
      <button class="fiche-tab ${t === 'eau' ? 'active' : ''}" data-act="switchCompteurType" data-a1="eau">Eau (m³)</button>
    </div>

    ${prixOk ? '' : `<p style="margin:0 0 14px;padding:11px 14px;border-radius:var(--r-s);
        background:var(--laiton-pale);border:1px solid rgba(185,138,60,.28);color:${CPT_AMBRE};font-size:13.5px;line-height:1.5">
        — Prix du ${U} non configuré. Les relevés sont bien enregistrés, mais aucune charge n\u2019est créée sur les fiches résidents.
        <a href="#/parametres" style="color:inherit;font-weight:600">Renseigner le prix dans Paramètres → Énergie &amp; eau</a>.</p>`}

    <div class="card bandeau" style="display:flex;padding:0;margin-bottom:14px">
      <div style="flex:1;padding:13px 18px">
        <div style="font-size:13px;font-weight:500;color:var(--brume)">Tournée</div>
        <div style="font-size:22px;margin-top:5px;font-variant-numeric:tabular-nums">${faits} / ${total}</div>
        <div style="height:5px;border-radius:4px;background:var(--hairline);margin-top:9px;overflow:hidden;display:flex">
          <div style="width:${pc}%;background:var(--sapin)"></div>
        </div>
      </div>
      <div style="flex:1;padding:13px 18px;border-left:1px solid var(--hairline)">
        <div style="font-size:13px;font-weight:500;color:var(--brume)">Jamais relevés</div>
        <div style="font-size:22px;margin-top:5px;font-variant-numeric:tabular-nums;${compte('jamais') ? 'color:' + CPT_AMBRE : ''}">${compte('jamais') || '—'}</div>
        <div class="muted" style="font-size:12px;margin-top:2px">compteurs à initialiser</div>
      </div>
      <div style="flex:1;padding:13px 18px;border-left:1px solid var(--hairline)">
        <div style="font-size:13px;font-weight:500;color:var(--brume)">En retard</div>
        <div style="font-size:22px;margin-top:5px;font-variant-numeric:tabular-nums;${compte('restants') - compte('jamais') ? 'color:var(--rouge);font-weight:600' : ''}">${(compte('restants') - compte('jamais')) || '—'}</div>
        <div class="muted" style="font-size:12px;margin-top:2px">dernier relevé de plus d'un mois</div>
      </div>
      <div style="flex:1;padding:13px 18px;border-left:1px solid var(--hairline)">
        <div style="font-size:13px;font-weight:500;color:var(--brume)">Prix du ${U}</div>
        <div style="font-size:22px;margin-top:5px;font-variant-numeric:tabular-nums">${prixOk ? prixTexte + ' €' : '—'}</div>
        <div class="muted" style="font-size:12px;margin-top:2px">${prixOk ? 'TVA ' + d.taux_tva + ' %' : 'à renseigner'}</div>
      </div>
    </div>

    <div style="display:flex;gap:7px;flex-wrap:wrap;align-items:center;margin-bottom:12px">
      ${puces}
      <input id="cpt-q" data-act="chercherCompteurs" data-evt="change" data-a1="@value"
             placeholder="Emplacement, secteur, résident" value="${esc(CPT_Q)}"
             style="margin-left:auto;min-width:240px">
    </div>

    <div class="card" style="padding:0;overflow:hidden">
      <table>
        <thead><tr>
          <th style="padding:10px 12px">Empl.</th>
          <th style="padding:10px 12px">Résident</th>
          <th style="padding:10px 12px">État</th>
          <th class="right" style="padding:10px 12px">Index actuel</th>
          <th class="right" style="padding:10px 12px">Nouvel index</th>
        </tr></thead>
        <tbody>${visibles.map(cptLigne).join('')
  || `<tr><td colspan="5" class="muted" style="padding:18px">${total ? 'Aucun compteur dans ce filtre.' : 'Aucun emplacement.'}</td></tr>`}</tbody>
      </table>
    </div>
    <p class="muted" style="margin-top:12px;font-size:12.5px">Entrée enregistre et passe au compteur suivant. Un relevé crée une charge « en cours » sur la fiche du résident (conso × prix du ${U}) — à facturer depuis sa fiche. Chaque fluide a sa propre série d\u2019index.</p>`;

  /* Le curseur reprend la ou la tournee s'est arretee. */
  const cible = CPT_FOCUS ? $('#idx-' + CPT_FOCUS) : null;
  CPT_FOCUS = null;
  if (cible) cible.focus();
}

window.switchCompteurType = (t) => { COMPTEUR_TYPE = t === 'eau' ? 'eau' : 'elec'; vueCompteurs(); };

window.releverCompteur = async (empId) => {
  const input = $('#idx-' + empId);
  const v = input.value;
  if (v === '' || Number(v) < 0) { toast('Saisis le nouvel index', true); input.focus(); return; }
  try {
    const r = await api('/api/compteurs/releve', { method: 'POST', body: { emplacement_id: empId, index_kwh: Number(v), type: COMPTEUR_TYPE } });
    if (r.alerte) toast(r.alerte, true);
    else if (r.prestation) toast(`Relevé enregistré — charge de ${eur(r.prestation.montant_ttc)} (${Number(r.releve.conso_kwh)} ${r.unite}) ${r.brouillon ? 'ajoutée au brouillon de facture' : 'en attente du prochain brouillon'}`);
    else toast(r.info || 'Relevé enregistré');
    /* apresReleve place le curseur sur le compteur suivant a relever. */
    apresReleve(empId);
  } catch (err) { toast(err.message, true); }
};

window.imprimerTournee = () => {
  const emps = window._tourneeData || [];
  if (!emps.length) { toast('Aucun emplacement', true); return; }
  const nom = (CAMPINGS.find((c) => c.camping_id === ACTIVE_CAMPING) || {}).nom || 'Camping';
  const dateStr = new Date().toLocaleDateString('fr-FR');
  const w = window.open('', '_blank', 'width=900,height=800');
  if (!w) { toast('Autorise les pop-ups pour imprimer', true); return; }
  w.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Tournée ${window._tourneeType === 'eau' ? 'eau' : 'électricité'} — ${esc(nom)}</title>
    <style>
      @page{size:A4 portrait;margin:12mm}
      body{margin:0;font-family:system-ui,-apple-system,sans-serif;color:#2b2b26;font-size:12px}
      h1{font-size:16px;margin:0 0 2px}
      .dt{color:#777;margin-bottom:12px}
      table{width:100%;border-collapse:collapse}
      th,td{border:1px solid #cfc8b6;padding:6px 8px;text-align:left}
      th{background:#f2eee2;font-size:11px;text-transform:uppercase;letter-spacing:.04em}
      td.num{text-align:right}
      td.saisie{width:110px}
      tr{page-break-inside:avoid}
    </style></head><body>
    <h1>${esc(nom)} — tournée ${window._tourneeType === 'eau' ? 'compteurs d\u2019eau (m³)' : 'compteurs électriques (kWh)'}</h1>
    <div class="dt">Édition du ${dateStr} — relevé par : ______________________</div>
    <table><thead><tr><th>Empl.</th><th>Résident</th><th>Dernier relevé</th><th>Ancien index</th><th>Nouvel index</th><th>Observations</th></tr></thead>
    <tbody>${emps.map((e) => `<tr>
      <td><strong>${esc(e.numero)}</strong>${e.secteur ? ` · ${esc(e.secteur)}` : ''}</td>
      <td>${e.resident ? esc((e.resident.prenom || '') + ' ' + e.resident.nom) : '—'}</td>
      <td>${e.dernier_releve ? new Date(e.dernier_releve.date_releve).toLocaleDateString('fr-FR') : 'jamais'}</td>
      <td class="num">${e.dernier_releve ? Number(e.dernier_releve.index_kwh) : '—'}</td>
      <td class="saisie"></td><td></td>
    </tr>`).join('')}</tbody></table>
  </body></html>`);
  w.document.close();
  w.onload = () => { try { w.focus(); w.print(); } catch (_) {} };
};

/* ---------- Administration : comptes, droits, journal ---------- */
let ADMIN_DROITS = null;   // référentiel (libellés + matrice par rôle)

async function vueAdministration() {
  const [{ utilisateurs }, ref] = await Promise.all([
    api('/api/admin/utilisateurs'),
    ADMIN_DROITS ? Promise.resolve(ADMIN_DROITS) : api('/api/admin/droits'),
  ]);
  ADMIN_DROITS = ref;
  const LIB = ref.libelles;

  const puces = (d) => ref.droits.filter((k) => d[k] && k !== 'admin')
    .map((k) => `<span class="ptype vente" style="margin:2px 3px 2px 0">${esc(LIB[k])}</span>`).join('') || '<span class="muted">Lecture seule</span>';

  $('#main').innerHTML = `
    <div class="page-head">
      <div><div class="eyebrow">Administration</div><h1>Comptes &amp; activité</h1></div>
      <button class="btn btn-primary" data-act="formUtilisateur">Ajouter un compte</button>
    </div>

    <div class="fiche-tabs">
      <button class="fiche-tab active" data-tab="comptes" data-act="switchFicheTab" data-a1="comptes">Comptes (${utilisateurs.length})</button>
      <button class="fiche-tab" data-tab="moyens" data-act="ouvrirOngletParam" data-a1="moyens">Moyens de paiement</button>
      <button class="fiche-tab" data-tab="journal" data-act="ouvrirOngletParam" data-a1="journal">Journal d'activité</button>
      <button class="fiche-tab" data-tab="fiscal" data-act="ouvrirOngletParam" data-a1="fiscal">Conformité fiscale</button>
      <button class="fiche-tab" data-tab="rgpd" data-act="ouvrirOngletParam" data-a1="rgpd">RGPD</button>
    </div>

    <section data-panel="rgpd" class="hidden">
      <div id="rgpd-body"><p class="muted">Chargement…</p></div>
    </section>

    <section data-panel="fiscal" class="hidden">
      <div id="fiscal-body"><p class="muted">Chargement…</p></div>
    </section>

    <section data-panel="moyens" class="hidden">
      <div class="card">
        <div class="card-actions">
          <div>
            <h2 style="margin:0">Moyens de paiement</h2>
            <p class="muted" style="margin:4px 0 0">Un moyen « remisable » (chèques, ANCV) apparaît dans les remises en banque, avec son propre bordereau.</p>
          </div>
          <button class="btn btn-primary btn-sm" data-act="formMoyen">Ajouter un moyen</button>
        </div>
        <div id="moyens-body" style="margin-top:12px"><p class="muted">Chargement…</p></div>
      </div>
    </section>

    <section data-panel="comptes">
      <div class="card">
        <h2>Accès à cet espace</h2>
        <p class="muted" style="margin-top:2px">Les droits ci-dessous ne valent que pour le camping actif. Un même compte peut avoir des droits différents sur un autre camping.</p>
        <table style="margin-top:12px"><thead><tr><th>Compte</th><th>Rôle</th><th>Droits</th><th></th></tr></thead>
        <tbody>${utilisateurs.map((u) => `
          <tr>
            <td><strong>${esc((u.prenom || '') + ' ' + (u.nom || ''))}</strong>${u.est_moi ? ' <span class="badge reglee">vous</span>' : ''}
              <div class="muted">${esc(u.email || '')}</div></td>
            <td data-l="Rôle"><span class="badge ${u.role === 'admin' ? 'reglee' : 'occupe'}">${esc(u.role)}</span></td>
            <td data-l="Droits" class="td-droits" style="max-width:340px">${puces(u.droits)}</td>
            <td class="right">
              <button class="btn btn-ghost btn-sm" data-act="formUtilisateur" data-a1="${u.id}">Modifier</button>
              ${!u.est_moi && u.doit_changer_mdp ? `<button class="btn btn-ghost btn-sm" data-act="renvoyerInvitation" data-a1="${u.id}" data-a2="${esc(u.email || '')}" title="Ce compte ne s\u2019est pas encore connecté">Renvoyer l\u2019invitation</button>` : ''}
              ${u.est_moi ? '' : `<button class="btn btn-ghost btn-sm" data-act="retirerAcces" data-a1="${u.id}" data-a2="${esc((u.prenom || '') + ' ' + (u.nom || ''))}">Retirer</button>`}
            </td>
          </tr>`).join('')}</tbody></table>
      </div>
    </section>

    <section data-panel="journal" class="hidden">
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:10px">
          <div>
            <h2 style="margin:0">Journal d'activité</h2>
            <p class="muted" style="margin:4px 0 0">Toutes les opérations sont horodatées et conservées : qui a fait quoi, quand, depuis quelle adresse IP.</p>
          </div>
          <div class="toolbar">
            <label style="text-transform:none;letter-spacing:0;font-size:11px">Du<input type="date" id="j-debut"></label>
            <label style="text-transform:none;letter-spacing:0;font-size:11px">Au<input type="date" id="j-fin"></label>
            <select id="j-entite" style="width:auto"><option value="">Tout</option>
              <option value="reglements">Encaissements</option>
              <option value="factures">Factures</option>
              <option value="prestations">Prestations</option>
              <option value="residents">Résidents</option>
              <option value="user_campings">Accès utilisateurs</option>
            </select>
            <button class="btn btn-ghost btn-sm" data-act="chargerJournal">Filtrer</button>
            <button class="btn btn-primary btn-sm" data-act="exportJournal">Export fisc (CSV)</button>
          </div>
        </div>
        <div id="journal-body" style="margin-top:14px"><p class="muted">Chargement…</p></div>
      </div>
    </section>`;
}

const TYPES_MOYEN = { espece: 'Espèces', cheque: 'Chèque', virement: 'Virement', carte: 'Carte', ancv: 'ANCV', autre: 'Autre' };

window.chargerMoyens = async () => {
  const box = $('#moyens-body');
  if (!box) return;
  box.innerHTML = '<p class="muted">Chargement…</p>';
  try {
    const { moyens, migration_manquante } = await api('/api/moyens-paiement?tous=1');
    if (migration_manquante) {
      box.innerHTML = '<p class="form-error">Table « moyens_paiement » absente — exécutez la migration db/07_catalogue_facturation.sql dans Supabase.</p>';
      return;
    }
    box.innerHTML = moyens.length ? `
      <table><thead><tr><th>Libellé</th><th>Code</th><th>Type</th><th>Compte</th><th>Remisable</th><th>Statut</th><th></th></tr></thead>
      <tbody>${moyens.map((m) => `
        <tr${m.actif ? '' : ' style="opacity:.55"'}>
          <td><strong>${esc(m.libelle)}</strong></td>
          <td class="muted"><code>${esc(m.code)}</code></td>
          <td class="muted">${esc(TYPES_MOYEN[m.type] || m.type)}</td>
          <td class="muted">${esc(m.compte_comptable || '—')}</td>
          <td>${m.remisable ? '<span class="badge reglee">bordereau</span>' : '<span class="muted">—</span>'}</td>
          <td>${m.actif ? '<span class="badge libre">actif</span>' : '<span class="badge indisponible">inactif</span>'}</td>
          <td class="right">
            <button class="btn btn-ghost btn-sm" data-act="formMoyen" data-a1="${m.id}">Modifier</button>
            ${m.actif ? `<button class="btn btn-ghost btn-sm" data-act="retirerMoyen" data-a1="${m.id}" data-a2="${esc(m.libelle)}">Désactiver</button>` : ''}
          </td>
        </tr>`).join('')}</tbody></table>`
      : '<p class="muted">Aucun moyen de paiement. Ajoute-en un.</p>';
  } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
};

window.formMoyen = async (id) => {
  let m = null;
  if (id) {
    const { moyens } = await api('/api/moyens-paiement?tous=1');
    m = moyens.find((x) => x.id === id);
    if (!m) { toast('Moyen introuvable', true); return; }
  }
  openDrawer(`
    <h2>${m ? 'Modifier le moyen' : 'Nouveau moyen de paiement'}</h2>
    ${m ? `<p class="muted" style="margin-top:4px">Code <code>${esc(m.code)}</code> — non modifiable (il est inscrit dans l'historique des règlements).</p>` : ''}
    <form id="f-moyen" class="form-grid" style="margin-top:14px">
      <label class="full">Libellé *<input name="libelle" required value="${esc(m?.libelle || '')}" placeholder="Chèques-vacances ANCV"></label>
      <label>Type
        <select name="type">${Object.entries(TYPES_MOYEN).map(([k, v]) => `<option value="${k}"${m?.type === k ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <label>Compte comptable<input name="compte_comptable" value="${esc(m?.compte_comptable || '')}" placeholder="511500"></label>
      <label class="full" style="flex-direction:row;align-items:center;gap:10px;text-transform:none;letter-spacing:0;font-size:14px;font-weight:500;color:var(--encre)">
        <input type="checkbox" name="remisable" ${m?.remisable ? 'checked' : ''} style="width:auto">
        Se remet en banque (bordereau dédié)</label>
      ${m ? `<label class="full" style="flex-direction:row;align-items:center;gap:10px;text-transform:none;letter-spacing:0;font-size:14px;font-weight:500;color:var(--encre)">
        <input type="checkbox" name="actif" ${m.actif ? 'checked' : ''} style="width:auto">
        Actif (proposé à l'encaissement)</label>` : ''}
      <div class="full"><button class="btn btn-primary btn-block">${m ? 'Enregistrer' : 'Créer le moyen'}</button></div>
    </form>`);

  $('#f-moyen').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = {
      libelle: fd.get('libelle'),
      type: fd.get('type'),
      compte_comptable: fd.get('compte_comptable') || null,
      remisable: fd.get('remisable') === 'on',
    };
    if (m) body.actif = fd.get('actif') === 'on';
    try {
      if (m) await api(`/api/moyens-paiement/${m.id}`, { method: 'PUT', body });
      else await api('/api/moyens-paiement', { method: 'POST', body });
      closeDrawer();
      toast(m ? 'Moyen mis à jour' : 'Moyen de paiement créé');
      chargerMoyens();
    } catch (err) { toast(err.message, true); }
  });
};

window.retirerMoyen = async (id, libelle) => {
  if (!await askConfirm(`Désactiver « ${libelle} » ? Il ne sera plus proposé à l'encaissement. L'historique est conservé.`)) return;
  try {
    const r = await api(`/api/moyens-paiement/${id}`, { method: 'DELETE' });
    toast(r.message || (r.supprime ? 'Moyen supprimé' : 'Moyen désactivé'));
    chargerMoyens();
  } catch (e) { toast(e.message, true); }
};

window.chargerRgpd = async () => {
  const box = $('#rgpd-body');
  if (!box) return;
  box.innerHTML = '<p class="muted">Chargement…</p>';
  try {
    const d = await api('/api/rgpd/etat');
    box.innerHTML = `
      <div class="card">
        <div class="card-actions">
          <div>
            <h2 style="margin:0">Protection des données personnelles</h2>
            <p class="muted" style="margin:4px 0 0">Règlement (UE) 2016/679. Le registre des traitements (art. 30) est obligatoire et doit être présentable à la CNIL.</p>
          </div>
          <button class="btn btn-primary btn-sm" data-act="registreRgpd">Registre des traitements</button>
        </div>
        <div class="kpis" style="margin-top:14px">
          <div class="kpi"><div class="v">${d.anonymises}</div><div class="l">Résidents anonymisés</div></div>
          <div class="kpi ${d.candidats_purge.length ? 'warn' : ''}"><div class="v">${d.candidats_purge.length}</div><div class="l">À anonymiser (conservation dépassée)</div></div>
          <div class="kpi"><div class="v">${d.demandes.length}</div><div class="l">Demandes de droits</div></div>
          <div class="kpi ${d.violations.length ? 'bad' : ''}"><div class="v">${d.violations.length}</div><div class="l">Violations enregistrées</div></div>
        </div>
      </div>

      <div class="card">
        <h2>Durée de conservation dépassée</h2>
        <p class="muted" style="margin-top:2px">Résidents inactifs depuis plus de ${d.durees.resident_inactif_ans} ans (avant le ${dfr(d.seuil_purge)}). Le RGPD impose de ne pas conserver les données au-delà du nécessaire.</p>
        ${d.candidats_purge.length ? `<table style="margin-top:12px"><thead><tr><th>Résident</th><th>Inactif depuis</th><th></th></tr></thead>
        <tbody>${d.candidats_purge.map((r) => `<tr>
          <td><strong>${esc(r.nom)}</strong></td>
          <td class="muted">${dfr(r.inactif_depuis)}</td>
          <td class="right"><button class="btn btn-ghost btn-sm" data-act="anonymiserResident" data-a1="${r.id}" data-a2="${esc(r.nom)}">Anonymiser</button></td>
        </tr>`).join('')}</tbody></table>`
        : '<p class="muted" style="margin-top:10px">Aucun résident à anonymiser. ✓</p>'}
      </div>

      <div class="card">
        <div class="card-actions">
          <div>
            <h2 style="margin:0">Registre des violations de données</h2>
            <p class="muted" style="margin:4px 0 0">Une violation présentant un risque doit être notifiée à la CNIL sous <strong>72 heures</strong> (art. 33).</p>
          </div>
          <button class="btn btn-ghost btn-sm" data-act="formViolation">Déclarer une violation</button>
        </div>
        ${d.violations.length ? `<table style="margin-top:12px"><thead><tr><th>Date</th><th>Nature</th><th>Description</th><th class="right">Personnes</th><th>CNIL</th></tr></thead>
        <tbody>${d.violations.map((v) => `<tr>
          <td class="muted">${dfr(v.date_incident)}</td>
          <td>${esc(v.nature)}</td>
          <td class="muted" style="max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(v.description)}</td>
          <td class="right">${v.personnes_touchees ?? '—'}</td>
          <td>${v.cnil_notifiee ? '<span class="badge reglee">notifiée</span>' : '<span class="badge en_retard">non notifiée</span>'}</td>
        </tr>`).join('')}</tbody></table>`
        : '<p class="muted" style="margin-top:10px">Aucune violation enregistrée.</p>'}
      </div>

      ${d.demandes.length ? `<div class="card">
        <h2>Demandes d'exercice de droits</h2>
        <table style="margin-top:10px"><thead><tr><th>Date</th><th>Type</th><th>Origine</th><th>Statut</th></tr></thead>
        <tbody>${d.demandes.map((x) => `<tr>
          <td class="muted">${new Date(x.created_at).toLocaleString('fr-FR')}</td>
          <td>${esc(x.type)}</td><td class="muted">${esc(x.origine)}</td>
          <td><span class="badge ${x.statut === 'traitee' ? 'reglee' : 'emise'}">${esc(x.statut)}</span></td>
        </tr>`).join('')}</tbody></table></div>` : ''}`;
  } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
};

window.registreRgpd = () => telechargerExport('/api/rgpd/registre.pdf', 'registre_traitements_rgpd.pdf');

/* ---------- Invitation à l'espace locataire ----------
   Jamais automatique : le camping décide quand inviter. */
window.inviterResident = async (id, email) => {
  if (!await askConfirm(`Envoyer à ${email} un e-mail avec un bouton pour activer son espace locataire ?\n\nLe lien est valable 7 jours ; vous pourrez le renvoyer ensuite.`,
    { titre: 'Inviter au portail', ok: 'Envoyer l\u2019invitation' })) return;
  try {
    const r = await api(`/api/residents/${id}/invitation`, { method: 'POST' });
    toast(r.message || 'Invitation envoyée', !!(r.message && /non configuré/.test(r.message)));
  } catch (e) { toast(e.message, true); }
};

window.inviterResidents = async () => {
  try {
    const a = await api('/api/residents/invitations?apercu=1', { method: 'POST' });
    if (!a.a_inviter) {
      toast(a.deja_actives
        ? 'Tous les résidents avec une adresse e-mail ont déjà activé leur espace.'
        : 'Aucun résident actif avec une adresse e-mail à inviter.');
      return;
    }
    const details = [
      a.deja_actives ? `${a.deja_actives} ont déjà activé leur espace et ne recevront rien.` : '',
      a.sans_email ? `${a.sans_email} n\u2019ont pas d\u2019adresse e-mail : complétez leur fiche pour les inviter.` : '',
    ].filter(Boolean).join('\n');
    const n = a.a_inviter;
    if (!await askConfirm(`Envoyer l\u2019invitation à l\u2019espace locataire à ${n} adresse${n > 1 ? 's' : ''} ?`
      + (details ? `\n\n${details}` : ''), { titre: 'Inviter au portail', ok: `Envoyer ${n} invitation${n > 1 ? 's' : ''}` })) return;
    toast('Envoi en cours…');
    const r = await api('/api/residents/invitations', { method: 'POST' });
    if (r.simulees && !r.envoyees) { toast('Service e-mail non configuré (Brevo) — aucune invitation envoyée.', true); return; }
    toast(`${r.envoyees} invitation${r.envoyees > 1 ? 's' : ''} envoyée${r.envoyees > 1 ? 's' : ''}`
      + (r.erreurs?.length ? ` · ${r.erreurs.length} en échec` : ''), !!r.erreurs?.length);
  } catch (e) { toast(e.message, true); }
};

window.exportDonneesResident = (id, nom) => {
  telechargerExport(`/api/rgpd/resident/${id}/export`, `donnees_${(nom || 'resident').replace(/[^a-zA-Z0-9]/g, '_')}.json`);
  toast('Export des données généré (droit d\u2019accès)');
};

/* Supprimer une fiche créée par erreur. Dès qu'une facture, un encaissement ou un
   contrat émis existe, la loi impose de les garder : on propose d'archiver. */
window.supprimerResident = async (id) => {
  let etat;
  try { etat = await api(`/api/residents/${id}/suppression`); } catch (e) { toast(e.message, true); return; }
  if (etat.possible) {
    if (!await askConfirm('La fiche, ses documents et ses messages seront effacés. Cette action est définitive.',
      { titre: 'Supprimer ce résident ?', ok: 'Supprimer', danger: true })) return;
    try { await api(`/api/residents/${id}`, { method: 'DELETE' }); toast('Résident supprimé'); location.hash = '#/residents'; }
    catch (e) { toast(e.message, true); }
    return;
  }
  const ok = await askConfirm(`Ce résident a ${etat.raisons.join(', ')} : ces pièces doivent être conservées (obligation comptable et fiscale), on ne peut donc pas l\u2019effacer.\n\n`
    + 'Vous pouvez l\u2019archiver : il quitte la liste des résidents et libère son emplacement, et son historique reste consultable dans « Anciens ».',
    { titre: 'Suppression impossible', ok: 'Archiver', annuler: 'Fermer' });
  if (!ok) return;
  try { await api(`/api/residents/${id}`, { method: 'PUT', body: { actif: false, emplacement_id: null } }); toast('Résident archivé'); route(); }
  catch (e) { toast(e.message, true); }
};
window.reactiverResident = async (id) => {
  try { await api(`/api/residents/${id}`, { method: 'PUT', body: { actif: true } }); toast('Résident réactivé'); route(); }
  catch (e) { toast(e.message, true); }
};

window.anonymiserResident = async (id, nom) => {
  const ok = await askPrompt(
    `ANONYMISER « ${nom} » ?\n\n`
    + `Seront DÉFINITIVEMENT effacés : identité, coordonnées, documents (pièces d'identité…), messages.\n\n`
    + `Seront CONSERVÉS : factures et encaissements — obligation légale de conservation `
    + `(10 ans comptable, 6 ans fiscal ; art. 17.3.b du RGPD).\n\n`
    + `Cette action est IRRÉVERSIBLE. Tape ANONYMISER pour confirmer :`);
  if (ok !== 'ANONYMISER') { if (ok !== null) toast('Confirmation incorrecte — annulé', true); return; }
  try {
    const r = await api(`/api/rgpd/resident/${id}/anonymiser`, { method: 'POST', body: { confirmation: 'ANONYMISER' } });
    toast(r.message || 'Résident anonymisé');
    route();
  } catch (e) { toast(e.message, true); }
};

window.formViolation = () => {
  openDrawer(`
    <h2>Déclarer une violation de données</h2>
    <p class="muted" style="margin-top:4px">Perte, vol, accès non autorisé, divulgation, destruction… À notifier à la CNIL sous 72 h si risque pour les personnes.</p>
    <form id="f-viol" class="form-grid" style="margin-top:14px">
      <label>Date de l'incident *<input name="date_incident" type="datetime-local" required></label>
      <label>Nature
        <select name="nature">
          <option value="confidentialite">Confidentialité (divulgation, accès non autorisé)</option>
          <option value="integrite">Intégrité (altération)</option>
          <option value="disponibilite">Disponibilité (perte, destruction)</option>
        </select></label>
      <label class="full">Description *<textarea name="description" rows="3" required style="width:100%"></textarea></label>
      <label>Personnes touchées<input name="personnes_touchees" type="number" min="0"></label>
      <label>Données concernées<input name="donnees_touchees" placeholder="identité, e-mails…"></label>
      <label class="full">Conséquences probables<input name="consequences"></label>
      <label class="full">Mesures prises<input name="mesures"></label>
      <label class="full" style="flex-direction:row;align-items:center;gap:10px;text-transform:none;letter-spacing:0;font-size:14px;font-weight:500;color:var(--encre)">
        <input type="checkbox" name="cnil_notifiee" style="width:auto"> CNIL notifiée</label>
      <label class="full" style="flex-direction:row;align-items:center;gap:10px;text-transform:none;letter-spacing:0;font-size:14px;font-weight:500;color:var(--encre)">
        <input type="checkbox" name="personnes_informees" style="width:auto"> Personnes concernées informées</label>
      <div class="full"><button class="btn btn-primary btn-block">Enregistrer au registre</button></div>
    </form>`);
  $('#f-viol').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = Object.fromEntries(f.entries());
    body.cnil_notifiee = f.get('cnil_notifiee') === 'on';
    body.personnes_informees = f.get('personnes_informees') === 'on';
    try {
      const r = await api('/api/rgpd/violations', { method: 'POST', body });
      closeDrawer();
      toast(r.rappel || 'Violation enregistrée au registre', !!r.rappel);
      chargerRgpd();
    } catch (err) { toast(err.message, true); }
  });
};

window.chargerFiscal = async () => {
  const box = $('#fiscal-body');
  if (!box) return;
  box.innerHTML = '<p class="muted">Vérification de la chaîne…</p>';
  try {
    const { chaine, clotures, cumul_perpetuel, logiciel, protection_base, editeur_complet } = await api('/api/fiscal/etat');
    const mois = new Date().toISOString().slice(0, 7);
    const hier = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

    box.innerHTML = `
      <div class="card">
        <div class="card-actions">
          <div>
            <h2 style="margin:0">Inaltérabilité des données</h2>
            <p class="muted" style="margin:4px 0 0">Loi anti-fraude TVA — article 286-I-3° bis du CGI. Chaque facture, avoir et encaissement est chaîné par empreinte SHA-256.</p>
          </div>
          <button class="btn btn-primary btn-sm" data-act="attestationFiscale">Attestation de conformité</button>
        </div>

        <div class="kpis" style="margin-top:14px">
          <div class="kpi ${chaine.integre ? '' : 'bad'}">
            <div class="v">${chaine.integre ? 'Intègre' : 'ROMPUE'}</div>
            <div class="l">État de la chaîne</div></div>
          <div class="kpi"><div class="v">${chaine.enregistrements}</div><div class="l">Enregistrements scellés</div></div>
          <div class="kpi"><div class="v">${eur(cumul_perpetuel)}</div><div class="l">Cumul perpétuel</div></div>
          <div class="kpi"><div class="v">${clotures.length}</div><div class="l">Clôtures archivées</div></div>
        </div>

        ${protection_base === false ? `<div class="card" style="background:var(--rouge-pale);border-color:#E4C4BC;margin-top:12px">
            <h2 style="color:var(--rouge);margin:0 0 6px">⚠ Protection en base non installée</h2>
            <p style="margin:0">Exécuter <code>db/16_inalterabilite.sql</code> dans Supabase. Sans elle, le journal reste modifiable en base, les encaissements ne peuvent pas être annulés proprement, et l’attestation ne peut pas être délivrée.</p>
          </div>` : ''}
        ${protection_base && editeur_complet === false ? `<p class="muted" style="margin-top:10px">Attestation : identité de l’éditeur à renseigner sur le serveur (variables <code>LOCAMP_EDITEUR_*</code>).</p>` : ''}
        ${logiciel ? `<p class="muted" style="margin-top:6px;font-size:12px">${esc(logiciel.nom)} version ${esc(logiciel.version)}${logiciel.build ? ' · build ' + esc(logiciel.build) : ''}</p>` : ''}
        ${chaine.integre
          ? `<p class="muted" style="margin-top:6px">Aucune anomalie. Empreinte finale : <code style="font-size:11px">${esc(chaine.empreinte_finale.slice(0, 32))}…</code></p>`
          : `<div class="card" style="background:var(--rouge-pale);border-color:#E4C4BC;margin-top:12px">
              <h2 style="color:var(--rouge);margin:0 0 8px">⚠ Anomalies détectées</h2>
              <ul class="list-tight">${chaine.anomalies.slice(0, 10).map((a) => `<li><span>N° ${a.seq} — ${esc(a.type)}</span><span class="muted">${esc(a.message)}</span></li>`).join('')}</ul>
              <p class="muted" style="margin:8px 0 0">Une donnée fiscale a été modifiée ou supprimée hors du logiciel. Conserve cette information : elle doit être signalée en cas de contrôle.</p>
            </div>`}
      </div>

      <div class="card">
        <div class="card-actions">
          <div>
            <h2 style="margin:0">Clôtures &amp; archivage</h2>
            <p class="muted" style="margin:4px 0 0">Une clôture est <strong>définitive</strong> : elle fige les totaux de la période et alimente le cumul perpétuel. La clôture journalière est automatique.</p>
          </div>
          <div class="toolbar">
            <select id="clot-type" style="width:auto">
              <option value="journaliere">Journalière</option>
              <option value="mensuelle" selected>Mensuelle</option>
              <option value="annuelle">Annuelle</option>
            </select>
            <input id="clot-periode" value="${mois}" style="width:130px" placeholder="2026-07">
            <button class="btn btn-ghost btn-sm" data-act="lancerCloture">Clôturer</button>
            <button class="btn btn-ghost btn-sm" data-act="archiveFiscale">Archive (JSON)</button>
          </div>
        </div>
        ${clotures.length ? `<table style="margin-top:12px"><thead><tr><th>Type</th><th>Période</th><th class="right">Factures</th><th class="right">Encaissements</th><th class="right">CA TTC</th><th class="right">Encaissé</th><th class="right">Cumul perpétuel</th><th>Scellée le</th></tr></thead>
        <tbody>${clotures.map((c) => `<tr>
          <td><span class="ptype ${c.type === 'annuelle' ? 'caution' : c.type === 'mensuelle' ? 'sejour' : 'charge'}">${esc(c.type)}</span></td>
          <td><strong>${esc(c.periode)}</strong></td>
          <td class="right">${c.nb_factures}</td>
          <td class="right">${c.nb_reglements}</td>
          <td class="right">${eur(c.total_ttc)}</td>
          <td class="right">${eur(c.total_encaisse)}</td>
          <td class="right"><strong>${eur(c.cumul_perpetuel)}</strong></td>
          <td class="muted" style="font-size:12px">${new Date(c.horodatage).toLocaleString('fr-FR')}</td>
        </tr>`).join('')}</tbody></table>`
        : '<p class="muted" style="margin-top:12px">Aucune clôture. La première clôture journalière sera créée automatiquement, ou lance-la manuellement ci-dessus.</p>'}
        <p class="muted" style="margin-top:10px">Format de période : <code>2026-07-11</code> (journalière), <code>2026-07</code> (mensuelle), <code>2026</code> (annuelle).</p>
      </div>`;
  } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
};

window.idxApercu = async () => {
  const taux = Number($('#idx-taux').value);
  if (!Number.isFinite(taux) || taux === 0) { toast('Saisissez un taux d\u2019indexation, par exemple 3,26 pour +3,26 %. Un taux de zéro ne changerait aucun loyer.', true); return; }
  const zone = $('#idx-zone'); zone.innerHTML = '<span class="muted">Calcul&hellip;</span>';
  try {
    const { loyers, modeles } = await api('/api/indexation/apercu?taux=' + encodeURIComponent(taux));
    const concernes = loyers.filter((x) => x.avant > 0);
    if (!concernes.length && !modeles.length) { zone.innerHTML = '<span class="muted">Aucun loyer configuré à indexer.</span>'; return; }
    const srcLib = { fiche: 'fiche', modele: 'modèle', contrat: 'contrat' };
    zone.innerHTML = `
      ${modeles.length ? `<p style="margin:0 0 6px"><strong>Modèles partagés</strong> — les résidents qui les suivent sont revalorisés automatiquement :</p>
      <table style="margin-bottom:12px"><thead><tr><th>Modèle</th><th class="right">Avant</th><th class="right">Après</th></tr></thead>
      <tbody>${modeles.map((m) => `<tr><td>${esc(m.nom)}</td><td class="right">${eur(m.avant)}</td><td class="right"><strong>${eur(m.apres)}</strong></td></tr>`).join('')}</tbody></table>` : ''}
      <table><thead><tr><th>Résident</th><th>Empl.</th><th>Source</th><th class="right">Avant</th><th class="right">Après</th></tr></thead>
      <tbody>${concernes.map((x) => `<tr>
        <td><a href="#/residents/${x.resident_id}" style="color:inherit">${esc(x.nom)}</a></td>
        <td class="muted">${esc(x.emplacement || '—')}</td>
        <td class="muted">${srcLib[x.source] || x.source}${x.modele_nom ? ' · ' + esc(x.modele_nom) : ''}</td>
        <td class="right">${eur(x.avant)}</td>
        <td class="right"><strong>${eur(x.apres)}</strong></td>
      </tr>`).join('')}</tbody></table>
      <div style="margin-top:12px;text-align:right">
        <button class="btn btn-primary" data-act="idxAppliquer" data-a1="${taux}" data-num="1">Appliquer +${taux} % à ${concernes.filter((x) => x.source !== 'modele').length + modeles.length} loyer(s)/modèle(s)</button>
      </div>`;
  } catch (e) { zone.innerHTML = `<span class="bad">${esc(e.message || 'Erreur')}</span>`; }
};

window.idxAppliquer = async (taux) => {
  const ref = $('#idx-ref') ? $('#idx-ref').value.trim() : '';
  if (!await askConfirm(`Appliquer +${taux} % à tous les loyers ?\nLes fiches et modèles sont mis à jour immédiatement ; la prochaine facturation mensuelle utilisera les nouveaux montants. Cette campagne sera journalisée${ref ? ' (' + ref + ')' : ''}.`, { titre: 'Indexer les loyers', ok: 'Appliquer' })) return;
  try {
    const r = await api('/api/indexation', { method: 'POST', body: { taux, reference: ref || null } });
    toast(`Indexation appliquée : ${r.nb_loyers} loyer(s) et ${r.nb_modeles} modèle(s) revalorisés`);
    $('#idx-zone').innerHTML = ''; idxHisto();
  } catch (e) { toast(e.message || 'Erreur', true); }
};

window.idxHisto = async () => {
  const zone = $('#idx-histo'); if (!zone) return;
  try {
    const { indexations } = await api('/api/indexation/historique');
    zone.innerHTML = indexations.length
      ? `<table><thead><tr><th>Date</th><th>Taux</th><th>Référence</th><th class="right">Loyers</th><th class="right">Modèles</th></tr></thead>
        <tbody>${indexations.map((i) => `<tr><td>${dfr(i.created_at)}</td><td>+${Number(i.taux)} %</td><td class="muted">${esc(i.reference || '—')}</td><td class="right">${i.nb_loyers}</td><td class="right">${i.nb_modeles}</td></tr>`).join('')}</tbody></table>`
      : '<span class="muted">Aucune campagne pour le moment.</span>';
  } catch (e) { zone.innerHTML = `<span class="bad">${esc(e.message || 'Erreur')}</span>`; }
};

window.lancerCloture = async () => {
  const type = $('#clot-type').value;
  const periode = $('#clot-periode').value.trim();
  if (!periode) { toast('Indique la période', true); return; }
  if (!await askConfirm(`Clôturer la période ${periode} ?\n\nUne clôture est DÉFINITIVE : les totaux sont figés et scellés, elle ne pourra pas être annulée.`)) return;
  try {
    const r = await api('/api/fiscal/cloturer', { method: 'POST', body: { type, periode } });
    toast(`Période ${periode} clôturée — ${eur(r.cloture.total_ttc)} scellés`);
    chargerFiscal();
  } catch (e) { toast(e.message, true); }
};

window.attestationFiscale = () => {
  telechargerExport('/api/fiscal/attestation.pdf', 'attestation_conformite_locamp.pdf');
};

window.archiveFiscale = () => {
  const fin = new Date().toISOString().slice(0, 10);
  telechargerExport(`/api/fiscal/archive?debut=2000-01-01&fin=${fin}`, `archive_fiscale_${fin}.json`);
};

window.chargerJournal = async () => {
  const p = new URLSearchParams();
  const d = $('#j-debut')?.value, f = $('#j-fin')?.value, e = $('#j-entite')?.value;
  if (d) p.set('debut', d);
  if (f) p.set('fin', f);
  if (e) p.set('entite', e);
  const box = $('#journal-body');
  if (!box) return;
  box.innerHTML = '<p class="muted">Chargement…</p>';
  try {
    const { entrees, limite } = await api('/api/admin/journal?' + p.toString());
    box.innerHTML = entrees.length ? `
      <table><thead><tr><th>Date &amp; heure</th><th>Auteur</th><th>Opération</th><th>Détail</th><th>IP</th></tr></thead>
      <tbody>${entrees.map((x) => `
        <tr>
          <td style="white-space:nowrap">${new Date(x.horodatage).toLocaleString('fr-FR')}</td>
          <td>${esc(x.auteur_email || '—')}</td>
          <td><span class="ptype ${x.entite === 'reglements' ? 'sejour' : 'charge'}">${esc(x.entite_lib || '—')}</span> <span class="muted">${esc(x.action_lib)}</span></td>
          <td class="muted" style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(resumeAudit(x))}</td>
          <td class="muted">${esc(x.ip || '—')}</td>
        </tr>`).join('')}</tbody></table>
      ${entrees.length >= limite ? `<p class="muted" style="margin-top:10px">${limite} dernières entrées affichées — affine les dates ou exporte en CSV pour tout voir.</p>` : ''}`
      : '<p class="muted">Aucune opération sur cette période.</p>';
  } catch (err) { box.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
};

function resumeAudit(x) {
  const a = x.apres || x.avant || {};
  if (x.entite === 'reglements' && a.montant != null) return `${a.montant} € — ${a.mode || ''} ${a.reference || ''}`.trim();
  if (a.numero) return a.numero;
  if (a.nom || a.email) return `${a.nom || ''} ${a.email || ''}`.trim();
  if (a.role) return `rôle : ${a.role}`;
  if (a.lignes != null) return `${a.lignes} ligne(s)`;
  return x.entite_id ? x.entite_id.slice(0, 8) + '…' : '—';
}

window.exportJournal = () => {
  const d = $('#j-debut')?.value || '2000-01-01';
  const f = $('#j-fin')?.value || new Date().toISOString().slice(0, 10);
  const url = `/api/admin/journal/export?debut=${d}&fin=${f}`;
  fetch(API + url, { headers: { Authorization: 'Bearer ' + TOKEN, 'x-camping-id': ACTIVE_CAMPING } })
    .then((r) => { if (!r.ok) throw new Error('Export refusé'); return r.blob(); })
    .then((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `journal_activite_${d}_${f}.csv`;
      a.click(); URL.revokeObjectURL(a.href);
      toast('Journal exporté');
    })
    .catch((e) => toast(e.message, true));
};

window.formUtilisateur = async (userId) => {
  const ref = ADMIN_DROITS || await api('/api/admin/droits');
  ADMIN_DROITS = ref;
  let u = null;
  if (userId) {
    const { utilisateurs } = await api('/api/admin/utilisateurs');
    u = utilisateurs.find((x) => x.id === userId);
    if (!u) { toast('Compte introuvable', true); return; }
  }
  const role = u?.role || 'gestionnaire';

  const casesDroits = (r) => ref.droits.map((d) => {
    const parRole = ref.droits_par_role[r] || {};
    const val = (u && typeof u.permissions[d] === 'boolean') ? u.permissions[d] : !!parRole[d];
    return `<label style="flex-direction:row;align-items:center;gap:9px;text-transform:none;letter-spacing:0;font-size:13.5px;font-weight:500;color:var(--encre)">
      <input type="checkbox" name="d_${d}" ${val ? 'checked' : ''} style="width:auto">${esc(ref.libelles[d])}</label>`;
  }).join('');

  openDrawer(`
    <h2>${u ? 'Modifier l\u2019accès' : 'Ajouter un compte'}</h2>
    <p class="muted" style="margin-top:4px">${u ? esc(u.email) : 'Le compte recevra ses identifiants par e-mail. Les droits ne valent que pour le camping actif.'}</p>
    <form id="f-user" class="form-grid" style="margin-top:14px">
      ${u ? '' : `
        <label class="full">E-mail *<input name="email" type="email" required></label>`}
      <label>Prénom<input name="prenom" value="${esc(u?.prenom || '')}"></label>
      <label>Nom<input name="nom" value="${esc(u?.nom || '')}"></label>
      <label class="full">Rôle
        <select name="role" id="u-role">
          ${ref.roles.map((r) => `<option value="${r}"${r === role ? ' selected' : ''}>${esc(r)}</option>`).join('')}
        </select></label>
      <div class="full">
        <div class="muted" style="margin-bottom:8px">Droits — cochés par défaut selon le rôle, ajustables un par un.</div>
        <div id="u-droits" style="display:flex;flex-direction:column;gap:9px">${casesDroits(role)}</div>
      </div>
      <div class="full"><button class="btn btn-primary btn-block">${u ? 'Enregistrer' : 'Créer le compte'}</button></div>
    </form>`);

  $('#u-role').addEventListener('change', (e) => {
    if (u) return;   // en modification, on garde les cases telles quelles
    $('#u-droits').innerHTML = ref.droits.map((d) => {
      const val = !!(ref.droits_par_role[e.target.value] || {})[d];
      return `<label style="flex-direction:row;align-items:center;gap:9px;text-transform:none;letter-spacing:0;font-size:13.5px;font-weight:500;color:var(--encre)">
        <input type="checkbox" name="d_${d}" ${val ? 'checked' : ''} style="width:auto">${esc(ref.libelles[d])}</label>`;
    }).join('');
  });

  $('#f-user').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const permissions = {};
    ref.droits.forEach((d) => { permissions[d] = fd.get('d_' + d) === 'on'; });
    const body = { role: fd.get('role'), permissions, prenom: fd.get('prenom'), nom: fd.get('nom') };
    try {
      if (u) {
        await api(`/api/admin/utilisateurs/${u.id}`, { method: 'PUT', body });
        toast('Accès mis à jour');
      } else {
        body.email = fd.get('email');
        const r = await api('/api/admin/utilisateurs', { method: 'POST', body });
        toast(r.mot_de_passe_temporaire
          ? `Accès créé — identifiants envoyés par e-mail (mot de passe provisoire : ${r.mot_de_passe_temporaire})`
          : 'Accès ajouté — ce compte existait déjà et garde son mot de passe ; il est prévenu par e-mail');
      }
      closeDrawer(); route();
    } catch (err) { toast(err.message, true); }
  });
};

window.renvoyerInvitation = async (id, email) => {
  if (!await askConfirm(`Renvoyer l\u2019invitation à ${email} ? Un nouveau mot de passe provisoire lui sera envoyé et l\u2019ancien ne marchera plus.`)) return;
  try {
    const r = await api(`/api/admin/utilisateurs/${id}/invitation`, { method: 'POST' });
    toast(`Invitation renvoyée (mot de passe provisoire : ${r.mot_de_passe_temporaire})`);
  } catch (e) { toast(e.message, true); }
};

window.retirerAcces = async (id, nom) => {
  if (!await askConfirm(`Retirer l\u2019accès de ${nom} à ce camping ? Son compte et ses autres accès sont conservés.`)) return;
  try { await api(`/api/admin/utilisateurs/${id}`, { method: 'DELETE' }); toast('Accès retiré'); route(); }
  catch (e) { toast(e.message, true); }
};

/* ---------- Signatures électroniques ---------- */
/** Filtre la liste des signatures par statut.
    Agit sur les lignes déjà rendues plutôt que de relancer une requête :
    la liste est courte, et le résultat est immédiat. Le compteur dit
    combien de lignes sont masquées — sinon un filtre actif se confond
    avec une liste vide. */
function filtrerSignatures(statut) {
  const lignes = document.querySelectorAll('#main tr[data-sig-statut]');
  let visibles = 0;
  lignes.forEach((tr) => {
    const ok = !statut || tr.getAttribute('data-sig-statut') === statut;
    tr.style.display = ok ? '' : 'none';
    if (ok) visibles += 1;
  });

  let info = document.getElementById('sig-filtre-info');
  if (!info) {
    const sel = document.getElementById('sig-filtre');
    if (!sel) return;
    info = document.createElement('span');
    info.id = 'sig-filtre-info';
    info.className = 'muted';
    info.style.fontSize = '13px';
    sel.insertAdjacentElement('afterend', info);
  }
  info.textContent = statut
    ? visibles + ' sur ' + lignes.length
    : '';
}


const SIG_STATUT = { brouillon: 'brouillon', envoye: 'envoyé — en attente', signe: 'signé', refuse: 'refusé', annule: 'annulé' };

async function vueSignatures() {
  const [{ documents }, { residents }] = await Promise.all([
    api('/api/signatures' + exQS()),
    api('/api/residents'),
  ]);
  const rmap = {}; residents.forEach((r) => { rmap[r.id] = `${r.prenom || ''} ${r.nom}`.trim(); });

  $('#main').innerHTML = `
    <div class="page-head">
      <div><div class="eyebrow">Documents</div><h1>Signature électronique</h1></div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <select id="sig-filtre" data-act="filtrerSignatures" data-evt="change" data-a1="@value"
                aria-label="Filtrer les documents par statut" style="width:auto">
          <option value="">Tous les statuts</option>
          <option value="envoye">En attente de signature</option>
          <option value="signe">Signés</option>
          <option value="brouillon">Brouillons</option>
          <option value="annule">Annulés</option>
          <option value="refuse">Refusés</option>
        </select>
        <button class="btn btn-primary" data-act="formDocSignature">Déposer un document</button>
      </div>
    </div>
    <p class="muted" style="margin:-14px 0 18px">Contrats, règlements intérieurs, avenants… Le signataire signe à la main depuis son téléphone. Adresse IP, horodatage et empreinte du document sont conservés comme preuve.</p>

    <div class="card">
      ${documents.length ? `<table><thead><tr><th>Document</th><th>Signataire</th><th>Zones</th><th>Statut</th><th>Signé le</th><th>Terme</th><th></th></tr></thead>
      <tbody>${documents.map((d) => `
        <tr data-sig-statut="${d.statut}">
          <td><strong>${esc(d.titre)}</strong><div class="muted">${d.nb_pages || 1} page(s)</div></td>
          <td data-l="Signataire">${esc(d.resident_nom || '—')}</td>
          <td class="muted" data-l="Zones">${(d.champs || []).length}</td>
          <td data-l="Statut"><span class="badge ${d.statut === 'signe' ? 'reglee' : d.statut === 'envoye' ? 'emise' : d.statut === 'annule' ? 'annulee' : 'brouillon'}">${esc(SIG_STATUT[d.statut] || d.statut)}</span></td>
          <td class="muted" data-l="Signé le">${d.date_signature ? new Date(d.date_signature).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
          <td data-stop data-l="Terme">${d.statut === 'annule' || d.statut === 'refuse'
            /* Un document annulé ou refusé n'a pas de terme : proposer de le
               modifier n'a pas de sens, et le badge « expiré » y donnait
               l'impression qu'il restait quelque chose à refaire. */
            ? '<span class="muted">—</span>'
            : (() => {
            const jr = d.date_fin ? Math.floor((new Date(d.date_fin) - new Date()) / 86400000) : null;
            const badge = jr == null ? '' : jr < 0 ? `<span class="badge en_retard" title="À refaire / re-signer">expiré</span> ` : jr <= 60 ? `<span class="badge partielle">${jr} j</span> ` : '';
            return `${badge}<input type="date" value="${d.date_fin || ''}" data-act="majTermeDoc" data-evt="change" data-a1="${d.id}" data-a2="@value" title="Terme du document — modifiable directement, les échéances suivent" style="width:130px;font-size:12px">`; })()}</td>
          <td class="right">
            ${d.statut === 'signe'
              ? `<button class="btn btn-ghost btn-sm" data-act="recapSignature" data-a1="${d.id}" title="Récapitulatif de transaction (dossier de preuve)">Récapitulatif</button>
                 <button class="btn btn-ghost btn-sm" data-act="voirSignature" data-a1="${d.id}">Preuve</button>`
              : d.statut === 'annule'
                ? '<span class="muted">—</span>'
                : `<button class="btn btn-ghost btn-sm" data-act="editeurZones" data-a1="${d.id}">Zones</button>
                 ${(d.champs || []).length && d.resident_id ? `<button class="btn btn-primary btn-sm" data-act="envoyerSignature" data-a1="${d.id}">Envoyer</button>` : ''}
                 <button class="btn btn-ghost btn-sm" data-act="annulerDocSignature" data-a1="${d.id}">Annuler</button>`}
          </td>
        </tr>`).join('')}</tbody></table>`
      : '<p class="muted" style="margin:0">Aucun document. Dépose un PDF pour commencer.</p>'}
    </div>`;
}

// Variables de secours si la liste du serveur n'arrive pas.
const VARS_CONTRAT = [
  ['{{nom}}', 'Nom du résident'], ['{{prenom}}', 'Prénom'], ['{{emplacement}}', 'N° d\u2019emplacement'],
  ['{{secteur}}', 'Secteur'], ['{{montant}}', 'Loyer mensuel'], ['{{date_debut}}', 'Début du contrat'], ['{{date_fin}}', 'Fin du contrat'],
];

window.chargerModelesContrat = async () => {
  const zone = $('#modeles-zone'); if (!zone) return;
  try {
    const { modeles } = await api('/api/contrat-modeles');
    zone.innerHTML = (modeles || []).length
      ? `<table><thead><tr><th>Nom</th><th>Type</th><th class="right">Longueur</th><th></th></tr></thead>
        <tbody>${modeles.map((m) => `<tr>
          <td><strong>${esc(m.nom)}</strong></td>
          <td class="muted">${esc(m.type || '—')}</td>
          <td class="right muted">${(m.clauses || '').length.toLocaleString('fr-FR')} car.</td>
          <td class="right">
            <button class="btn btn-ghost btn-sm" data-act="formModeleContrat" data-a1="${m.id}">Éditer</button>
            <button class="btn btn-ghost btn-sm" data-act="supprimerModeleContrat" data-a1="${m.id}">Supprimer</button>
          </td></tr>`).join('')}</tbody></table>`
      : '<span class="muted">Aucun modèle. Importez votre contrat PDF ou créez un modèle vierge.</span>';
  } catch (e) { zone.innerHTML = `<span class="bad">${esc(e.message || 'Erreur')}</span>`; }
};

window.formModeleContrat = async (id) => {
  let m = null;
  if (id) {
    const { modeles } = await api('/api/contrat-modeles');
    m = (modeles || []).find((x) => x.id === id) || null;
  }
  // Variables tirées de la fiche du résident et du tarif, groupées, avec un exemple.
  const vr = await api('/api/contrat-modeles/variables').catch(() => null);
  const vars = vr && vr.variables ? vr.variables
    : VARS_CONTRAT.map(([v, l]) => ({ cle: v.slice(2, -2), libelle: l, valeur: '', groupe: 'Variables' }));
  const groupes = [...new Set(vars.map((v) => v.groupe))];
  const complet = !m || ['importe', 'complet'].includes(m.type);
  openDrawer(`
    <h2>${m ? 'Modifier le modèle' : 'Nouveau modèle de contrat'}</h2>
    <p class="muted" style="margin-top:4px">Placez le curseur dans le texte puis cliquez une information : elle sera remplie
      automatiquement pour chaque locataire${vr && vr.exemple ? ` (exemple affiché : ${esc(vr.exemple)})` : ''}.</p>
    <div class="var-groupes" style="margin:10px 0 4px;max-height:240px;overflow:auto">${groupes.map((g) => `
      <div style="margin-bottom:8px"><div class="muted" style="font-size:12px;font-weight:600;margin-bottom:4px">${esc(g)}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">${vars.filter((v) => v.groupe === g).map((v) => `
          <button type="button" class="btn btn-ghost btn-sm" data-act="insererVarModele" data-a1="{{${esc(v.cle)}}}"
            title="{{${esc(v.cle)}}}${v.valeur ? ' — ex. : ' + esc(v.valeur) : ''}">${esc(v.libelle)}</button>`).join('')}</div>
      </div>`).join('')}</div>
    <form id="f-modele" class="form-grid">
      <label class="full">Nom du modèle *<input name="nom" required value="${m ? esc(m.nom) : ''}" placeholder="Contrat résidentiel annuel"></label>
      <label class="full">Type
        <select name="type">
          <option value="complet"${complet ? ' selected' : ''}>Contrat complet (ce texte est tout le contrat)</option>
          <option value="clauses"${complet ? '' : ' selected'}>Clauses ajoutées au contrat standard de Locamp</option>
        </select></label>
      <label class="full">Texte du contrat
        <textarea id="modele-clauses" name="clauses" rows="18" style="width:100%;font-family:ui-monospace,monospace;font-size:12.5px">${m ? esc(m.clauses || '') : ''}</textarea></label>
      <p class="muted full" style="font-size:12px;margin:0">Mise en page automatique : une ligne en MAJUSCULES devient un titre,
        « 1. » un article numéroté, « - » une puce. L\u2019en-tête du camping, le logo et les cadres de signature sont ajoutés par Locamp.</p>
      <div class="full" style="display:flex;gap:8px">
        <button type="button" class="btn btn-ghost" data-act="apercuModeleContrat" style="flex:1">Aperçu PDF</button>
        <button class="btn btn-primary" style="flex:2">${m ? 'Enregistrer' : 'Créer le modèle'}</button>
      </div>
    </form>`);
  $('#f-modele').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try {
      if (m) { await api('/api/contrat-modeles/' + m.id, { method: 'PUT', body }); toast('Modèle mis à jour'); }
      else { await api('/api/contrat-modeles', { method: 'POST', body }); toast('Modèle créé'); }
      closeDrawer(); chargerModelesContrat();
    } catch (err) { toast(err.message, true); }
  });
};

/* Aperçu du modèle en cours d'édition (non enregistré), rempli avec un vrai locataire. */
window.apercuModeleContrat = async () => {
  const f = $('#f-modele'); if (!f) return;
  // Onglet ouvert tout de suite (sinon bloqué comme fenêtre surgissante), rempli ensuite.
  const onglet = window.open('', '_blank');
  try {
    const headers = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' };
    if (ACTIVE_CAMPING) headers['x-camping-id'] = ACTIVE_CAMPING;
    const r = await fetch(API + '/api/contrat-modeles/apercu', {
      method: 'POST', headers,
      body: JSON.stringify({ clauses: f.querySelector('[name=clauses]').value, type: f.querySelector('[name=type]').value }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Aperçu indisponible'); }
    const url = URL.createObjectURL(await r.blob());
    if (onglet) onglet.location.href = url; else window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  } catch (e) { if (onglet) onglet.close(); toast(e.message, true); }
};

window.insererVarModele = (v) => {
  const ta = $('#modele-clauses'); if (!ta) return;
  const [a, b] = [ta.selectionStart || 0, ta.selectionEnd || 0];
  ta.value = ta.value.slice(0, a) + v + ta.value.slice(b);
  ta.focus(); ta.selectionStart = ta.selectionEnd = a + v.length;
};

window.supprimerModeleContrat = async (id) => {
  if (!await askConfirm('Supprimer ce modèle ? (refusé s\u2019il est utilisé par des contrats)', { titre: 'Supprimer le modèle', ok: 'Supprimer', danger: true })) return;
  try { await api('/api/contrat-modeles/' + id, { method: 'DELETE' }); toast('Modèle supprimé'); chargerModelesContrat(); }
  catch (e) { toast(e.message, true); }
};

window.importerModeleContrat = () => {
  openDrawer(`
    <h2>Importer un contrat existant</h2>
    <p class="muted" style="margin-top:4px">Déposez votre contrat PDF : Locamp en extrait le texte et en fait un modèle. Vous n\u2019aurez plus qu\u2019à remplacer le nom, les dates et le montant par les variables — clique-les dans l\u2019éditeur qui s\u2019ouvrira.</p>
    <form id="f-import-modele" class="form-grid" style="margin-top:12px">
      <label class="full">Contrat PDF *<input type="file" name="file" accept="application/pdf" required></label>
      <label class="full">Nom du modèle<input name="nom" placeholder="(par défaut : nom du fichier)"></label>
      <div class="full"><button class="btn btn-primary btn-block">Importer</button></div>
    </form>
    <p class="muted" style="font-size:12px">PDF texte uniquement — un scan (image) ne peut pas être converti.</p>`);
  $('#f-import-modele').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const { modele } = await api('/api/contrat-modeles/importer', { method: 'POST', body: fd });
      closeDrawer(); toast('Contrat importé — remplace maintenant les passages variables');
      formModeleContrat(modele.id);
      chargerModelesContrat();
    } catch (err) { toast(err.message, true); }
  });
};

window.nouveauContrat = async (residentId) => {
  const [{ modeles }, { resident: r }, cfg] = await Promise.all([
    api('/api/contrat-modeles').catch(() => ({ modeles: [] })),
    api('/api/residents/' + residentId),
    api('/api/factures/config/' + residentId).catch(() => ({})),
  ]);
  const an = new Date().getFullYear();
  // Loyer du tarif appliqué au locataire (tarif du camping, du logement ou particulier).
  const loyerTarif = Number(cfg?.effective?.loyer_mensuel || 0);
  const origineLoyer = cfg?.effective?._loyer_parcelle ? 'loyer de la parcelle' : cfg?.source === 'camping' ? 'tarif du camping' : cfg?.source === 'modele' ? 'tarif du logement' : 'tarif particulier';
  openDrawer(`
    <h2>Nouveau contrat — ${esc((r.prenom || '') + ' ' + r.nom)}</h2>
    <p class="muted" style="margin-top:4px">Le contrat est généré depuis le modèle (variables remplies), puis vous pourrez l\u2019envoyer en signature.</p>
    <form id="f-contrat" class="form-grid" style="margin-top:12px">
      <label class="full">Modèle ${modeles.length ? '' : '<span class="muted">(aucun — créez-en un dans Paramètres)</span>'}
        <select name="modele_id">${['<option value="">— sans modèle (PDF standard) —</option>']
          .concat(modeles.map((m) => `<option value="${m.id}">${esc(m.nom)}</option>`)).join('')}</select></label>
      <label>Début *<input type="date" name="date_debut" required value="${an}-01-01"></label>
      <label>Fin *<input type="date" name="date_fin" required value="${an}-12-31"></label>
      <label>Loyer mensuel (€ TTC)<input type="number" step="0.01" min="0" name="montant_mensuel" placeholder="0"${loyerTarif ? ` value="${loyerTarif}"` : ''}></label>
      <p class="muted full" style="margin:-6px 0 0;font-size:12px">${loyerTarif
        ? `Repris du ${origineLoyer}. Modifiez-le seulement pour un prix négocié avec ce locataire.`
        : 'Aucun tarif configuré pour ce locataire : saisissez le loyer.'}</p>
      <div class="full"><button class="btn btn-primary btn-block">Créer le contrat</button></div>
    </form>`);
  $('#f-contrat').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    body.resident_id = residentId;
    if (!body.modele_id) delete body.modele_id;
    try {
      const { contrat } = await api('/api/contrats', { method: 'POST', body });
      closeDrawer();
      if (await askConfirm(`Contrat ${contrat.numero} créé. Préparez maintenant la signature : vous placerez les zones à remplir et à signer sur le contrat, puis vous l\u2019enverrez au locataire. Rien n\u2019est envoyé à cette étape.`, { titre: 'Contrat créé', ok: 'Placer les zones de signature', annuler: 'Plus tard' })) {
        await contratVersSignature(contrat.id);
      } else { route(); }
    } catch (err) { toast(err.message, true); }
  });
};

window.majTermeDoc = async (id, val) => {
  try {
    await api(`/api/signatures/${id}/dates`, { method: 'PUT', body: { date_fin: val || null } });
    toast(val ? 'Terme mis à jour — le document est suivi dans les échéances' : 'Terme retiré');
  } catch (e) { toast(e.message || 'Erreur', true); route(); }
};

window.regenererContrat = async (id) => {
  try {
    await api(`/api/contrats/${id}/regenerer-pdf`, { method: 'POST' });
    toast('Contrat émis — PDF généré');
    route();
  } catch (e) { toast(e.message || 'Erreur', true); }
};

window.supprimerContrat = async (id, numero, avecPdf) => {
  if (!await askConfirm(avecPdf ? `Supprimer le contrat ${numero || ''} et son PDF ?\n\nIl n'est ni signé, ni en attente chez le résident. C'est définitif.`
    : `Supprimer le brouillon ${numero || ''} ?\n\nIl n'a pas de PDF et n'a jamais été envoyé.`,
    { titre: avecPdf ? 'Supprimer le contrat' : 'Supprimer le brouillon', ok: 'Supprimer', danger: true })) return;
  try {
    await api(`/api/contrats/${id}`, { method: 'DELETE' });
    toast(avecPdf ? 'Contrat supprimé' : 'Brouillon supprimé');
    route();
  } catch (e) { toast(e.message || 'Erreur', true); }
};

window.telechargerContrat = async (id) => {
  try {
    const { url, signe } = await api(`/api/contrats/${id}/pdf`);
    window.open(url, '_blank');
    if (!signe) toast('PDF ouvert — imprimez-le pour une signature papier, puis « Signé (papier) »');
  } catch (e) { toast(e.message || 'Erreur', true); }
};

window.signerContratPapier = async (id) => {
  openDrawer(`
    <h2>Contrat signé sur papier</h2>
    <p class="muted" style="margin-top:4px">Le résident a signé l\u2019exemplaire imprimé. Joins le scan du contrat signé (recommandé — il devient l\u2019exemplaire officiel), ou marque simplement signé.</p>
    <form id="f-papier" class="form-grid" style="margin-top:12px">
      <label class="full">Scan du contrat signé (PDF, facultatif)<input type="file" name="file" accept="application/pdf"></label>
      <label class="full">Note<input name="note" placeholder="ex. signé au bureau le 12/07"></label>
      <div class="full"><button class="btn btn-primary btn-block">Marquer signé</button></div>
    </form>`);
  $('#f-papier').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    if (!fd.get('file') || !fd.get('file').size) fd.delete('file');
    try {
      const r = await api(`/api/contrats/${id}/signer-papier`, { method: 'POST', body: fd });
      closeDrawer(); toast(r.scan_joint ? 'Contrat signé — scan conservé comme exemplaire officiel' : 'Contrat marqué signé (papier)');
      route();
    } catch (err) { toast(err.message, true); }
  });
};

window.ajouterDocResident = (residentId) => {
  openDrawer(`
    <h2>Ajouter un document</h2>
    <form id="f-doc" class="form-grid" style="margin-top:12px">
      <label class="full">Fichier *<input type="file" name="file" required></label>
      <label>Type<select name="type">
        <option value="attestation_assurance">Attestation d\u2019assurance</option>
        <option value="contrat_papier">Contrat signé (papier)</option>
        <option value="piece_identite">Pièce d\u2019identité</option>
        <option value="autre">Autre</option>
      </select></label>
      <label>Date d\u2019expiration<input type="date" name="date_expiration"></label>
      <div class="full muted" style="font-size:12px">Pour une attestation d\u2019assurance : pense aussi à renseigner la date sur la fiche (Modifier → Assurance) pour déclencher les rappels automatiques.</div>
      <div class="full"><button class="btn btn-primary btn-block">Ajouter</button></div>
    </form>`);
  $('#f-doc').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    fd.append('resident_id', residentId);
    try {
      await api('/api/documents', { method: 'POST', body: fd });
      closeDrawer(); toast('Document ajouté'); route();
    } catch (err) { toast(err.message, true); }
  });
};

window.formDocSignature = async () => {
  const { residents } = await api('/api/residents');
  const actifs = residents.filter((r) => r.actif !== false && r.email);
  openDrawer(`
    <h2>Déposer un document à signer</h2>
    <p class="muted" style="margin-top:4px">PDF uniquement. Vous placerez ensuite les zones de signature sur le document.</p>
    <form id="f-docsig" class="form-grid" style="margin-top:14px">
      <label class="full">Fichier PDF *<input type="file" name="file" accept="application/pdf" required></label>
      <label class="full">Titre *<input name="titre" required placeholder="Contrat de location — emplacement 077"></label>
      <label class="full">Signataire *
        <select name="resident_id" required>
          <option value="">— choisir —</option>
          ${actifs.map((r) => `<option value="${r.id}">${esc(r.prenom || '')} ${esc(r.nom)} · ${esc(r.email)}</option>`).join('')}
        </select></label>
      <label class="full">Message d'accompagnement<textarea name="message" rows="2" style="width:100%"></textarea></label>
      <div class="full muted" style="font-size:12.5px;margin-top:2px">Si c\u2019est un contrat (ou tout document à durée limitée), renseignez son terme : Locamp vous préviendra avant l\u2019échéance et le marquera « à refaire ».</div>
      <label>Début de validité<input type="date" name="date_debut"></label>
      <label>Fin de validité (terme)<input type="date" name="date_fin"></label>
      <div class="full"><button class="btn btn-primary btn-block">Déposer le document</button></div>
    </form>
    ${actifs.length ? '' : '<p class="form-error">Aucun résident avec une adresse e-mail — ajoute-la sur sa fiche.</p>'}`);

  $('#f-docsig').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const { document: d } = await api('/api/signatures', { method: 'POST', body: fd });
      closeDrawer();
      toast('Document déposé — place maintenant les zones de signature');
      editeurZones(d.id);
    } catch (err) { toast(err.message, true); }
  });
};

/* --- Éditeur de zones : on clique sur le PDF pour poser les champs --- */
let zonesState = null;

window.editeurZones = async (id) => {
  await chargerPdfJs();
  const { document: doc, url } = await api('/api/signatures/' + id);
  zonesState = { id, champs: [...(doc.champs || [])], outil: 'signature', pages: [] };

  $('#main').innerHTML = `
    <div class="page-head">
      <div><div class="eyebrow"><a href="#/signatures" style="color:inherit;text-decoration:none">← Signatures</a></div>
        <h1>${esc(doc.titre)}</h1></div>
      <div class="toolbar">
        <button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/signatures">Fermer</button>
        <button class="btn btn-primary btn-sm" data-act="enregistrerZones">Enregistrer les zones</button>
      </div>
    </div>

    <div class="map-edit-layout">
      <div>
        <div class="card" style="padding:14px;background:#EFEAE0">
          <div id="pdf-pages"></div>
        </div>
      </div>
      <aside class="map-panel">
        <div class="map-panel-sec">
          <h3>Outil</h3>
          <div class="map-chips" id="outils">
            <button class="map-chip actif" data-t="signature" data-act="choisirOutil" data-a1="signature">Signature</button>
            <button class="map-chip" data-t="texte" data-act="choisirOutil" data-a1="texte">Texte</button>
            <button class="map-chip" data-t="case" data-act="choisirOutil" data-a1="case">Case à cocher</button>
          </div>
          <p class="map-aide" style="padding:12px 0 0;background:none;border:none">Clique sur le document à l'endroit où placer la zone.
            Ensuite, fais-la glisser pour la déplacer, tire le petit carré du coin pour la redimensionner, × pour la retirer.
            Pense à « Enregistrer les zones ».</p>
        </div>
        <div class="map-panel-sec">
          <h3>Zones posées <span class="map-count" id="nb-zones">0</span></h3>
          <div id="liste-zones"></div>
        </div>
      </aside>
    </div>`;

  const box = $('#pdf-pages');
  const pdf = await pdfjsLib.getDocument(url).promise;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const larg = Math.min(box.clientWidth - 4, 740);
    const vp = page.getViewport({ scale: larg / base.width });

    const holder = document.createElement('div');
    holder.className = 'pdf-page';
    holder.dataset.page = n;
    holder.style.cssText = `position:relative;margin:0 auto 14px;width:${vp.width}px;height:${vp.height}px;box-shadow:var(--shadow-s);border-radius:4px;overflow:hidden;background:#fff;cursor:crosshair`;

    const canvas = document.createElement('canvas');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = vp.width * dpr; canvas.height = vp.height * dpr;
    canvas.style.cssText = 'width:100%;height:100%;display:block';
    holder.appendChild(canvas);
    box.appendChild(holder);

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;

    holder.addEventListener('click', (e) => {
      if (e.target.closest('.zone')) return;
      const r = holder.getBoundingClientRect();
      poserZone(n, ((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100);
    });
  }
  dessinerZones();
};

window.choisirOutil = (t) => {
  zonesState.outil = t;
  document.querySelectorAll('#outils .map-chip').forEach((b) => b.classList.toggle('actif', b.dataset.t === t));
};

async function poserZone(page, x, y) {
  const t = zonesState.outil;
  const def = t === 'signature' ? { w: 30, h: 9 } : t === 'case' ? { w: 55, h: 2.4 } : { w: 34, h: 4 };
  let label = null;
  if (t === 'case') {
    label = await askPrompt('Texte de la case à cocher', 'Je certifie avoir lu et approuvé le document');
    if (label === null) return;
  } else if (t === 'texte') {
    label = await askPrompt('Intitulé du champ', 'Nom et prénom');
    if (label === null) return;
  }
  zonesState.champs.push({
    id: 'z' + Math.random().toString(36).slice(2, 9),
    type: t, page, x: Math.max(0, x - def.w / 2), y: Math.max(0, y - def.h / 2),
    w: def.w, h: def.h, label, requis: true,
  });
  dessinerZones();
}

function dessinerZones() {
  document.querySelectorAll('.zone').forEach((z) => z.remove());
  const COUL = { signature: '#175243', texte: '#3D5A99', case: '#B98A3C' };
  const LIB = { signature: 'Signature', texte: 'Texte', case: 'Case' };

  for (const c of zonesState.champs) {
    const holder = document.querySelector(`.pdf-page[data-page="${c.page}"]`);
    if (!holder) continue;
    const d = document.createElement('div');
    d.className = 'zone';
    d.dataset.id = c.id;
    d.style.cssText = `position:absolute;left:${c.x}%;top:${c.y}%;width:${c.w}%;height:${c.h}%;
      border:2px solid ${COUL[c.type]};background:${COUL[c.type]}22;border-radius:4px;
      display:flex;align-items:center;justify-content:center;font:600 10px Inter,sans-serif;
      color:${COUL[c.type]};cursor:pointer`;
    d.title = (c.label || LIB[c.type]) + ' — glisser pour déplacer, coin pour agrandir';
    d.style.cursor = 'move';
    d.style.touchAction = 'none';
    d.style.userSelect = 'none';
    d.innerHTML = `<span style="pointer-events:none;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:0 4px">${esc(c.type === 'signature' ? LIB[c.type] : (c.label || LIB[c.type]))}</span>
      <button type="button" class="zone-suppr" title="Retirer la zone" aria-label="Retirer la zone"
        style="position:absolute;top:-9px;right:-9px;width:18px;height:18px;border-radius:50%;border:none;background:${COUL[c.type]};color:#fff;font:700 11px/18px Inter,sans-serif;padding:0;cursor:pointer">×</button>
      <span class="zone-taille" title="Agrandir / réduire"
        style="position:absolute;right:-5px;bottom:-5px;width:12px;height:12px;border-radius:3px;background:${COUL[c.type]};cursor:nwse-resize"></span>`;
    d.querySelector('.zone-suppr').addEventListener('pointerdown', (e) => e.stopPropagation());
    d.querySelector('.zone-suppr').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (await askConfirm(`Retirer la zone « ${c.label || LIB[c.type]} » ?`, { titre: 'Retirer la zone', ok: 'Retirer', danger: true })) {
        zonesState.champs = zonesState.champs.filter((x) => x.id !== c.id);
        dessinerZones();
      }
    });
    d.addEventListener('click', (e) => e.stopPropagation());   // pas de nouvelle zone sous celle-ci
    // Déplacer (corps) ou redimensionner (coin), en % de la page : souris et doigt.
    d.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const r = holder.getBoundingClientRect();
      const taille = e.target.classList.contains('zone-taille');
      const depart = { px: e.clientX, py: e.clientY, x: c.x, y: c.y, w: c.w, h: c.h };
      d.setPointerCapture(e.pointerId);
      const bouger = (ev) => {
        const dx = ((ev.clientX - depart.px) / r.width) * 100;
        const dy = ((ev.clientY - depart.py) / r.height) * 100;
        if (taille) {
          c.w = Math.min(100 - c.x, Math.max(4, depart.w + dx));
          c.h = Math.min(100 - c.y, Math.max(1.5, depart.h + dy));
        } else {
          c.x = Math.min(100 - c.w, Math.max(0, depart.x + dx));
          c.y = Math.min(100 - c.h, Math.max(0, depart.y + dy));
        }
        d.style.left = c.x + '%'; d.style.top = c.y + '%';
        d.style.width = c.w + '%'; d.style.height = c.h + '%';
      };
      const fin = () => {
        d.removeEventListener('pointermove', bouger);
        d.removeEventListener('pointerup', fin);
        d.removeEventListener('pointercancel', fin);
      };
      d.addEventListener('pointermove', bouger);
      d.addEventListener('pointerup', fin);
      d.addEventListener('pointercancel', fin);
    });
    holder.appendChild(d);
  }

  $('#nb-zones').textContent = zonesState.champs.length;
  $('#liste-zones').innerHTML = zonesState.champs.length
    ? zonesState.champs.map((c) => `<div class="muted" style="font-size:12.5px;padding:5px 0;border-bottom:1px solid #F1EDE2">
        <strong style="color:${COUL[c.type]}">${LIB[c.type]}</strong> · p.${c.page}${c.label ? ` — ${esc(c.label.slice(0, 30))}` : ''}</div>`).join('')
    : '<p class="muted" style="margin:0;font-size:12.5px">Aucune zone. Clique sur le document.</p>';
}

window.enregistrerZones = async () => {
  try {
    await api(`/api/signatures/${zonesState.id}/champs`, { method: 'PUT', body: { champs: zonesState.champs } });
    toast('Zones enregistrées');
    // L'éditeur s'affiche sous le hash #/signatures : le réassigner ne déclenche
    // aucun hashchange, donc aucun rafraîchissement. On rend la vue directement.
    if (location.hash.replace(/^#\/?/, '') === 'signatures') route();
    else location.hash = '#/signatures';
  } catch (e) { toast(e.message, true); }
};

window.renvoyerSignature = (id) => window.envoyerSignature(id, true);
window.envoyerSignature = async (id, relance) => {
  if (!await askConfirm(relance === true ? 'Renvoyer maintenant l’e-mail et la notification au résident ?' : 'Envoyer le document au signataire par e-mail ?')) return;
  try {
    const r = await api(`/api/signatures/${id}/envoyer`, { method: 'POST' });
    toast(r.email === false ? 'L’envoi d’e-mails n’est pas configuré : aucun e-mail n’est parti.'
      : `E-mail envoyé à ${r.envoye_a}${r.notification && r.espace ? ', et notification dans son espace locataire' : r.espace ? '' : ' (pas encore d’espace locataire : e-mail seul)'}`, r.email === false);
    route();
  } catch (e) { toast(e.message, true); }
};

window.annulerDocSignature = async (id) => {
  if (!await askConfirm('Annuler ce document ?')) return;
  try { await api(`/api/signatures/${id}`, { method: 'DELETE' }); toast('Document annulé'); route(); }
  catch (e) { toast(e.message, true); }
};

/* Récapitulatif de transaction (PDF façon prestataire de confiance) */
window.recapSignature = async (id) => {
  try {
    const headers = { Authorization: 'Bearer ' + TOKEN };
    if (ACTIVE_CAMPING) headers['x-camping-id'] = ACTIVE_CAMPING;
    const r = await fetch(API + `/api/signatures/${id}/recap`, { headers });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Récapitulatif indisponible'); }
    const url = URL.createObjectURL(await r.blob());
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { toast(e.message, true); }
};

window.voirSignature = async (id) => {
  const { document: d, url, preuve } = await api('/api/signatures/' + id);
  openDrawer(`
    <h2>Preuve de signature</h2>
    <p class="muted" style="margin-top:4px">${esc(d.titre)}</p>
    ${preuve ? `
      <ul class="list-tight" style="margin-top:14px">
        <li><span>Signataire</span><span><strong>${esc(preuve.signataire_nom)}</strong></span></li>
        <li><span>E-mail</span><span>${esc(preuve.signataire_email || '—')}</span></li>
        <li><span>Date et heure</span><span>${new Date(preuve.horodatage).toLocaleString('fr-FR')}</span></li>
        <li><span>Adresse IP</span><span><code>${esc(preuve.ip)}</code></span></li>
        <li><span>Navigateur</span><span class="muted" style="font-size:11px">${esc((preuve.user_agent || '—').slice(0, 46))}…</span></li>
      </ul>
      <h2 style="margin-top:18px">Intégrité</h2>
      <p class="muted" style="font-size:11.5px;word-break:break-all;line-height:1.7">
        Empreinte du document présenté :<br><code>${esc(preuve.hash_original)}</code><br><br>
        Empreinte du document signé :<br><code>${esc(preuve.hash_signe)}</code></p>
      ${preuve.signature_png ? `<h2 style="margin-top:18px">Signature manuscrite</h2>
        <img src="${preuve.signature_png}" alt="signature" style="max-width:100%;border:1px solid var(--hairline);border-radius:8px;background:#fff;padding:8px">` : ''}
    ` : '<p class="muted">Dossier de preuve introuvable.</p>'}
    <a class="btn btn-primary btn-block" style="margin-top:18px" href="${url}" target="_blank" rel="noopener">Ouvrir le document signé</a>`);
};

/* ---------- Facturation électronique : connecteur Plateforme Agreee (OD) ---------- */
function renderEfactureCard(cx, plateformes) {
  const platNom = (code) => (plateformes.find((x) => x.code === code) || {}).nom || code;

  /* Le SIRET compte quatorze chiffres. Le champ en affichait neuf — un SIREN —
     sans que rien ne le signale, alors que c'est une mention obligatoire des
     factures et le déclencheur de Factur-X. On informe sans bloquer : un
     camping en cours d'immatriculation doit pouvoir enregistrer le reste. */
  const majSiretInfo = () => {
    const ch = $('#cfg-siret'); const info = $('#cfg-siret-info');
    if (!ch || !info) return;
    const n = String(ch.value || '').replace(/\D/g, '').length;
    if (!n) { info.textContent = ''; info.style.color = ''; return; }
    if (n === 14) { info.textContent = '14 chiffres — format valide.'; info.style.color = 'var(--sapin)'; return; }
    info.style.color = 'var(--laiton)';
    info.textContent = n === 9
      ? '9 chiffres : c\u2019est un SIREN. Le SIRET en compte 14 (SIREN + 5 chiffres d\u2019établissement). '
        + 'Sans SIRET complet, la facturation électronique sera refusée.'
      : n + ' chiffre' + (n > 1 ? 's' : '') + ' sur les 14 attendus.';
  };
  $('#cfg-siret')?.addEventListener('input', majSiretInfo);
  majSiretInfo();

  /* Envoi automatique actif sans expéditeur : les factures partent avec
     l'adresse de repli du serveur, que le résident ne reconnaît pas. */
  const majExpInfo = () => {
    const ch = $('#cfg-exp'); const info = $('#cfg-exp-info');
    if (!ch || !info) return;
    const auto = document.querySelector('[name="email_auto"]')?.value !== 'false';
    if (auto && !String(ch.value || '').trim()) {
      info.style.color = 'var(--laiton)';
      info.textContent = 'L\u2019envoi automatique est actif mais aucun expéditeur n\u2019est défini : '
        + 'vos factures partiront depuis une adresse que vos résidents ne reconnaîtront pas.';
    } else { info.textContent = ''; info.style.color = ''; }
  };
  $('#cfg-exp')?.addEventListener('input', majExpInfo);
  document.querySelector('[name="email_auto"]')?.addEventListener('change', majExpInfo);
  majExpInfo();

  /* ---- Modifications non enregistrées ----------------------------
     Six sections, six boutons : c'est volontaire — ce sont six domaines
     indépendants, et un bouton unique renverrait tout à chaque fois.
     Le défaut était ailleurs : une modification non enregistrée
     disparaissait sans un mot.

     Chaque formulaire retient l'état de ses champs au chargement ; dès
     qu'un champ s'en écarte, son bouton le dit et quitter demande
     confirmation. */
  const surveillerModifs = () => {
    const formulaires = [...document.querySelectorAll('#main form')];
    if (!formulaires.length) return;

    /* L'empreinte est relevée sur le DOM, pas sur les données du serveur :
       un champ vide côté serveur et un champ vide à l'écran ne sont pas
       toujours la même chaîne, ce qui produirait de fausses alertes. */
    const empreinte = (f) => [...f.elements]
      .filter((el) => el.name && el.type !== 'file' && el.type !== 'submit' && el.type !== 'button')
      .map((el) => el.name + '=' + (el.type === 'checkbox' ? el.checked : el.value))
      .join('\u0001');

    formulaires.forEach((f) => {
      f.dataset.etatInitial = empreinte(f);

      const majRepere = () => {
        const modifie = empreinte(f) !== f.dataset.etatInitial;
        f.dataset.modifie = modifie ? '1' : '';
        const btn = f.querySelector('button.btn-primary');
        if (!btn) return;
        if (!btn.dataset.libelle) btn.dataset.libelle = btn.textContent.trim();
        btn.textContent = modifie ? '\u2022 ' + btn.dataset.libelle : btn.dataset.libelle;
        btn.style.boxShadow = modifie ? '0 0 0 3px rgba(185,138,60,.30)' : '';
        btn.title = modifie ? 'Modifications non enregistrées dans cette section.' : '';
      };

      f.addEventListener('input', majRepere);
      f.addEventListener('change', majRepere);
      /* Après un envoi réussi la vue est rechargée : l'empreinte repart de
         zéro. On remet quand même le repère à plat tout de suite, pour que
         le bouton ne reste pas marqué le temps de l'aller-retour réseau. */
      f.addEventListener('submit', () => {
        f.dataset.etatInitial = empreinte(f);
        f.dataset.modifie = '';
        majRepere();
      });
    });

    const sectionsModifiees = () => [...document.querySelectorAll('#main form[data-modifie="1"]')]
      .map((f) => (f.closest('.card')?.querySelector('h2')?.textContent || '').trim())
      .filter(Boolean);

    /* Fermeture d'onglet ou rechargement : le navigateur impose son propre
       texte, on ne peut que demander l'arrêt. */
    const avantFermeture = (e) => {
      if (!sectionsModifiees().length) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', avantFermeture);

    /* Navigation interne : là on peut nommer les sections concernées.
       En capture, pour intercepter le clic avant que le routeur ne parte. */
    const avantNavigation = async (e) => {
      const lien = e.target.closest?.('a[href^="#/"]');
      if (!lien) return;
      const noms = sectionsModifiees();
      if (!noms.length) return;
      e.preventDefault();
      e.stopPropagation();
      const liste = noms.map((n) => '\u2022 ' + n).join('\n');
      const ok = await askConfirm(
        'Quitter sans enregistrer ?\n\n'
        + 'Ces sections ont des modifications non enregistrées :\n' + liste
        + '\n\nChaque section a son propre bouton « Enregistrer » : les '
        + 'modifications seront perdues.',
        { ok: 'Quitter sans enregistrer', danger: true }
      );
      if (!ok) return;
      document.removeEventListener('click', avantNavigation, true);
      window.removeEventListener('beforeunload', avantFermeture);
      location.hash = lien.getAttribute('href');
    };
    document.addEventListener('click', avantNavigation, true);

    /* La surveillance ne vaut que pour cet écran : en changeant de vue, on
       la retire, sinon elle avertirait sur des formulaires disparus. */
    const nettoyer = () => {
      if (location.hash.startsWith('#/parametres')) return;
      document.removeEventListener('click', avantNavigation, true);
      window.removeEventListener('beforeunload', avantFermeture);
      window.removeEventListener('hashchange', nettoyer);
    };
    window.addEventListener('hashchange', nettoyer);
  };
  surveillerModifs();
  const intro = `<p class="muted" style="margin-top:4px">Locamp pilote vos flux ; la transmission réglementaire passe par votre <strong>plateforme agréée</strong> (PA). Réforme : réception obligatoire au 1er sept. 2026, émission/e-reporting au 1er sept. 2027 pour les TPE/PME.</p>`;
  const connecte = cx && (cx.statut === 'connecte' || cx.statut === 'connectee');
  if (connecte) {
    return `
    <div class="card" style="margin-top:16px">
      <div class="card-actions"><h2 style="margin:0">Facturation électronique</h2>
        <span class="badge reglee">Connectée &mdash; ${esc(platNom(cx.pa_code))}</span></div>
      ${intro}
      <div class="stat" style="margin-top:10px"><span class="k">Adresse de routage</span><span class="v">${esc(cx.adresse_routage || '&mdash;')}</span></div>
      ${cx.message ? `<p class="muted">${esc(cx.message)}</p>` : ''}
      <div class="card-actions" style="margin-top:10px">
        <button class="btn btn-ghost btn-sm" data-act="deconnecterPA">Deconnecter</button></div>

      <div style="border-top:1px solid var(--trait,#E4DCC8);margin-top:16px;padding-top:12px">
        <h3 style="margin:0 0 2px;font-size:15px">E-reporting (ventes aux particuliers)</h3>
        <p class="muted" style="margin:0 0 10px;font-size:12px">Vos ventes B2C ne partent pas en Factur-X : on transmet leurs donnees agregees a la PA. Les clients entreprise en sont exclus (ils partent en Factur-X).</p>
        <div class="form-grid">
          <label>Periode<input type="month" id="erep-periode" value="${new Date().toISOString().slice(0, 7)}"></label>
          <label>Type<select id="erep-type"><option value="transaction">Transactions (ventes)</option><option value="encaissement">Encaissements (paiements recus)</option></select></label>
          <div class="full"><button class="btn btn-primary btn-sm" data-act="efApercu">Apercu de la periode</button></div>
        </div>
        <div id="erep-apercu" style="margin-top:10px"></div>
        <h3 style="margin:16px 0 6px;font-size:14px">Periodes deja transmises</h3>
        <div id="erep-histo" class="muted">Chargement&hellip;</div>
      </div>

      <div style="border-top:1px solid var(--trait,#E4DCC8);margin-top:16px;padding-top:12px">
        <div class="card-actions"><h3 style="margin:0;font-size:15px">Factures fournisseurs reçues</h3>
          <button class="btn btn-ghost btn-sm" data-act="efRecuesSync">Synchroniser</button></div>
        <p class="muted" style="margin:2px 0 8px;font-size:12px">Les factures que vos fournisseurs vous adressent via la plateforme. À accepter ou refuser (statut renvoyé à l'émetteur).</p>
        <div id="recues-zone" class="muted">Chargement&hellip;</div>
      </div>
    </div>`;
  }
  const opts = plateformes.map((x) => `<option value="${esc(x.code)}">${esc(x.nom)}</option>`).join('');
  return `
    <div class="card" style="margin-top:16px">
      <div class="card-actions"><h2 style="margin:0">Facturation électronique</h2>
        <span class="badge en_retard">Non connectée</span></div>
      ${intro}
      <div class="form-grid" style="margin-top:12px">
        <label>Plateforme agréée
          <select id="ef-pa" data-act="efRenderChamps" data-evt="change">${opts || '<option value="">Aucune disponible</option>'}</select></label>
        <div id="ef-champs" class="full"></div>
        <div class="full"><button class="btn btn-primary btn-sm" data-act="connecterPA">Connecter</button></div>
      </div>
    </div>`;
}
window.efRenderChamps = () => {
  const sel = $('#ef-pa'); const zone = $('#ef-champs');
  if (!sel || !zone) return;
  const plat = (window._efPlats || []).find((x) => x.code === sel.value);
  const champs = (plat && plat.champs_config) || [];
  zone.innerHTML = champs.length
    ? champs.map((ch) => `<label>${esc(ch.libelle)}${ch.requis ? ' *' : ''}<input data-ef="${esc(ch.cle)}" type="${ch.secret ? 'password' : 'text'}" autocomplete="off"></label>`).join('')
    : '<p class="muted">Aucun parametre requis pour cette plateforme.</p>';
};
window.connecterPA = async () => {
  const sel = $('#ef-pa'); if (!sel || !sel.value) return;
  const config = {};
  document.querySelectorAll('#ef-champs [data-ef]').forEach((i) => { if (i.value) config[i.dataset.ef] = i.value; });
  try {
    const r = await api('/api/efacture/connexion', { method: 'POST', body: { pa_code: sel.value, config } });
    toast(r.message || 'Plateforme connectee'); route();
  } catch (e) { toast(e.message || 'Echec de la connexion', true); }
};
window.deconnecterPA = async () => {
  if (!await askConfirm("Déconnecter la plateforme agréée ? Les flux ne seront plus transmis tant qu'une plateforme n'est pas reconnectée.", { ok: 'Déconnecter', danger: true })) return;
  try { await api('/api/efacture/connexion', { method: 'DELETE' }); toast('Plateforme déconnectée'); route(); }
  catch (e) { toast(e.message || 'Erreur', true); }
};
window.efApercu = async () => {
  const per = ($('#erep-periode') || {}).value; const type = ($('#erep-type') || {}).value || 'transaction';
  const zone = $('#erep-apercu'); if (!zone) return;
  if (!per) { zone.innerHTML = '<p class="muted">Choisissez une periode.</p>'; return; }
  zone.innerHTML = '<p class="muted">Calcul&hellip;</p>';
  try {
    const lot = await api(`/api/efacture/ereporting?periode=${per}&type=${type}`);
    const vent = (lot.ventilation_tva || []).map((v) =>
      `<tr><td>${dfrTaux(v.taux)} %</td><td class="right">${eur(v.base_ht)}</td><td class="right">${eur(v.montant_tva)}</td></tr>`).join('');
    const exclues = (lot.exclues_b2b || []).length;
    zone.innerHTML = `
      <div class="stat"><span class="k">Operations B2C</span><span class="v">${lot.nb_operations || 0}</span></div>
      <div class="stat"><span class="k">Total TTC</span><span class="v">${eur(lot.total_ttc)}</span></div>
      ${type === 'transaction' ? `<table style="margin-top:8px"><thead><tr><th>Taux</th><th class="right">Base HT</th><th class="right">TVA</th></tr></thead><tbody>${vent || '<tr><td colspan="3" class="muted">Aucune vente sur la periode.</td></tr>'}</tbody></table>` : ''}
      ${exclues ? `<p class="muted" style="margin-top:6px">${exclues} facture(s) entreprise exclue(s) (transmises en Factur-X).</p>` : ''}
      <div style="margin-top:10px"><button class="btn btn-primary btn-sm" data-act="efTransmettre">Transmettre cette periode a la PA</button></div>`;
  } catch (e) { zone.innerHTML = `<p class="bad">${esc(e.message || 'Erreur')}</p>`; }
};
window.efTransmettre = async () => {
  const per = ($('#erep-periode') || {}).value; const type = ($('#erep-type') || {}).value || 'transaction';
  if (!await askConfirm(`Transmettre l'e-reporting ${type} de ${per} ? Une periode transmise est figee.`, { ok: 'Transmettre' })) return;
  try {
    const r = await api('/api/efacture/ereporting', { method: 'POST', body: { periode: per, type } });
    toast(r.message || `Periode ${per} transmise` + (r.doc_externe_id ? ` (ref. ${r.doc_externe_id})` : ''));
    efHistorique();
  } catch (e) { toast(e.message || 'Echec de la transmission', true); }
};
window.efHistorique = async () => {
  const zone = $('#erep-histo'); if (!zone) return;
  try {
    const { lots } = await api('/api/efacture/ereporting/historique');
    if (!lots || !lots.length) { zone.innerHTML = '<span class="muted">Aucune periode transmise pour le moment.</span>'; return; }
    zone.innerHTML = `<table><thead><tr><th>Periode</th><th>Type</th><th class="right">TTC</th><th>Transmis le</th><th>Ref. PA</th></tr></thead><tbody>${
      lots.map((l) => `<tr><td>${esc(l.periode)}</td><td>${esc(l.type)}</td><td class="right">${eur(l.total_ttc || (l.donnees && l.donnees.total_ttc))}</td><td class="muted">${l.transmis_at ? dfr(l.transmis_at) : '&mdash;'}</td><td class="muted">${esc(l.doc_externe_id || '&mdash;')}</td></tr>`).join('')
    }</tbody></table>`;
  } catch (e) { zone.innerHTML = `<span class="bad">${esc(e.message || 'Erreur')}</span>`; }
};
window.efRecuesSync = async () => {
  const zone = $('#recues-zone'); if (zone) zone.innerHTML = '<span class="muted">Synchronisation&hellip;</span>';
  try {
    const r = await api('/api/efacture/recues/sync', { method: 'POST' });
    toast(r.importees ? `${r.importees} facture(s) fournisseur importée(s)` : 'Aucune nouvelle facture');
    efRecuesLoad();
  } catch (e) { toast(e.message || 'Échec de la synchronisation', true); efRecuesLoad(); }
};
const EF_RECUE_STATUT = { recue: 'reçue', acceptee: 'acceptée', refusee: 'refusée', litige: 'en litige', comptabilisee: 'comptabilisée' };
const EF_RECUE_BADGE = { recue: 'en_retard', acceptee: 'reglee', refusee: 'annulee', litige: 'partielle', comptabilisee: 'reglee' };
window.efRecuesLoad = async () => {
  const zone = $('#recues-zone'); if (!zone) return;
  try {
    const { recues } = await api('/api/efacture/recues');
    if (!recues || !recues.length) { zone.innerHTML = '<span class="muted">Aucune facture reçue. Cliquez « Synchroniser ».</span>'; return; }
    zone.innerHTML = `<table><thead><tr><th>Émetteur</th><th>N°</th><th>Date</th><th class="right">TTC</th><th>Statut</th><th></th></tr></thead><tbody>${
      recues.map((f) => `<tr>
        <td>${esc(f.emetteur_nom || '—')}${f.emetteur_siren ? `<br><span class="muted" style="font-size:11px">SIREN ${esc(f.emetteur_siren)}</span>` : ''}</td>
        <td>${esc(f.numero || '—')}</td>
        <td class="muted">${f.date_facture ? dfr(f.date_facture) : '—'}</td>
        <td class="right">${eur(f.total_ttc)}</td>
        <td><span class="badge ${EF_RECUE_BADGE[f.statut] || ''}">${EF_RECUE_STATUT[f.statut] || esc(f.statut)}</span>${f.motif ? `<br><span class="muted" style="font-size:11px">${esc(f.motif)}</span>` : ''}</td>
        <td class="right">${f.statut === 'recue'
          ? `<button class="btn btn-ghost btn-sm" data-act="efRecueStatut" data-a1="${f.id}" data-a2="acceptee">Accepter</button>
             <button class="btn btn-ghost btn-sm" data-act="efRecueStatut" data-a1="${f.id}" data-a2="refusee">Refuser</button>`
          : (f.statut === 'acceptee' ? `<button class="btn btn-ghost btn-sm" data-act="efRecueStatut" data-a1="${f.id}" data-a2="comptabilisee">Marquer comptabilisée</button>` : '')}</td>
      </tr>`).join('')
    }</tbody></table>`;
  } catch (e) { zone.innerHTML = `<span class="bad">${esc(e.message || 'Erreur')}</span>`; }
};
window.efRecueStatut = async (id, statut) => {
  let motif = null;
  if (statut === 'refusee') {
    motif = await askPrompt('Motif du refus', '', { titre: 'Refuser la facture', placeholder: 'ex. montant erroné, prestation non reçue…' });
    if (motif == null) return;
  }
  try {
    await api(`/api/efacture/recues/${id}/statut`, { method: 'POST', body: { statut, motif } });
    toast('Statut mis à jour'); efRecuesLoad();
  } catch (e) { toast(e.message || 'Erreur', true); }
};
function dfrTaux(t) { const n = Number(t || 0); return Number.isInteger(n) ? String(n) : String(n).replace('.', ','); }

/* --- Tarif du camping : un tarif pour tous, ajusté selon le foyer --- */
async function chargerTarifCamping() {
  const form = $('#f-tarif');
  const zone = $('#tarif-foyers');
  if (!form || !zone) return;
  let donnees;
  try { donnees = await api('/api/factures/tarif-camping'); }
  catch (err) { zone.textContent = err.message; return; }
  const tarif = donnees.tarif || {};
  const lignes = tarif.lignes || [];
  const champ = (n, v) => { if (v != null && v !== '' && form.elements[n]) form.elements[n].value = v; };
  champ('actif', tarif.loyer ? String(tarif.actif !== false) : 'true');
  champ('tva', tarif.tva ?? 10);
  champ('loyer', tarif.loyer);
  [0, 1, 2, 3].forEach((i) => { champ(`l${i + 1}_designation`, lignes[i]?.designation); champ(`l${i + 1}_pu`, lignes[i]?.pu_ttc); champ(`l${i + 1}_pp`, lignes[i]?.par_personne ? '1' : ''); });
  const s = tarif.supplements || {};
  champ('adulte', s.adulte); champ('enfant', s.enfant); champ('animal', s.animal);

  const lire = () => {
    const f = Object.fromEntries(new FormData(form).entries());
    const n = (v) => Number(String(v || '').replace(',', '.')) || 0;
    return {
      actif: f.actif === 'true', tva: Number(f.tva), loyer: n(f.loyer),
      lignes: [1, 2, 3, 4].map((i) => ({ designation: (f[`l${i}_designation`] || '').trim(), pu_ttc: n(f[`l${i}_pu`]), par_personne: f[`l${i}_pp`] === '1' }))
        .filter((l) => l.designation && l.pu_ttc > 0),
      supplements: { adulte: n(f.adulte), enfant: n(f.enfant), animal: n(f.animal) },
    };
  };
  const total = (t, r) => {
    const loyer = r.loyer_parcelle > 0 ? r.loyer_parcelle : t.loyer;
    if (!t.actif || !(loyer > 0)) return null;
    return loyer + t.lignes.reduce((a, l) => a + l.pu_ttc * (l.par_personne ? r.adultes + r.enfants : 1), 0)
      + t.supplements.adulte * Math.max(0, r.adultes - 1) + t.supplements.enfant * r.enfants + t.supplements.animal * r.animaux;
  };

  const residents = donnees.residents || [];
  if (!residents.length) { zone.textContent = 'Aucun résident sur un emplacement.'; return; }
  const nb = (r, k, min) => `<input type="number" min="${min}" max="20" step="1" value="${r[k]}" data-k="${k}" style="width:64px">`;
  zone.classList.remove('muted');
  zone.innerHTML = `
    <table><thead><tr><th>Empl.</th><th>Résident</th><th class="right">Adultes</th><th class="right">Enfants &lt; 7 ans</th><th class="right">Animaux</th><th class="right">Par mois</th></tr></thead>
    <tbody>${residents.map((r) => `<tr data-id="${r.id}" data-source="${r.source}" data-parcelle="${Number(r.loyer_parcelle) || ''}">
      <td data-l="Empl.">${esc(String(r.emplacement ?? ''))}</td>
      <td data-l="Résident">${esc(`${r.prenom || ''} ${r.nom || ''}`.trim())}</td>
      <td class="right" data-l="Adultes">${nb(r, 'adultes', 1)}</td>
      <td class="right" data-l="Enfants < 7 ans">${nb(r, 'enfants', 0)}</td>
      <td class="right" data-l="Animaux">${nb(r, 'animaux', 0)}</td>
      <td class="right" data-l="Par mois" data-total></td></tr>`).join('')}</tbody></table>
    <div style="margin-top:12px"><button class="btn btn-primary" id="btn-foyers" disabled>Enregistrer les foyers</button></div>`;

  const ligneDe = (tr) => {
    const v = (k, min) => { const x = Math.floor(Number(tr.querySelector(`[data-k="${k}"]`).value)); return Number.isFinite(x) && x >= min ? Math.min(x, 20) : min; };
    return { id: tr.dataset.id, adultes: v('adultes', 1), enfants: v('enfants', 0), animaux: v('animaux', 0), loyer_parcelle: Number(tr.dataset.parcelle) || 0 };
  };
  const initial = {}; residents.forEach((r) => { initial[r.id] = `${r.adultes}/${r.enfants}/${r.animaux}`; });
  const modifies = () => [...zone.querySelectorAll('tr[data-id]')].map(ligneDe)
    .filter((r) => initial[r.id] !== `${r.adultes}/${r.enfants}/${r.animaux}`);
  const rafraichir = () => {
    const t = lire();
    zone.querySelectorAll('tr[data-id]').forEach((tr) => {
      const cell = tr.querySelector('[data-total]');
      if (tr.dataset.source !== 'camping') {
        cell.innerHTML = `<span class="muted" title="Tarif réglé sur la fiche du résident">${tr.dataset.source === 'modele' ? 'modèle du logement' : 'tarif particulier'}</span>`;
        return;
      }
      const m = total(t, ligneDe(tr));
      cell.innerHTML = m == null ? '<span class="muted">—</span>' : `<strong>${eur(m)}</strong>`;
    });
    $('#btn-foyers').disabled = !modifies().length;
  };
  zone.addEventListener('input', rafraichir);
  form.addEventListener('input', rafraichir);
  rafraichir();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = lire();
    try { await api('/api/factures/tarif-camping', { method: 'PUT', body: { tarif: t } }); toast('Tarif enregistré'); }
    catch (err) { toast(err.message, true); }
  });
  $('#btn-foyers').addEventListener('click', async () => {
    const foyers = modifies();
    if (!foyers.length) return;
    const btn = $('#btn-foyers'); btn.disabled = true;
    try {
      await api('/api/factures/tarif-camping', { method: 'PUT', body: { foyers } });
      foyers.forEach((r) => { initial[r.id] = `${r.adultes}/${r.enfants}/${r.animaux}`; });
      toast(foyers.length > 1 ? `${foyers.length} foyers enregistrés` : 'Foyer enregistré');
    } catch (err) { toast(err.message, true); }
    rafraichir();
  });
}

/* --- Loyer de chaque parcelle : saisie, import d'une liste, augmentation --- */
// « 6G et 6D : 510 », « 40G 40D : 485 », « 2: 550 » -> [{numeros:['6G','6D'], montant:510}]
function lireListeLoyers(texte) {
  const lignes = [], erreurs = [];
  String(texte || '').split(/\r?\n/).forEach((brut) => {
    const l = brut.trim();
    if (!l) return;
    const m = l.match(/^(.+?)\s*[:=]\s*([\d\s.,]+?)\s*(?:€|eur(?:os?)?)?\s*$/i);
    if (!m) { erreurs.push(l); return; }
    const montant = Number(m[2].replace(/\s/g, '').replace(',', '.'));
    const numeros = m[1].split(/\s*(?:,|;|\bet\b|&|\+|\s)\s*/i).map((s) => s.trim()).filter(Boolean);
    if (!numeros.length || !(montant >= 0)) { erreurs.push(l); return; }
    lignes.push({ numeros, montant: Math.round(montant * 100) / 100 });
  });
  return { lignes, erreurs };
}
const cleParcelle = (n) => String(n ?? '').trim().toUpperCase().replace(/\s+/g, '').replace(/^0+(?=\d)/, '');

async function chargerLoyersParcelles() {
  const zone = $('#loyers-parcelles');
  if (!zone) return;
  let d;
  try { d = await api('/api/emplacements/tarifs'); }
  catch (err) { zone.textContent = err.message; return; }
  const emps = d.emplacements || [];
  if (!emps.length) { zone.textContent = 'Aucun emplacement. Créez-les dans Carte › Emplacements.'; return; }
  const initial = {}; emps.forEach((e) => { initial[e.id] = e.loyer_base; });
  const SRC = { resident: 'tarif particulier du résident', modele: 'modèle du logement' };
  const num = (v) => { const s = String(v ?? '').trim().replace(',', '.'); return s === '' ? null : Number(s); };
  const fmt = (v) => (v == null ? '' : String(Math.round(v * 100) / 100));
  zone.classList.remove('muted');
  zone.innerHTML = `
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
      <button type="button" class="btn btn-ghost btn-sm" id="lp-coller">Coller une liste…</button>
      <span class="muted" style="font-size:12.5px">${d.tarif_camping ? `Sans loyer propre : ${eur(d.tarif_camping)} (tarif du camping).` : 'Aucun tarif du camping actif : une parcelle sans loyer n’est pas facturée automatiquement.'}</span>
    </div>
    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;padding:14px 16px;border-radius:10px;background:var(--sapin-pale, #EAF3EE);margin-bottom:12px">
      <strong style="width:100%;font-size:13px">Augmenter les parcelles cochées</strong>
      <label style="margin:0">Type<select id="lp-mode" style="min-width:200px;padding-right:38px"><option value="pct">En pourcentage</option><option value="eur">En euros</option></select></label>
      <label style="margin:0">Valeur<input id="lp-val" type="number" step="0.01" placeholder="3" style="width:120px"></label>
      <label style="margin:0">Arrondi<select id="lp-arr" style="min-width:170px;padding-right:38px"><option value="0.01">au centime</option><option value="1">à l’euro</option><option value="5">aux 5 €</option></select></label>
      <button type="button" class="btn btn-primary" id="lp-appliquer" style="min-height:44px">Calculer</button>
      <span class="muted" id="lp-info" style="font-size:12.5px"></span>
    </div>
    <table><thead><tr><th style="width:34px"><input type="checkbox" id="lp-tout" title="Tout cocher"></th><th>Parcelle</th><th>Occupant</th><th class="right">Loyer actuel</th><th class="right">Nouveau loyer (€ / mois)</th></tr></thead>
    <tbody>${emps.map((e) => `<tr data-id="${e.id}" data-num="${esc(cleParcelle(e.numero))}">
      <td><input type="checkbox" data-coche></td>
      <td data-l="Parcelle"><strong>${esc(String(e.numero))}</strong>${e.secteur ? ` <span class="muted">· ${esc(e.secteur)}</span>` : ''}</td>
      <td data-l="Occupant">${e.occupant ? esc(e.occupant) : '<span class="muted">libre</span>'}${SRC[e.source] ? `<div class="muted" style="font-size:11.5px">facturé selon son ${SRC[e.source]}</div>` : ''}</td>
      <td class="right" data-l="Loyer actuel">${e.loyer_base != null ? eur(e.loyer_base) : '<span class="muted">—</span>'}</td>
      <td class="right" data-l="Nouveau loyer"><input type="number" step="0.01" min="0" data-loyer value="${fmt(e.loyer_base)}" style="width:110px;text-align:right"></td>
    </tr>`).join('')}</tbody></table>
    <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <button class="btn btn-primary" id="lp-enreg" disabled>Enregistrer les loyers</button>
      <button class="btn btn-ghost btn-sm" id="lp-annuler" disabled>Annuler les changements</button>
      <span class="muted" id="lp-compte" style="font-size:12.5px"></span>
    </div>`;

  const lignes = () => [...zone.querySelectorAll('tr[data-id]')];
  const modifies = () => lignes().map((tr) => ({ id: tr.dataset.id, loyer_base: num(tr.querySelector('[data-loyer]').value) }))
    .filter((x) => (x.loyer_base == null ? null : Math.round(x.loyer_base * 100) / 100) !== (initial[x.id] ?? null));
  const maj = () => {
    const n = modifies().length;
    $('#lp-enreg').disabled = !n; $('#lp-annuler').disabled = !n;
    $('#lp-compte').textContent = n ? `${n} parcelle${n > 1 ? 's' : ''} modifiée${n > 1 ? 's' : ''}, pas encore enregistrée${n > 1 ? 's' : ''}` : '';
    lignes().forEach((tr) => {
      const v = num(tr.querySelector('[data-loyer]').value);
      tr.style.background = ((v == null ? null : Math.round(v * 100) / 100) !== (initial[tr.dataset.id] ?? null)) ? '#FFF7E6' : '';
    });
  };
  zone.addEventListener('input', (e) => { if (e.target.matches('[data-loyer]')) maj(); });
  $('#lp-tout').addEventListener('change', (e) => lignes().forEach((tr) => { tr.querySelector('[data-coche]').checked = e.target.checked; }));

  $('#lp-appliquer').addEventListener('click', () => {
    const val = num($('#lp-val').value);
    const pct = $('#lp-mode').value === 'pct';
    const pas = Number($('#lp-arr').value);
    const cochees = lignes().filter((tr) => tr.querySelector('[data-coche]').checked);
    if (!cochees.length) { toast('Cochez les parcelles à augmenter.', true); return; }
    if (val == null || !Number.isFinite(val) || val === 0) { toast('Indiquez la hausse (ex. 3 pour 3 %).', true); return; }
    let faites = 0, vides = 0;
    cochees.forEach((tr) => {
      const base = initial[tr.dataset.id];
      if (!(base > 0)) { vides++; return; }
      let n = pct ? base * (1 + val / 100) : base + val;
      n = Math.max(0, Math.round(n / pas) * pas);
      tr.querySelector('[data-loyer]').value = fmt(n); faites++;
    });
    $('#lp-info').textContent = `${faites} parcelle${faites > 1 ? 's' : ''} recalculée${faites > 1 ? 's' : ''} depuis le loyer actuel`
      + (vides ? ` · ${vides} sans loyer actuel, laissée${vides > 1 ? 's' : ''} telle${vides > 1 ? 's' : ''}` : '') + '. Vérifiez puis enregistrez.';
    maj();
  });

  $('#lp-annuler').addEventListener('click', () => {
    lignes().forEach((tr) => { tr.querySelector('[data-loyer]').value = fmt(initial[tr.dataset.id]); });
    $('#lp-info').textContent = ''; maj();
  });

  $('#lp-coller').addEventListener('click', async () => {
    const texte = await askPrompt('Collez la liste, une parcelle par ligne (ex. « 12 : 620 » ou « 6G et 6D : 510 »)', '', { multiligne: true });
    if (!texte) return;
    const { lignes: liste, erreurs } = lireListeLoyers(texte);
    const parNum = {}; lignes().forEach((tr) => { parNum[tr.dataset.num] = tr; });
    let ok = 0; const inconnues = [];
    liste.forEach(({ numeros, montant }) => numeros.forEach((n) => {
      const tr = parNum[cleParcelle(n)];
      if (!tr) { inconnues.push(n); return; }
      tr.querySelector('[data-loyer]').value = fmt(montant); ok++;
    }));
    maj();
    const msg = [`${ok} parcelle${ok > 1 ? 's' : ''} remplie${ok > 1 ? 's' : ''}`];
    if (inconnues.length) msg.push(`introuvable${inconnues.length > 1 ? 's' : ''} : ${inconnues.join(', ')}`);
    if (erreurs.length) msg.push(`ligne${erreurs.length > 1 ? 's' : ''} non comprise${erreurs.length > 1 ? 's' : ''} : ${erreurs.join(' | ')}`);
    $('#lp-info').textContent = msg.join(' · ') + '. Vérifiez puis enregistrez.';
    toast(msg[0], !!(inconnues.length || erreurs.length) && !ok);
  });

  $('#lp-enreg').addEventListener('click', async () => {
    const tarifs = modifies();
    if (!tarifs.length) return;
    if (tarifs.some((x) => x.loyer_base != null && !(x.loyer_base >= 0))) { toast('Un montant est invalide.', true); return; }
    if (!await askConfirm(`Enregistrer le nouveau loyer de ${tarifs.length} parcelle${tarifs.length > 1 ? 's' : ''} ?\n\nIl s’appliquera aux prochains brouillons de facture. Les factures déjà émises ne changent pas.`, { titre: 'Loyers des parcelles', ok: 'Enregistrer' })) return;
    const btn = $('#lp-enreg'); btn.disabled = true;
    try {
      const r = await api('/api/emplacements/tarifs', { method: 'PUT', body: { tarifs, motif: $('#lp-info').textContent || null } });
      toast(`${r.updated} loyer${r.updated > 1 ? 's' : ''} enregistré${r.updated > 1 ? 's' : ''}`);
      chargerLoyersParcelles();
      if (typeof chargerTarifCamping === 'function') chargerTarifCamping();
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  });
  maj();
}

/* --- Taxe de séjour : nuits de présence du mois, par résident --- */
function chargerNuitsTaxe() {
  const champ = $('#ts-mois');
  const zone = $('#ts-nuits');
  if (!champ || !zone) return;
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + 1);   // on prépare le mois suivant
  champ.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const charger = async () => {
    zone.classList.add('muted'); zone.textContent = 'Chargement…';
    let r;
    try { r = await api('/api/factures/nuits?periode=' + champ.value); }
    catch (err) { zone.textContent = err.message; return; }
    if (!r.residents.length) { zone.textContent = 'Aucun résident sur un emplacement.'; return; }
    const initial = {}; r.residents.forEach((x) => { initial[x.id] = x.nuits; });
    zone.classList.remove('muted');
    zone.innerHTML = `
      <table><thead><tr><th>Empl.</th><th>Résident</th><th class="right">Adultes</th><th class="right">Nuits (sur ${r.jours})</th></tr></thead>
      <tbody>${r.residents.map((x) => `<tr data-id="${x.id}">
        <td data-l="Empl.">${esc(String(x.emplacement ?? ''))}</td>
        <td data-l="Résident">${esc(`${x.prenom || ''} ${x.nom || ''}`.trim())}${x.absence ? ` <span class="etiq ambre" title="Absence acceptée : retirez ces nuits, puis « Nuits retirées » dans Facturation › Absences">absent ${x.absence} nuit${x.absence > 1 ? 's' : ''} — à retirer</span>` : ''}</td>
        <td class="right" data-l="Adultes">${x.adultes}</td>
        <td class="right" data-l="Nuits"><input type="number" min="0" max="${r.jours}" step="1" value="${x.nuits}" style="width:64px"></td></tr>`).join('')}</tbody></table>
      <div style="margin-top:12px"><button class="btn btn-primary" id="btn-nuits" disabled>Enregistrer les nuits</button></div>`;
    const lire = () => [...zone.querySelectorAll('tr[data-id]')].map((tr) => {
      const n = Math.floor(Number(tr.querySelector('input').value));
      return { id: tr.dataset.id, nuits: Number.isFinite(n) ? Math.min(Math.max(n, 0), r.jours) : r.jours };
    }).filter((x) => x.nuits !== initial[x.id]);
    zone.oninput = () => { $('#btn-nuits').disabled = !lire().length; };
    $('#btn-nuits').addEventListener('click', async () => {
      const nuits = lire();
      if (!nuits.length) return;
      $('#btn-nuits').disabled = true;
      try {
        await api('/api/factures/nuits', { method: 'PUT', body: { periode: r.periode, nuits } });
        nuits.forEach((x) => { initial[x.id] = x.nuits; });
        toast(nuits.length > 1 ? `Nuits de ${nuits.length} résidents enregistrées` : 'Nuits enregistrées');
      } catch (err) { toast(err.message, true); $('#btn-nuits').disabled = false; }
    });
  };
  champ.addEventListener('change', charger);
  charger();
}

async function vueParametres() {
  const { camping: c } = await api('/api/camping');
  const p = c.parametres || {};
  const fp = (p.facturation) || {};
  /* Le formulaire du catalogue naissait avec « TVA : 0 » — même défaut que le
     tiroir de facture. Sur une facture française, 0 % est un régime
     particulier qui exige une mention légale, pas une absence de taux. */
  const tvaDefaut = Number(fp.tva_taux_loyer || 0);
  const ts = p.taxe_sejour || {};
  const en = p.energie || {};
  const rl = p.relances || {};
  const { articles } = await api('/api/articles?inclure_inactifs=1').catch(() => ({ articles: [] }));
  const { url: logoUrl } = await api('/api/camping/logo').catch(() => ({ url: null }));
  const { url: signatureUrl } = await api('/api/camping/signature').catch(() => ({ url: null }));
  const efRes = await api('/api/efacture/connexion').catch(() => ({ connexion: null }));
  const efPlats = await api('/api/efacture/plateformes').catch(() => ({ plateformes: [] }));
  window._efPlats = efPlats.plateformes || [];
  const efCard = renderEfactureCard(efRes.connexion, window._efPlats);
  $('#main').innerHTML = `
    <div class="page-head"><div><div class="eyebrow">Configuration</div><h1>Paramètres du camping</h1></div>
      <span class="muted">${esc(c.nom || '')}</span></div>

    <div class="card">
      <h2>Identité & mentions légales</h2>
      <form id="f-ident" class="form-grid" style="margin-top:12px">
        <label>Nom (interne)<input name="nom" value="${esc(c.nom || '')}"></label>
        <label>Raison sociale<input name="raison_sociale" value="${esc(c.raison_sociale || '')}"></label>
        <label>SIRET<input name="siret" id="cfg-siret" value="${esc(c.siret || '')}" inputmode="numeric"
          placeholder="14 chiffres" title="Mention obligatoire sur vos factures (art. L441-9 du code de commerce). C'est aussi lui qui déclenche Factur-X.">
          <span id="cfg-siret-info" class="muted" style="display:block;font-size:12px;margin-top:3px"></span></label>
        <label>N° TVA intracom.<input name="tva" value="${esc(c.tva || '')}"></label>
        <label class="full">Adresse<input name="adresse" value="${esc(c.adresse || '')}"></label>
        <label>E-mail<input name="email" type="email" value="${esc(c.email || '')}"></label>
        <label>Téléphone<input name="telephone" value="${esc(c.telephone || '')}"></label>
        <div class="full"><button class="btn btn-primary">Enregistrer l'identité</button></div>
      </form>
    </div>

    <div class="card">
      <div class="card-actions"><h2>Modèles de contrats</h2>
        <div class="toolbar">
          <button class="btn btn-ghost btn-sm" data-act="importerModeleContrat" title="Dépose un contrat PDF existant : Locamp en extrait le texte pour en faire un modèle">Importer un PDF</button>
          <button class="btn btn-primary btn-sm" data-act="formModeleContrat">Nouveau modèle</button>
        </div></div>
      <p class="muted">Un modèle = le texte de votre contrat avec des variables (nom du résident, emplacement, montant, dates) remplies automatiquement à la création. Chaque camping a ses propres modèles.</p>
      <div id="modeles-zone" class="muted" style="margin-top:10px">Chargement&hellip;</div>
    </div>

    ${efCard}

    <div class="card" style="margin-top:16px">
      <h2>Logo</h2>
      <div class="logo-row">
        <div class="logo-preview">${logoUrl ? `<img src="${logoUrl}" alt="logo">` : '<span class="muted">Aucun logo</span>'}</div>
        <div>
          <input type="file" id="logo-file" accept="image/png,image/jpeg">
          <button class="btn btn-ghost btn-sm" data-act="uploadLogo">Téléverser</button>
          <p class="muted" style="margin:6px 0 0">PNG ou JPG, format paysage de préférence. Apparaît en haut des factures.</p>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <h2>Signature et tampon</h2>
      <div class="logo-row">
        <div class="logo-preview">${signatureUrl ? `<img src="${signatureUrl}" alt="signature et tampon">` : '<span class="muted">Aucune</span>'}</div>
        <div>
          <input type="file" id="signature-file" accept="image/png,image/jpeg">
          <button class="btn btn-ghost btn-sm" data-act="uploadSignature">Téléverser</button>
          ${signatureUrl ? '<button class="btn btn-ghost btn-sm" data-act="supprimerSignature">Retirer</button>' : ''}
          <p class="muted" style="margin:6px 0 0">Photo ou scan de la signature du gérant avec le tampon du camping, sur fond blanc.
            Apparaît dans le cadre « Le bailleur » de chaque contrat.</p>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <h2>Facturation</h2>
      <p class="muted" style="margin-top:2px">Tous les prix se saisissent <strong>TTC</strong> dans Locamp. Le HT et la TVA sont calculés automatiquement d'après le taux de chaque ligne.</p>
      <form id="f-fact-params" class="form-grid" style="margin-top:12px">
        <label>TVA loyer (%)<input name="tva_taux_loyer" type="number" step="0.1" value="${fp.tva_taux_loyer ?? 0}"></label>
        <label>Délai de paiement (jours)<input name="delai_paiement" type="number" step="1" value="${fp.delai_paiement ?? 30}"></label>
        <label class="full">Conditions de règlement<input name="conditions_reglement" value="${esc(fp.conditions_reglement || 'À réception de facture.')}"></label>
        <label class="full">Mention TVA non applicable (si 0 %)<input name="mention_tva" value="${esc(fp.mention_tva || '')}"></label>
        <label class="full">Pénalités de retard<input name="penalites" value="${esc(fp.penalites || '')}"
          placeholder="Laisser vide : texte adapté automatiquement (particulier ou professionnel)"></label>
        <label class="full">Mentions légales de la société<input name="mentions_societe" value="${esc(fp.mentions_societe || '')}"
          placeholder="SAS au capital de 200 000 € · RCS Pontoise 504 537 713"></label>
        <label>Code NAF / APE<input name="code_naf" value="${esc(fp.code_naf || '')}" placeholder="5530Z"></label>
        <label>Régime de TVA<select name="regime_tva" style="padding-right:34px">${[
          ['', '— ne pas afficher —'],
          ['TVA acquittée sur les encaissements', 'TVA sur les encaissements (cas général des services)'],
          ['Option pour le paiement de la TVA d\u2019après les débits', 'TVA sur les débits (sur option)'],
          ['TVA non applicable, art. 293 B du CGI', 'Franchise en base (pas de TVA)'],
        ].map(([v, l]) => `<option value="${esc(v)}"${(fp.regime_tva || '') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label class="full">Mentions libres (bas de facture)<input name="mentions_libres" value="${esc(fp.mentions_libres || '')}"></label>
        <label>Titulaire du compte<input name="rib_titulaire" value="${esc((fp.rib || {}).titulaire || '')}"></label>
        <label>IBAN<input name="rib_iban" value="${esc((fp.rib || {}).iban || '')}" placeholder="FR76 …"></label>
        <label>BIC<input name="rib_bic" value="${esc((fp.rib || {}).bic || '')}"></label>
        <label class="full">Message e-mail (paragraphe ajouté au corps)<input name="message_email" value="${esc(fp.message_email || '')}"></label>
        <label>Expéditeur e-mail<input name="email_exp" id="cfg-exp" type="email" value="${esc(fp.email || '')}"
          placeholder="contact@votre-camping.fr"
          title="L'adresse qui apparaît comme expéditeur des factures. Sans elle, le serveur utilise une adresse de repli que vos résidents ne reconnaissent pas.">
          <span id="cfg-exp-info" class="muted" style="display:block;font-size:12px;margin-top:3px"></span></label>
        <label>Envoi auto de la facture<select name="email_auto"><option value="true"${fp.email_auto === false ? '' : ' selected'}>Activé</option><option value="false"${fp.email_auto === false ? ' selected' : ''}>Désactivé</option></select></label>
        <div class="full"><button class="btn btn-primary">Enregistrer la facturation</button></div>
      </form>
    </div>

    <div class="card" style="margin-top:16px">
      <h2>Tarif du camping</h2>
      <p class="muted" style="margin-top:2px">Facturé chaque mois à chaque résident d'un emplacement, selon son foyer. Prix TTC.
        Un résident à qui vous donnez un tarif particulier (« Configurer » sur sa fiche) garde le sien.</p>
      <form id="f-tarif" class="form-grid" style="margin-top:12px">
        <label>Appliquer ce tarif<select name="actif"><option value="true">Oui</option><option value="false">Non</option></select></label>
        <label>TVA (%)<select name="tva">${[10, 20, 5.5, 0].map((v) => `<option value="${v}">${String(v).replace('.', ',')} %</option>`).join('')}</select></label>
        <label>Parcelle, pour une personne (€ / mois)<input name="loyer" type="number" step="0.01" min="0" placeholder="374.00">
          <span class="muted" style="font-size:12px;font-weight:400">Facultatif si chaque parcelle a son loyer (carte « Loyer de chaque parcelle »).</span></label>
        <span></span>
        ${[['Forfait Confort', '3.05'], ['Redevance ordures ménagères', '17.50'], ['', ''], ['', '']].map(([ph, pu], i) => `
        <div class="full" style="display:grid;grid-template-columns:2fr 1fr 1.3fr;gap:12px">
          <label>Ligne fixe${i >= 2 ? ' (facultatif)' : ''}<input name="l${i + 1}_designation" placeholder="${ph}"></label>
          <label>Montant (€ / mois)<input name="l${i + 1}_pu" type="number" step="0.01" min="0" placeholder="${pu}"></label>
          <label>Compté<select name="l${i + 1}_pp" style="padding-right:34px"><option value="">par mois</option><option value="1">par personne</option></select></label>
        </div>`).join('')}
        <label>Par adulte en plus du premier (€ / mois)<input name="adulte" type="number" step="0.01" min="0" placeholder="63.50"></label>
        <label>Par enfant de moins de 7 ans (€ / mois)<input name="enfant" type="number" step="0.01" min="0" placeholder="27.00"></label>
        <label>Par animal domestique (€ / mois)<input name="animal" type="number" step="0.01" min="0" placeholder="9.50"></label>
        <span></span>
        <div class="full"><button class="btn btn-primary">Enregistrer le tarif</button></div>
      </form>
      <h3 style="margin:22px 0 4px">Foyers</h3>
      <p class="muted" style="margin:0">Nombre de personnes de chaque emplacement. Le total se met à jour pendant la saisie.</p>
      <div id="tarif-foyers" class="muted" style="margin-top:10px">Chargement&hellip;</div>
    </div>

    <div class="card" style="margin-top:16px" id="carte-loyers">
      <h2>Loyer de chaque parcelle</h2>
      <p class="muted" style="margin-top:2px">Un loyer saisi ici remplace, pour cette parcelle, le prix de la parcelle du tarif ci-dessus ;
        forfaits, suppléments du foyer et taxe de séjour s'ajoutent comme d'habitude. Prix TTC par mois. Vide : le tarif du camping s'applique.
        Les factures déjà émises ne changent pas ; les prochains brouillons prennent le nouveau loyer.</p>
      <div id="loyers-parcelles" class="muted" style="margin-top:10px">Chargement&hellip;</div>
    </div>

    <div class="card" style="margin-top:16px">
      <h2>Taxe de séjour</h2>
      <form id="f-taxe" class="form-grid" style="margin-top:12px">
        <label>Active<select name="actif"><option value="true"${ts.actif ? ' selected' : ''}>Oui</option><option value="false"${ts.actif ? '' : ' selected'}>Non</option></select></label>
        <label>Tarif / nuit / personne (€)<input name="tarif_nuit_personne" type="number" step="0.01" value="${ts.tarif_nuit_personne ?? 0}"></label>
        <p class="muted full" style="margin:0">La taxe de séjour n'est pas soumise à TVA : le tarif saisi est le montant final.
          Elle est comptée pour chaque adulte du foyer (Tarif du camping › Foyers), sur toutes les nuits du mois.</p>
        <div class="full"><button class="btn btn-primary">Enregistrer la taxe</button></div>
      </form>
      <h3 style="margin:22px 0 4px">Nuits du mois</h3>
      <p class="muted" style="margin:0">Par défaut, tout le mois. Si un résident est absent, indiquez ses nuits de présence avant de générer les factures. Une absence acceptée (<a href="#/absences">Facturation › Absences</a>) est signalée ici : retirez ses nuits vous-même.</p>
      <label style="display:inline-flex;gap:8px;align-items:center;margin-top:10px">Mois <input id="ts-mois" type="month"></label>
      <div id="ts-nuits" class="muted" style="margin-top:10px">Chargement&hellip;</div>
    </div>

    <div class="card" style="margin-top:16px">
      <h2>Énergie &amp; eau</h2>
      <p class="muted" style="margin-top:2px">Utilisé par l'écran Compteurs : chaque relevé crée une charge (conso × prix kWh) sur la fiche du résident.</p>
      <form id="f-energie" class="form-grid" style="margin-top:12px">
        <label>Prix du kWh TTC (€)<input name="prix_kwh" type="number" step="0.0001" value="${en.prix_kwh ?? ''}" placeholder="0.39"></label>
        <label>TVA électricité (%)<input name="taux_tva" type="number" step="0.1" value="${en.taux_tva ?? 10}"></label>
        <label>Prix du m³ d\u2019eau TTC (€)<input name="prix_m3_eau" type="number" step="0.0001" value="${en.prix_m3_eau ?? ''}" placeholder="4.20"></label>
        <label>TVA eau (%)<input name="taux_tva_eau" type="number" step="0.1" value="${en.taux_tva_eau ?? 10}"></label>
        <div class="full"><button class="btn btn-primary">Enregistrer l'énergie</button></div>
      </form>
    </div>

    <div class="card" style="margin-top:16px">
      <h2>Relances</h2>
      <p class="muted" style="margin-top:2px">En automatique, les clients en retard reçoivent un rappel par e-mail (au plus un par facture tous les 7 jours).</p>
      <form id="f-relances" class="form-grid" style="margin-top:12px">
        <label>Relances automatiques<select name="auto"><option value="false"${rl.auto === true ? '' : ' selected'}>Désactivées</option><option value="true"${rl.auto === true ? ' selected' : ''}>Activées (quotidien)</option></select></label>
        <div class="full"><button class="btn btn-primary">Enregistrer les relances</button></div>
      </form>
    </div>

    <div class="card" style="margin-top:16px">
      <h2>Catalogue de ventes</h2>
      <p class="muted" style="margin-top:2px">Articles vendables (jetons de lavage, bouteille de gaz…), réutilisables sur les factures via « Article du catalogue ».</p>
      <table style="margin-top:10px"><thead><tr><th>Désignation</th><th>Unité</th><th class="right">Prix TTC</th><th class="right">TVA</th><th></th></tr></thead>
        <tbody id="art-body"></tbody></table>
      <form id="f-article" class="form-grid" style="margin-top:12px">
        <label>Désignation *<input name="designation" required placeholder="Jeton de lavage"></label>
        <label>Unité<input name="unite" placeholder="unité, jeton, bouteille…"></label>
        <label>Prix TTC (€)<input name="prix_ttc" type="number" step="0.01" value="0"></label>
        <label>TVA (%)<input name="taux_tva" type="number" step="0.1" value="${tvaDefaut}"
          title="Taux repris de Facturation ci-dessus. Modifiable pour cet article."></label>
        <div class="full"><button class="btn btn-primary">Ajouter l'article</button></div>
      </form>
    </div>`;

  const renderArts = (list) => {
    $('#art-body').innerHTML = (list || []).filter((a) => a.actif !== false).map((a) => `
      <tr>
        <td><strong>${esc(a.designation)}</strong></td>
        <td class="muted">${esc(a.unite || '—')}</td>
        <td class="right">${eur(Number(a.prix_ht) * (1 + Number(a.taux_tva || 0) / 100))}</td>
        <td class="right">${Number(a.taux_tva)} %</td>
        <td class="right"><button class="btn btn-ghost btn-sm" data-act="supprimerArticle" data-a1="${a.id}">Retirer</button></td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted">Aucun article. Ajoutez le premier ci-dessous.</td></tr>';
  };
  renderArts(articles);

  $('#f-article').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    body.prix_ttc = Number(body.prix_ttc || 0);
    body.taux_tva = Number(body.taux_tva || 0);
    try {
      await api('/api/articles', { method: 'POST', body });
      const { articles: list } = await api('/api/articles?inclure_inactifs=1');
      renderArts(list); e.target.reset(); toast('Article ajouté');
    } catch (err) { toast(err.message, true); }
  });

  if ($('#ef-pa')) efRenderChamps();
  if ($('#erep-histo')) efHistorique();
  if ($('#recues-zone')) efRecuesLoad();
  if ($('#modeles-zone')) chargerModelesContrat();

  $('#f-ident').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try { await api('/api/camping', { method: 'PUT', body }); toast('Identité enregistrée'); }
    catch (err) { toast(err.message, true); }
  });

  $('#f-fact-params').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target).entries());
    const facturation = {
      ...fp,
      tva_taux_loyer: Number(f.tva_taux_loyer || 0),
      delai_paiement: Number(f.delai_paiement || 30),
      conditions_reglement: f.conditions_reglement,
      mention_tva: f.mention_tva,
      penalites: f.penalites,
      mentions_societe: f.mentions_societe,
      code_naf: (f.code_naf || '').trim().toUpperCase(),
      regime_tva: f.regime_tva || '',
      mentions_libres: f.mentions_libres,
      rib: { titulaire: f.rib_titulaire, iban: f.rib_iban, bic: f.rib_bic },
      message_email: f.message_email,
      email: f.email_exp || undefined,
      email_auto: f.email_auto === 'true',
    };
    try { await api('/api/camping/parametres', { method: 'PUT', body: { facturation, exercice_debut_mois: Number(f.exercice_debut_mois || 1) } }); toast('Facturation enregistrée'); }
    catch (err) { toast(err.message, true); }
  });

  chargerTarifCamping();
  chargerLoyersParcelles();
  chargerNuitsTaxe();

  $('#f-taxe').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target).entries());
    const taxe_sejour = { ...ts, actif: f.actif === 'true', tarif_nuit_personne: Number(f.tarif_nuit_personne || 0) };
    try { await api('/api/camping/parametres', { method: 'PUT', body: { taxe_sejour } }); toast('Taxe de séjour enregistrée'); }
    catch (err) { toast(err.message, true); }
  });

  $('#f-energie').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target).entries());
    const energie = { ...en,
      prix_kwh: f.prix_kwh === '' ? null : Number(f.prix_kwh), taux_tva: Number(f.taux_tva || 10),
      prix_m3_eau: f.prix_m3_eau === '' ? null : Number(f.prix_m3_eau), taux_tva_eau: Number(f.taux_tva_eau || 10) };
    try { await api('/api/camping/parametres', { method: 'PUT', body: { energie } }); toast('Énergie enregistrée'); }
    catch (err) { toast(err.message, true); }
  });

  $('#f-relances').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target).entries());
    const relances = { ...rl, auto: f.auto === 'true' };
    try { await api('/api/camping/parametres', { method: 'PUT', body: { relances } }); toast('Relances enregistrées'); }
    catch (err) { toast(err.message, true); }
  });

  sommaireSections();
}

/* Sommaire d'une longue page de reglages : une puce par section (titre
   h2 d'une carte), qui y fait defiler. Construit apres coup : les sections
   ajoutees plus tard y figurent sans rien changer ici. */
function sommaireSections() {
  const main = $('#main');
  const titres = [...main.querySelectorAll('.card h2')].filter((h) => h.textContent.trim());
  if (titres.length < 4 || main.querySelector('.sommaire')) return;
  titres.forEach((h, i) => { h.closest('.card').id ||= 'section-' + i; });
  const nav = document.createElement('nav');
  nav.className = 'sommaire';
  nav.setAttribute('aria-label', 'Sections de la page');
  nav.innerHTML = titres.map((h) => `<a href="#" data-cible="${h.closest('.card').id}">${esc(h.textContent.trim())}</a>`).join('');
  nav.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-cible]');
    if (!a) return;
    e.preventDefault();
    document.getElementById(a.dataset.cible)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  main.querySelector('.page-head')?.after(nav);
}

window.uploadLogo = async () => {
  const input = $('#logo-file');
  if (!input.files || !input.files[0]) { toast('Choisis une image', true); return; }
  const fd = new FormData(); fd.append('file', input.files[0]);
  try { await api('/api/camping/logo', { method: 'POST', body: fd }); toast('Logo mis à jour'); route(); }
  catch (err) { toast(err.message, true); }
};

window.uploadSignature = async () => {
  const input = $('#signature-file');
  if (!input.files || !input.files[0]) { toast('Choisis une image', true); return; }
  const fd = new FormData(); fd.append('file', input.files[0]);
  try { await api('/api/camping/signature', { method: 'POST', body: fd }); toast('Signature et tampon enregistrés'); route(); }
  catch (err) { toast(err.message, true); }
};

window.supprimerSignature = async () => {
  if (!await askConfirm('Retirer la signature et le tampon ? Les prochains contrats auront un cadre « Le bailleur » vide, à signer à la main.', { titre: 'Retirer la signature', ok: 'Retirer', danger: true })) return;
  try { await api('/api/camping/signature', { method: 'DELETE' }); toast('Signature retirée'); route(); }
  catch (err) { toast(err.message, true); }
};

window.supprimerArticle = async (id) => {
  if (!await askConfirm('Retirer cet article du catalogue ?')) return;
  try { await api(`/api/articles/${id}`, { method: 'DELETE' }); toast('Article retiré'); route(); }
  catch (err) { toast(err.message, true); }
};

window.formFacture = async (presetResidentId, preset) => {
  const [{ residents }, artRes, campRes] = await Promise.all([
    api('/api/residents'),
    api('/api/articles').catch(() => ({ articles: [] })),
    api('/api/camping').catch(() => ({ camping: {} })),
  ]);
  // Une ligne libre part du taux du camping : 0 % est un régime d'exonération, pas un défaut.
  const tvaDefaut = Number((((campRes.camping || {}).parametres || {}).facturation || {}).tva_taux_loyer || 0);
  const actifs = residents.filter((r) => r.actif !== false);
  const articles = artRes.articles || [];
  const articleMap = {}; articles.forEach((a) => { articleMap[a.id] = a; });
  const mois = (preset && preset.periode) || new Date().toISOString().slice(0, 7);

  const ligneRow = (p = {}) => `
    <div class="fac-ligne">
      <input name="designation" placeholder="Désignation" required value="${esc(p.designation || '')}">
      <div class="fac-grid">
        <label >Du<input name="date_debut" type="date" value="${p.date_debut || ''}"></label>
        <label >Au<input name="date_fin" type="date" value="${p.date_fin || ''}"></label>
        <label >Qté<input name="quantite" type="number" step="0.01" value="${p.quantite ?? 1}"></label>
        <label >PU TTC €<input name="pu_ttc" type="number" step="0.01" required value="${p.pu_ttc ?? ''}"></label>
        <label >TVA %<input name="taux_tva" type="number" step="0.1" value="${p.taux_tva ?? tvaDefaut}"></label>
      </div>
      <div class="fac-foot">
        <button type="button" class="btn btn-ghost btn-sm" data-act="retirerLigne" data-a1=".fac-ligne">Retirer la ligne</button>
      </div>
    </div>`;

  openDrawer(`
    <h2>Nouvelle facture / vente</h2>
    <form id="f-fac" class="form-grid" style="margin-top:14px">
      <label class="full">Résident *
        <select name="resident_id" required>
          <option value="">— choisir —</option>
          ${actifs.map((r) => `<option value="${r.id}"${r.id === presetResidentId ? ' selected' : ''}>${esc(r.prenom || '')} ${esc(r.nom)}${r.email ? ` · ${esc(r.email)}` : ''}</option>`).join('')}
        </select></label>
      <label>Période<input name="periode" type="month" value="${mois}"></label>
      ${articles.length ? `<div class="full" style="display:flex;gap:8px;align-items:flex-end">
        <label style="flex:1;margin:0">Article du catalogue
          <select id="cat-select">${articles.map((a) => `<option value="${a.id}">${esc(a.designation)} — ${eur(Number(a.prix_ht) * (1 + Number(a.taux_tva || 0) / 100))} TTC</option>`).join('')}</select></label>
        <button type="button" class="btn btn-ghost btn-sm" data-act="ajouterLigneCatalogue">+ Ajouter</button>
      </div>` : ''}
      <div class="full">
        <div class="muted" style="margin-bottom:6px">Lignes — loyer, taxe, charges, ventes…</div>
        <div id="fac-lignes">${(preset && preset.lignes ? preset.lignes.map((l) => ligneRow(l)).join('') : ligneRow())}</div>
        <button type="button" class="btn btn-ghost btn-sm" data-act="ajouterLigneFacture" style="margin-top:4px">+ Ligne libre</button>
      </div>
      <div class="full"><button class="btn btn-primary btn-block">Créer la facture</button></div>
    </form>`);

  window.ajouterLigneFacture = () => { $('#fac-lignes').insertAdjacentHTML('beforeend', ligneRow()); };
  window.ajouterLigneCatalogue = () => {
    const a = articleMap[$('#cat-select').value];
    if (!a) return;
    const ttc = (Number(a.prix_ht) * (1 + Number(a.taux_tva || 0) / 100)).toFixed(2);
    $('#fac-lignes').insertAdjacentHTML('beforeend', ligneRow({ designation: a.designation, pu_ttc: ttc, taux_tva: a.taux_tva, quantite: 1 }));
  };

  $('#f-fac').addEventListener('submit', async (e) => {
    e.preventDefault();
    const resident_id = e.target.resident_id.value;
    const periode = e.target.periode.value || undefined;
    const lignes = [...e.target.querySelectorAll('.fac-ligne')].map((row) => ({
      designation: row.querySelector('[name=designation]').value.trim(),
      date_debut: row.querySelector('[name=date_debut]').value || undefined,
      date_fin: row.querySelector('[name=date_fin]').value || undefined,
      quantite: Number(row.querySelector('[name=quantite]').value || 1),
      pu_ttc: Number(row.querySelector('[name=pu_ttc]').value || 0),
      taux_tva: Number(row.querySelector('[name=taux_tva]').value || 0),
    })).filter((l) => l.designation && l.pu_ttc);
    if (!resident_id) { toast('Choisis un résident', true); return; }
    if (!lignes.length) { toast('Ajoute au moins une ligne (désignation + PU TTC)', true); return; }
    try {
      const { facture } = await api('/api/factures', { method: 'POST', body: { resident_id, periode, lignes } });
      closeDrawer();
      toast(`Facture ${facture.numero} créée`);
      route();
    } catch (err) { toast(err.message, true); }
  });
};

// Duplique une facture sur le mois suivant : période +1, dates de lignes +1 mois,
// libellés de mois ajustés. Ouvre le formulaaire prérempli pour vérification.
window.dupliquerFacture = async (id) => {
  try {
    const { facture: f } = await api('/api/factures/' + id);
    const lignes = (f.lignes || []).map((l) => ({
      designation: shiftMoisTexte(l.designation, 1),
      date_debut: l.date_debut ? addMoisISO(l.date_debut, 1) : undefined,
      date_fin: l.date_fin ? addMoisISO(l.date_fin, 1) : undefined,
      quantite: l.quantite,
      pu_ttc: (Number(l.pu_ht || 0) * (1 + Number(l.taux_tva || 0) / 100)).toFixed(2),
      taux_tva: l.taux_tva,
    }));
    formFacture(f.resident_id, { periode: addMoisPeriode(f.periode, 1) || undefined, lignes });
    toast('Facture dupliquée sur le mois suivant — vérifier puis créer');
  } catch (e) { toast(e.message, true); }
};

window.runFacturation = async () => {
  try {
    const periode = $('#fac-periode').value;
    const r = await api('/api/factures/run-mensuel', { method: 'POST', body: { periode } });
    toast(`Facturation ${r.periode} : ${r.crees} créée(s), ${r.ignores} ignorée(s)`);
    route();
  } catch (e) { toast(e.message, true); }
};
window.pdfFacture = async (id) => {
  try { const { url } = await api(`/api/factures/${id}/pdf`); window.open(url, '_blank'); }
  catch (e) { toast(e.message, true); }
};
window.emailFacture = async (id) => {
  try {
    const r = await api(`/api/factures/${id}/email`, { method: 'POST' });
    toast(`Facture envoyée à ${r.to || 'le résident'}`);
  } catch (e) { toast(e.message, true); }
};
window.faireAvoir = async (id) => {
  if (!await askConfirm('Émettre un avoir et annuler cette facture ?')) return;
  try { await api(`/api/factures/${id}/avoir`, { method: 'POST' }); toast('Avoir émis'); route(); }
  catch (e) { toast(e.message, true); }
};

/* ---------- Règlements ---------- */

/** Ce qu'on attend comme référence, par TYPE de moyen de paiement.
    La règle suit le type configuré dans Administration, pas une liste de
    codes : un moyen ajouté demain (« Chèque BNP », code maison) hérite de
    la règle du moment qu'il est typé « cheque ». Une liste de codes
    l'aurait oublié en silence.

    obligatoire : sans cette référence, la ligne du relevé bancaire ne peut
    plus être reliée à l'encaissement au moment du rapprochement. */
const REF_PAR_TYPE = {
  cheque:   { requis: true,  aide: 'N° du chèque', exemple: 'ex. 7845213' },
  virement: { requis: true,  aide: 'Libellé du virement', exemple: 'tel qu\u2019il apparaît sur le relevé' },
  ancv:     { requis: true,  aide: 'N° du titre ANCV', exemple: 'ex. 0123456789' },
  espece:   { requis: false, aide: 'Référence', exemple: 'facultatif — rien à référencer' },
  carte:    { requis: false, aide: 'Référence', exemple: 'facultatif — n° de ticket TPE' },
  stripe:   { requis: false, aide: 'Référence', exemple: 'facultatif' },
  autre:    { requis: false, aide: 'Référence', exemple: 'facultatif' },
};
/* Repli quand le moyen n'a pas de type connu : facultatif. Rendre
   obligatoire un champ dont on ne sait pas ce qu'il doit contenir
   bloquerait la saisie sans rien apprendre à personne. */
const REF_DEFAUT = { requis: false, aide: 'Référence', exemple: 'facultatif' };
function regleRef(type) { return REF_PAR_TYPE[String(type || '')] || REF_DEFAUT; }

/* ---------- Reglements : liste + fiche ----------
   Le formulaire vit dans le tiroir ; l'ecran sert a retrouver un
   encaissement et a voir ce qu'il a paye. */
let REG_SEL = null;
let REG_FILTRE = 'tous';
let REG_Q = '';
let REG_CACHE = { reglements: [], rmap: {}, mlib: {}, typeParCode: {}, facNum: {} };

const REG_AMBRE = '#7A5A22';
const regAffecte = (g) => (g.affectations || [])
  .reduce((s, a) => s + Number((a && a.montant) || 0), 0);
const regReste = (g) => Math.round((Number(g.montant || 0) - regAffecte(g)) * 100) / 100;

const REG_FILTRES = [
  ['tous', 'Tous', () => true],
  ['avances', 'Avances', (g) => regReste(g) > 0.005],
  ['mois', 'Ce mois', (g) => String(g.date_reglement || '').slice(0, 7) === new Date().toISOString().slice(0, 7)],
];

function regVisibles() {
  const f = (REG_FILTRES.find((x) => x[0] === REG_FILTRE) || REG_FILTRES[0])[2];
  const q = REG_Q.trim().toLowerCase();
  return REG_CACHE.reglements.filter((g) => {
    if (!f(g)) return false;
    if (!q) return true;
    return `${REG_CACHE.rmap[g.resident_id] || ''} ${g.reference || ''} ${REG_CACHE.mlib[g.mode] || lib(g.mode) || ''}`
      .toLowerCase().includes(q);
  });
}

function regLigneListe(g) {
  const sel = g.id === REG_SEL;
  const reste = regReste(g);
  return `
    <div data-act="ouvrirReglement" data-a1="${g.id}"
         style="display:flex;align-items:center;gap:12px;padding:0 18px;height:62px;cursor:pointer;
                border-bottom:1px solid var(--hairline);
                background:${sel ? 'var(--sapin-pale)' : 'transparent'};
                box-shadow:${sel ? 'inset 3px 0 0 var(--sapin)' : 'none'}">
      <div style="min-width:0;flex:1">
        <div style="font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${esc(REG_CACHE.rmap[g.resident_id] || 'Résident supprimé')}</div>
        <div class="muted" style="font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${dfr(g.date_reglement)} · ${esc(REG_CACHE.mlib[g.mode] || lib(g.mode) || '—')}${g.reference ? ' · ' + esc(g.reference) : ''}</div>
      </div>
      <div style="text-align:right;flex:none">
        <div style="font-size:14px;font-weight:600;font-variant-numeric:tabular-nums">${eur(g.montant)}</div>
        ${reste > 0.005
  ? `<div style="font-size:11.5px;font-weight:600;margin-top:2px;color:${REG_AMBRE}">avance de ${eur(reste)}</div>`
  : '<div class="muted" style="font-size:11.5px;margin-top:2px">lettré</div>'}
      </div>
    </div>`;
}

function majListeReglements() {
  const box = $('#reg-liste');
  if (!box) return;
  const v = regVisibles();
  box.innerHTML = v.length ? v.map(regLigneListe).join('')
    : '<p class="muted" style="padding:18px">Aucun règlement ne correspond.</p>';
  const n = $('#reg-compte');
  if (n) {
    const somme = v.reduce((s, g) => s + Number(g.montant || 0), 0);
    n.textContent = v.length ? `${v.length} règlement${v.length > 1 ? 's' : ''} · ${eur(somme)}` : '';
  }
}

window.ouvrirReglement = (id) => { REG_SEL = id; majListeReglements(); majFicheReglement(); };

/* Un encaissement ne se supprime pas (loi anti-fraude TVA) : il s'annule.
   L'original reste au journal fiscal, l'annulation y entre en écriture
   inverse avec son motif. Pour l'écran, l'effet est celui d'une suppression. */
window.annulerReglement = async (id) => {
  const g = REG_CACHE.reglements.find((x) => x.id === id);
  if (!g) return;
  const motif = await askPrompt(
    `Annuler l'encaissement de ${eur(g.montant)} du ${dfr(g.date_reglement)} ?\n`
    + 'Il disparaîtra des listes et les factures qu\u2019il payait redeviendront dues. '
    + 'L\u2019annulation reste tracée au journal fiscal.',
    '', { titre: 'Annuler l\u2019encaissement', ok: 'Annuler l\u2019encaissement', placeholder: 'Motif (obligatoire) — ex. erreur de saisie, chèque rejeté' });
  if (motif === null) return;
  if (!String(motif).trim()) { toast('Le motif est obligatoire', true); return; }
  try {
    await api(`/api/reglements/${id}/annuler`, { method: 'POST', body: { motif: String(motif).trim() } });
    REG_SEL = null;
    toast('Encaissement annulé');
    route();
  } catch (e) { toast(e.message, true); }
};
window.filtrerReglements = (k) => { REG_FILTRE = k; REG_SEL = null; vueReglements(); };
window.chercherReglements = (v) => { REG_Q = v; majListeReglements(); };

function regFiche(g) {
  const reste = regReste(g);
  const aff = (g.affectations || []).filter((a) => a && a.facture_id);
  const infos = [
    ['Date du règlement', dfr(g.date_reglement)],
    ['Moyen', esc(REG_CACHE.mlib[g.mode] || lib(g.mode) || '—')],
    ['Référence', g.reference ? esc(g.reference) : '<span class="muted">aucune</span>'],
    ['Saisi le', g.created_at
      ? new Date(g.created_at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '<span class="muted">—</span>'],
  ];

  return `
    <div style="background:var(--carte);border-bottom:1px solid var(--hairline);padding:22px 26px 18px;
                display:flex;align-items:flex-start;gap:18px;flex-wrap:wrap">
      <div style="flex:1;min-width:220px">
        <h1 style="margin:0;font-size:24px;line-height:1.15">${eur(g.montant)}</h1>
        <div class="muted" style="font-size:13.5px;margin-top:4px">
          ${esc(REG_CACHE.rmap[g.resident_id] || 'Résident supprimé')} · ${dfr(g.date_reglement)}
        </div>
        <div style="display:flex;gap:7px;margin-top:11px;flex-wrap:wrap">
          ${reste > 0.005
  ? `<span style="font-size:12.5px;font-weight:600;padding:3px 9px;border-radius:var(--r-s);
                   background:var(--laiton-pale);color:${REG_AMBRE}">Avance de ${eur(reste)} — non affectée</span>`
  : '<span style="font-size:12.5px;font-weight:600;padding:3px 9px;border-radius:var(--r-s);background:var(--sapin-pale);color:var(--sapin)">Entièrement lettré</span>'}
        </div>
      </div>
      <div style="flex:none;display:flex;gap:8px;flex-wrap:wrap">
        ${g.resident_id ? `<button class="btn btn-ghost btn-sm" data-act="allerA" data-a1="#/residents/${g.resident_id}">Ouvrir la fiche</button>` : ''}
        ${MES_DROITS.admin ? `<button class="btn btn-ghost btn-sm" data-act="annulerReglement" data-a1="${g.id}">Annuler l\u2019encaissement</button>` : ''}
      </div>
    </div>

    <div style="padding:20px 26px;display:flex;flex-direction:column;gap:16px">
      <div class="card" style="padding:0;overflow:hidden">
        ${infos.map(([k, v]) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;
                      padding:0 18px;height:46px;border-bottom:1px solid var(--hairline)">
            <span class="muted" style="font-size:13px">${k}</span>
            <span style="font-size:13.5px;text-align:right">${v}</span>
          </div>`).join('')}
      </div>

      <div class="card" style="padding:0;overflow:hidden">
        <div style="padding:13px 18px;border-bottom:1px solid var(--hairline);display:flex;
                    align-items:center;justify-content:space-between;gap:12px">
          <div style="font-size:14px;font-weight:600">Factures payées par ce règlement</div>
          <div class="muted" style="font-size:12.5px">lettrage automatique</div>
        </div>
        ${aff.length ? aff.map((a) => `
          <div data-act="ouvrirFacture" data-a1="${a.facture_id}"
               style="display:grid;grid-template-columns:1fr 110px;gap:12px;align-items:center;
                      padding:0 18px;height:46px;cursor:pointer;border-bottom:1px solid var(--hairline)">
            <div style="font-size:13.5px">${esc(REG_CACHE.facNum[a.facture_id] || 'facture')}</div>
            <div style="text-align:right;font-size:13.5px;font-variant-numeric:tabular-nums">${eur(a.montant)}</div>
          </div>`).join('')
  : '<p class="muted" style="padding:16px 18px;margin:0">Aucune affectation : ce versement est une avance, il éteindra les prochaines factures du résident.</p>'}
        ${aff.length ? `
          <div style="padding:12px 18px;display:flex;flex-direction:column;gap:6px;align-items:flex-end">
            <div style="display:flex;gap:26px;font-size:13px;color:var(--brume)"><span>Affecté</span><span style="font-variant-numeric:tabular-nums;min-width:92px;text-align:right">${eur(regAffecte(g))}</span></div>
            ${reste > 0.005 ? `<div style="display:flex;gap:26px;font-size:13px;font-weight:600;color:${REG_AMBRE}"><span>Reste en avance</span><span style="font-variant-numeric:tabular-nums;min-width:92px;text-align:right">${eur(reste)}</span></div>` : ''}
          </div>` : ''}
      </div>
    </div>`;
}

function majFicheReglement() {
  const box = $('#reg-fiche');
  if (!box) return;
  const g = REG_CACHE.reglements.find((x) => x.id === REG_SEL);
  box.innerHTML = g ? regFiche(g)
    : `<p class="muted" style="padding:26px">${REG_CACHE.reglements.length
      ? 'Choisissez un règlement.'
      : 'Aucun règlement enregistré. « Encaisser un paiement » enregistre le premier.'}</p>`;
}

/* ---- Saisie : au tiroir, avec les memes garde-fous qu'avant ---- */
window.formReglement = () => encaisserRapide();

/* ==================== ENCAISSEMENT RAPIDE ====================
   Un client se présente au comptoir : on tape deux lettres de son nom (ou
   son emplacement), on voit tout de suite ce qu'il doit, le montant est déjà
   rempli, on touche le moyen de paiement, « Encaisser ». Le lettrage se fait
   tout seul, de la facture la plus ancienne à la plus récente.
   Le même tiroir sert partout : accueil, Règlements, fiche, Impayés, Compta. */
window.encaisserRapide = async (residentId) => {
  let residents, moyens, emps;
  try {
    [{ residents }, { moyens }, { emplacements: emps }] = await Promise.all([
      api('/api/residents'),
      api('/api/moyens-paiement').catch(() => ({ moyens: [] })),
      api('/api/emplacements').catch(() => ({ emplacements: [] })),
    ]);
  } catch (e) { toast(e.message, true); return; }
  const empNum = {}; (emps || []).forEach((e) => { empNum[e.id] = e.numero; });
  const actifsMoyens = (moyens || []).filter((m) => m.actif !== false);
  const listeMoyens = actifsMoyens.length ? actifsMoyens
    : [{ code: 'espece', libelle: 'Espèces', type: 'espece' }, { code: 'cheque', libelle: 'Chèque', type: 'cheque', remisable: true }];
  const nomDe = (r) => `${r.nom || ''}${r.prenom ? ' ' + r.prenom : ''}`.trim();
  const tous = (residents || []).slice().sort((x, y) => nomDe(x).localeCompare(nomDe(y), 'fr', { sensitivity: 'base' }));
  let choisi = residentId ? tous.find((r) => r.id === residentId) || null : null;
  let mode = (listeMoyens[0] || {}).code;
  const aujourdhui = new Date().toLocaleDateString('sv-SE');

  openDrawer(`
    <h2>Encaisser un paiement</h2>
    <form id="f-enc" style="margin-top:14px;display:flex;flex-direction:column;gap:14px" autocomplete="off">
      <div id="enc-qui"></div>
      <div id="enc-du"></div>
      <div>
        <div class="enc-lab">Moyen de paiement</div>
        <div id="enc-modes" class="enc-modes">${listeMoyens.map((m) => `
          <button type="button" class="enc-mode" data-code="${esc(m.code)}">${esc(m.libelle)}</button>`).join('')}</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 150px;gap:10px">
        <label style="margin:0">Montant (€) *<input name="montant" type="number" step="0.01" min="0.01" inputmode="decimal" required
          style="font-size:20px;font-weight:600;font-variant-numeric:tabular-nums"></label>
        <label style="margin:0">Date<input name="date_reglement" type="date" value="${aujourdhui}" max="${aujourdhui}"></label>
      </div>
      <label style="margin:0"><span id="enc-ref-lab">Référence</span><input name="reference" id="enc-ref"></label>
      <p id="enc-info" class="muted" style="margin:-6px 0 0;font-size:12.5px"></p>
      <button class="btn btn-primary btn-block" style="padding:13px;font-size:15px" id="enc-ok">Encaisser</button>
      <label style="display:flex;flex-direction:row;align-items:center;justify-content:center;gap:8px;margin:0;font-size:13px;text-transform:none;letter-spacing:0;font-weight:500">
        <input type="checkbox" id="enc-suite" style="width:16px;height:16px"> Enchaîner avec un autre client</label>
    </form>`);
  const form = $('#f-enc');

  const majModes = () => {
    form.querySelectorAll('.enc-mode').forEach((b) => b.classList.toggle('on', b.dataset.code === mode));
    const m = listeMoyens.find((x) => x.code === mode) || {};
    const r = regleRef(m.type || mode);
    $('#enc-ref-lab').innerHTML = esc(r.aide) + (r.requis ? ' *' : '');
    $('#enc-ref').placeholder = r.exemple; $('#enc-ref').required = r.requis;
    $('#enc-info').textContent = (m.remisable || (!actifsMoyens.length && mode === 'cheque'))
      ? 'Il ira dans la prochaine remise en banque (Facturation › Remises en banque).' : '';
  };
  form.querySelector('#enc-modes').addEventListener('click', (e) => {
    const b = e.target.closest('.enc-mode'); if (!b) return;
    mode = b.dataset.code; majModes();
  });

  const majQui = async () => {
    const zone = $('#enc-qui'), du = $('#enc-du');
    if (!choisi) {
      zone.innerHTML = `<div class="enc-lab">Client</div>
        <input id="enc-q" placeholder="Nom, prénom ou n° d'emplacement" style="width:100%;font-size:15px" autofocus>
        <div id="enc-res" class="enc-res"></div>`;
      du.innerHTML = '';
      const q = $('#enc-q');
      const filtre = () => {
        const s = q.value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
        const hits = tous.filter((r) => {
          if (!s) return Number(r.solde || 0) > 0.005 && r.actif !== false;
          const h = `${nomDe(r)} ${r.prenom || ''} ${r.nom || ''} ${empNum[r.emplacement_id] || ''} ${r.compte_comptable || ''}`
            .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
          return h.includes(s);
        }).slice(0, 8);
        $('#enc-res').innerHTML = (!s && hits.length ? '<div class="muted" style="font-size:12px;padding:6px 2px">Ils vous doivent quelque chose :</div>' : '')
          + hits.map((r) => `<button type="button" class="enc-hit" data-id="${r.id}">
            <span><strong>${esc(nomDe(r))}</strong>${r.emplacement_id && empNum[r.emplacement_id] ? ` <span class="muted">· ${esc(empNum[r.emplacement_id])}</span>` : ''}</span>
            <span style="font-variant-numeric:tabular-nums;${Number(r.solde) > 0.005 ? 'color:var(--rouge);font-weight:600' : 'color:var(--brume)'}">${Number(r.solde) > 0.005 ? eur(r.solde) : 'à jour'}</span></button>`).join('')
          || (s ? '<p class="muted" style="font-size:13px">Aucun client trouvé.</p>' : '');
      };
      q.addEventListener('input', filtre);
      q.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); const h = $('#enc-res .enc-hit'); if (h) h.click(); }
      });
      $('#enc-res').addEventListener('click', (e) => {
        const h = e.target.closest('.enc-hit'); if (!h) return;
        choisi = tous.find((r) => r.id === h.dataset.id); majQui();
      });
      filtre(); setTimeout(() => q.focus(), 30);
      return;
    }
    zone.innerHTML = `<div class="enc-lab">Client</div>
      <div class="enc-choisi"><span><strong>${esc(nomDe(choisi))}</strong>${empNum[choisi.emplacement_id] ? ` <span class="muted">· emplacement ${esc(empNum[choisi.emplacement_id])}</span>` : ''}</span>
      ${residentId ? '' : '<button type="button" class="btn btn-ghost btn-sm" id="enc-chg">Changer</button>'}</div>`;
    $('#enc-chg')?.addEventListener('click', () => { choisi = null; DU = null; MONTANT_AUTO = true; form.montant.value = ''; majQui(); });
    du.innerHTML = '<p class="muted" style="margin:0">Chargement…</p>';
    let apayer = { factures: [], reprise: null };
    try { apayer = await api('/api/reglements/a-payer?resident_id=' + encodeURIComponent(choisi.id)); } catch { /* affichage minimal */ }
    DU = apayer;
    const solde = Number(choisi.solde || 0);
    const rien = !(apayer.factures || []).length && !apayer.reprise;
    if (rien) {
      du.innerHTML = `<div class="enc-du" style="color:var(--brume)">${solde < -0.005 ? `Déjà ${eur(-solde)} d’avance sur son compte.` : 'Rien à payer : le paiement sera gardé en avance sur son compte.'}</div>`;
      return;
    }
    const total = Math.round(((apayer.reprise ? apayer.reprise.reste : 0)
      + apayer.factures.reduce((s, f) => s + Number(f.reste), 0)) * 100) / 100;
    const ligneHtml = (f, l) => `<label class="enc-ligne"><input type="checkbox" class="enc-chk" data-k="L:${f.id}:${l.index}" checked>
      <span>${esc(l.designation)}${l.taux ? ` <span class="muted">· TVA ${String(l.taux).replace('.', ',')} %</span>` : ''}</span><span>${eur(l.reste)}</span></label>`;
    du.innerHTML = `
      <div class="enc-du">
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <span><strong>Payer quoi ?</strong> <span class="muted" style="font-size:12px">Décochez ce qu’il ne paie pas</span></span>
          <strong style="font-size:16px;color:var(--rouge)">${eur(total)}</strong></div>
        ${apayer.reprise ? `<label class="enc-fac enc-ligne" style="margin-top:8px"><input type="checkbox" class="enc-chk" data-k="R" checked>
          <span>Solde repris de l’ancien logiciel</span><span>${eur(apayer.reprise.reste)}</span></label>` : ''}
        ${apayer.factures.map((f) => `
          <div class="enc-bloc">
            <label class="enc-ligne enc-tete"><input type="checkbox" class="enc-chk" data-k="F:${f.id}" checked>
              <span><strong>${esc(f.numero || 'Facture')}</strong> <span class="muted">· ${dfr(f.date_emission)}</span></span><strong>${eur(f.reste)}</strong></label>
            ${f.lignes.length > 1 ? `<div class="enc-lignes">${f.lignes.map((l) => ligneHtml(f, l)).join('')}</div>` : ''}
          </div>`).join('')}
        <p id="enc-sel-info" class="muted" style="margin:8px 0 0;font-size:12px"></p>
      </div>`;
    MONTANT_AUTO = true;
    du.querySelectorAll('.enc-chk').forEach((c) => c.addEventListener('change', () => {
      const k = c.dataset.k;
      if (k.startsWith('F:')) {
        du.querySelectorAll(`.enc-chk[data-k^="L:${k.slice(2)}:"]`).forEach((x) => { x.checked = c.checked; });
      } else if (k.startsWith('L:')) {
        const fid = k.split(':')[1];
        const ls = [...du.querySelectorAll(`.enc-chk[data-k^="L:${fid}:"]`)];
        const tete = du.querySelector(`.enc-chk[data-k="F:${fid}"]`);
        tete.checked = ls.some((x) => x.checked);
        tete.indeterminate = ls.some((x) => x.checked) && !ls.every((x) => x.checked);
      }
      majSelection();
    }));
    majSelection();
    setTimeout(() => { form.montant.focus(); form.montant.select(); }, 30);
  };

  /* Ce qui est coché → liste ordonnée { type, montant } : reprise, puis
     factures de la plus ancienne à la plus récente, entières ou ligne à ligne. */
  let DU = null;
  let MONTANT_AUTO = true;
  const selection = () => {
    const du = $('#enc-du');
    const coche = (k) => !!du.querySelector(`.enc-chk[data-k="${k}"]`)?.checked;
    const out = [];
    if (DU.reprise && coche('R')) out.push({ reprise_id: DU.reprise.id, max: DU.reprise.reste });
    for (const f of DU.factures) {
      if (f.lignes.length > 1) {
        const ls = f.lignes.filter((l) => coche(`L:${f.id}:${l.index}`));
        if (!ls.length) continue;
        if (ls.length === f.lignes.length) out.push({ facture_id: f.id, max: Number(f.reste) });
        else out.push({ facture_id: f.id, lignes: ls.map((l) => ({ index: l.index, max: Number(l.reste) })) });
      } else if (coche(`F:${f.id}`)) out.push({ facture_id: f.id, max: Number(f.reste) });
    }
    return out;
  };
  const toutCoche = () => [...$('#enc-du').querySelectorAll('.enc-chk')].every((c) => c.checked);
  const majSelection = () => {
    if (!DU) return;
    const sel = selection();
    const somme = Math.round(sel.reduce((s, x) => s + (x.lignes ? x.lignes.reduce((t, l) => t + l.max, 0) : x.max), 0) * 100) / 100;
    if (MONTANT_AUTO) form.montant.value = somme > 0 ? somme.toFixed(2) : '';
    const info = $('#enc-sel-info');
    if (info) {
      info.textContent = toutCoche() ? 'Le paiement solde d’abord le plus ancien.'
        : !sel.length ? 'Rien de coché : le paiement restera en avance sur son compte.'
        : `Le paiement ira sur ce qui est coché (${eur(somme)}). Le reste reste dû.`;
    }
  };
  form.montant.addEventListener('input', () => { MONTANT_AUTO = false; });

  // Imputation explicite à envoyer au serveur, dans la limite du montant.
  const affectationsChoisies = (montant) => {
    let reste = Math.round(montant * 100) / 100;
    const aff = [];
    for (const x of selection()) {
      if (reste <= 0.004) break;
      if (x.lignes) {
        const ls = [];
        for (const l of x.lignes) {
          if (reste <= 0.004) break;
          const m = Math.round(Math.min(l.max, reste) * 100) / 100;
          ls.push({ index: l.index, montant: m }); reste = Math.round((reste - m) * 100) / 100;
        }
        if (ls.length) aff.push({ facture_id: x.facture_id, montant: Math.round(ls.reduce((s, l) => s + l.montant, 0) * 100) / 100, lignes: ls });
      } else {
        const m = Math.round(Math.min(x.max, reste) * 100) / 100;
        aff.push({ ...(x.reprise_id ? { reprise_id: x.reprise_id } : { facture_id: x.facture_id }), montant: m });
        reste = Math.round((reste - m) * 100) / 100;
      }
    }
    return aff;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!choisi) { toast('Choisissez d’abord le client.', true); $('#enc-q')?.focus(); return; }
    const body = { resident_id: choisi.id, mode, montant: Number(form.montant.value),
      reference: form.reference.value.trim() || undefined, date_reglement: form.date_reglement.value || undefined };
    if (!(body.montant > 0)) { toast('Le montant doit être supérieur à zéro.', true); return; }
    // Tout coché : lettrage automatique, du plus ancien au plus récent.
    // Sinon : le paiement va exactement sur ce qui est coché.
    if (DU && $('#enc-du .enc-chk') && !toutCoche()) body.affectations = affectationsChoisies(body.montant);
    const m = listeMoyens.find((x) => x.code === mode) || {};
    const regle = regleRef(m.type || mode);
    if (regle.requis && !body.reference) {
      toast(regle.aide + ' obligatoire pour ' + String(m.libelle || mode).toLowerCase()
        + ' : sans elle, le paiement ne pourra pas être retrouvé sur le relevé bancaire.', true);
      $('#enc-ref').focus(); return;
    }
    // Même client, même jour, même montant, même moyen : double saisie probable.
    try {
      const { reglements } = await api('/api/reglements?resident_id=' + encodeURIComponent(choisi.id));
      const jour = body.date_reglement || aujourdhui;
      if ((reglements || []).some((g) => g.resident_id === choisi.id && String(g.date_reglement).slice(0, 10) === jour
        && Math.abs(Number(g.montant) - body.montant) < 0.005 && g.mode === mode)) {
        if (!await askConfirm(`Un paiement de ${eur(body.montant)} a déjà été enregistré ce jour-là pour ${nomDe(choisi)}, avec le même moyen.\n\nS’agit-il bien d’un second versement ?`)) return;
      }
    } catch { /* contrôle de confort : on n'empêche pas l'encaissement */ }
    $('#enc-ok').disabled = true;
    try {
      const { reglement } = await api('/api/reglements', { method: 'POST', body });
      toast(`${eur(body.montant)} encaissés — ${nomDe(choisi)}`);
      if (reglement && reglement.id) REG_SEL = reglement.id;
      if ($('#enc-suite').checked) {
        choisi.solde = Math.round((Number(choisi.solde || 0) - body.montant) * 100) / 100;
        choisi = null; residentId = null; DU = null; MONTANT_AUTO = true;
        form.montant.value = ''; form.reference.value = '';
        $('#enc-ok').disabled = false;
        majQui();
        return;
      }
      closeDrawer();
      route();
    } catch (err) { toast(err.message, true); $('#enc-ok').disabled = false; }
  });

  majModes();
  majQui();
};

async function vueReglements() {
  const [{ reglements }, { residents }, moyRes, facRes] = await Promise.all([
    api('/api/reglements' + exQS()), api('/api/residents'),
    api('/api/moyens-paiement').catch(() => ({ moyens: [] })),
    api('/api/factures' + exQS()).catch(() => ({ factures: [] })),
  ]);
  const rmap = {}; residents.forEach((r) => { rmap[r.id] = `${r.prenom || ''} ${r.nom}`.trim(); });
  const moyens = moyRes.moyens || [];
  const mlib = {}; moyens.forEach((m) => { mlib[m.code] = m.libelle; });
  const typeParCode = {};
  moyens.forEach((m) => { typeParCode[m.code] = m.type; });
  /* Sans configuration, les deux options de repli portent leur type dans
     leur valeur. */
  if (!moyens.length) { typeParCode.espece = 'espece'; typeParCode.cheque = 'cheque'; }
  const facNum = {}; (facRes.factures || []).forEach((f) => { facNum[f.id] = f.numero; });

  const liste = (reglements || []).slice()
    .sort((a, b) => String(b.date_reglement).localeCompare(String(a.date_reglement)));
  REG_CACHE = { reglements: liste, rmap, mlib, typeParCode, facNum };

  const visibles = regVisibles();
  if (REG_SEL && !liste.some((g) => g.id === REG_SEL)) REG_SEL = null;
  if (!REG_SEL && visibles.length) REG_SEL = visibles[0].id;

  const compte = (k) => liste.filter((REG_FILTRES.find((x) => x[0] === k) || REG_FILTRES[0])[2]).length;
  const puces = REG_FILTRES.map(([k, l]) => {
    const on = k === REG_FILTRE;
    return `<button data-act="filtrerReglements" data-a1="${k}"
      style="padding:4px 11px;border-radius:20px;font-size:12.5px;cursor:pointer;font-family:inherit;
             border:1px solid ${on ? 'var(--nuit)' : 'var(--hairline)'};
             background:${on ? 'var(--nuit)' : 'transparent'};color:${on ? 'var(--ivoire)' : '#5D6E66'};
             font-weight:${on ? '600' : '400'}">${l} ${compte(k)}</button>`;
  }).join('');

  const total = liste.reduce((s, g) => s + Number(g.montant || 0), 0);
  const avances = liste.reduce((s, g) => s + Math.max(0, regReste(g)), 0);

  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Règlements</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">
        ${liste.length} encaissement${liste.length > 1 ? 's' : ''} · ${eur(total)}${avances > 0.005 ? ' · dont ' + eur(avances) + ' en avance non affectée' : ''}
      </div></div>
      <button class="btn btn-primary" data-act="formReglement">Encaisser un paiement</button></div>

    <div class="card duo" style="padding:0;overflow:hidden;display:flex;align-items:stretch;min-height:520px">
      <div class="duo-liste" style="width:380px;flex:none;border-right:1px solid var(--hairline);display:flex;flex-direction:column;min-width:0">
        <div style="padding:16px 18px 13px;border-bottom:1px solid var(--hairline);display:flex;flex-direction:column;gap:11px">
          <input id="reg-q" data-act="chercherReglements" data-evt="input" data-a1="@value"
                 placeholder="Résident, référence, moyen" value="${esc(REG_Q)}" style="width:100%">
          <div style="display:flex;gap:6px;flex-wrap:wrap">${puces}</div>
          <div id="reg-compte" class="muted" style="font-size:12px"></div>
        </div>
        <div id="reg-liste" style="flex:1;overflow:auto"></div>
      </div>
      <div id="reg-fiche" class="duo-fiche" style="flex:1;min-width:0;background:var(--ivoire)"></div>
    </div>
    <div id="remises-resume"></div>`;

  majListeReglements();
  majFicheReglement();
  api('/api/remises').then(({ en_attente }) => {
    const n = (en_attente || []).length;
    const z = $('#remises-resume');
    if (!z || !n) return;
    const tot = en_attente.reduce((s, c) => s + Number(c.montant || 0), 0);
    z.innerHTML = `<div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <span><strong>${n} titre${n > 1 ? 's' : ''} à remettre en banque</strong> <span class="muted">· ${eur(tot)}</span></span>
      <a class="btn btn-primary btn-sm" href="#/remises">Faire la remise en banque</a></div>`;
  }).catch(() => {});
}

window.allerEncaisser = () => encaisserRapide();

/* ==================== REMISES EN BANQUE ====================
   Comme au guichet : on choisit le moyen (chèques, ANCV, espèces…), on
   coche ce qu'on dépose — tout est coché d'office — le total se met à jour,
   on indique la banque et la date, et le bordereau est prêt à imprimer.
   Un bordereau = un seul moyen de paiement. */
let REM_MOYEN = null;
let REM_LIMITE = '';
async function vueRemises() {
  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Remises en banque</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">Chèques et autres titres reçus, à déposer à la banque avec leur bordereau.</div></div>
      <button class="btn btn-ghost" data-act="encaisserRapide">Encaisser un paiement</button></div>
    <div id="remises-zone"><p class="muted">Chargement…</p></div>`;
  chargerRemises();
}

async function chargerRemises() {
  const zone = $('#remises-zone');
  if (!zone) return;
  try {
    const [{ moyens, en_attente, remises }, campRes] = await Promise.all([
      api('/api/remises'), api('/api/camping').catch(() => ({})),
    ]);
    const params = (campRes.camping || {}).parametres || {};
    const banqueDefaut = params.remise_banque || params.banque || (params.rib || {}).banque || '';
    const parMoyen = {};
    (en_attente || []).forEach((c) => { (parMoyen[c.mode] ||= []).push(c); });
    const avecTitres = (moyens || []).filter((m) => (parMoyen[m.code] || []).length);
    if (!REM_MOYEN || !(parMoyen[REM_MOYEN] || []).length) REM_MOYEN = (avecTitres[0] || (moyens || [])[0] || {}).code;
    const m = (moyens || []).find((x) => x.code === REM_MOYEN) || { code: REM_MOYEN, libelle: REM_MOYEN };
    const tousTitres = parMoyen[REM_MOYEN] || [];
    const list = REM_LIMITE ? tousTitres.filter((c) => String(c.date_reglement).slice(0, 10) <= REM_LIMITE) : tousTitres;
    const aujourdhui = new Date().toLocaleDateString('sv-SE');

    const onglets = (moyens || []).map((x) => {
      const n = (parMoyen[x.code] || []).length;
      return `<button class="enc-mode${x.code === REM_MOYEN ? ' on' : ''}" data-act="remChoisirMoyen" data-a1="${esc(x.code)}">${esc(x.libelle)} <span class="map-count">${n}</span></button>`;
    }).join('');

    const badgeStatut = (s) => s === 'encaissee'
      ? '<span class="badge reglee">encaissée</span>'
      : s === 'annulee' ? '<span class="badge annulee">annulée</span>'
      : '<span class="badge emise">déposée</span>';

    zone.innerHTML = `
      <div class="card">
        <div class="enc-modes" style="margin-bottom:14px">${onglets}</div>
        ${tousTitres.length ? `
        <div class="toolbar" style="margin-bottom:12px;align-items:end;flex-wrap:wrap;gap:10px">
          <label style="margin:0">Reçus jusqu’au<input type="date" id="rem-limite" value="${esc(REM_LIMITE)}" max="${aujourdhui}"></label>
          <label style="margin:0">Banque<input id="rem-banque" value="${esc(banqueDefaut)}" placeholder="ex. CIC" style="width:160px"></label>
          <label style="margin:0">Date du dépôt<input type="date" id="rem-date" value="${aujourdhui}"></label>
        </div>
        <table><thead><tr><th style="width:34px"><input type="checkbox" id="rem-tout" checked title="Tout cocher / décocher"></th>
          <th>Reçu le</th><th>Client</th><th>Référence</th><th class="right">Montant</th></tr></thead>
        <tbody>${list.map((c) => `<tr>
          <td><input type="checkbox" class="chk-remise" value="${c.id}" data-montant="${Number(c.montant)}" checked></td>
          <td class="muted">${dfr(c.date_reglement)}</td><td>${esc(c.tireur)}</td>
          <td class="muted">${esc(c.reference || '—')}</td>
          <td class="right"><strong>${eur(c.montant)}</strong></td></tr>`).join('')
          || '<tr><td colspan="5" class="muted">Rien de reçu avant cette date.</td></tr>'}</tbody></table>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;gap:12px;flex-wrap:wrap">
          <span id="rem-total" style="font-size:15px"></span>
          <button class="btn btn-primary" data-act="creerRemise" data-a1="${esc(m.code)}" data-a2="${esc(m.libelle)}">Créer le bordereau et l’imprimer</button>
        </div>` : `<p class="muted" style="margin:0">Aucun ${esc(String(m.libelle || 'titre').toLowerCase())} en attente de remise.${(moyens || []).length ? '' : ''}
          <br><span style="font-size:12.5px">Les moyens qui se déposent en banque se règlent dans Réglages › Moyens de paiement (case « se remet en banque »).</span></p>`}
      </div>
      <div class="card">
        <h2>Bordereaux déjà faits</h2>
        ${(remises || []).length ? `<table><thead><tr><th>N°</th><th>Date</th><th>Moyen</th><th>Banque</th><th>Titres</th><th class="right">Total</th><th>Statut</th><th></th></tr></thead>
        <tbody>${remises.map((r) => `<tr${r.statut === 'annulee' ? ' style="opacity:.6"' : ''}>
          <td><strong>${esc(r.numero)}</strong></td>
          <td class="muted">${dfr(r.date_remise)}</td>
          <td class="muted">${esc(r.moyen_libelle || '—')}</td>
          <td class="muted">${esc(r.banque || '—')}</td>
          <td>${r.nb_cheques}</td>
          <td class="right">${eur(r.total)}</td>
          <td>${badgeStatut(r.statut)}${r.motif_annulation ? `<div class="muted" style="font-size:11px;margin-top:2px">${esc(r.motif_annulation)}</div>` : ''}</td>
          <td class="right" style="white-space:nowrap">
            <button class="btn btn-ghost btn-sm" data-act="pdfRemise" data-a1="${r.id}" data-a2="${esc(r.numero)}">Bordereau</button>
            ${r.statut === 'remise' ? `<button class="btn btn-ghost btn-sm" data-act="encaisserRemise" data-a1="${r.id}" title="Le montant apparaît sur le relevé bancaire">Vu sur le relevé</button>` : ''}
            ${r.statut !== 'annulee' ? `<button class="btn btn-ghost btn-sm" data-act="annulerRemise" data-a1="${r.id}" data-a2="${esc(r.numero)}" data-a3="${r.statut === 'encaissee'}" data-bool="3">Annuler</button>` : ''}
          </td></tr>`).join('')}</tbody></table>` : '<p class="muted">Aucun bordereau pour l’instant.</p>'}
      </div>`;

    const majTotal = () => {
      const sel = [...zone.querySelectorAll('.chk-remise:checked')];
      const tot = sel.reduce((s, x) => s + Number(x.dataset.montant || 0), 0);
      const el = $('#rem-total');
      if (el) el.innerHTML = `<strong>${sel.length}</strong> titre${sel.length > 1 ? 's' : ''} sélectionné${sel.length > 1 ? 's' : ''} · total <strong>${eur(tot)}</strong>`;
      const tout = $('#rem-tout');
      if (tout) tout.checked = sel.length === zone.querySelectorAll('.chk-remise').length;
    };
    zone.querySelectorAll('.chk-remise').forEach((x) => x.addEventListener('change', majTotal));
    $('#rem-tout')?.addEventListener('change', (e) => {
      zone.querySelectorAll('.chk-remise').forEach((x) => { x.checked = e.target.checked; }); majTotal();
    });
    $('#rem-limite')?.addEventListener('change', (e) => { REM_LIMITE = e.target.value; chargerRemises(); });
    majTotal();
  } catch (e) {
    zone.innerHTML = `<p class="form-error">Remises : ${esc(e.message)}</p>`;
  }
}
window.remChoisirMoyen = (code) => { REM_MOYEN = code; chargerRemises(); };

window.creerRemise = async (code, libelle) => {
  const ids = [...document.querySelectorAll('.chk-remise:checked')].map((x) => x.value);
  if (!ids.length) { toast('Cochez au moins un titre', true); return; }
  const banque = ($('#rem-banque')?.value || '').trim() || undefined;
  const date_remise = $('#rem-date')?.value || undefined;
  try {
    const { remise } = await api('/api/remises', { method: 'POST', body: { reglement_ids: ids, banque, date_remise } });
    toast(`Bordereau ${remise.numero} créé (${libelle}, ${ids.length} titre${ids.length > 1 ? 's' : ''})`);
    chargerRemises();
    pdfRemise(remise.id, remise.numero);
  } catch (e) { toast(e.message, true); }
};

window.pdfRemise = async (id, numero) => {
  telechargerExport('/api/remises/' + id + '/pdf', 'remise_' + numero + '.pdf');
};

window.encaisserRemise = async (id) => {
  if (!await askConfirm('Marquer cette remise comme encaissée en banque ?')) return;
  try { await api(`/api/remises/${id}/encaisser`, { method: 'PUT' }); toast('Remise encaissée'); chargerRemises(); }
  catch (e) { toast(e.message, true); }
};

// Annulation : motif obligatoire, remise conservée (statut « annulée »), tout est tracé.
window.annulerRemise = async (id, numero, etaitEncaissee) => {
  const avert = etaitEncaissee
    ? `\n\nATTENTION : cette remise est DÉJÀ ENCAISSÉE. L'annulation ne supprime pas l'encaissement bancaire — pense à passer la contre-écriture en comptabilité.`
    : '';
  const motif = await askPrompt(`Annuler la remise ${numero} ?${avert}\n\nMotif d'annulation (obligatoire, conservé au journal) :`);
  if (motif === null) return;
  if (motif.trim().length < 3) { toast('Motif obligatoire (3 caractères minimum)', true); return; }
  try {
    const r = await api(`/api/remises/${id}/annuler`, { method: 'PUT', body: { motif: motif.trim() } });
    toast(r.message || 'Remise annulée');
    chargerRemises();
  } catch (e) { toast(e.message, true); }
};

/* ---------- Impayés ---------- */
/* ---------- Impayes : un debiteur par ligne ----------
   L'unite du recouvrement est la personne, pas la facture. */
let IMP_SEL = null;
let IMP_FILTRE = 'retard';
let IMP_Q = '';
let IMP_CACHE = { debiteurs: [], delai: 30 };

const IMP_AMBRE = '#7A5A22';

const IMP_FILTRES = [
  ['retard', 'En retard', (d) => d.montantRetard > 0.005],
  ['tous', 'Tous', () => true],
  ['grave', 'Retard 60 j et +', (d) => d.pireRetard > 60],
  ['echoir', 'À échoir seulement', (d) => d.montantRetard <= 0.005],
];

function impVisibles() {
  const f = (IMP_FILTRES.find((x) => x[0] === IMP_FILTRE) || IMP_FILTRES[0])[2];
  const q = IMP_Q.trim().toLowerCase();
  return IMP_CACHE.debiteurs.filter((d) => {
    if (!f(d)) return false;
    if (!q) return true;
    return (d.nom + ' ' + d.factures.map((x) => x.numero || '').join(' ')).toLowerCase().includes(q);
  });
}

function impRetardTexte(j) {
  if (j <= 0) return { txt: 'À échoir', col: 'var(--sapin)' };
  if (j <= 30) return { txt: j + ' j de retard', col: IMP_AMBRE };
  return { txt: j + ' j de retard', col: 'var(--rouge)' };
}

function impLigneListe(d) {
  const sel = d.id === IMP_SEL;
  const r = impRetardTexte(d.pireRetard);
  return `
    <div data-act="ouvrirDebiteur" data-a1="${d.id}"
         style="display:flex;align-items:center;gap:12px;padding:0 18px;height:62px;cursor:pointer;
                border-bottom:1px solid var(--hairline);
                background:${sel ? 'var(--sapin-pale)' : 'transparent'};
                box-shadow:${sel ? 'inset 3px 0 0 var(--sapin)' : 'none'}">
      <div style="min-width:0;flex:1">
        <div style="font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${esc(d.nom)}</div>
        <div class="muted" style="font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${impNbTexte(d.factures, true)}${d.relances ? ' · ' + d.relances + ' relance' + (d.relances > 1 ? 's' : '') : ''}</div>
      </div>
      <div style="text-align:right;flex:none">
        <div style="font-size:14px;font-variant-numeric:tabular-nums;font-weight:600">${eur(d.total)}</div>
        <div style="font-size:11.5px;font-weight:600;margin-top:2px;color:${r.col}">${r.txt}</div>
      </div>
    </div>`;
}

function majListeImpayes() {
  const box = $('#imp-liste');
  if (!box) return;
  const v = impVisibles();
  box.innerHTML = v.length ? v.map(impLigneListe).join('')
    : '<p class="muted" style="padding:18px">Aucun débiteur ne correspond.</p>';
  const n = $('#imp-compte');
  if (n) {
    const somme = v.reduce((s, d) => s + d.total, 0);
    n.textContent = v.length
      ? `${v.length} débiteur${v.length > 1 ? 's' : ''} · ${eur(somme)}`
      : '';
  }
}

window.ouvrirDebiteur = (id) => { IMP_SEL = id; majFicheDebiteur(); majListeImpayes(); };
window.filtrerImpayes = (k) => { IMP_FILTRE = k; IMP_SEL = null; vueImpayes(); };
window.chercherImpayes = (v) => { IMP_Q = v; majListeImpayes(); };

// « 2 factures impayées », « Solde repris impayé », « Solde repris + 1 facture impayée ».
// Court (liste) : « 2 factures », « Solde repris », « Solde repris + 1 facture ».
function impNbTexte(lignes, court = false) {
  const nf = lignes.filter((f) => !f.reprise).length;
  const fact = nf ? `${nf} facture${nf > 1 ? 's' : ''}${court ? '' : ` impayée${nf > 1 ? 's' : ''}`}` : '';
  if (!lignes.some((f) => f.reprise)) return fact;
  return fact ? 'Solde repris + ' + fact : (court ? 'Solde repris' : 'Solde repris impayé');
}

function impFiche(d) {
  const r = impRetardTexte(d.pireRetard);
  const lignes = d.factures.slice()
    .sort((a, b) => b.jours_retard - a.jours_retard)
    .map((f) => {
      const fr = impRetardTexte(f.jours_retard);
      return `
      <div style="display:grid;grid-template-columns:1fr 130px 100px 104px;gap:12px;align-items:center;
                  padding:0 18px;height:52px;border-bottom:1px solid var(--hairline)">
        <div style="font-size:13.5px;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(f.numero || '—')}</div>
        <div style="font-size:12.5px;color:${fr.col};font-weight:600">${fr.txt}</div>
        <div style="text-align:right;font-size:14px;font-variant-numeric:tabular-nums">${eur(f.reste)}</div>
        <div style="text-align:right">
          <button class="btn btn-ghost btn-sm" data-act="encaisserFacture"
                  data-a1="${f.id}" data-a2="${d.id}" data-a3="${f.reste}" data-a4="${f.reprise ? 1 : 0}"
                  data-num="3" data-bool="4">Encaisser</button>
        </div>
      </div>`;
    }).join('');

  return `
    <div style="background:var(--carte);border-bottom:1px solid var(--hairline);padding:22px 26px 18px;
                display:flex;align-items:flex-start;gap:18px;flex-wrap:wrap">
      <div style="flex:1;min-width:220px">
        <h1 style="margin:0;font-size:24px;line-height:1.15">${esc(d.nom)}</h1>
        <div class="muted" style="font-size:13.5px;margin-top:4px">
          ${impNbTexte(d.factures)}
          ${d.email ? ' · ' + esc(d.email) : ''}${d.telephone ? ' · ' + esc(d.telephone) : ''}
        </div>
        <div style="display:flex;gap:7px;margin-top:11px;flex-wrap:wrap">
          <span style="font-size:12.5px;font-weight:600;padding:3px 9px;border-radius:var(--r-s);
                       background:${d.pireRetard > 30 ? 'var(--rouge-pale)' : d.pireRetard > 0 ? 'var(--laiton-pale)' : 'var(--sapin-pale)'};
                       color:${r.col}">${r.txt}</span>
          ${d.relances ? `<span style="font-size:12.5px;padding:3px 9px;border-radius:var(--r-s);background:var(--ivoire);border:1px solid var(--hairline);color:#5D6E66">${d.relances} relance${d.relances > 1 ? 's' : ''} envoyée${d.relances > 1 ? 's' : ''}</span>` : ''}
        </div>
      </div>
      <div style="flex:none;display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
        ${d.email ? `<a class="btn btn-ghost btn-sm" href="mailto:${esc(d.email)}">Écrire</a>` : ''}
        <button class="btn btn-primary btn-sm" data-act="allerA" data-a1="#/residents/${d.id}">Ouvrir la fiche</button>
      </div>
    </div>

    <div style="padding:20px 26px;display:flex;flex-direction:column;gap:16px">
      <div class="card bandeau" style="display:flex;padding:0">
        <div style="flex:1;padding:13px 18px">
          <div style="font-size:13px;font-weight:500;color:var(--brume)">Total dû</div>
          <div style="font-size:22px;margin-top:5px;font-variant-numeric:tabular-nums">${eur(d.total)}</div>
        </div>
        <div style="flex:1;padding:13px 18px;border-left:1px solid var(--hairline)">
          <div style="font-size:13px;font-weight:500;color:var(--brume)">Dont en retard</div>
          <div style="font-size:22px;margin-top:5px;font-variant-numeric:tabular-nums;${d.montantRetard > 0.005 ? 'color:var(--rouge);font-weight:600' : ''}">${d.montantRetard > 0.005 ? eur(d.montantRetard) : '—'}</div>
        </div>
        <div style="flex:1;padding:13px 18px;border-left:1px solid var(--hairline)">
          <div style="font-size:13px;font-weight:500;color:var(--brume)">Plus ancienne</div>
          <div style="font-size:22px;margin-top:5px;font-variant-numeric:tabular-nums">${d.pireRetard > 0 ? d.pireRetard + ' j' : '—'}</div>
        </div>
      </div>

      <div class="card" style="padding:0;overflow:hidden">
        <div style="padding:13px 18px;border-bottom:1px solid var(--hairline);display:flex;
                    align-items:center;justify-content:space-between;gap:12px">
          <div style="font-size:14px;font-weight:600">${d.factures.some((f) => f.reprise) ? 'Sommes dues' : 'Factures impayées'}</div>
          <div class="muted" style="font-size:12.5px">délai de paiement : ${IMP_CACHE.delai} j</div>
        </div>
        ${lignes}
      </div>
    </div>`;
}

function majFicheDebiteur() {
  const box = $('#imp-fiche');
  if (!box) return;
  const d = IMP_CACHE.debiteurs.find((x) => x.id === IMP_SEL);
  box.innerHTML = d ? impFiche(d)
    : `<p class="muted" style="padding:26px">${IMP_CACHE.debiteurs.length
      ? 'Aucun débiteur dans ce filtre.'
      : 'Aucun impayé : toutes les factures de l\'exercice sont réglées.'}</p>`;
}

async function vueImpayes() {
  const [imp, resD, relD] = await Promise.all([
    api('/api/relances/impayes' + exQS()),
    api('/api/residents').catch(() => ({ residents: [] })),
    api('/api/relances').catch(() => ({ relances: [] })),
  ]);
  const info = {};
  (resD.residents || []).forEach((r) => {
    info[r.id] = {
      nom: `${r.prenom || ''} ${r.nom || ''}`.trim() || '—',
      email: r.email || null, telephone: r.telephone || null,
    };
  });
  const nbRelances = {};
  for (const x of (relD.relances || [])) {
    if (x.resident_id) nbRelances[x.resident_id] = (nbRelances[x.resident_id] || 0) + 1;
  }

  /* Regroupement par debiteur : c'est la personne qu'on appelle. */
  const par = new Map();
  for (const f of (imp.impayes || [])) {
    let d = par.get(f.resident_id);
    if (!d) {
      const i = info[f.resident_id] || { nom: 'Résident supprimé', email: null, telephone: null };
      d = { id: f.resident_id, nom: i.nom, email: i.email, telephone: i.telephone,
        factures: [], total: 0, montantRetard: 0, pireRetard: 0, relances: nbRelances[f.resident_id] || 0 };
      par.set(f.resident_id, d);
    }
    d.factures.push(f);
    d.total += Number(f.reste || 0);
    if (f.en_retard) d.montantRetard += Number(f.reste || 0);
    if (f.jours_retard > d.pireRetard) d.pireRetard = f.jours_retard;
  }
  /* Le retard le plus ancien d'abord : c'est l'ordre des appels. */
  const debiteurs = [...par.values()].sort((a, b) => (b.pireRetard - a.pireRetard) || (b.total - a.total));
  IMP_CACHE = { debiteurs, delai: imp.delai };

  const enRetard = (imp.impayes || []).filter((f) => f.en_retard);
  const montantRetard = enRetard.reduce((s, f) => s + Number(f.reste || 0), 0);
  /* Le bouton de relance n'agit que sur les factures echues : le nombre
     annonce avant l'envoi doit etre celui-la. */
  window._impayesEnRetard = enRetard.length;

  const visibles = impVisibles();
  if (IMP_SEL && !debiteurs.some((d) => d.id === IMP_SEL)) IMP_SEL = null;
  if (!IMP_SEL && visibles.length) IMP_SEL = visibles[0].id;

  const compte = (k) => debiteurs.filter((IMP_FILTRES.find((x) => x[0] === k) || IMP_FILTRES[0])[2]).length;
  const puces = IMP_FILTRES.map(([k, l]) => {
    const on = k === IMP_FILTRE;
    return `<button data-act="filtrerImpayes" data-a1="${k}"
      style="padding:4px 11px;border-radius:20px;font-size:12.5px;cursor:pointer;font-family:inherit;
             border:1px solid ${on ? 'var(--nuit)' : 'var(--hairline)'};
             background:${on ? 'var(--nuit)' : 'transparent'};color:${on ? 'var(--ivoire)' : '#5D6E66'};
             font-weight:${on ? '600' : '400'}">${l} ${compte(k)}</button>`;
  }).join('');

  const a = imp.aging;
  const chiffres = [
    { k: 'Créance totale', v: eur(imp.total_du), n: `${(imp.impayes || []).length} facture${(imp.impayes || []).length > 1 ? 's' : ''}`, col: '' },
    { k: 'En retard', v: montantRetard > 0.005 ? eur(montantRetard) : '—', n: `${enRetard.length} facture${enRetard.length > 1 ? 's' : ''} échue${enRetard.length > 1 ? 's' : ''}`, col: montantRetard > 0.005 ? 'var(--rouge)' : '' },
    { k: 'Pas encore échu', v: a.a_echoir > 0.005 ? eur(a.a_echoir) : '—', n: `délai ${imp.delai} j`, col: '' },
    { k: 'Retard 61 j et +', v: (a.j61_90 + a.j90_plus) > 0.005 ? eur(a.j61_90 + a.j90_plus) : '—', n: 'le plus difficile à récupérer', col: (a.j61_90 + a.j90_plus) > 0.005 ? 'var(--rouge)' : '' },
  ];

  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Impayés</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">
        ${debiteurs.length} débiteur${debiteurs.length > 1 ? 's' : ''}${enRetard.length ? ' · ' + enRetard.length + ' facture' + (enRetard.length > 1 ? 's' : '') + ' en retard' : ' · rien en retard'}
      </div></div>
      <button class="btn btn-primary" data-act="runRelancesBtn">Envoyer les relances</button></div>

    <div class="card bandeau" style="display:flex;padding:0;margin-bottom:14px">
      ${chiffres.map((c, i) => `
        <div style="flex:1;padding:13px 18px;${i ? 'border-left:1px solid var(--hairline)' : ''}">
          <div style="font-size:13px;font-weight:500;color:var(--brume)">${c.k}</div>
          <div style="font-size:22px;margin-top:5px;font-variant-numeric:tabular-nums;${c.col ? 'color:' + c.col + ';font-weight:600' : ''}">${c.v}</div>
          <div class="muted" style="font-size:12px;margin-top:2px">${c.n}</div>
        </div>`).join('')}
    </div>

    <div class="card duo" style="padding:0;overflow:hidden;display:flex;align-items:stretch;min-height:520px">
      <div class="duo-liste" style="width:380px;flex:none;border-right:1px solid var(--hairline);display:flex;flex-direction:column;min-width:0">
        <div style="padding:16px 18px 13px;border-bottom:1px solid var(--hairline);display:flex;flex-direction:column;gap:11px">
          <input id="imp-q" data-act="chercherImpayes" data-evt="input" data-a1="@value"
                 placeholder="Résident, numéro de facture" value="${esc(IMP_Q)}" style="width:100%">
          <div style="display:flex;gap:6px;flex-wrap:wrap">${puces}</div>
          <div id="imp-compte" class="muted" style="font-size:12px"></div>
        </div>
        <div id="imp-liste" style="flex:1;overflow:auto"></div>
      </div>
      <div id="imp-fiche" class="duo-fiche" style="flex:1;min-width:0;background:var(--ivoire)"></div>
    </div>
    <p class="muted" style="margin:10px 0 0;font-size:12.5px">« Envoyer les relances » agit sur toutes les factures échues du camping — il n'existe pas d'envoi par débiteur.</p>`;

  majListeImpayes();
  majFicheDebiteur();
}

window.runRelancesBtn = async () => {
  /* Chaque relance est un e-mail réel, enregistré avec son niveau : la
     prochaine sera une relance de niveau 2, puis 3. Rien ne se rattrape,
     et le bouton partait au premier clic. */
  const n = window._impayesEnRetard || 0;
  if (!n) { toast('Aucune facture en retard : il n\u2019y a rien à relancer.'); return; }

  const ok = await askConfirm(
    'Relancer ' + n + ' facture' + (n > 1 ? 's' : '') + ' en retard ?\n\n'
    + 'Un e-mail part vers chaque résident concerné. La relance est '
    + 'enregistrée : la prochaine sera de niveau supérieur.\n\n'
    + 'Les factures non échues, et celles déjà relancées ces derniers jours, '
    + 'sont laissées de côté.'
  );
  if (!ok) return;

  try {
    const r = await api('/api/relances/run', { method: 'POST' });

    /* Le serveur regroupe sous « ignorees » deux cas distincts : la facture
       n'est pas échue, ou elle a été relancée trop récemment. Les annoncer
       toutes comme « à échoir » laissait croire qu'aucune facture en retard
       n'avait été omise. On ne peut pas les départager depuis la réponse :
       on dit donc les deux raisons, plutôt qu'une seule qui serait fausse. */
    const parts = [r.envoyees + ' relance' + (r.envoyees > 1 ? 's' : '') + ' envoyée' + (r.envoyees > 1 ? 's' : '')];
    if (r.ignorees) parts.push(r.ignorees + ' laissée' + (r.ignorees > 1 ? 's' : '') + ' de côté (non échues ou déjà relancées)');

    /* Les échecs d'envoi — adresse invalide, refus du serveur de mail —
       n'étaient pas affichés : on croyait ses relances parties. */
    if (r.erreurs) {
      toast(parts.join(', ') + ' · ' + r.erreurs + ' envoi' + (r.erreurs > 1 ? 's ont' : ' a')
        + ' échoué : vérifiez les adresses e-mail de ces résidents.', true);
    } else {
      toast(parts.join(', ') + '.');
    }
    route();
  } catch (e) { toast(e.message, true); }
};

/* ---------- Comptabilité ---------- */
/* exerciceCourant supprimée : elle calculait une fin d'exercice un mois
   trop tôt en année civile (30/11 au lieu du 31/12), à cause d'un
   new Date(y, 11, 0) — qui renvoie le dernier jour de NOVEMBRE, les mois
   étant numérotés à partir de zéro.

   exBornesAn(), déjà présente dans ce fichier, fait le même calcul
   correctement. Une seule implémentation désormais : deux fonctions qui
   calculent la même chose finissent toujours par diverger, et c'est la
   fausse qui s'affichait. */
function exerciceCourant(debutMois) {
  return exBornesAn(exAnCourant(debutMois), debutMois);
}

async function telechargerExport(url, filename) {
  try {
    const headers = { Authorization: 'Bearer ' + TOKEN };
    if (ACTIVE_CAMPING) headers['x-camping-id'] = ACTIVE_CAMPING;
    const r = await fetch(API + url, { headers });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Erreur export'); }
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename; a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) { toast(e.message, true); }
}
window.telechargerExport = telechargerExport;

async function vueCompta() {
  const { camping } = await api('/api/camping');
  const dm = camping?.parametres?.exercice_debut_mois || 1;
  const ex = exerciceCourant(dm);
  const mois = new Date().toISOString().slice(0, 7);

  /* La période d'export partait sur l'exercice ENTIER, donc sur une date de
     fin future tant que l'exercice n'est pas clos. Le fichier produit
     s'appelait alors FEC_2026-12-31.txt en contenant les écritures jusqu'à
     aujourd'hui : un nom qui annonce une période plus large que son contenu.
     Sur un fichier destiné à l'administration, c'est un écart qu'on ne veut
     pas avoir à expliquer.

     On s'arrête donc à aujourd'hui tant que l'exercice court, et à la clôture
     une fois qu'il est terminé. Le champ reste modifiable. */
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const finExportDefaut = ex.fin > aujourdhui ? aujourdhui : ex.fin;
  $('#main').innerHTML = `
    <div class="page-head"><div><div class="eyebrow">Comptabilité</div><h1>Compta & TVA</h1></div>
      <div class="compta-exercice">Exercice en cours
        <strong>${dfr(ex.debut)} → ${dfr(ex.fin)}</strong>${dm !== 1 ? '' : '<span class="muted"> (année civile)</span>'}</div></div>

    <div class="raccourcis">
      <button class="raccourci" data-act="encaisserRapide"><span class="rc-ic">€</span><span><strong>Encaisser un paiement</strong><small>Un client vient payer</small></span></button>
      <a class="raccourci" href="#/remises"><span class="rc-ic">⇩</span><span><strong>Remise en banque</strong><small>Chèques, ANCV à déposer</small></span></a>
      <button class="raccourci" data-act="allerTva"><span class="rc-ic">%</span><span><strong>TVA du mois</strong><small>Sur les encaissements</small></span></button>
      <button class="raccourci" data-act="exporterCiel"><span class="rc-ic">⇪</span><span><strong>Export Ciel Compta</strong><small>Écritures du mois dernier</small></span></button>
      <a class="raccourci" href="#/banque"><span class="rc-ic">⇄</span><span><strong>Rapprochement bancaire</strong><small>Pointer le relevé de la banque</small></span></a>
    </div>

    <div class="card" id="carte-tva">
      <div class="card-actions"><h2>TVA sur les encaissements</h2>
        <div class="toolbar" style="flex-wrap:wrap;gap:8px">
          <label style="margin:0">Mois<input id="tva-mois" type="month" value="${mois}"></label>
          <label style="margin:0" title="Paiement qui ne solde aucune facture (avance, versement libre) : à quel taux le compter ?">Paiements non lettrés<select id="tva-tnr">
            <option value="">laissés à part</option><option value="10">comptés à 10 %</option><option value="20">comptés à 20 %</option><option value="0">comptés à 0 %</option></select></label>
          <button class="btn btn-primary btn-sm" data-act="chargerTva">Calculer</button>
          <button class="btn btn-ghost btn-sm" data-act="imprimerTva" id="tva-imprimer" style="display:none">Imprimer</button>
        </div></div>
      <p class="muted">La TVA due sur l’argent reçu dans le mois, taux par taux, d’après les factures que chaque paiement a soldées. Un paiement qui solde un report de l’année précédente (solde repris) ne donne pas lieu à TVA : elle a déjà été payée.</p>
      <div id="tva-resultat" style="margin-top:12px"></div>
    </div>

    <div class="compta-duo" style="align-items:start">

    <div class="card">
      <div class="card-actions"><h2>Indexation des loyers</h2>
        <div class="toolbar">
          <input id="idx-taux" type="number" step="0.01" placeholder="taux %" style="width:90px" title="ex. 3.26 pour +3,26 %">
          <input id="idx-ref" type="text" placeholder="référence (ex. IRL T1 2026)" style="width:230px" title="L’indice qui justifie la revalorisation. Il est conservé dans l’historique et opposable au résident.">
          <button class="btn btn-primary btn-sm" data-act="idxApercu">Aperçu</button>
        </div></div>
      <p class="muted" style="font-size:13px">Revalorise tous les loyers d\u2019un pourcentage (indice IRL, ILC\u2026). Aperçu avant/après, puis application en un clic : les fiches et les modèles partagés sont mis à jour, la facturation suivante applique le nouveau montant. Les contrats signés restent scellés — l\u2019avenant passe par le renouvellement en signature.</p>
      <div id="idx-zone" style="margin-top:10px"></div>
      <h3 style="margin:16px 0 6px;font-size:14px" id="idx-histo-titre" hidden>Campagnes passées</h3>
      <div id="idx-histo" class="muted">Chargement&hellip;</div>
    </div>

    </div>
    <div class="compta-duo">
    <div class="card">
      <div class="card-actions"><h2>Comptes clients (auxiliaires)</h2></div>
      <p class="muted">Chaque client reçoit automatiquement un numéro de compte à sa création (ex. 41100001). Réglez la racine ci-dessous, puis attribuez un compte aux clients existants qui n'en ont pas. Vous pouvez aussi remplacer le numéro d\u2019un client par le sien dans sa fiche (Modifier) : un numéro déjà pris est refusé.</p>
      <div class="toolbar" style="margin-top:10px">
        <label style="margin:0">Racine<input id="cc-racine" value="${esc((camping?.parametres?.comptabilite || {}).racine_client || '411')}" style="width:110px"></label>
        <label style="margin:0">Chiffres de séquence<input id="cc-lng" type="number" min="2" max="8" value="${(camping?.parametres?.comptabilite || {}).longueur_seq_client || 5}" style="width:90px"></label>
        <button class="btn btn-ghost" data-act="enregistrerRacine">Enregistrer</button>
        <button class="btn btn-primary" data-act="attribuerComptes">Attribuer aux clients existants</button>
      </div>
      <p class="muted" style="margin-top:8px">Aperçu : <strong id="cc-apercu"></strong></p>
    </div>

    ${MON_ROLE === 'admin' ? `
    <div class="card">
      <div class="card-actions"><h2>Soldes de reprise</h2>
        <button class="btn btn-primary" data-act="saisirReprises">Saisir les soldes</button></div>
      <p class="muted">Pour démarrer sur Locamp avec les soldes de votre ancien logiciel ou de votre cahier :
        ce que chaque résident vous doit (débiteur) ou a payé d\u2019avance (créditeur), à une date d\u2019arrêté.
        Ce ne sont pas des factures : ni TVA, ni chiffre d\u2019affaires. Les paiements suivants remboursent d\u2019abord ces soldes.</p>
    </div>` : ''}

    <div class="card">
      <div class="card-actions"><h2>Exports comptables</h2></div>
      <p class="muted"><strong>Ciel Compta</strong> : le fichier XIMPORT (ventes jour par jour, banque par moyen de paiement et par bordereau de remise).
        Dans Ciel : <em>Dossier › Importer</em>, format « Ciel (XIMPORT) ». Le <strong>FEC</strong> est le fichier à remettre à l’administration fiscale en cas de contrôle.</p>
      <div class="toolbar" style="margin-top:10px;flex-wrap:wrap;gap:8px">
        <button class="btn btn-ghost btn-sm" data-act="expPeriode" data-a1="mois-dernier">Mois dernier</button>
        <button class="btn btn-ghost btn-sm" data-act="expPeriode" data-a1="ce-mois">Ce mois</button>
        <button class="btn btn-ghost btn-sm" data-act="expPeriode" data-a1="exercice">Exercice</button>
      </div>
      <div class="toolbar" style="margin-top:10px;flex-wrap:wrap;gap:8px">
        <label style="margin:0">Du<input id="exp-debut" type="date" value="${ex.debut}"></label>
        <label style="margin:0">Au<input id="exp-fin" type="date" value="${finExportDefaut}"></label>
        <button class="btn btn-primary" data-act="exporterCompta" data-a1="ciel">Export Ciel Compta</button>
        <button class="btn btn-ghost" data-act="exporterCompta" data-a1="fec">FEC</button>
        <button class="btn btn-ghost" data-act="exporterCompta" data-a1="csv">CSV</button>
      </div>
    </div>
    </div>`;
  /* Une date de fin dans le futur produit un fichier dont le nom annonce
     une période que son contenu ne couvre pas. On ne l'interdit pas — on
     peut vouloir préparer un export — mais on le dit. */
  const majAvertExport = () => {
    const fin = $('#exp-fin')?.value;
    let z = $('#exp-avert');
    if (!z) {
      z = document.createElement('p');
      z.id = 'exp-avert';
      z.className = 'muted';
      z.style.cssText = 'margin:10px 0 0;font-size:13px';
      $('#exp-fin')?.closest('.toolbar')?.insertAdjacentElement('afterend', z);
    }
    if (fin && fin > aujourdhui) {
      z.innerHTML = '<span style="color:var(--laiton)">La date de fin est dans le futur : '
        + 'le fichier portera ce nom, mais s\u2019arrêtera aux dernières écritures enregistrées.</span>';
    } else { z.textContent = ''; }
  };
  $('#exp-fin')?.addEventListener('change', majAvertExport);
  majAvertExport();

  majApercuCompte();
  $('#cc-racine').addEventListener('input', majApercuCompte);
  $('#cc-lng').addEventListener('input', majApercuCompte);
  if ($('#idx-histo')) idxHisto();
}

function majApercuCompte() {
  const r = ($('#cc-racine')?.value || '411').replace(/[^0-9A-Za-z]/g, '');
  const l = Math.min(Math.max(Number($('#cc-lng')?.value || 5), 2), 8);
  const el = $('#cc-apercu');
  if (el) el.textContent = r + '1'.padStart(l, '0') + ', ' + r + '2'.padStart(l, '0') + ', …';
}
window.enregistrerRacine = async () => {
  const racine_client = ($('#cc-racine').value || '411').replace(/[^0-9A-Za-z]/g, '');
  const longueur_seq_client = Math.min(Math.max(Number($('#cc-lng').value || 5), 2), 8);
  try {
    const { camping } = await api('/api/camping');
    const comptabilite = { ...((camping.parametres || {}).comptabilite || {}), racine_client, longueur_seq_client };
    await api('/api/camping/parametres', { method: 'PUT', body: { comptabilite } });
    toast('Racine des comptes clients enregistrée');
    majApercuCompte();
  } catch (e) { toast(e.message, true); }
};
/* Saisie groupée des soldes de reprise : une ligne par résident actif, une
   date d'arrêté commune. Seules les lignes modifiées sont envoyées. */
window.saisirReprises = async () => {
  let residents, reprises;
  try {
    [{ residents }, { reprises }] = await Promise.all([
      api('/api/residents'), api('/api/residents/reprises'),
    ]);
  } catch (e) { toast(e.message, true); return; }
  const parRes = {}; reprises.forEach((p) => { parRes[p.resident_id] = p; });
  const liste = residents.filter((x) => x.actif !== false || parRes[x.id])
    .sort((a, b) => `${a.nom} ${a.prenom || ''}`.localeCompare(`${b.nom} ${b.prenom || ''}`, 'fr', { sensitivity: 'base' }));
  const dateCommune = (reprises[0] && reprises[0].date_reprise) || dateRepriseDefaut();
  openDrawer(`
    <h2>Soldes de reprise</h2>
    <p class="muted" style="margin-top:4px;font-size:13px">Indiquez le solde de chaque résident d\u2019après votre ancien logiciel.
      Laissez vide (ou 0) s\u2019il est à jour. <strong>Débiteur</strong> : il vous doit cette somme.
      <strong>Créditeur</strong> : il vous a payé d\u2019avance.</p>
    <form id="f-reprises" style="margin-top:12px">
      <label style="max-width:220px">Soldes arrêtés au<input type="date" name="date" value="${esc(dateCommune)}" required></label>
      <div style="margin-top:12px;border:1px solid var(--hairline);border-radius:var(--r-s);overflow:hidden">
        ${liste.map((x) => {
          const p = parRes[x.id];
          return `
          <div class="rep-ligne" data-id="${x.id}" data-initial="${p ? p.montant : 0}"
               style="display:grid;grid-template-columns:1fr 110px 130px;gap:8px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--hairline)">
            <div style="min-width:0">
              <div style="font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(`${x.prenom ? x.prenom + ' ' : ''}${x.nom}`)}</div>
              <div class="muted" style="font-size:12px">${esc(x.compte_comptable || '')}${p && p.regle ? ' · ' + eur(p.regle) + ' déjà réglé' : ''}</div>
            </div>
            <input name="montant" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0,00"
                   value="${p ? Math.abs(p.montant).toFixed(2) : ''}" style="margin:0">
            <select name="sens" style="margin:0">
              <option value="debiteur" ${!p || p.montant > 0 ? 'selected' : ''}>Débiteur</option>
              <option value="crediteur" ${p && p.montant < 0 ? 'selected' : ''}>Créditeur</option></select>
          </div>`;
        }).join('') || '<p class="muted" style="padding:12px">Aucun résident.</p>'}
      </div>
      <p class="muted" id="rep-total" style="margin:10px 0 0;font-size:13px"></p>
      <div style="margin-top:14px"><button class="btn btn-primary btn-block">Enregistrer les soldes</button></div>
    </form>`);
  const form = $('#f-reprises');
  const valeur = (el) => {
    const m = Math.round((Number(String(el.querySelector('[name=montant]').value || '0').replace(',', '.')) || 0) * 100) / 100;
    return el.querySelector('[name=sens]').value === 'crediteur' ? -m : m;
  };
  const majTotal = () => {
    let deb = 0, cre = 0;
    form.querySelectorAll('.rep-ligne').forEach((el) => { const v = valeur(el); if (v > 0) deb += v; else cre -= v; });
    $('#rep-total').innerHTML = `Total débiteur : <strong>${eur(deb)}</strong> · Total créditeur : <strong>${eur(cre)}</strong>`;
  };
  form.addEventListener('input', majTotal); form.addEventListener('change', majTotal); majTotal();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const date = form.querySelector('[name=date]').value;
    const aEnvoyer = [...form.querySelectorAll('.rep-ligne')].filter((el) => {
      const p = parRes[el.dataset.id];
      return valeur(el) !== Number(el.dataset.initial) || (p && valeur(el) !== 0 && p.date_reprise !== date);
    });
    if (!aEnvoyer.length) { closeDrawer(); toast('Aucun changement.'); return; }
    const erreurs = [];
    for (const el of aEnvoyer) {
      const v = valeur(el);
      try {
        await api('/api/residents/' + el.dataset.id + '/reprise', { method: 'PUT', body: {
          montant: Math.abs(v), sens: v < 0 ? 'crediteur' : 'debiteur', date_reprise: date,
          libelle: (parRes[el.dataset.id] || {}).libelle || null,
        } });
      } catch (err) { erreurs.push(el.querySelector('div div').textContent + ' : ' + err.message); }
    }
    const ok = aEnvoyer.length - erreurs.length;
    if (erreurs.length) toast(ok + ' solde(s) enregistré(s). Non enregistré(s) : ' + erreurs.join(' ; '), true);
    else { closeDrawer(); toast(ok + ' solde' + (ok > 1 ? 's' : '') + ' de reprise enregistré' + (ok > 1 ? 's' : '') + '.'); }
  });
};

window.attribuerComptes = async () => {
  /* Cette action n'envoie PAS la racine : le serveur utilise celle qui est
     enregistrée dans les paramètres. Un utilisateur qui modifie le champ
     puis clique directement ici — « Attribuer » est le bouton plein, donc
     le plus visible — obtient des comptes avec l'ANCIENNE racine, alors
     que l'aperçu juste en dessous affiche la nouvelle.

     Les numéros attribués entrent dans les écritures comptables : on ne
     les reprend pas. Mieux vaut refuser que produire un plan de comptes
     que personne n'a voulu. */
  let racineEnregistree = null;
  let longueurEnregistree = null;
  try {
    const { camping } = await api('/api/camping');
    const c = (camping.parametres || {}).comptabilite || {};
    racineEnregistree = String(c.racine_client || '411');
    longueurEnregistree = Number(c.longueur_seq_client || 5);
  } catch (e) { /* on continue : le contrôle ci-dessous est simplement ignoré */ }

  const racineSaisie = ($('#cc-racine')?.value || '411').replace(/[^0-9A-Za-z]/g, '');
  const longueurSaisie = Math.min(Math.max(Number($('#cc-lng')?.value || 5), 2), 8);

  if (racineEnregistree !== null
      && (racineSaisie !== racineEnregistree || longueurSaisie !== longueurEnregistree)) {
    toast('La racine affichée (' + racineSaisie + ', ' + longueurSaisie + ' chiffres) n\u2019est pas celle '
      + 'enregistrée (' + racineEnregistree + ', ' + longueurEnregistree + ' chiffres). '
      + 'Cliquez d\u2019abord sur « Enregistrer » : sinon les comptes seraient créés avec l\u2019ancienne racine.', true);
    $('#cc-racine')?.focus();
    return;
  }

  /* Combien de clients sont concernés. Trois ou trois cents, ce n'est pas
     la même décision — et la confirmation ne le disait pas. */
  let sansCompte = null;
  try {
    const { residents } = await api('/api/residents');
    if (Array.isArray(residents) && residents.length && 'compte_comptable' in residents[0]) {
      sansCompte = residents.filter((r) => !String(r.compte_comptable || '').trim()).length;
    }
  } catch (e) { /* compte indisponible : on le dira plutôt que d'inventer un nombre */ }

  const laRacine = racineEnregistree || racineSaisie;
  if (sansCompte === 0) {
    toast('Tous les clients ont déjà un numéro de compte.');
    return;
  }

  const combien = sansCompte === null
    ? 'aux clients qui n\u2019en ont pas'
    : sansCompte + ' client' + (sansCompte > 1 ? 's' : '');

  const ok = await askConfirm(
    'Attribuer un numéro de compte à ' + combien + ' ?\n\n'
    + 'Les comptes seront créés en ' + laRacine + ', sur '
    + (longueurEnregistree || longueurSaisie) + ' chiffres — par exemple '
    + laRacine + String(1).padStart(longueurEnregistree || longueurSaisie, '0') + '.\n\n'
    + 'Un numéro de compte auxiliaire entre dans les écritures comptables : '
    + 'il ne se reprend pas ensuite.'
  );
  if (!ok) return;

  try {
    const r = await api('/api/residents/attribuer-comptes', { method: 'POST' });
    toast(r.attribues + ' compte' + (r.attribues > 1 ? 's' : '') + ' attribué' + (r.attribues > 1 ? 's' : '')
      + (r.attribues ? ' en ' + laRacine + '.' : '.'));
  } catch (e) { toast(e.message, true); }
};

/* Bornes d'un mois « AAAA-MM » : premier et dernier jour. */
function bornesMois(m) {
  const [y, mo] = m.split('-').map(Number);
  return { debut: `${m}-01`, fin: `${m}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}` };
}
const moisDecale = (n) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + n); return d.toLocaleDateString('sv-SE').slice(0, 7); };

window.expPeriode = (quoi) => {
  let b;
  if (quoi === 'mois-dernier') b = bornesMois(moisDecale(-1));
  else if (quoi === 'ce-mois') { b = bornesMois(moisDecale(0)); b.fin = new Date().toLocaleDateString('sv-SE'); }
  else { const ex = exerciceCourant(EX_DM || 1); const auj = new Date().toLocaleDateString('sv-SE'); b = { debut: ex.debut, fin: ex.fin > auj ? auj : ex.fin }; }
  $('#exp-debut').value = b.debut; $('#exp-fin').value = b.fin;
  $('#exp-fin').dispatchEvent(new Event('change'));
};
// Raccourci : export Ciel du mois écoulé, en un clic.
window.exporterCiel = () => {
  const b = bornesMois(moisDecale(-1));
  if ($('#exp-debut')) { $('#exp-debut').value = b.debut; $('#exp-fin').value = b.fin; }
  telechargerExport(`/api/compta/export-logiciel?debut=${b.debut}&fin=${b.fin}`, `XIMPORT_${b.debut.slice(0, 7)}.TXT`);
  toast('Export Ciel Compta de ' + new Date(b.debut + 'T12:00').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) + ' téléchargé.');
};
window.allerTva = () => {
  $('#carte-tva')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  chargerTva();
};

let TVA_DERNIER = null;
window.chargerTva = async () => {
  const m = $('#tva-mois').value;
  if (!m) return;
  const { debut, fin } = bornesMois(m);
  const tnr = $('#tva-tnr')?.value || '';
  const el = $('#tva-resultat');
  el.innerHTML = '<p class="muted">Calcul…</p>';
  try {
    const d = await api(`/api/compta/tva-encaissements?debut=${debut}&fin=${fin}${tnr !== '' ? '&taux_non_reparti=' + tnr : ''}`);
    TVA_DERNIER = d;
    const taux = Object.keys(d.par_taux).map(Number).sort((a, b) => a - b);
    const tauxCols = taux.length ? taux : [0, 10, 20];
    const titreMois = new Date(debut + 'T12:00').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    el.innerHTML = `
      <div class="tva-impr-titre" style="display:none"><h2>TVA sur encaissements — ${esc(titreMois)}</h2></div>
      <table class="tva-taux"><thead><tr><th>Taux</th><th class="right">TTC encaissé</th><th class="right">HT</th><th class="right">TVA due</th></tr></thead>
      <tbody>${taux.map((t) => { const v = d.par_taux[t]; return `<tr><td><strong>${String(t).replace('.', ',')} %</strong></td>
        <td class="right">${eur(v.ttc)}</td><td class="right">${eur(v.base_ht)}</td><td class="right"><strong>${eur(v.tva)}</strong></td></tr>`; }).join('')
        || '<tr><td colspan="4" class="muted">Aucun encaissement sur le mois.</td></tr>'}</tbody>
      ${taux.length ? `<tfoot><tr><td><strong>Total</strong></td><td class="right"><strong>${eur(d.total_ttc)}</strong></td>
        <td class="right"><strong>${eur(d.total_ht)}</strong></td><td class="right"><strong>${eur(d.total_tva_exigible)}</strong></td></tr></tfoot>` : ''}</table>
      <div style="display:flex;justify-content:space-between;margin-top:12px;flex-wrap:wrap;gap:8px;font-size:13px">
        <span class="muted">Encaissé sur le mois : <strong>${eur(d.encaisse)}</strong>${d.reprises > 0.005 ? ` · dont ${eur(d.reprises)} qui soldent des reports (sans TVA)` : ''}${d.non_ventile > 0.005 ? ` · <span style="color:var(--laiton)">${eur(d.non_ventile)} non lettrés, laissés à part</span>` : ''}</span>
        <strong style="font-size:15px">TVA à déclarer : ${eur(d.total_tva_exigible)}</strong>
      </div>
      ${(d.detail || []).length ? `
      <details class="tva-detail" style="margin-top:14px"><summary style="cursor:pointer;font-weight:600">Détail du calcul (${d.detail.length} ligne${d.detail.length > 1 ? 's' : ''})</summary>
        <div style="overflow:auto;margin-top:8px"><table style="font-size:12.5px"><thead><tr><th>Date</th><th>Client</th><th>Moyen</th><th>Pour</th><th class="right">Montant</th>
          ${tauxCols.map((t) => `<th class="right">${String(t).replace('.', ',')} %</th>`).join('')}</tr></thead>
        <tbody>${d.detail.map((x) => `<tr><td class="muted">${dfr(x.date)}</td><td>${esc(x.resident)}</td><td class="muted">${esc(x.mode_libelle || x.mode)}</td>
          <td>${x.facture ? esc(x.facture) : `<span class="muted">${esc(x.libelle || '')}</span>`}</td><td class="right">${eur(x.montant)}</td>
          ${tauxCols.map((t) => `<td class="right">${x.ventilation && x.ventilation[t] != null ? eur(x.ventilation[t]) : '<span class="muted">—</span>'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      </details>` : ''}`;
    $('#tva-imprimer').style.display = '';
  } catch (e) { el.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
};
window.imprimerTva = () => {
  const zone = $('#tva-resultat');
  if (!zone || !TVA_DERNIER) return;
  const w = window.open('', '_blank');
  if (!w) { toast('Autorisez les fenêtres pour imprimer.', true); return; }
  const clone = zone.cloneNode(true);
  clone.querySelectorAll('details').forEach((x) => x.setAttribute('open', ''));
  clone.querySelectorAll('.tva-impr-titre').forEach((x) => { x.style.display = ''; });
  w.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>TVA sur encaissements</title>
    <style>body{font:13px/1.4 -apple-system,system-ui,sans-serif;margin:24px;color:#1d2a24}table{border-collapse:collapse;width:100%;margin:8px 0}
    th,td{border-bottom:1px solid #ddd;padding:5px 6px;text-align:left}.right{text-align:right}.muted{color:#777}summary{font-weight:600;margin-top:12px}</style>
    </head><body><p class="muted">${esc((CAMPINGS.find((c) => c.id === ACTIVE_CAMPING) || {}).nom || '')}</p>${clone.innerHTML}</body></html>`);
  w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
};

/* ==================== ABSENCES (taxe de séjour) ====================
   Les résidents déclarent leur absence depuis leur espace locataire, sur
   l'honneur et signée. Accepter retire les nuits de la taxe de séjour des
   mois concernés ; refuser demande un motif, envoyé au résident. */
let ABS_FILTRE = 'envoyee';
let ABS_DATA = [];
async function vueAbsences() {
  $('#main').innerHTML = `
    <div class="page-head"><div><div class="eyebrow">Facturation</div><h1>Absences déclarées</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">Attestations sur l’honneur signées par les résidents depuis leur espace locataire, pour la taxe de séjour.</div></div></div>
    <div id="abs-zone"><p class="muted">Chargement…</p></div>`;
  absCharger();
}
async function absCharger() {
  const zone = $('#abs-zone');
  if (!zone) return;
  try { ABS_DATA = (await api('/api/absences')).absences; }
  catch (e) { zone.innerHTML = `<div class="card"><p class="form-error" style="margin:0">${esc(e.message)}</p></div>`; return; }
  absAfficher();
}
const ABS_ST = { envoyee: ['À traiter', 'ambre'], acceptee: ['Acceptée', 'vert'], refusee: ['Refusée', 'rouge'] };
const moisLib = (p) => { const [y, m] = p.split('-'); return ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'][Number(m) - 1] + ' ' + y; };
function absAfficher() {
  const n = (s) => ABS_DATA.filter((a) => a.statut === s).length;
  const filtres = [['envoyee', 'À traiter', n('envoyee')], ['acceptee', 'Acceptées', n('acceptee')], ['refusee', 'Refusées', n('refusee')], ['tout', 'Toutes', ABS_DATA.length]];
  const vis = ABS_DATA.filter((a) => ABS_FILTRE === 'tout' || a.statut === ABS_FILTRE);
  $('#abs-zone').innerHTML = `<div class="card">
    <div class="enc-modes">${filtres.map(([k, l, c]) => `<button class="enc-mode${k === ABS_FILTRE ? ' on' : ''}" data-act="absFiltrer" data-a1="${k}">${l} <span class="map-count">${c}</span></button>`).join('')}</div>
    <table style="margin-top:12px"><thead><tr><th>Résident</th><th>Absence</th><th>Nuits d’absence</th><th>Signée le</th><th>Statut</th><th></th></tr></thead>
    <tbody>${vis.map((a) => {
      const st = ABS_ST[a.statut] || [a.statut, 'gris'];
      const mois = Object.entries(a.mois || {}).map(([p, k]) => `${k} en ${moisLib(p)}`).join(', ');
      return `<tr>
        <td data-l="Résident"><a href="#/residents/${a.resident_id}"><strong>${esc(a.resident)}</strong></a>${a.emplacement ? `<div class="muted" style="font-size:12.5px">Empl. ${esc(a.emplacement)}</div>` : ''}</td>
        <td data-l="Absence">du ${dfr(a.date_depart)} au ${dfr(a.date_retour)}${a.motif ? `<div class="muted" style="font-size:12.5px">${esc(a.motif)}</div>` : ''}</td>
        <td data-l="Nuits"><strong>${a.nuits}</strong> <span class="muted" style="font-size:12.5px">(${esc(mois)})</span></td>
        <td data-l="Signée" class="muted">${dfr(String(a.signe_le).slice(0, 10))}</td>
        <td data-l="Statut"><span class="etiq ${st[1]}">${st[0]}</span>${a.a_reporter ? '<div style="font-size:12px;margin-top:3px;color:#B7791F">nuits à retirer</div>' : ''}${a.statut === 'refusee' && a.reponse ? `<div class="muted" style="font-size:12px;margin-top:3px">${esc(a.reponse)}</div>` : ''}</td>
        <td class="right" style="white-space:nowrap">
          <button class="btn btn-ghost btn-sm" data-act="absPdf" data-a1="${a.id}">Attestation</button>
          ${a.statut === 'envoyee' ? `<button class="btn btn-primary btn-sm" data-act="absAccepter" data-a1="${a.id}">Accepter</button>
            <button class="btn btn-ghost btn-sm" data-act="absRefuser" data-a1="${a.id}">Refuser</button>`
          : `${a.a_reporter ? `<button class="btn btn-primary btn-sm" data-act="absFait" data-a1="${a.id}" title="Les nuits ont été retirées dans Nuits du mois">Nuits retirées ✓</button>` : ''}
            <button class="btn btn-ghost btn-sm" data-act="absRouvrir" data-a1="${a.id}">${a.statut === 'acceptee' ? 'Annuler l’acceptation' : 'Rouvrir'}</button>`}
        </td></tr>`;
    }).join('') || `<tr><td colspan="6" class="muted">${ABS_FILTRE === 'envoyee' ? 'Aucune déclaration à traiter.' : 'Rien ici.'}</td></tr>`}</tbody></table>
    <p class="muted" style="font-size:12.5px;margin-top:12px">Accepter ne change pas les nuits : retirez-les vous-même dans <a href="#/parametres">Tarif du camping › Taxe de séjour › Nuits du mois</a>, puis cliquez « Nuits retirées ✓ ». En attendant, un rappel s’affiche sur la fiche du locataire et dans Nuits du mois.</p>
  </div>`;
}
window.absFiltrer = (k) => { ABS_FILTRE = k; absAfficher(); };
window.absPdf = (id) => {
  const a = ABS_DATA.find((x) => x.id === id);
  telechargerExport(`/api/absences/${id}/pdf`, `absence_${(a && a.resident || 'resident').replace(/[^\w-]+/g, '_')}_${a ? a.date_depart : ''}.pdf`);
};
window.absAccepter = async (id) => {
  try {
    const r = await api(`/api/absences/${id}/accepter`, { method: 'POST' });
    const mois = Object.entries(r.mois || {}).map(([p, k]) => `${k} en ${moisLib(p)}`).join(', ');
    const f = r.factures || [];
    toast(`Absence acceptée. Nuits à retirer : ${mois}.` + (f.length ? ` Une facture de ce mois existe déjà : ${f.some((x) => x.statut === 'brouillon') ? 'corrigez le brouillon' : 'faites un avoir'}.` : ''), !!f.length);
    absCharger();
  } catch (e) { toast(e.message, true); }
};
window.absFait = async (id, residentId) => {
  try {
    await api(`/api/absences/${id}/fait`, { method: 'POST' });
    toast('Rappel retiré');
    if (residentId) vueFicheClient(residentId); else absCharger();
  } catch (e) { toast(e.message, true); }
};
window.absRefuser = (id) => {
  openDrawer(`<h2>Refuser la déclaration</h2>
    <p class="muted" style="margin-top:6px">Le résident verra ce motif dans son espace locataire.</p>
    <label style="display:block;margin-top:14px">Motif du refus<textarea id="abs-motif-refus" rows="3" style="width:100%" placeholder="Ex. : présence constatée le 12/12"></textarea></label>
    <button class="btn btn-primary btn-block" id="abs-ok-refus" style="margin-top:12px">Refuser</button>`);
  $('#abs-ok-refus').addEventListener('click', async () => {
    try {
      await api(`/api/absences/${id}/refuser`, { method: 'POST', body: { reponse: $('#abs-motif-refus').value } });
      closeDrawer(); toast('Déclaration refusée'); absCharger();
    } catch (e) { toast(e.message, true); }
  });
};
window.absRouvrir = async (id) => {
  const a = ABS_DATA.find((x) => x.id === id);
  if (a && a.statut === 'acceptee' && !confirm('Annuler l’acceptation ? Si vous aviez déjà retiré les nuits, remettez-les dans Nuits du mois.')) return;
  try { await api(`/api/absences/${id}/rouvrir`, { method: 'POST' }); toast('Déclaration remise à traiter'); absCharger(); } catch (e) { toast(e.message, true); }
};

/* ==================== RAPPROCHEMENT BANCAIRE ====================
   On importe le relevé de la banque (CSV ou OFX). Chaque crédit est pointé
   sur ce qui l'explique : bordereau de remise, virement d'un résident, lot
   de cartes bancaires. Locamp propose, on valide d'un clic. Ce qui reste
   non pointé, d'un côté comme de l'autre, est ce qu'il faut regarder. */
let BQ_FILTRE = 'a_pointer';
let BQ_DATA = null;
async function vueBanque() {
  $('#main').innerHTML = `
    <div class="page-head"><div><div class="eyebrow">Comptabilité</div><h1>Rapprochement bancaire</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">Le relevé de la banque, pointé sur vos remises et vos encaissements.</div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary" data-act="bqChoisirFichier">Importer un relevé</button>
        <input type="file" id="bq-fichier" accept=".csv,.txt,.ofx,.qfx,text/csv" style="display:none">
      </div></div>
    <div id="bq-zone"><p class="muted">Chargement…</p></div>`;
  $('#bq-fichier').addEventListener('change', bqImporter);
  bqCharger();
}
window.bqChoisirFichier = () => $('#bq-fichier')?.click();

async function bqImporter(e) {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  try {
    const buf = await f.arrayBuffer();
    // Les banques exportent souvent en Windows-1252 (« Libellé » avec é sur un octet).
    let texte;
    try { texte = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { texte = new TextDecoder('windows-1252').decode(buf); }
    const r = await api('/api/banque/import', { method: 'POST', body: { texte, fichier: f.name } });
    toast(`${r.lues} opération${r.lues > 1 ? 's' : ''} lue${r.lues > 1 ? 's' : ''}${r.du ? ` (du ${dfr(r.du)} au ${dfr(r.au)})` : ''} · ${r.ajoutees} nouvelle${r.ajoutees > 1 ? 's' : ''}${r.deja ? ` · ${r.deja} déjà importée${r.deja > 1 ? 's' : ''}` : ''}`);
    BQ_FILTRE = 'a_pointer';
    bqCharger();
  } catch (err) { toast(err.message, true); }
  e.target.value = '';
}

async function bqCharger() {
  const zone = $('#bq-zone');
  if (!zone) return;
  try { BQ_DATA = await api('/api/banque'); }
  catch (err) { zone.innerHTML = `<div class="card"><p class="form-error" style="margin:0">${esc(err.message)}</p></div>`; return; }
  bqAfficher();
}

function bqAfficher() {
  const zone = $('#bq-zone');
  const { lignes, attendus } = BQ_DATA;
  if (!lignes.length) {
    zone.innerHTML = `<div class="card"><h2 style="margin-top:0">Pour commencer</h2>
      <ol style="margin:8px 0 0;padding-left:20px;line-height:1.7">
        <li>Dans l’espace en ligne de votre banque, ouvrez le compte et cherchez <strong>« Télécharger »</strong> ou <strong>« Exporter les opérations »</strong>.</li>
        <li>Choisissez le format <strong>CSV</strong> (ou « Excel », « tableur ») — ou <strong>OFX</strong> si la banque le propose — et la période voulue.</li>
        <li>Revenez ici : <strong>« Importer un relevé »</strong>. Une même opération importée deux fois n’est comptée qu’une fois.</li>
      </ol></div>`;
    return;
  }
  const n = (s) => lignes.filter((l) => l.statut === s).length;
  const sures = lignes.filter((l) => l.statut === 'a_pointer' && bqSure(l));
  const filtres = [['a_pointer', 'À pointer', n('a_pointer')], ['pointee', 'Pointées', n('pointee')], ['ignoree', 'Ignorées', n('ignoree')], ['tout', 'Tout', lignes.length]];
  const vis = lignes.filter((l) => BQ_FILTRE === 'tout' || l.statut === BQ_FILTRE);
  const totAtt = attendus.reduce((s, a) => s + a.montant, 0);
  zone.innerHTML = `
    <div class="card bandeau" style="display:flex;padding:0;margin-bottom:14px;flex-wrap:wrap">
      <div style="flex:1;padding:13px 18px;min-width:160px"><div class="muted" style="font-size:13px">À pointer</div><div style="font-size:22px;margin-top:4px;${n('a_pointer') ? 'color:var(--laiton);font-weight:600' : ''}">${n('a_pointer')}</div></div>
      <div style="flex:1;padding:13px 18px;border-left:1px solid var(--hairline);min-width:160px"><div class="muted" style="font-size:13px">Pointées</div><div style="font-size:22px;margin-top:4px">${n('pointee')}</div></div>
      <div style="flex:1;padding:13px 18px;border-left:1px solid var(--hairline);min-width:200px"><div class="muted" style="font-size:13px">Attendus, pas vus à la banque</div><div style="font-size:22px;margin-top:4px;${attendus.length ? 'color:var(--rouge);font-weight:600' : ''}">${attendus.length ? eur(totAtt) : '—'}</div></div>
    </div>
    <div class="card">
      <div class="card-actions" style="flex-wrap:wrap;gap:10px">
        <div class="enc-modes">${filtres.map(([k, l, c]) => `<button class="enc-mode${k === BQ_FILTRE ? ' on' : ''}" data-act="bqFiltrer" data-a1="${k}">${l} <span class="map-count">${c}</span></button>`).join('')}</div>
        ${sures.length ? `<button class="btn btn-primary btn-sm" data-act="bqValiderSures">Valider les ${sures.length} correspondance${sures.length > 1 ? 's' : ''} sûre${sures.length > 1 ? 's' : ''}</button>` : ''}
      </div>
      <table style="margin-top:10px"><thead><tr><th>Date</th><th>Libellé de la banque</th><th class="right">Montant</th><th>Correspond à</th><th></th></tr></thead>
      <tbody>${vis.map(bqLigne).join('') || '<tr><td colspan="5" class="muted">Rien ici.</td></tr>'}</tbody></table>
    </div>
    ${attendus.length ? `<div class="card">
      <h2>Attendus à la banque, pas encore vus sur le relevé</h2>
      <p class="muted" style="margin-top:4px">Remises déposées et virements ou cartes enregistrés il y a plus de 5 jours, sans ligne correspondante dans les relevés importés. Importez un relevé plus récent, ou vérifiez qu’ils sont bien arrivés.</p>
      <table><thead><tr><th>Date</th><th>Quoi</th><th class="right">Montant</th></tr></thead>
      <tbody>${attendus.map((a) => `<tr><td class="muted">${dfr(a.date)}</td><td>${esc(a.libelle)}</td><td class="right"><strong>${eur(a.montant)}</strong></td></tr>`).join('')}</tbody></table>
    </div>` : ''}`;
}
// Sûre : une seule proposition, ou la première nettement devant la deuxième.
function bqSure(l) {
  const p = l.propositions || [];
  return p.length && p[0].score >= 75 && (p.length === 1 || p[0].score - p[1].score >= 20);
}
function bqLigne(l) {
  const credit = l.montant > 0;
  const mt = `<td class="right" style="font-variant-numeric:tabular-nums;font-weight:600;color:${credit ? 'var(--vert, #2E7D4F)' : 'var(--rouge)'}">${credit ? '+' : ''}${eur(l.montant)}</td>`;
  let quoi = '', act = '';
  if (l.statut === 'pointee') {
    quoi = `<span class="etiq vert">pointée</span> <span style="font-size:13px">${esc((l.pointe_sur || []).join(', '))}</span>`;
    act = `<button class="btn btn-ghost btn-sm" data-act="bqDepointer" data-a1="${l.id}">Défaire</button>`;
  } else if (l.statut === 'ignoree') {
    quoi = '<span class="etiq gris">ignorée</span>';
    act = `<button class="btn btn-ghost btn-sm" data-act="bqDepointer" data-a1="${l.id}">Défaire</button>`;
  } else if (!credit) {
    quoi = '<span class="muted" style="font-size:13px">Sortie d’argent (frais, prélèvement…)</span>';
    act = `<button class="btn btn-ghost btn-sm" data-act="bqIgnorer" data-a1="${l.id}">Ignorer</button>`;
  } else {
    const p = (l.propositions || [])[0];
    quoi = p ? `<span style="font-size:13px">${bqSure(l) ? '' : '<span class="muted">Peut-être : </span>'}${esc(p.libelle)}</span>`
      : '<span style="font-size:13px;color:var(--laiton)">Rien trouvé : encaissement pas encore saisi ?</span>';
    act = `${p ? `<button class="btn btn-primary btn-sm" data-act="bqValider" data-a1="${l.id}">Valider</button>` : ''}
      <button class="btn btn-ghost btn-sm" data-act="bqAutre" data-a1="${l.id}">${p ? 'Autre…' : 'Choisir…'}</button>
      <button class="btn btn-ghost btn-sm" data-act="bqIgnorer" data-a1="${l.id}">Ignorer</button>`;
  }
  return `<tr><td class="muted" style="white-space:nowrap">${dfr(l.date_operation)}</td><td style="font-size:13px">${esc(l.libelle)}</td>${mt}<td>${quoi}</td><td class="right" style="white-space:nowrap">${act}</td></tr>`;
}
window.bqFiltrer = (k) => { BQ_FILTRE = k; bqAfficher(); };
async function bqPointer(id, prop) {
  await api(`/api/banque/${id}/pointer`, { method: 'POST', body: { type: prop.type, ids: prop.ids } });
}
window.bqValider = async (id) => {
  const l = BQ_DATA.lignes.find((x) => x.id === id);
  try { await bqPointer(id, l.propositions[0]); toast('Ligne pointée'); bqCharger(); } catch (e) { toast(e.message, true); }
};
window.bqValiderSures = async () => {
  const sures = BQ_DATA.lignes.filter((l) => l.statut === 'a_pointer' && bqSure(l));
  const utilises = new Set();
  let ok = 0;
  for (const l of sures) {
    const p = l.propositions[0];
    if (p.ids.some((x) => utilises.has(x))) continue;   // deux lignes pour un même encaissement : on laisse choisir
    try { await bqPointer(l.id, p); p.ids.forEach((x) => utilises.add(x)); ok++; } catch { /* laissée à pointer */ }
  }
  toast(`${ok} ligne${ok > 1 ? 's' : ''} pointée${ok > 1 ? 's' : ''}`);
  bqCharger();
};
window.bqIgnorer = async (id) => {
  try { await api(`/api/banque/${id}/ignorer`, { method: 'POST' }); bqCharger(); } catch (e) { toast(e.message, true); }
};
window.bqDepointer = async (id) => {
  try { await api(`/api/banque/${id}/depointer`, { method: 'POST' }); toast('Ligne remise à pointer'); bqCharger(); } catch (e) { toast(e.message, true); }
};
window.bqAutre = async (id) => {
  const l = BQ_DATA.lignes.find((x) => x.id === id);
  let c;
  try { c = await api(`/api/banque/${id}/candidats`); } catch (e) { toast(e.message, true); return; }
  openDrawer(`
    <h2>Pointer cette ligne</h2>
    <div class="enc-du" style="margin-top:10px"><div style="display:flex;justify-content:space-between;gap:10px">
      <span>${dfr(l.date_operation)} · ${esc(l.libelle)}</span><strong>${eur(l.montant)}</strong></div></div>
    ${c.remises.length ? `<div class="enc-lab" style="margin-top:16px">Un bordereau de remise</div>
      ${c.remises.map((r) => `<label class="enc-ligne" style="margin-top:6px"><input type="radio" name="bq-c" value="remise:${r.id}" data-m="${r.montant}">
        <span>${esc(r.libelle)} <span class="muted">· ${dfr(r.date)}</span></span><span>${eur(r.montant)}</span></label>`).join('')}` : ''}
    <div class="enc-lab" style="margin-top:16px">Ou un ou plusieurs encaissements</div>
    ${c.reglements.map((g) => `<label class="enc-ligne" style="margin-top:6px"><input type="checkbox" name="bq-g" value="${g.id}" data-m="${g.montant}">
      <span>${esc(g.libelle)} <span class="muted">· ${dfr(g.date)}</span></span><span>${eur(g.montant)}</span></label>`).join('') || '<p class="muted" style="font-size:13px">Aucun encaissement libre autour de cette date.</p>'}
    <p id="bq-somme" style="margin:14px 0 0;font-size:14px"></p>
    <button class="btn btn-primary btn-block" id="bq-ok" style="margin-top:10px" disabled>Pointer</button>
    <p class="muted" style="font-size:12.5px;margin-top:10px">Rien ne correspond ? L’encaissement n’a peut-être pas été saisi : enregistrez-le (« Encaisser un paiement »), puis revenez ici.</p>`);
  const d = $('#drawer-content');
  const maj = () => {
    const r = d.querySelector('input[name=bq-c]:checked');
    if (r) d.querySelectorAll('input[name=bq-g]').forEach((x) => { x.checked = false; });
    const tot = r ? Number(r.dataset.m) : [...d.querySelectorAll('input[name=bq-g]:checked')].reduce((s, x) => s + Number(x.dataset.m), 0);
    const ok = Math.abs(Math.round(tot * 100) - Math.round(l.montant * 100)) <= 0;
    $('#bq-somme').innerHTML = `Choisi : <strong>${eur(tot)}</strong> sur ${eur(l.montant)} ${ok ? '<span class="etiq vert">ça tombe juste</span>' : tot ? `<span class="muted">(écart ${eur(Math.round((l.montant - tot) * 100) / 100)})</span>` : ''}`;
    $('#bq-ok').disabled = !ok;
  };
  d.addEventListener('change', (e) => {
    if (e.target.name === 'bq-g' && e.target.checked) d.querySelectorAll('input[name=bq-c]').forEach((x) => { x.checked = false; });
    maj();
  });
  $('#bq-ok').addEventListener('click', async () => {
    const r = d.querySelector('input[name=bq-c]:checked');
    const prop = r ? { type: 'remise', ids: [r.value.split(':')[1]] }
      : { type: 'reglements', ids: [...d.querySelectorAll('input[name=bq-g]:checked')].map((x) => x.value) };
    try { await bqPointer(id, prop); closeDrawer(); toast('Ligne pointée'); bqCharger(); } catch (e) { toast(e.message, true); }
  });
  maj();
};

/* ---------- go ---------- */
boot();

/* ==================== CLOCHE DE NOTIFICATIONS (staff) ==================== */
/* Cloche dans la barre du haut ; au clic, panneau plein écran centré (overlay). */
(function () {
  let built = false;
  const _ic = (d) => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICONES = {
    paiement_recu: _ic('<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M2 10h20M6 15h4"/>'),
    paiement_confirme: _ic('<circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.6 2.6L16 9.5"/>'),
    nouveau_message: _ic('<path d="M4 5.5h16v11H9l-5 4z"/>'),
    nouvelle_facture: _ic('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>'),
    relance: _ic('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/>'),
    document_signe: _ic('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 16l2 2 4-4"/>'),
  };
  const ICONE_DEFAUT = _ic('<path d="M18 8.5a6 6 0 1 0-12 0c0 6-2 7.5-2 7.5h16s-2-1.5-2-7.5z"/><path d="M13.7 20a2 2 0 0 1-3.4 0"/>');
  function tempsRelatif(iso) {
    const d = new Date(iso), diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return "à l'instant";
    if (diff < 3600) return `il y a ${Math.floor(diff / 60)} min`;
    if (diff < 86400) return `il y a ${Math.floor(diff / 3600)} h`;
    if (diff < 172800) return 'hier';
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
  }

  function build() {
    if (built) return;
    const anchor = document.getElementById('logout-btn');
    if (!anchor) return;
    built = true;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-ghost btn-sm';
    btn.title = 'Notifications';
    btn.style.cssText = 'position:relative;padding:6px 9px;line-height:1;margin-right:8px';
    btn.innerHTML = '<span style="font-size:18px;display:inline-flex;align-items:center;gap:8px"><svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8.5a6 6 0 1 0-12 0c0 6-2 7.5-2 7.5h16s-2-1.5-2-7.5z"/><path d="M13.7 20a2 2 0 0 1-3.4 0"/></svg><span>Notifications</span></span>'
      + '<span id="notif-badge" class="hidden" style="position:absolute;top:-3px;right:-3px;min-width:16px;height:16px;'
      + 'padding:0 4px;border-radius:9px;background:#E5484D;color:#fff;font-size:10px;font-weight:700;'
      + 'display:flex;align-items:center;justify-content:center">0</span>';
    anchor.parentNode.insertBefore(btn, anchor);

    const ov = document.createElement('div');
    ov.id = 'notif-overlay';
    ov.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,25,20,.45);'
      + 'display:none;align-items:flex-start;justify-content:center;padding:64px 14px 14px';
    ov.innerHTML = '<div id="notif-card" style="width:100%;max-width:440px;max-height:80vh;background:#fff;'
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
    // Hors session (ecran de connexion), on ne sonne pas a la porte : chaque
    // appel revenait en 401 et declenchait une deconnexion.
    if (!built || !TOKEN) return;
    try {
      const { non_lues } = await api('/api/notifications/compteur');
      const b = document.getElementById('notif-badge');
      if (!b) return;
      b.textContent = non_lues > 99 ? '99+' : non_lues;
      b.classList.toggle('hidden', !non_lues);
    } catch { /* table absente / non connecté */ }
  }

  function fermer() { const o = document.getElementById('notif-overlay'); if (o) o.style.display = 'none'; }

  async function ouvrir() {
    const o = document.getElementById('notif-overlay'); const card = document.getElementById('notif-card');
    if (!o || !card) return;
    o.style.display = 'flex';
    card.innerHTML = '<div style="padding:26px;color:#999;font-size:14px">Chargement…</div>';
    try {
      const { notifications } = await api('/api/notifications?limit=40');
      rendre(notifications || []);
    } catch (e) {
      card.innerHTML = `<div style="padding:26px;color:#B3492F;font-size:14px">${esc(e.message)}</div>`;
    }
  }

  function rendre(list) {
    const card = document.getElementById('notif-card');
    const nonLues = list.filter((n) => !n.lu).length;
    let html = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;'
      + 'padding:16px 18px;border-bottom:1px solid var(--hairline);flex-shrink:0">'
      + '<strong style="font-size:16px">Notifications</strong>'
      + '<div style="display:flex;gap:14px;align-items:center">'
      + '<a href="#" id="notif-horaires" title="Horaires des notifications" style="font-size:13px;color:var(--sapin);text-decoration:none">Horaires</a>'
      + (nonLues ? '<a href="#" id="notif-tout-lu" style="font-size:13px;color:var(--sapin);text-decoration:none">Tout marquer lu</a>' : '')
      + '<button id="notif-close" aria-label="Fermer" style="background:none;border:none;font-size:24px;line-height:1;cursor:pointer;color:var(--brume);padding:0 2px">×</button>'
      + '</div></div><div style="overflow:auto;flex:1;-webkit-overflow-scrolling:touch">';

    if (!list.length) {
      html += '<div style="padding:44px 20px;text-align:center;color:var(--brume);font-size:14px">Aucune notification</div>';
    } else {
      html += list.map((n) => `
        <div class="notif-item" data-id="${esc(n.id)}" style="display:flex;gap:12px;padding:14px 18px;cursor:pointer;
          border-bottom:1px solid var(--hairline);${n.lu ? '' : 'background:var(--sapin-pale)'}">
          <span style="flex-shrink:0;width:34px;height:34px;border-radius:10px;background:var(--sapin-pale);color:var(--sapin);display:flex;align-items:center;justify-content:center">${ICONES[n.type] || ICONE_DEFAUT}</span>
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

    document.getElementById('notif-close').onclick = fermer;
    document.getElementById('notif-horaires').onclick = (e) => { e.preventDefault(); e.stopPropagation(); fermer(); ouvrirHoraires(); };
    const toutLu = document.getElementById('notif-tout-lu');
    if (toutLu) toutLu.onclick = async (e) => {
      e.preventDefault(); e.stopPropagation();
      try { await api('/api/notifications/tout-lu', { method: 'POST' }); await ouvrir(); majCompteur(); } catch (err) { toast(err.message, true); }
    };
    card.querySelectorAll('.notif-item').forEach((el) => {
      el.onclick = () => activer(el.dataset.id, list.find((n) => String(n.id) === String(el.dataset.id)));
    });
  }

  async function activer(id, notif) {
    try { await api(`/api/notifications/${id}/lu`, { method: 'POST' }); } catch { /* non bloquant */ }
    fermer(); majCompteur(); naviguer(notif);
  }

  function naviguer(n) {
    if (!n) return;
    const rid = n.donnees && n.donnees.resident_id;
    if (n.type === 'nouveau_message' && rid && typeof window.ouvrirConversation === 'function') { window.ouvrirConversation(rid); return; }
    if ((n.entite === 'facture' || n.type === 'relance' || n.type === 'paiement_recu') && rid) { location.hash = '#/residents/' + rid; return; }
    if (n.type === 'relance') { location.hash = '#/impayes'; return; }
    // Les autres : l'écran du message ou du stock, sinon le lien de la notification.
    const ecrans = { nouveau_message: '#/messagerie', message_equipe: '#/mes-messages',
      message_salarie: '#/equipe-messages', nouvel_email: '#/emails', stock_bas: '#/stock', paiement_recu: '#/impayes' };
    const cible = ecrans[n.type] || n.lien || (n.entite === 'facture' ? '#/factures' : null);
    if (cible && location.hash !== cible) location.hash = cible;
  }

  window.addEventListener('hashchange', () => { build(); majCompteur(); });
  [800, 2500].forEach((t) => setTimeout(() => { build(); majCompteur(); }, t));
  setInterval(() => { build(); majCompteur(); }, 25000);
})();

/* ==================== NOTIFICATIONS PUSH (app gestion) ==================== */
/* Plugin @capacitor-firebase/messaging : jeton FCM sur iOS et Android.
   Diagnostic via la console uniquement (rien n'est affiché à l'utilisateur). */
(function () {
  const dbg = (m, err) => (err ? console.error('[push] ' + m) : console.log('[push] ' + m));

  const CAP = window.Capacitor;
  if (!CAP) return;                       // navigateur : aucun push natif

  // Le plugin natif peut être exposé de deux façons selon la version de Capacitor.
  let FM = (CAP.Plugins && CAP.Plugins.FirebaseMessaging) || null;
  if (!FM && typeof CAP.registerPlugin === 'function') {
    try { FM = CAP.registerPlugin('FirebaseMessaging'); } catch { /* ignore */ }
  }
  if (!FM) {
    const dispo = CAP.Plugins ? Object.keys(CAP.Plugins).join(', ') : '(Capacitor.Plugins absent)';
    setTimeout(() => dbg('plugin introuvable. Plugins vus : ' + dispo, true), 3000);
    return;
  }

  const plateforme = () => (CAP.getPlatform ? CAP.getPlatform() : 'ios');
  let dejaFait = false;
  let monToken = null;

  async function envoyerToken(token) {
    if (!token) { dbg('jeton vide renvoyé par Firebase', true); return; }
    monToken = token;
    try {
      await api('/api/push/register', { method: 'POST', body: { token, platform: plateforme() } });
      dbg('appareil enregistré');
    } catch (e) { dbg('serveur refuse : ' + (e && e.message), true); }
  }

  async function enregistrer() {
    if (dejaFait) return;
    if (!TOKEN || !ACTIVE_CAMPING) return;   // il faut une session + un camping actif
    dejaFait = true;
    try {
      const perm = await FM.requestPermissions();
      if (perm.receive !== 'granted') { dbg('permission refusée (' + perm.receive + ')', true); return; }

      FM.addListener('tokenReceived', (e) => envoyerToken(e && e.token));
      FM.addListener('notificationReceived', () => { try { route(); } catch { /* ignore */ } });
      FM.addListener('notificationActionPerformed', (action) => {
        const d = (action && action.notification && action.notification.data) || {};
        setTimeout(() => {
          if (d.type === 'nouveau_message') location.hash = '#/messagerie';
          else if (d.type === 'relance' || d.type === 'paiement_recu') location.hash = '#/impayes';
          else if (d.entite === 'facture') location.hash = '#/factures';
        }, 300);
      });

      const res = await FM.getToken();
      await envoyerToken(res && res.token);
    } catch (e) {
      dejaFait = false;
      dbg('ERREUR : ' + (e && (e.message || e.errorMessage || JSON.stringify(e))), true);
    }
  }

  const _logout = window.logout || logout;
  window.logout = function () {
    if (monToken && TOKEN) {
      api('/api/push/register', { method: 'DELETE', body: { token: monToken } }).catch(() => {});
    }
    dejaFait = false; monToken = null;
    return _logout.apply(this, arguments);
  };
  const btn = document.getElementById('logout-btn');
  if (btn) { btn.replaceWith(btn.cloneNode(true)); document.getElementById('logout-btn').addEventListener('click', window.demanderDeconnexion); }

  window.addEventListener('hashchange', enregistrer);
  [1500, 4000].forEach((t) => setTimeout(enregistrer, t));
})();

/* ============================================================
   Emplacements : modification d'un emplacement existant
   (ajoute par outils/emplacement-modifiable.js)
   ============================================================ */
/* ---------- Types d'emplacement : une liste ouverte ----------
   emplacements.type est du texte libre en base. Les quatre valeurs
   du formulaire de creation etaient figees dans le code — on propose
   desormais ce qui existe deja dans le camping, sans interdire
   d'ecrire autre chose. */
const TYPES_EMP_BASE = ['mobil-home', 'chalet', 'caravane', 'parcelle nue'];

async function typesEmplacement() {
  try {
    const { emplacements } = await api('/api/emplacements');
    const vus = (emplacements || []).map((e) => String(e.type || '').trim()).filter(Boolean);
    return [...new Set([...vus, ...TYPES_EMP_BASE])]
      .sort((a, b) => a.localeCompare(b, 'fr', { numeric: true, sensitivity: 'base' }));
  } catch (_) {
    /* La liste n'est qu'une aide a la saisie : sans elle, le champ
       reste utilisable. */
    return TYPES_EMP_BASE;
  }
}

function datalistTypesEmp(types) {
  return `<datalist id="liste-types-emp">${types
    .map((t) => `<option value="${esc(t)}"></option>`).join('')}</datalist>`;
}

/* ---------- Modifier un emplacement existant ---------- */
window.modifierEmplacement = async (id) => {
  let e; let types;
  try {
    [{ emplacement: e }, types] = await Promise.all([
      api('/api/emplacements/' + id), typesEmplacement(),
    ]);
  } catch (err) { toast(err.message, true); return; }

  const STATUTS = [['libre', 'libre'], ['occupe', 'occupé'],
    ['reserve', 'réservé'], ['indisponible', 'indisponible (travaux…)']];
  const val = (v) => (v == null ? '' : String(v));

  openDrawer(`
    <h2>Modifier l'emplacement ${esc(e.numero)}</h2>
    <p class="muted" style="margin-top:4px">Le résident rattaché et ses contrats ne sont pas touchés.</p>
    <form id="f-emp-edit" class="form-grid" style="margin-top:14px">
      <label>Numéro *<input name="numero" required value="${esc(e.numero)}"></label>
      <label>Secteur<input name="secteur" value="${esc(val(e.secteur))}"></label>
      <label class="full">Type
        <input name="type" list="liste-types-emp" autocomplete="off"
               value="${esc(val(e.type))}" placeholder="MH 2 chambres, chalet, parcelle nue…">
      </label>
      ${datalistTypesEmp(types)}
      <label>Statut
        <select name="statut">${STATUTS.map(([k, lbl]) =>
          `<option value="${k}"${e.statut === k ? ' selected' : ''}>${lbl}</option>`).join('')}</select>
      </label>
      <label>Loyer de base TTC (€)<input name="loyer_base" type="number" step="0.01" value="${val(e.loyer_base)}"></label>
      <label>Coord. X (carte)<input name="coord_x" type="number" step="1" value="${val(e.coord_x)}"></label>
      <label>Coord. Y (carte)<input name="coord_y" type="number" step="1" value="${val(e.coord_y)}"></label>
      <div class="full"><button class="btn btn-primary btn-block">Enregistrer</button></div>
    </form>
    <p class="muted" style="margin-top:12px;font-size:12.5px">Un emplacement où habite un résident reste affiché « occupé » sur le plan, quel que soit le statut choisi ici.</p>`);

  $('#f-emp-edit').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    /* Un champ vide efface la valeur (null) au lieu d'envoyer une
       chaine vide : c'est la seule facon de retirer un secteur ou un
       type saisi par erreur. */
    const body = {};
    for (const k of ['numero', 'secteur', 'type', 'statut']) {
      const v = String(f.get(k) ?? '').trim();
      body[k] = v === '' ? null : v;
    }
    if (!body.numero) { toast('Le numéro est obligatoire', true); return; }
    if (!body.statut) delete body.statut;
    for (const k of ['loyer_base', 'coord_x', 'coord_y']) {
      const v = String(f.get(k) ?? '').trim();
      body[k] = v === '' ? null : Number(v);
    }
    try {
      await api('/api/emplacements/' + id, { method: 'PUT', body });
      closeDrawer();
      toast(`Emplacement ${body.numero} enregistré`);
      if (typeof carteState !== 'undefined' && carteState) carteState = null;
      route();
    } catch (err) { toast(err.message, true); }
  });
};

/* ================= ÉQUIPE : salariés, ventes, stock =================
   Deux publics (voir routes/equipe.js) :
   - la gestion : menu « Équipe » (ventes, stock, messages, salariés) ;
   - le salarié (rôle « salarie ») : il ne voit QUE « Ventes » et
     « Messages ». Le serveur lui ferme tout le reste de l'API.
   Une vente est un cahier de suivi : ni facture, ni encaissement. */

const EQ_MODES = { especes: 'Espèces', carte: 'Carte', cheque: 'Chèque', autre: 'Autre', plus_tard: 'Paiement plus tard' };
// Déclarations de fonction (hissées) : route() les appelle et ce bloc est
// en fin de fichier.
function ecranSalarie(nom) { return nom === 'caisse' || nom === 'mes-messages'; }
function estModeSalarie() { return MON_ROLE === 'salarie'; }
const eqHeure = (d) => new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const eqJour = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

/* Le menu suit le rôle : appelé à chaque changement d'écran. */
function appliquerModeEquipe() {
  document.body.classList.toggle('mode-salarie', estModeSalarie());
  const n = $('#nav-equipe');
  if (n) n.classList.toggle('hidden', !MES_DROITS.equipe);
}

async function majBadgesEquipe() {
  try {
    if (estModeSalarie()) {
      const { total } = await api('/api/equipe/messages/non-lus');
      const b = $('#nav-mesmsg-badge');
      if (b) { b.textContent = total; b.classList.toggle('hidden', !total); }
    } else if (MES_DROITS.equipe) {
      const { total } = await api('/api/equipe/messages/non-lus');
      const b = $('#nav-equipe-badge');
      if (b) { b.textContent = total; b.classList.toggle('hidden', !total); }
    }
  } catch { /* migration 21 absente : pas de badge */ }
}

function eqMigrationAbsente(e) {
  $('#main').innerHTML = `<div class="page-head"><div><h1>Équipe</h1></div></div>
    <p class="form-error">${esc(e.message)} — la migration db/21_salaries.sql a-t-elle été exécutée ?</p>`;
}

/* ---------- Salarié : enregistrer une vente ---------- */
let CAISSE = { produits: [], clients: [], sel: null, qte: 1, mode: 'especes', client: null, series: [], photo: null };

async function vueCaisse() {
  let produits, clients, ventes, totaux, aEncaisser;
  try {
    [{ produits }, { clients }, { ventes, totaux, a_encaisser: aEncaisser = [], plus_tard_possible: CAISSE.plusTard }] = await Promise.all([
      api('/api/equipe/produits'), api('/api/equipe/clients'),
      api(`/api/equipe/ventes?du=${eqJour()}&au=${eqJour()}`),
    ]);
  } catch (e) { eqMigrationAbsente(e); return; }
  CAISSE.produits = produits; CAISSE.client = null;
  CAISSE.clients = clients.slice().sort((a, b) => (!a.emplacement - !b.emplacement)
    || String(a.emplacement || '').localeCompare(String(b.emplacement || ''), 'fr', { numeric: true }) || a.nom.localeCompare(b.nom, 'fr'));
  if (CAISSE.sel && !produits.some((p) => p.id === CAISSE.sel)) CAISSE.sel = null;
  const mesVentes = estModeSalarie() ? ventes : ventes.filter((v) => v.vendeur_id === USER.id);
  const actives = mesVentes.filter((v) => !v.annulee_at);
  const total = actives.reduce((s, v) => s + Number(v.montant), 0);
  // Espèces reçues aujourd'hui par moi, y compris pour une vente d'un autre jour.
  const especes = totaux.par_vendeur?.[USER.id]?.especes || 0;
  const mesDues = estModeSalarie() ? aEncaisser : aEncaisser.filter((v) => v.vendeur_id === USER.id);

  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Ventes</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">Choisissez le produit, la quantité, le paiement et l’acheteur. Le prix est fixé par le camping.</div></div></div>
    ${produits.length ? `<div class="eq-produits">${produits.map((p) => {
      const epuise = p.stock_suivi && p.stock <= 0;
      const bas = p.stock_suivi && !epuise && p.stock <= p.seuil_alerte;
      return `<button class="eq-produit${CAISSE.sel === p.id ? ' on' : ''}" ${epuise ? 'disabled' : ''}
        data-act="caisseChoisir" data-a1="${p.id}">
        <span class="eq-p-nom">${esc(p.nom)}</span>
        <span class="eq-p-prix">${eur(p.prix_ttc)}</span>
        ${p.stock_suivi ? `<span class="eq-p-stock${epuise || bas ? ' bas' : ''}">${epuise ? 'Épuisé' : `${p.stock} en stock`}</span>` : ''}
      </button>`;
    }).join('')}</div>` : '<div class="card"><p class="muted">Aucun produit à vendre pour le moment : le camping doit d’abord créer ses produits.</p></div>'}
    <div id="caisse-form"></div>
    ${eqCarteDues(mesDues, { vendeur: false })}
    <div class="card" style="margin-top:18px">
      <h2>Mes ventes aujourd’hui</h2>
      <div class="muted" style="margin:-6px 0 10px">${actives.length} vente${actives.length > 1 ? 's' : ''} · ${eur(total)}${especes ? ` · dont ${eur(especes)} en espèces à remettre` : ''}</div>
      ${eqTableVentes(mesVentes, { vendeur: false })}
    </div>`;
  caisseForm();
}

window.caisseChoisir = (id) => {
  CAISSE.sel = CAISSE.sel === id ? null : id; CAISSE.qte = 1; CAISSE.series = []; CAISSE.photo = null;
  document.querySelectorAll('.eq-produit').forEach((b) => b.classList.toggle('on', b.dataset.a1 === CAISSE.sel));
  caisseForm();
};

function caisseForm() {
  const box = $('#caisse-form');
  if (!box) return;
  const p = CAISSE.produits.find((x) => x.id === CAISSE.sel);
  if (!p) { box.innerHTML = ''; return; }
  const max = p.stock_suivi ? p.stock : 999;
  CAISSE.qte = Math.min(Math.max(1, CAISSE.qte), Math.max(1, max));
  box.innerHTML = `
    <form class="card eq-vente" data-act="caisseValider" data-evt="submit">
      <div class="eq-vente-tete"><strong>${esc(p.nom)}</strong><span>${eur(p.prix_ttc)} l’unité</span></div>
      <div class="eq-ligne"><span class="eq-lib">Quantité</span>
        <div class="eq-qte">
          <button type="button" class="btn btn-ghost" data-act="caisseQte" data-a1="-1" data-num="1" aria-label="Moins">−</button>
          <output id="caisse-qte">${CAISSE.qte}</output>
          <button type="button" class="btn btn-ghost" data-act="caisseQte" data-a1="1" data-num="1" aria-label="Plus">+</button>
        </div>
        ${p.stock_suivi ? `<span class="muted">${p.stock} en stock</span>` : ''}
      </div>
      <div class="eq-ligne"><span class="eq-lib">Paiement</span>
        <div class="eq-modes">${Object.entries(EQ_MODES).filter(([k]) => k !== 'plus_tard' || CAISSE.plusTard).map(([k, l]) => `
          <label class="eq-mode"><input type="radio" name="mode" value="${k}" ${CAISSE.mode === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
      </div>
      ${p.numero_serie_requis ? '<div class="eq-ligne eq-serie-ligne"><span class="eq-lib">N° de série *</span><div class="eq-series" id="caisse-series"></div></div>' : ''}
      <div class="eq-ligne"><span class="eq-lib">Acheteur *</span><div class="eq-acheteur" id="caisse-acheteur"></div></div>
      <div class="eq-ligne"><span class="eq-lib">Note</span><input name="note" placeholder="Facultatif" style="flex:1;min-width:0"></div>
      <button class="btn btn-primary btn-block" id="caisse-ok">Enregistrer la vente · <span id="caisse-total">${eur(p.prix_ttc * CAISSE.qte)}</span></button>
    </form>`;
  caisseAcheteur();
  caisseSeries();
}

/* Numéro de série obligatoire (bouteilles de gaz) : un champ par article,
   ou une photo de l'étiquette qui les remplace. Les saisies survivent à un
   changement de quantité. */
function caisseSeries() {
  const box = $('#caisse-series');
  if (!box) return;
  box.querySelectorAll('[data-serie]').forEach((el) => { CAISSE.series[Number(el.dataset.serie)] = el.value; });
  const ph = CAISSE.photo;
  box.innerHTML = `
    ${Array.from({ length: CAISSE.qte }, (_, i) => `<input data-serie="${i}" value="${esc(CAISSE.series[i] || '')}"
      placeholder="${CAISSE.qte > 1 ? `Bouteille ${i + 1}` : 'Numéro gravé sur la bouteille'}" autocomplete="off" autocapitalize="characters"
      aria-label="Numéro de série${CAISSE.qte > 1 ? ' de la bouteille ' + (i + 1) : ''}" ${ph ? 'disabled hidden' : ''}>`).join('')}
    <div class="eq-photo">
      ${ph ? `<img src="${ph.apercu}" alt="Photo de l\u2019étiquette"><span>Photo prise : les numéros ne sont plus nécessaires.</span>
        <button type="button" class="btn btn-ghost btn-sm" id="caisse-photo-retirer">Retirer</button>`
      : `<label class="btn btn-ghost btn-sm"><input type="file" accept="image/*" capture="environment" id="caisse-photo" hidden>
        <svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>
        Ou prendre l\u2019étiquette en photo</label>`}
    </div>`;
  $('#caisse-photo')?.addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try { CAISSE.photo = await reduirePhoto(f); caisseSeries(); }
    catch { toast('Photo illisible, réessayez.', true); }
  });
  $('#caisse-photo-retirer')?.addEventListener('click', () => { CAISSE.photo = null; caisseSeries(); });
}

/* Une photo de téléphone pèse 3 à 6 Mo : on l'envoie réduite (1600 px, JPEG),
   bien assez pour lire un numéro, et rapide sur le wifi du camping. */
function reduirePhoto(fichier, cote = 1600) {
  return new Promise((ok, ko) => {
    const url = URL.createObjectURL(fichier);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, cote / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob((b) => (b ? ok({ blob: b, apercu: c.toDataURL('image/jpeg', 0.5) }) : ko(new Error('photo'))), 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); ko(new Error('photo')); };
    img.src = url;
  });
}

/* Acheteur obligatoire : un locataire trouvé par son nom ou sa parcelle, ou,
   si la personne n'est pas locataire, le nom tapé. */
function caisseAcheteur(ouvrir = false) {
  const box = $('#caisse-acheteur');
  if (!box) return;
  const c = CAISSE.client;
  if (c) {
    box.innerHTML = `<div class="eq-choisi"><span>${c.emplacement ? `<strong>${esc(c.emplacement)}</strong> · ` : ''}${esc(c.nom)}${c.id ? '' : ' <span class="muted">(pas locataire)</span>'}</span>
      <button type="button" class="btn btn-ghost btn-sm">Changer</button></div>`;
    box.querySelector('button').addEventListener('click', () => { CAISSE.client = null; caisseAcheteur(true); });
    return;
  }
  box.innerHTML = `<input type="search" id="caisse-cherche" placeholder="Nom ou n° de parcelle" autocomplete="off" aria-label="Acheteur : nom ou numéro de parcelle">
    <div class="eq-trouves" id="caisse-trouves" hidden></div>`;
  const champ = $('#caisse-cherche'); const liste = $('#caisse-trouves');
  const plat = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  let choix = [];
  const chercher = () => {
    const q = plat(champ.value);
    // La parcelle exacte d'abord : « 12 » propose la 12 avant la 112.
    const rang = (x) => { const e = plat(x.emplacement); return e === q ? 0 : e.startsWith(q) ? 1 : 2; };
    choix = q ? CAISSE.clients.filter((x) => plat(`${x.emplacement || ''} ${x.nom}`).includes(q))
      .sort((a, b) => rang(a) - rang(b)).slice(0, 8) : [];
    if (q && !choix.length && /[a-z]/.test(q)) choix = [{ id: null, nom: champ.value.trim().slice(0, 120), emplacement: null }];
    liste.hidden = !q;
    liste.innerHTML = choix.length ? choix.map((x, i) => `<button type="button" data-i="${i}">${x.id
      ? `<strong>${esc(x.emplacement || '—')}</strong><span>${esc(x.nom)}</span>`
      : `<span>Pas locataire : vendre à « ${esc(x.nom)} »</span>`}</button>`).join('')
      : '<p class="muted">Aucun locataire trouvé.</p>';
  };
  const prendre = (x) => { if (x) { CAISSE.client = x; caisseAcheteur(); } };
  champ.addEventListener('input', chercher);
  champ.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); prendre(choix[0]); } });
  liste.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) prendre(choix[Number(b.dataset.i)]); });
  if (ouvrir) champ.focus();
}

window.caisseQte = (d) => {
  const p = CAISSE.produits.find((x) => x.id === CAISSE.sel);
  if (!p) return;
  const max = p.stock_suivi ? p.stock : 999;
  CAISSE.qte = Math.min(Math.max(1, CAISSE.qte + Number(d)), max);
  $('#caisse-qte').textContent = CAISSE.qte;
  $('#caisse-total').textContent = eur(p.prix_ttc * CAISSE.qte);
  caisseSeries();
};

window.caisseValider = async function () {
  const form = this;
  const p = CAISSE.produits.find((x) => x.id === CAISSE.sel);
  if (!p) return;
  const f = new FormData(form);
  CAISSE.mode = f.get('mode') || 'especes';
  const c = CAISSE.client;
  if (!c) { toast('Choisissez l’acheteur : tapez son nom ou sa parcelle, puis touchez-le dans la liste.', true); $('#caisse-cherche')?.focus(); return; }
  const series = [...form.querySelectorAll('[data-serie]')].map((el) => el.value.trim()).filter(Boolean);
  if (p.numero_serie_requis && !CAISSE.photo && series.length < CAISSE.qte) {
    toast(CAISSE.qte > 1 ? `Saisissez les ${CAISSE.qte} numéros de série, ou prenez l\u2019étiquette en photo.`
      : 'Saisissez le numéro de série, ou prenez l\u2019étiquette en photo.', true);
    form.querySelector('[data-serie]:not([disabled])')?.focus();
    return;
  }
  const btn = $('#caisse-ok'); if (btn) btn.disabled = true;
  try {
    const champs = {
      produit_id: p.id, quantite: CAISSE.qte, mode_paiement: CAISSE.mode,
      resident_id: c.id, client: c.id ? null : c.nom, note: f.get('note') || null,
      numeros_serie: CAISSE.photo ? [] : series,
    };
    // Avec une photo, la vente part en formulaire (fichier joint).
    let body = champs;
    if (CAISSE.photo) {
      body = new FormData();
      Object.entries(champs).forEach(([k, v]) => { if (v !== null && v !== undefined) body.append(k, Array.isArray(v) ? JSON.stringify(v) : String(v)); });
      body.append('photo', CAISSE.photo.blob, 'serie.jpg');
    }
    const { sur_facture: surFacture } = await api('/api/equipe/ventes', { method: 'POST', body });
    toast(`Vente enregistrée : ${CAISSE.qte} × ${p.nom}${CAISSE.mode === 'plus_tard' ? (surFacture ? ' — ajoutée à la facture du résident' : ' — à encaisser plus tard') : ''}`);
    if (CAISSE.mode === 'plus_tard') CAISSE.mode = 'especes';   // jamais repris par erreur à la vente suivante
    CAISSE.sel = null; CAISSE.qte = 1; CAISSE.series = []; CAISSE.photo = null;
    route();
  } catch (e) { toast(e.message, true); if (btn) btn.disabled = false; }
};

window.photoSerieVente = async (id) => {
  // Fenêtre ouverte tout de suite : Safari bloque celle ouverte après un await.
  const w = window.open('', '_blank');
  try { const { url } = await api(`/api/equipe/ventes/${id}/photo`); if (w) w.location = url; else location.href = url; }
  catch (e) { if (w) w.close(); toast(e.message, true); }
};

window.annulerVenteEquipe = async (id, libelle) => {
  if (!await askConfirm(`Annuler la vente « ${libelle} » ? Le stock sera remis. La vente reste visible, barrée, dans l’historique.`,
    { titre: 'Annuler la vente', ok: 'Annuler la vente', danger: true })) return;
  try { await api(`/api/equipe/ventes/${id}/annuler`, { method: 'POST' }); toast('Vente annulée'); route(); }
  catch (e) { toast(e.message, true); }
};

/* Ventes « paiement plus tard » pas encore réglées, les plus anciennes d'abord. */
const EQ_FACTURATION = { prevue: 'sera sur sa prochaine facture', brouillon: 'sur sa facture en préparation' };
function eqCarteDues(dues, { vendeur = true } = {}) {
  if (!dues.length) return '';
  const total = dues.reduce((s, v) => s + Number(v.montant), 0);
  return `<div class="card" style="margin-top:18px"><h2>Paiements à recevoir</h2>
    <div class="muted" style="margin:-6px 0 6px">${dues.length} vente${dues.length > 1 ? 's' : ''} · ${eur(total)}</div>
    ${dues.map((v) => `<div class="eq-due"><div><strong>${esc(v.resident_nom || v.client || 'Acheteur non précisé')}</strong>
      <div class="muted">${v.quantite} × ${esc(v.produit_nom)} · ${eqHeure(v.created_at)}${vendeur ? ` · par ${esc(v.vendeur_nom)}` : ''}</div>${EQ_FACTURATION[v.facturation] ? `<div class="muted">${EQ_FACTURATION[v.facturation]}</div>` : ''}${v.note ? `<div class="muted">${esc(v.note)}</div>` : ''}</div>
      <div class="eq-due-fin"><strong>${eur(v.montant)}</strong>
        <button class="btn btn-primary btn-sm" data-act="encaisserVenteEquipe" data-a1="${v.id}" data-a2="${esc(`${v.resident_nom || v.client || ''} — ${v.quantite} × ${v.produit_nom} — ${eur(v.montant)}`)}">Encaisser</button></div></div>`).join('')}
  </div>`;
}

window.encaisserVenteEquipe = (id, libelle) => {
  openDrawer(`<h2>Encaisser la vente</h2>
    <p style="margin:4px 0 16px">${esc(libelle)}</p>
    <form id="f-eqpaye">
      <div class="eq-modes">${Object.entries(EQ_MODES).filter(([k]) => k !== 'plus_tard').map(([k, l], i) => `
        <label class="eq-mode"><input type="radio" name="mode" value="${k}" ${i ? '' : 'checked'}><span>${l}</span></label>`).join('')}</div>
      <button class="btn btn-primary btn-block" style="margin-top:18px">Paiement reçu</button>
    </form>`);
  $('#f-eqpaye').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      await api(`/api/equipe/ventes/${id}/encaisser`, { method: 'POST', body: { mode_paiement: new FormData(e.target).get('mode') } });
      closeDrawer(); toast('Paiement enregistré'); route();
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  });
};

function eqTableVentes(ventes, { vendeur = true, acheteur = true, encaisser = false, vide = 'Aucune vente.' } = {}) {
  if (!ventes.length) return `<p class="muted">${vide}</p>`;
  return `<div style="overflow-x:auto"><table class="eq-table"><thead><tr><th>Date</th>${vendeur ? '<th>Salarié</th>' : ''}
    <th>Produit</th><th class="right">Qté</th><th class="right">Montant</th><th>Paiement</th>${acheteur ? '<th>Acheteur</th>' : ''}<th></th></tr></thead><tbody>
    ${ventes.map((v) => `<tr class="${v.annulee_at ? 'eq-annulee' : ''}">
      <td>${eqHeure(v.created_at)}</td>${vendeur ? `<td>${esc(v.vendeur_nom)}</td>` : ''}
      <td>${esc(v.produit_nom)}${v.note ? `<div class="muted" style="font-size:12px">${esc(v.note)}</div>` : ''}${(v.numeros_serie || []).length ? `<div class="muted" style="font-size:12px">N° ${v.numeros_serie.map(esc).join(', ')}</div>` : ''}${v.a_photo_serie ? `<div><a href="#" style="font-size:12px" data-act="photoSerieVente" data-a1="${v.id}">Photo du n° de série</a></div>` : ''}</td>
      <td class="right">${v.quantite}</td><td class="right">${eur(v.montant)}</td>
      <td>${v.facturation === 'facturee' ? `Sur facture${v.facture_numero ? ` ${esc(v.facture_numero)}` : ''}` : v.mode_paiement === 'plus_tard' ? `<span class="eq-stock-bas">À payer</span>${EQ_FACTURATION[v.facturation] ? `<div class="muted" style="font-size:12px">${EQ_FACTURATION[v.facturation]}</div>` : ''}` : EQ_MODES[v.mode_paiement] || esc(v.mode_paiement)}${v.payee_at ? `<div class="muted" style="font-size:12px">payé le ${eqHeure(v.payee_at)}</div>` : ''}</td>
      ${acheteur ? `<td>${esc(v.resident_nom || v.client || '—')}</td>` : ''}
      <td class="right">${v.annulee_at
        ? `<span class="etiq" title="Annulée par ${esc(v.annulee_par_nom || '')} le ${eqHeure(v.annulee_at)}">annulée</span>`
        : (encaisser && v.encaissable ? `<button class="btn btn-primary btn-sm" data-act="encaisserVenteEquipe" data-a1="${v.id}" data-a2="${esc(`${v.quantite} × ${v.produit_nom} — ${eur(v.montant)}`)}">Encaisser</button> ` : '') + (v.annulable ? `<button class="btn btn-ghost btn-sm" data-act="annulerVenteEquipe" data-a1="${v.id}" data-a2="${esc(`${v.quantite} × ${v.produit_nom}`)}">Annuler</button>` : '')}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

/* ---------- Salarié : messages avec le camping ---------- */
async function vueMesMessages() {
  let messages;
  try { ({ messages } = await api('/api/equipe/messages')); }
  catch (e) { eqMigrationAbsente(e); return; }
  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Messages</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">Vos échanges avec le camping.</div></div></div>
    <div class="card eq-fil-carte">${eqFil(messages, 'salarie')}${eqSaisie('')}</div>`;
  eqFinFil();
  majBadgesEquipe();
}

function eqFil(messages, moi) {
  if (!messages.length) return '<div class="eq-fil"><p class="muted" style="text-align:center;margin:auto">Aucun message pour le moment.</p></div>';
  return `<div class="eq-fil" id="eq-fil">${messages.map((m) => `
    <div class="eq-bulle ${m.auteur === moi ? 'moi' : 'lui'}">
      <div>${esc(m.corps).replace(/\n/g, '<br>')}</div>
      <div class="eq-bulle-meta">${esc(m.auteur_nom || (m.auteur === 'gestion' ? 'Le camping' : 'Salarié'))} · ${eqHeure(m.created_at)}</div>
    </div>`).join('')}</div>`;
}
function eqSaisie(salarieId) {
  return `<form class="eq-saisie" data-act="envoyerMessageEquipe" data-evt="submit" data-a1="${esc(salarieId)}">
    <textarea name="corps" rows="2" placeholder="Votre message" required maxlength="4000"></textarea>
    <button class="btn btn-primary">Envoyer</button></form>`;
}
function eqFinFil() { const f = $('#eq-fil'); if (f) f.scrollTop = f.scrollHeight; }

window.envoyerMessageEquipe = async function (salarieId) {
  const corps = String(new FormData(this).get('corps') || '').trim();
  if (!corps) return;
  try {
    await api('/api/equipe/messages', { method: 'POST', body: { corps, salarie_id: salarieId || undefined } });
    route();
  } catch (e) { toast(e.message, true); }
};

/* ---------- Gestion : ventes de l'équipe ---------- */
let EQ_F = { periode: 'jour', vendeur: '', produit: '' };

function eqPeriode() {
  const auj = eqJour();
  const d = new Date();
  if (EQ_F.periode === 'jour') return { du: auj, au: auj };
  if (EQ_F.periode === '7j') { d.setDate(d.getDate() - 6); return { du: eqJour(d), au: auj }; }
  if (EQ_F.periode === 'mois') return { du: auj.slice(0, 8) + '01', au: auj };
  return {};
}

async function vueEquipe() {
  let ventes, totaux, salaries, produits, aEncaisser;
  const p = eqPeriode();
  const qs = new URLSearchParams({ ...p, ...(EQ_F.vendeur ? { vendeur_id: EQ_F.vendeur } : {}), ...(EQ_F.produit ? { produit_id: EQ_F.produit } : {}) });
  try {
    [{ ventes, totaux, a_encaisser: aEncaisser = [] }, { salaries }, { produits }] = await Promise.all([
      api('/api/equipe/ventes?' + qs), api('/api/equipe/salaries'), api('/api/equipe/produits?inclure_inactifs=1'),
    ]);
  } catch (e) { eqMigrationAbsente(e); return; }
  const especes = totaux.par_mode.especes || 0;
  const vendeurs = Object.values(totaux.par_vendeur).sort((a, b) => b.montant - a.montant);
  const sel = (nom, val, opts) => `<select data-act="filtrerEquipe" data-evt="change" data-a1="${nom}" data-a2="@value">${opts.map(([v, l]) => `<option value="${esc(v)}" ${val === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Ventes de l’équipe</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">Cahier de suivi : qui a vendu quoi, quand, combien. Seuls les paiements plus tard des résidents vont sur leur facture ; le reste n’est ni facturé ni comptabilisé.</div></div>
      <div class="toolbar"><button class="btn btn-primary" data-act="allerA" data-a1="#/caisse">Enregistrer une vente</button></div></div>
    <div class="eq-filtres">
      ${sel('periode', EQ_F.periode, [['jour', 'Aujourd’hui'], ['7j', '7 derniers jours'], ['mois', 'Ce mois-ci'], ['tout', 'Tout']])}
      ${sel('vendeur', EQ_F.vendeur, [['', 'Tous les salariés'], [USER.id, 'Moi'], ...salaries.map((s) => [s.id, s.nom])])}
      ${sel('produit', EQ_F.produit, [['', 'Tous les produits'], ...produits.map((x) => [x.id, x.nom])])}
    </div>
    <div class="kpis">
      <div class="kpi"><div class="v">${eur(totaux.montant)}</div><div class="l">vendu (${totaux.quantite} article${totaux.quantite > 1 ? 's' : ''})</div></div>
      <div class="kpi"><div class="v">${eur(especes)}</div><div class="l">en espèces, à récupérer</div></div>
      <div class="kpi"><div class="v">${eur((totaux.par_mode.carte || 0) + (totaux.par_mode.cheque || 0) + (totaux.par_mode.autre || 0))}</div><div class="l">carte, chèque et autre</div></div>
      ${aEncaisser.length ? `<div class="kpi"><div class="v">${eur(totaux.a_encaisser)}</div><div class="l">paiements à recevoir (toutes dates)</div></div>` : ''}
    </div>
    ${aEncaisser.length ? `<div style="margin-bottom:16px">${eqCarteDues(aEncaisser)}</div>` : ''}
    ${vendeurs.length ? `<div class="card" style="margin-bottom:16px"><h2>Par salarié</h2>
      <table class="eq-table"><thead><tr><th>Salarié</th><th class="right">Articles</th><th class="right">Total</th><th class="right">Dont espèces</th></tr></thead><tbody>
      ${vendeurs.map((v) => `<tr><td>${esc(v.nom)}</td><td class="right">${v.quantite}</td><td class="right">${eur(v.montant)}</td><td class="right">${eur(v.especes)}</td></tr>`).join('')}
      </tbody></table></div>` : ''}
    <div class="card"><h2>Détail des ventes</h2>${eqTableVentes(ventes)}</div>`;
}
window.filtrerEquipe = (cle, val) => { EQ_F[cle] = val; route(); };

/* ---------- Gestion : stock et produits ---------- */
async function vueStock() {
  let produits, mouvements;
  try {
    [{ produits }, { mouvements }] = await Promise.all([
      api('/api/equipe/produits?inclure_inactifs=1'), api('/api/equipe/mouvements'),
    ]);
  } catch (e) { eqMigrationAbsente(e); return; }
  const noms = {}; produits.forEach((p) => { noms[p.id] = p.nom; });
  const TYPES = { vente: 'Vente', annulation: 'Vente annulée', reappro: 'Réapprovisionnement', inventaire: 'Inventaire' };
  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Produits et stock</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">Les prix que vous fixez ici s’imposent aux salariés. Le stock baisse à chaque vente.</div></div>
      <div class="toolbar"><button class="btn btn-primary" data-act="formProduitEquipe">Nouveau produit</button></div></div>
    <div class="card"><h2>Produits</h2>
      ${produits.length ? `<table class="eq-table"><thead><tr><th>Produit</th><th class="right">Prix TTC</th><th class="right">Stock</th><th></th></tr></thead><tbody>
      ${produits.map((p) => {
        const bas = p.stock_suivi && p.stock <= p.seuil_alerte;
        return `<tr class="${p.actif ? '' : 'eq-annulee'}"><td><strong>${esc(p.nom)}</strong>${p.actif ? '' : ' <span class="etiq">désactivé</span>'}</td>
        <td class="right">${eur(p.prix_ttc)}</td>
        <td class="right">${p.stock_suivi ? `<span class="${bas ? 'eq-stock-bas' : ''}" title="${bas ? 'Stock au niveau d’alerte ou en dessous' : ''}">${p.stock}</span>` : '<span class="muted">non suivi</span>'}</td>
        <td class="right"><div class="eq-actions">
          ${p.stock_suivi ? `<button class="btn btn-ghost btn-sm" data-act="stockEquipe" data-a1="${p.id}" data-a2="reappro">Réapprovisionner</button>
          <button class="btn btn-ghost btn-sm" data-act="stockEquipe" data-a1="${p.id}" data-a2="inventaire">Inventaire</button>` : ''}
          <button class="btn btn-ghost btn-sm" data-act="formProduitEquipe" data-a1="${p.id}">Modifier</button></div></td></tr>`;
      }).join('')}</tbody></table>`
      : '<p class="muted">Aucun produit. Créez par exemple « Butane 13 kg » (stock suivi) ou « Jeton laverie ».</p>'}
    </div>
    <div class="card" style="margin-top:16px"><h2>Derniers mouvements de stock</h2>
      ${mouvements.length ? `<table class="eq-table"><thead><tr><th>Date</th><th>Produit</th><th>Opération</th><th class="right">Quantité</th><th class="right">Stock après</th><th>Par</th></tr></thead><tbody>
      ${mouvements.map((m) => `<tr><td>${eqHeure(m.created_at)}</td><td>${esc(noms[m.produit_id] || '—')}</td>
        <td>${TYPES[m.type] || esc(m.type)}${m.note ? ` <span class="muted">— ${esc(m.note)}</span>` : ''}</td>
        <td class="right">${m.quantite > 0 ? '+' : ''}${m.quantite}</td><td class="right">${m.stock_apres}</td><td>${esc(m.user_nom || '—')}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">Aucun mouvement.</p>'}
    </div>`;
}

window.formProduitEquipe = async (id = null) => {
  let p = null;
  if (id) { const { produits } = await api('/api/equipe/produits?inclure_inactifs=1'); p = produits.find((x) => x.id === id) || null; }
  openDrawer(`
    <h2>${p ? 'Modifier le produit' : 'Nouveau produit'}</h2>
    <form id="f-eqprod" class="form-grid" style="margin-top:14px">
      <label class="full">Nom *<input name="nom" required value="${esc(p?.nom || '')}" placeholder="Butane 13 kg"></label>
      <label>Prix de vente TTC (€) *<input name="prix_ttc" required inputmode="decimal" value="${p ? String(p.prix_ttc).replace('.', ',') : ''}" placeholder="32,50"></label>
      <label class="full" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="stock_suivi" ${p?.stock_suivi ? 'checked' : ''} style="width:auto"> Suivre le stock de ce produit</label>
      ${p ? '' : '<label>Stock de départ<input name="stock" type="number" min="0" value="0"></label>'}
      <label>Alerte quand le stock descend à<input name="seuil_alerte" type="number" min="0" value="${p?.seuil_alerte ?? 2}"></label>
      <label class="full" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="numero_serie_requis" ${p?.numero_serie_requis ? 'checked' : ''} style="width:auto"> Numéro de série obligatoire à la vente (bouteilles de gaz) : saisi ou pris en photo</label>
      ${p ? `<label class="full" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="actif" ${p.actif ? 'checked' : ''} style="width:auto"> Proposé à la vente</label>` : ''}
      <div class="full"><button class="btn btn-primary btn-block">${p ? 'Enregistrer' : 'Créer le produit'}</button></div>
    </form>`);
  $('#f-eqprod').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = { nom: f.get('nom'), prix_ttc: f.get('prix_ttc'), stock_suivi: f.get('stock_suivi') === 'on',
      seuil_alerte: f.get('seuil_alerte') };
    if (!p) body.stock = f.get('stock');
    else body.actif = f.get('actif') === 'on';
    // Envoyé seulement s'il sert : une base sans db/33 refuserait la colonne.
    const serie = f.get('numero_serie_requis') === 'on';
    if (serie || (p && p.numero_serie_requis !== undefined)) body.numero_serie_requis = serie;
    try {
      if (p) await api('/api/equipe/produits/' + p.id, { method: 'PUT', body });
      else await api('/api/equipe/produits', { method: 'POST', body });
      closeDrawer(); toast(p ? 'Produit enregistré' : 'Produit créé'); route();
    } catch (err) { toast(err.message, true); }
  });
};

window.stockEquipe = async (id, type) => {
  const reappro = type === 'reappro';
  const v = await askPrompt(reappro ? 'Nombre de bouteilles (ou d’articles) reçues :' : 'Stock compté en réserve (il remplace le stock affiché) :', '',
    { titre: reappro ? 'Réapprovisionner' : 'Inventaire', ok: 'Valider', placeholder: reappro ? '10' : '0' });
  if (v === null || v === undefined || String(v).trim() === '') return;
  const quantite = Number(String(v).trim());
  if (!Number.isInteger(quantite) || quantite < 0) { toast('Entrez un nombre entier.', true); return; }
  try {
    const { produit } = await api(`/api/equipe/produits/${id}/stock`, { method: 'POST', body: { type, quantite } });
    toast(`Stock de ${produit.nom} : ${produit.stock}`); route();
  } catch (e) { toast(e.message, true); }
};

/* ---------- Gestion : messages avec les salariés ---------- */
let EQ_MSG_SEL = null;
async function vueEquipeMessages() {
  let salaries;
  try { ({ salaries } = await api('/api/equipe/salaries')); }
  catch (e) { eqMigrationAbsente(e); return; }
  if (EQ_MSG_SEL && !salaries.some((s) => s.id === EQ_MSG_SEL)) EQ_MSG_SEL = null;
  if (!EQ_MSG_SEL && salaries.length) EQ_MSG_SEL = (salaries.find((s) => s.non_lus) || salaries[0]).id;
  const { messages } = EQ_MSG_SEL ? await api('/api/equipe/messages?salarie_id=' + EQ_MSG_SEL) : { messages: [] };
  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Messages de l’équipe</h1></div></div>
    ${salaries.length ? `<div class="card duo eq-duo" style="padding:0;overflow:hidden;display:flex;align-items:stretch">
      <div class="eq-liste">${salaries.map((s) => `
        <button class="eq-conv${s.id === EQ_MSG_SEL ? ' on' : ''}" data-act="choisirSalarieMsg" data-a1="${s.id}">
          <span>${esc(s.nom)}</span>${s.non_lus && s.id !== EQ_MSG_SEL ? `<span class="pill-count">${s.non_lus}</span>` : ''}</button>`).join('')}</div>
      <div class="eq-fil-carte" style="flex:1;min-width:0">${eqFil(messages, 'gestion')}${eqSaisie(EQ_MSG_SEL)}</div>
    </div>` : '<div class="card"><p class="muted">Aucun salarié. Invitez-en un depuis l’onglet « Salariés ».</p></div>'}`;
  eqFinFil();
  majBadgesEquipe();
}
window.choisirSalarieMsg = (id) => { EQ_MSG_SEL = id; route(); };

/* ---------- Gestion : salariés (invitation, retrait) ---------- */
async function vueSalaries() {
  let salaries;
  try { ({ salaries } = await api('/api/equipe/salaries')); }
  catch (e) { eqMigrationAbsente(e); return; }
  $('#main').innerHTML = `
    <div class="page-head"><div><h1>Salariés</h1>
      <div class="muted" style="font-size:13.5px;margin-top:4px">Un salarié ne voit que les écrans « Ventes » et « Messages » : ni locataires, ni factures, ni comptabilité.</div></div>
      <div class="toolbar"><button class="btn btn-primary" data-act="formInviterSalarie">Inviter un salarié</button></div></div>
    <div class="card">${salaries.length ? `<table class="eq-table"><thead><tr><th>Nom</th><th>Identifiant</th><th>État</th><th></th></tr></thead><tbody>
      ${salaries.map((s) => `<tr><td><strong>${esc(s.nom)}</strong></td><td>${esc(s.email)}</td>
        <td>${s.en_attente ? '<span class="etiq" title="N’a pas encore choisi son mot de passe">invitation envoyée</span>' : '<span class="etiq vert">actif</span>'}</td>
        <td class="right"><div class="eq-actions">
          <button class="btn btn-ghost btn-sm" data-act="choisirSalarieMsgEtAller" data-a1="${s.id}">Écrire</button>
          <button class="btn btn-ghost btn-sm" data-act="ventesDuSalarie" data-a1="${s.id}">Ventes</button>
          ${s.en_attente ? `<button class="btn btn-ghost btn-sm" data-act="renvoyerInvitation" data-a1="${s.id}" data-a2="${esc(s.email)}">Renvoyer l’invitation</button>` : ''}
          <button class="btn btn-ghost btn-sm" data-act="retirerSalarie" data-a1="${s.id}" data-a2="${esc(s.nom)}">Retirer l’accès</button></div></td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">Aucun salarié pour le moment.</p>'}</div>`;
}
window.choisirSalarieMsgEtAller = (id) => { EQ_MSG_SEL = id; location.hash = '#/equipe-messages'; };
window.ventesDuSalarie = (id) => { EQ_F = { periode: 'mois', vendeur: id, produit: '' }; location.hash = '#/equipe'; };

window.formInviterSalarie = async () => {
  const { residents } = await api('/api/residents').catch(() => ({ residents: [] }));
  const actifs = residents.filter((r) => r.actif !== false).sort((a, b) => (a.nom || '').localeCompare(b.nom || '', 'fr'));
  openDrawer(`
    <h2>Inviter un salarié</h2>
    <p class="muted" style="margin-top:4px">Il recevra par e-mail un mot de passe provisoire, à changer à la première connexion. Il se connecte sur l’appli Locamp Gestion (pas Locamp Locataire) ou sur le site. Rien n’est envoyé avant que vous cliquiez sur « Envoyer l’invitation ».</p>
    <form id="f-invsal" class="form-grid" style="margin-top:14px">
      <div class="full eq-modes">
        <label class="eq-mode"><input type="radio" name="qui" value="nouveau" checked><span>Une nouvelle personne</span></label>
        <label class="eq-mode"><input type="radio" name="qui" value="locataire"><span>Un locataire déjà enregistré</span></label>
      </div>
      <div class="full form-grid" id="inv-nouveau" style="margin:0">
        <label>Prénom<input name="prenom"></label>
        <label>Nom<input name="nom"></label>
        <label class="full">E-mail * <span class="muted" style="font-weight:400">(identifiant de connexion)</span><input name="email" type="email"></label>
      </div>
      <label class="full hidden" id="inv-locataire">Locataire
        <select name="resident_id"><option value="">— choisir —</option>${actifs.map((r) => `<option value="${r.id}" ${r.email ? '' : 'disabled'}>${esc(`${r.nom || ''} ${r.prenom || ''}`.trim())}${r.email ? ' — ' + esc(r.email) : ' (pas d’e-mail)'}</option>`).join('')}</select>
        <span class="muted" style="font-size:12.5px;margin-top:4px">Un locataire sans e-mail ne peut pas être invité : ajoutez d’abord son adresse sur sa fiche.</span>
      </label>
      <div class="full"><button class="btn btn-primary btn-block">Envoyer l’invitation</button></div>
    </form>`);
  const form = $('#f-invsal');
  form.querySelectorAll('[name=qui]').forEach((r) => r.addEventListener('change', () => {
    const loc = form.qui.value === 'locataire';
    $('#inv-nouveau').classList.toggle('hidden', loc);
    $('#inv-locataire').classList.toggle('hidden', !loc);
  }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const loc = f.get('qui') === 'locataire';
    const body = loc ? { resident_id: f.get('resident_id') } : { prenom: f.get('prenom'), nom: f.get('nom'), email: f.get('email') };
    if (loc && !body.resident_id) { toast('Choisissez un locataire.', true); return; }
    if (!loc && !String(body.email || '').includes('@')) { toast('Adresse e-mail requise : elle sert d’identifiant.', true); return; }
    try {
      const r = await api('/api/equipe/salaries', { method: 'POST', body });
      closeDrawer();
      toast(r.mot_de_passe_temporaire
        ? `Invitation envoyée à ${r.utilisateur.email} (mot de passe provisoire : ${r.mot_de_passe_temporaire})`
        : `Accès salarié ajouté — ${r.utilisateur.email} garde son mot de passe et est prévenu par e-mail`);
      route();
    } catch (err) { toast(err.message, true); }
  });
};

window.retirerSalarie = async (id, nom) => {
  if (!await askConfirm(`Retirer l’accès de ${nom} ? Il ne pourra plus se connecter à ce camping. Ses ventes et messages restent dans l’historique.`,
    { titre: 'Retirer l’accès', ok: 'Retirer', danger: true })) return;
  try { await api('/api/equipe/salaries/' + id, { method: 'DELETE' }); toast('Accès retiré'); route(); }
  catch (e) { toast(e.message, true); }
};
