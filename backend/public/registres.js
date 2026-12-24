/* ============================================================
   Registres obligatoires : laverie, sécurité, DUER
   ============================================================
   Chargé AVANT app.js : ce fichier ne fait que déclarer. Il utilise au
   moment de l'appel les outils d'app.js ($, api, esc, toast, openDrawer…). */

const REG_RESULTATS = { conforme: ['Conforme', 'actif'], reserves: ['Avec réserves', 'emise'], non_conforme: ['Non conforme', 'en_retard'], information: ['Pour information', 'annulee'] };
const REG_TYPES = { lave_linge: 'Lave-linge', seche_linge: 'Sèche-linge', essoreuse: 'Essoreuse' };
const REG_ESSAIS = { lave_linge: 'Ne démarre pas porte ouverte ; porte verrouillée en marche.', essoreuse: 'Ne démarre pas couvercle ouvert ; couvercle verrouillé en marche.', seche_linge: 'S’arrête à l’ouverture de la porte.' };
const regBadge = (texte, classe) => `<span class="badge ${classe}">${esc(texte)}</span>`;
const regEcrit = () => !!MES_DROITS.gerer_residents;
const regPluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;
const regTete = (titre, sous, actions = '') => `<div class="page-head"><div><h1>${titre}</h1><div class="muted" style="font-size:13.5px;margin-top:4px">${sous}</div></div><div class="toolbar">${actions}</div></div>`;
const regVide = (texte) => `<p class="muted reg-vide">${texte}</p>`;
const regNom = () => `${USER?.prenom || ''} ${USER?.nom || ''}`.trim();

/** Ouvre un PDF prêt à imprimer. Dans les apps : feuille de partage, où se trouve « Imprimer ». */
async function regOuvrir(url, nom) {
  const natif = !!window.LOCAMP_NATIF;
  const onglet = natif ? null : window.open('', '_blank');   // tout de suite, sinon bloqué
  if (onglet) onglet.document.write('<title>Locamp</title><p style="font:16px system-ui;padding:32px">Préparation du document…</p>');
  toast('Préparation du document…');
  try {
    const headers = { Authorization: 'Bearer ' + TOKEN };
    if (ACTIVE_CAMPING) headers['x-camping-id'] = ACTIVE_CAMPING;
    const r = await fetch(API + url, { headers });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Document indisponible'); }
    const lien = URL.createObjectURL(await r.blob());
    if (onglet) onglet.location.href = lien;
    else { const a = document.createElement('a'); a.href = lien; a.download = nom; a.click(); }
    setTimeout(() => URL.revokeObjectURL(lien), 600000);
  } catch (e) { if (onglet) onglet.close(); toast(e.message, true); }
}
window.regImprimer = (quoi, version) => {
  const p = new URLSearchParams();
  const debut = $('#reg-debut')?.value; const fin = $('#reg-fin')?.value;
  if (debut) p.set('debut', debut); if (fin) p.set('fin', fin); if (version) p.set('version', version);
  const noms = { laverie: 'Registre laverie', securite: 'Registre de sécurité', duer: 'DUER', affiche: 'Affichage DUER', dossier: 'Dossier de contrôle' };
  return regOuvrir(`/api/registres/pdf/${quoi}?${p}`, `${noms[quoi]}.pdf`);
};
window.regVoirDocument = (id, titre, mime) => regOuvrir(`/api/registres/documents/${id}`, `${titre}.${mime === 'image/jpeg' ? 'jpg' : 'pdf'}`);

/* ---------- Signature au doigt ou à la souris ---------- */
const regPadHtml = `<div class="full"><div class="reg-lib">Signature</div><canvas id="reg-pad" class="reg-pad" aria-label="Zone de signature"></canvas>
  <button type="button" class="btn btn-ghost btn-sm" id="reg-effacer" style="margin-top:6px">Effacer</button></div>`;
function regPad() {
  const c = $('#reg-pad'); const ctx = c.getContext('2d'); const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const r0 = c.getBoundingClientRect(); c.width = Math.round(r0.width * dpr); c.height = Math.round(r0.height * dpr);
  ctx.scale(dpr, dpr); ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#14283F';
  let trace = false; let longueur = 0; let avant = null;
  const pos = (e) => { const r = c.getBoundingClientRect(); return { x: (e.clientX - r.left) * (r0.width / r.width), y: (e.clientY - r.top) * (r0.height / r.height) }; };
  c.addEventListener('pointerdown', (e) => { e.preventDefault(); try { c.setPointerCapture(e.pointerId); } catch { /* sans capture, le trait reste possible */ } trace = true; avant = pos(e); });
  c.addEventListener('pointermove', (e) => {
    if (!trace) return; e.preventDefault(); const p = pos(e);
    ctx.beginPath(); ctx.moveTo(avant.x, avant.y); ctx.lineTo(p.x, p.y); ctx.stroke(); longueur += Math.hypot(p.x - avant.x, p.y - avant.y); avant = p;
  });
  ['pointerup', 'pointercancel'].forEach((t) => c.addEventListener(t, () => { trace = false; }));
  $('#reg-effacer').addEventListener('click', () => { ctx.clearRect(0, 0, r0.width, r0.height); longueur = 0; });
  // Un simple point n'est pas une signature.
  return { vide: () => longueur < 25, image: () => c.toDataURL('image/png') };
}
/** Branche un formulaire : bouton bloqué pendant l'envoi, erreur affichée. */
function regFormulaire(sel, envoyer) {
  $(sel).addEventListener('submit', async (e) => {
    e.preventDefault(); const b = e.target.querySelector('[data-envoi]'); if (b.disabled) return;
    b.disabled = true;
    try { await envoyer(Object.fromEntries(new FormData(e.target)), e.target); } catch (err) { toast(err.message, true); }
    if (document.contains(b)) b.disabled = false;
  });
}
window.regAnnuler = async (id) => {
  const motif = await askPrompt('La ligne reste visible dans le registre, marquée comme annulée. Pourquoi l’annuler ?', '', { titre: 'Annuler cette ligne', ok: 'Annuler la ligne' });
  if (motif === null || motif === undefined || motif === false) return;
  try { await api(`/api/registres/entrees/${id}/annuler`, { method: 'POST', body: { motif } }); closeDrawer(); toast('Ligne annulée'); route(); }
  catch (e) { toast(e.message, true); }
};

/* ---------- En cas de contrôle ---------- */
async function vueRegistres() {
  const [l, s, d] = await Promise.all([api('/api/registres/laverie'), api('/api/registres/securite'), api('/api/registres/duer')]);
  const actives = l.machines.filter((m) => m.actif).length;
  const retard = s.controles.filter((c) => c.etat === 'retard').length; const bientot = s.controles.filter((c) => c.etat === 'bientot').length; const jamais = s.controles.filter((c) => c.etat === 'jamais').length;
  const etatL = !actives ? ['Machines à ajouter', 'emise'] : l.faite ? ['Semaine signée', 'actif'] : ['À signer cette semaine', 'emise'];
  const etatS = retard ? [`${retard} en retard`, 'en_retard'] : bientot ? [`${bientot} à prévoir`, 'emise'] : jamais ? [`${jamais} à renseigner`, 'emise'] : ['À jour', 'actif'];
  const etatD = d.versions.length ? [`Version ${d.versions[0].numero} signée le ${dfr(d.versions[0].signe_le)}`, 'actif'] : [`${regPluriel(d.a_verifier, 'risque')} à vérifier`, 'emise'];
  const ilYaUnAn = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const carte = (titre, texte, etat, ecran, quoi) => `<div class="card reg-carte"><h2>${titre}</h2><div>${regBadge(...etat)}</div><p class="muted">${texte}</p>
    <div class="reg-actions"><a class="btn btn-ghost" href="#/${ecran}">Ouvrir</a><button class="btn btn-ghost" data-act="regImprimer" data-a1="${quoi}">Imprimer</button></div></div>`;
  $('#main').innerHTML = regTete('Registres', 'Tout ce qu’il faut présenter en cas de contrôle.')
    + `<div class="card"><h2>Imprimer le dossier complet</h2><p class="muted" style="margin:6px 0 14px">Registre de sécurité, registre de la laverie, DUER et documents joints, dans un seul fichier.</p>
      <div class="reg-periode"><label>Du<input type="date" id="reg-debut" value="${ilYaUnAn}"></label><label>Au<input type="date" id="reg-fin" value="${esc(l.aujourdhui)}"></label>
      <button class="btn btn-primary" data-act="regImprimer" data-a1="dossier">Imprimer tout</button></div></div>
    <div class="reg-cartes">
      ${carte('Laverie', actives ? regPluriel(actives, 'machine') + ' en service. Une vérification signée par semaine.' : 'Ajoutez les machines pour commencer les vérifications.', etatL, 'registre-laverie', 'laverie')}
      ${carte('Sécurité', 'Vérifications, travaux, documents et signatures des entreprises.', etatS, 'registre-securite', 'securite')}
      ${carte('DUER', 'Les risques professionnels de chaque poste et les actions prévues.', etatD, 'duer', 'duer')}
    </div>`;
}

/* ---------- Laverie ---------- */
let REG_L = null;
async function vueRegLaverie() {
  REG_L = await api('/api/registres/laverie'); const l = REG_L; const w = regEcrit();
  const actives = l.machines.filter((m) => m.actif);
  const etat = !actives.length ? '<strong>Ajoutez les machines de la laverie</strong><span>Lave-linge, sèche-linge, essoreuse : le rappel du vendredi commence dès la première machine.</span>'
    : l.faite ? '<strong>La vérification de cette semaine est signée</strong><span>Prochain rappel vendredi prochain si rien n’est signé.</span>'
      : '<strong>La vérification de cette semaine n’est pas encore signée</strong><span>Rappel chaque vendredi à 9 h.</span>';
  $('#main').innerHTML = regTete('Registre de la laverie', 'Vérification signée au moins une fois par semaine.',
    `<button class="btn btn-ghost" data-act="regImprimer" data-a1="laverie">Imprimer</button>${w && actives.length ? '<button class="btn btn-primary" data-act="regVerifier">Faire la vérification</button>' : ''}`)
    + `<div class="card reg-etat ${l.faite ? 'ok' : 'attente'}">${etat}</div>
    <div class="card"><div class="card-actions"><h2>Machines</h2>${w ? '<button class="btn btn-ghost btn-sm" data-act="regMachine">Ajouter une machine</button>' : ''}</div>
      ${l.machines.length ? `<div class="reg-liste">${l.machines.map((m) => `<div class="reg-ligne"><div><strong>${esc(m.nom)}</strong><small>${REG_TYPES[m.type]}${m.numero_serie ? ` · n° ${esc(m.numero_serie)}` : ''}</small></div>${m.actif ? '' : regBadge('Retirée', 'annulee')}
        ${w ? `<button class="btn btn-ghost btn-sm" data-act="regMachine" data-a1="${m.id}">Modifier</button>` : ''}</div>`).join('')}</div>` : regVide('Aucune machine pour l’instant.')}</div>
    <div class="card"><h2>Vérifications</h2>
      ${l.manquantes.length ? `<p class="muted" style="margin:6px 0 0">${regPluriel(l.manquantes.length, 'semaine')} sans vérification : ${l.manquantes.slice(-4).map((s) => `du ${dfr(s)}`).join(', ')}${l.manquantes.length > 4 ? '…' : ''}</p>` : ''}
      ${l.entrees.length ? `<div class="reg-liste">${l.entrees.map((e) => `<button class="reg-ligne${e.annulee_at ? ' annulee' : ''}" data-act="regVoirVerif" data-a1="${e.id}"><div><strong>${dfr(e.date_constat)}</strong><small>${esc(e.observations || 'Rien à signaler')}</small></div>
        <small>${esc(e.signataire_nom)}</small>${e.annulee_at ? regBadge('Annulée', 'annulee') : regBadge(...REG_RESULTATS[e.resultat])}</button>`).join('')}</div>` : regVide('Aucune vérification signée.')}</div>`;
}
window.regMachine = (id) => {
  const m = id ? REG_L.machines.find((x) => x.id === id) : null;
  openDrawer(`<h2>${m ? 'Modifier la machine' : 'Ajouter une machine'}</h2><form id="f-machine" class="form-grid" style="margin-top:14px">
    <label class="full">Nom<input name="nom" required maxlength="100" value="${esc(m?.nom || '')}" placeholder="Lave-linge 1"></label>
    <label class="full">Type<select name="type">${Object.entries(REG_TYPES).map(([k, v]) => `<option value="${k}"${m?.type === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
    <label class="full">Numéro de série<input name="numero_serie" maxlength="100" value="${esc(m?.numero_serie || '')}" placeholder="Facultatif"></label>
    <div class="full"><button class="btn btn-primary btn-block" data-envoi>Enregistrer</button></div>
    ${m ? `<div class="full"><button type="button" class="btn btn-ghost btn-block" data-act="regMachineActive" data-a1="${m.id}">${m.actif ? 'Retirer du service' : 'Remettre en service'}</button></div>` : ''}</form>`);
  regFormulaire('#f-machine', async (d) => {
    await api('/api/registres/machines' + (m ? `/${m.id}` : ''), { method: m ? 'PATCH' : 'POST', body: d }); closeDrawer(); toast('Machine enregistrée'); route();
  });
};
window.regMachineActive = async (id) => {
  const m = REG_L.machines.find((x) => x.id === id);
  try { await api(`/api/registres/machines/${id}`, { method: 'PATCH', body: { actif: !m.actif } }); closeDrawer(); toast(m.actif ? 'Machine retirée' : 'Machine remise en service'); route(); }
  catch (e) { toast(e.message, true); }
};
window.regVerifier = () => {
  const actives = REG_L.machines.filter((m) => m.actif);
  openDrawer(`<h2>Vérification de la laverie</h2><form id="f-verif" class="form-grid" style="margin-top:14px">
    <label class="full">Date de la vérification<input type="date" name="date_constat" required max="${REG_L.aujourdhui}" value="${REG_L.aujourdhui}"></label>
    ${actives.map((m) => `<fieldset class="full reg-machine"><legend>${esc(m.nom)}</legend><small>${REG_ESSAIS[m.type]}</small>
      <div class="reg-choix">${[['ok', 'Conforme'], ['defaut', 'Défaut'], ['arret', 'Hors service']].map(([k, v]) => `<label><input type="radio" name="etat_${m.id}" value="${k}" required><span>${v}</span></label>`).join('')}</div>
      <input name="rq_${m.id}" maxlength="500" placeholder="Remarque (facultatif)" aria-label="Remarque sur ${esc(m.nom)}"></fieldset>`).join('')}
    <label class="full reg-case"><input type="checkbox" name="affiches" checked> Les consignes de sécurité sont affichées près des machines</label>
    <label class="full">S’est-il passé quelque chose de particulier ?<textarea name="observations" rows="3" maxlength="3000" placeholder="Laissez vide s’il n’y a rien à signaler"></textarea></label>
    <label class="full">Nom de la personne qui signe<input name="signataire_nom" required maxlength="150" value="${esc(regNom())}"></label>${regPadHtml}
    <p class="full muted" style="font-size:13px;margin:0">Une machine en défaut doit être mise hors service jusqu’à sa réparation.</p>
    <div class="full"><button class="btn btn-primary btn-block" data-envoi>Signer la vérification</button></div></form>`);
  const pad = regPad();
  regFormulaire('#f-verif', async (d) => {
    if (pad.vide()) throw new Error('Signez dans le cadre avant de valider.');
    await api('/api/registres/laverie', { method: 'POST', body: { date_constat: d.date_constat, observations: d.observations, affiches: d.affiches === 'on', signataire_nom: d.signataire_nom, signature_png: pad.image(),
      machines: actives.map((m) => ({ id: m.id, etat: d[`etat_${m.id}`], remarque: d[`rq_${m.id}`] })) } });
    closeDrawer(); toast('Vérification signée'); route();
  });
};
const regAnnulation = (e) => (e.annulee_at ? `<p class="form-error">Annulée le ${dfr(e.annulee_at)} par ${esc(e.annulee_par || '')} : ${esc(e.annulee_motif || '')}</p>`
  : regEcrit() ? `<button class="btn btn-ghost btn-block" data-act="regAnnuler" data-a1="${e.id}" style="margin-top:18px">Annuler cette ligne</button>` : '');
const regInfos = (l) => `<dl class="reg-infos">${l.filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
const regQuand = (d) => new Date(d).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
window.regVoirVerif = (id) => {
  const e = REG_L.entrees.find((x) => x.id === id); const etats = { ok: 'conforme', defaut: 'défaut, mise hors service', arret: 'hors service' };
  openDrawer(`<h2>Vérification du ${dfr(e.date_constat)}</h2>${regInfos([...(e.donnees.machines || []).map((m) => [esc(m.nom), etats[m.etat] + (m.remarque ? ` : ${m.remarque}` : '')]),
    ['Consignes affichées', e.donnees.affiches === false ? 'Non' : 'Oui'], ['Observations', e.observations || 'Rien à signaler'], ['Signée par', `${e.signataire_nom}, le ${regQuand(e.signe_le)}`]])}${regAnnulation(e)}`);
};

/* ---------- Sécurité ---------- */
let REG_S = null;
async function vueRegSecurite() {
  REG_S = await api('/api/registres/securite'); const s = REG_S; const w = regEcrit();
  const ETATS = { retard: ['En retard', 'en_retard'], bientot: ['À prévoir', 'emise'], jamais: ['À renseigner', 'annulee'], ok: ['À jour', 'actif'], fait: ['Faite', 'actif'] };
  const suivis = s.controles.filter((c) => c.etat !== 'non_concerne').sort((a, b) => ['retard', 'bientot', 'ok', 'fait', 'jamais'].indexOf(a.etat) - ['retard', 'bientot', 'ok', 'fait', 'jamais'].indexOf(b.etat));
  const manque = s.champs.filter(([k]) => !s.fiche[k]).length;
  $('#main').innerHTML = regTete('Registre de sécurité', 'Vérifications, travaux, incidents et documents.',
    `<button class="btn btn-ghost" data-act="regImprimer" data-a1="securite">Imprimer</button>${w ? '<button class="btn btn-primary" data-act="regIntervention">Ajouter une intervention</button>' : ''}`)
    + `<div class="card"><div class="card-actions"><h2>Vérifications à suivre</h2>${w ? '<button class="btn btn-ghost btn-sm" data-act="regConcernes">Choisir les équipements</button>' : ''}</div>
      <div class="reg-liste">${suivis.map((c) => `<div class="reg-ligne"><div><strong>${esc(c.nom)}</strong><small>${c.derniere ? `Dernière le ${dfr(c.derniere)}${c.prochaine ? ` · prochaine le ${dfr(c.prochaine)}` : ''}` : 'Aucune vérification enregistrée'}</small></div>${regBadge(...ETATS[c.etat])}
        ${w ? `<button class="btn btn-ghost btn-sm" data-act="regIntervention" data-a1="${c.cle}">Enregistrer</button>` : ''}</div>`).join('') || regVide('Aucun équipement suivi.')}</div></div>
    <div class="card"><h2>Interventions et événements</h2>
      ${s.entrees.length ? `<div class="reg-liste">${s.entrees.map((e) => `<button class="reg-ligne${e.annulee_at ? ' annulee' : ''}" data-act="regVoirIntervention" data-a1="${e.id}"><div><strong>${esc(s.categories[e.categorie]?.nom || e.categorie)}</strong><small>${dfr(e.date_constat)}${e.entreprise ? ` · ${esc(e.entreprise)}` : ''}</small></div>
        <small>${e.signe_le ? 'Signée' : 'Non signée'}</small>${e.annulee_at ? regBadge('Annulée', 'annulee') : regBadge(...REG_RESULTATS[e.resultat])}</button>`).join('')}</div>` : regVide('Aucune intervention enregistrée.')}</div>
    <div class="card"><div class="card-actions"><h2>Documents</h2>${w ? '<button class="btn btn-ghost btn-sm" data-act="regAjouterDocument">Ajouter un document</button>' : ''}</div>
      ${s.documents.length ? `<div class="reg-liste">${s.documents.map(regLigneDocument).join('')}</div>` : regVide('Rapports, attestations, plans, permis feu… en PDF ou en photo.')}</div>
    <div class="card"><div class="card-actions"><h2>Renseignements et consignes</h2>${w ? '<button class="btn btn-ghost btn-sm" data-act="regFiche">Modifier</button>' : ''}</div>
      ${manque ? `<p class="muted" style="margin:6px 0 0">${regPluriel(manque, 'rubrique')} à compléter.</p>` : ''}${regInfos(s.champs.filter(([k]) => s.fiche[k]).map(([k, n]) => [esc(n), s.fiche[k]]))}</div>`;
}
const regLigneDocument = (d) => `<div class="reg-ligne"><div><strong>${esc(d.titre)}</strong><small>Ajouté le ${dfr(d.created_at)}${d.auteur_nom ? ` par ${esc(d.auteur_nom)}` : ''}</small></div>
  <button class="btn btn-ghost btn-sm" data-act="regVoirDocument" data-a1="${d.id}" data-a2="${esc(d.titre)}" data-a3="${d.mime}">Ouvrir</button>${regEcrit() ? `<button class="btn btn-ghost btn-sm" data-act="regRetirerDocument" data-a1="${d.id}">Retirer</button>` : ''}</div>`;
window.regRetirerDocument = async (id) => {
  if (!await askConfirm('Retirer ce document du registre ? Il ne sera plus imprimé dans le dossier.', { titre: 'Retirer le document', ok: 'Retirer' })) return;
  try { await api(`/api/registres/documents/${id}`, { method: 'DELETE' }); closeDrawer(); toast('Document retiré'); route(); } catch (e) { toast(e.message, true); }
};
async function regEnvoyerFichiers(fichiers, entreeId, titre) {
  const rates = [];
  for (const f of fichiers) {
    const fd = new FormData(); fd.append('file', f); if (entreeId) fd.append('entree_id', entreeId); if (titre) fd.append('titre', titre);
    try { await api('/api/registres/documents', { method: 'POST', body: fd }); } catch (e) { rates.push(`${f.name} : ${e.message}`); }
  }
  return rates;
}
window.regAjouterDocument = (entreeId) => {
  openDrawer(`<h2>Ajouter un document</h2><form id="f-doc" class="form-grid" style="margin-top:14px">
    <label class="full">Fichier (PDF ou photo, 15 Mo maximum)<input type="file" name="fichier" accept="application/pdf,image/*" required></label>
    <label class="full">Titre<input name="titre" maxlength="200" placeholder="Rapport de vérification des extincteurs 2026"></label>
    <div class="full"><button class="btn btn-primary btn-block" data-envoi>Ajouter</button></div></form>`);
  regFormulaire('#f-doc', async (d, f) => {
    const rates = await regEnvoyerFichiers(f.fichier.files, entreeId, d.titre); if (rates.length) throw new Error(rates[0]);
    closeDrawer(); toast('Document ajouté'); route();
  });
};
const regDansMois = (jour, n) => { const [a, m, j] = jour.split('-').map(Number); const d = new Date(Date.UTC(a, m - 1 + n, 1)); const fin = new Date(Date.UTC(a, m + n, 0)).getUTCDate(); d.setUTCDate(Math.min(j, fin)); return d.toISOString().slice(0, 10); };
const regChampsEntreprise = (e = {}) => `<label class="full">Observations de l’entreprise<textarea name="observations_signataire" rows="3" maxlength="5000"></textarea></label>
  <label class="full">Nom de la personne qui signe<input name="signataire_nom" maxlength="150"></label><label class="full">Fonction<input name="signataire_qualite" maxlength="150" placeholder="Technicien, gérant…"></label>${regPadHtml}`;
window.regIntervention = (cle) => {
  const s = REG_S; const cats = Object.entries(s.categories);
  openDrawer(`<h2>Ajouter une intervention</h2><form id="f-int" class="form-grid" style="margin-top:14px">
    <label class="full">Objet<select name="categorie" required><option value="">Choisir…</option>${cats.map(([k, c]) => `<option value="${k}"${k === cle ? ' selected' : ''}>${esc(c.nom)}</option>`).join('')}</select></label>
    <label>Date<input type="date" name="date_constat" required max="${s.aujourdhui}" value="${s.aujourdhui}"></label>
    <label>Résultat<select name="resultat">${Object.entries(REG_RESULTATS).map(([k, [v]]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
    <label class="full">Entreprise ou organisme<input name="entreprise" maxlength="200" placeholder="Laissez vide si fait par le camping"></label>
    <label class="full">Ce qui a été fait ou constaté<textarea name="observations" rows="3" maxlength="5000"></textarea></label>
    <label class="full">Prochaine vérification<input type="date" name="date_prochaine"><small class="muted">Date proposée : corrigez-la selon le rapport ou votre contrat.</small></label>
    <label class="full">Rapport ou photos<input type="file" name="fichiers" accept="application/pdf,image/*" multiple></label>
    <h3 class="full reg-section">Signature de l’entreprise</h3><p class="full muted" style="margin:-8px 0 0;font-size:13px">Tendez le téléphone à l’intervenant. Vous pouvez aussi le faire signer plus tard.</p>${regChampsEntreprise()}
    <div class="full"><button class="btn btn-primary btn-block" data-envoi>Enregistrer</button></div></form>`);
  const pad = regPad(); const f = $('#f-int'); let touche = false;
  const proposer = () => { if (touche) return; const c = s.categories[f.categorie.value]; f.date_prochaine.value = c?.mois && f.date_constat.value ? regDansMois(f.date_constat.value, c.mois) : ''; };
  f.date_prochaine.addEventListener('input', () => { touche = true; }); f.categorie.addEventListener('change', proposer); f.date_constat.addEventListener('change', proposer); proposer();
  regFormulaire('#f-int', async (d) => {
    const signe = !pad.vide(); if (!signe && (d.signataire_nom || d.observations_signataire)) throw new Error('L’entreprise doit signer dans le cadre, ou laissez sa partie vide.');
    delete d.fichiers; const fichiers = [...f.fichiers.files];
    const { entree } = await api('/api/registres/securite', { method: 'POST', body: { ...d, ...(signe ? { signature_png: pad.image() } : {}) } });
    const rates = await regEnvoyerFichiers(fichiers, entree.id);
    closeDrawer(); toast(rates.length ? `Intervention enregistrée, mais un document manque. ${rates[0]}` : 'Intervention enregistrée', !!rates.length); route();
  });
};
window.regVoirIntervention = (id) => {
  const e = REG_S.entrees.find((x) => x.id === id); const docs = REG_S.documents.filter((d) => d.entree_id === id); const w = regEcrit() && !e.annulee_at;
  openDrawer(`<h2>${esc(REG_S.categories[e.categorie]?.nom || e.categorie)}</h2><div style="margin-top:8px">${regBadge(...REG_RESULTATS[e.resultat])}</div>
    ${regInfos([['Date', dfr(e.date_constat)], ['Entreprise', e.entreprise], ['Constat', e.observations], ['Observations de l’entreprise', e.observations_signataire], ['Prochaine vérification', e.date_prochaine ? dfr(e.date_prochaine) : ''],
      ['Signée par', e.signe_le ? `${e.signataire_nom}${e.signataire_qualite ? `, ${e.signataire_qualite}` : ''}, le ${regQuand(e.signe_le)}` : 'Pas encore signée'], ['Saisie par', e.auteur_nom]])}
    ${docs.length ? `<h3 class="reg-section">Documents</h3><div class="reg-liste">${docs.map(regLigneDocument).join('')}</div>` : ''}
    ${w && !e.signe_le ? `<button class="btn btn-primary btn-block" data-act="regFaireSigner" data-a1="${e.id}" style="margin-top:18px">Faire signer l’entreprise</button>` : ''}
    ${w ? `<button class="btn btn-ghost btn-block" data-act="regAjouterDocument" data-a1="${e.id}" style="margin-top:10px">Ajouter un document</button>` : ''}${regAnnulation(e)}`);
};
window.regFaireSigner = (id) => {
  const e = REG_S.entrees.find((x) => x.id === id);
  openDrawer(`<h2>Signature de l’entreprise</h2><p class="muted" style="margin:6px 0 0">${esc(REG_S.categories[e.categorie]?.nom || '')}, le ${dfr(e.date_constat)}${e.observations ? `. ${esc(e.observations)}` : ''}</p>
    <form id="f-sig" class="form-grid" style="margin-top:14px"><label class="full">Entreprise<input name="entreprise" required maxlength="200" value="${esc(e.entreprise || '')}"></label>${regChampsEntreprise()}
    <div class="full"><button class="btn btn-primary btn-block" data-envoi>Signer</button></div></form>`);
  const pad = regPad();
  regFormulaire('#f-sig', async (d) => {
    if (pad.vide()) throw new Error('Signez dans le cadre avant de valider.');
    await api(`/api/registres/entrees/${id}/signer`, { method: 'POST', body: { ...d, signature_png: pad.image() } }); closeDrawer(); toast('Intervention signée'); route();
  });
};
window.regFiche = () => {
  const s = REG_S; const court = ['exploitant', 'classement', 'capacite', 'responsable'];
  openDrawer(`<h2>Renseignements et consignes</h2><form id="f-fiche" class="form-grid" style="margin-top:14px">${s.champs.map(([k, n]) => `<label class="full">${esc(n)}${court.includes(k)
    ? `<input name="${k}" maxlength="4000" value="${esc(s.fiche[k] || '')}">` : `<textarea name="${k}" rows="3" maxlength="4000">${esc(s.fiche[k] || '')}</textarea>`}</label>`).join('')}
    <div class="full"><button class="btn btn-primary btn-block" data-envoi>Enregistrer</button></div></form>`);
  regFormulaire('#f-fiche', async (d) => { await api('/api/registres/fiche', { method: 'PUT', body: d }); closeDrawer(); toast('Renseignements enregistrés'); route(); });
};
window.regConcernes = () => {
  openDrawer(`<h2>Équipements à suivre</h2><p class="muted" style="margin:6px 0 0">Décochez ce qui n’existe pas dans ce camping.</p><form id="f-conc" class="form-grid" style="margin-top:14px">
    ${REG_S.controles.map((c) => `<label class="full reg-case"><input type="checkbox" name="${c.cle}"${c.etat === 'non_concerne' ? '' : ' checked'}> ${esc(c.nom)}</label>`).join('')}
    <div class="full"><button class="btn btn-primary btn-block" data-envoi>Enregistrer</button></div></form>`);
  regFormulaire('#f-conc', async (d) => {
    await api('/api/registres/fiche', { method: 'PUT', body: { non_concernes: REG_S.controles.map((c) => c.cle).filter((k) => !d[k]) } }); closeDrawer(); toast('Équipements enregistrés'); route();
  });
};

/* ---------- DUER ---------- */
let DU = null;   // { brouillon, versions, derniere, contenu, modifiable }
const DU_OUVERTS = new Set(); let DU_ENVOI = false;
const duNiveau = (r) => { const c = r.gravite * r.probabilite; return c >= 8 ? ['Élevé', 'en_retard'] : c >= 4 ? ['Moyen', 'emise'] : ['Faible', 'actif']; };
async function vueDuer() {
  const d = await api('/api/registres/duer');
  DU = { ...d, contenu: (d.brouillon || d.derniere).contenu, modifiable: !!d.brouillon && regEcrit() };
  duAfficher();
}
function duAfficher() {
  const { contenu: c, versions, brouillon, modifiable: m } = DU; const reste = c.unites.reduce((s, u) => s + u.risques.filter((r) => r.a_verifier).length, 0);
  const total = c.unites.reduce((s, u) => s + u.risques.length, 0);
  const actions = `<button class="btn btn-ghost" data-act="regImprimer" data-a1="affiche">Imprimer l’affichage</button><button class="btn btn-ghost" data-act="regImprimer" data-a1="duer" data-a2="${brouillon ? 'projet' : ''}">Imprimer</button>`
    + (m ? '<button class="btn btn-primary" data-act="duSigner">Signer cette version</button>' : !brouillon && regEcrit() ? '<button class="btn btn-primary" data-act="duMettreAJour">Mettre à jour</button>' : '');
  const etat = !brouillon ? `<strong>Version ${versions[0].numero} signée le ${dfr(versions[0].signe_le)}</strong><span>Mettez-la à jour quand un poste, un équipement ou un risque change.</span>`
    : reste ? `<strong>${regPluriel(reste, 'risque')} à vérifier sur ${total}</strong><span>${versions.length ? 'Mise à jour en cours.' : 'Première proposition préparée pour ce camping.'} Ouvrez chaque poste, corrigez ce qui ne correspond pas et indiquez les mesures déjà en place.</span>`
      : '<strong>Tous les risques sont vérifiés</strong><span>' + (c.effectif && c.participants && c.penibilite ? 'Vous pouvez signer cette version.' : 'Complétez les informations générales, puis signez.') + '</span>';
  const infos = [['Présentation', c.presentation], ['Effectif', c.effectif], ['Personnes ayant participé', c.participants], ['Exposition aux facteurs de risques', c.penibilite], ['Consultation du document', c.consultation]];
  $('#main').innerHTML = regTete('DUER', 'Document unique d’évaluation des risques professionnels.', actions)
    + `<div class="card reg-etat ${brouillon ? 'attente' : 'ok'}">${etat}</div>
    <div class="card"><div class="card-actions"><h2>Informations générales</h2>${m ? '<button class="btn btn-ghost btn-sm" data-act="duInfos">Modifier</button>' : ''}</div>${regInfos(infos.map(([k, v]) => [k, v || 'À compléter']))}</div>
    ${c.unites.map((u) => { const aV = u.risques.filter((r) => r.a_verifier).length; return `<details class="card reg-poste" data-poste="${esc(u.id)}"${DU_OUVERTS.has(u.id) ? ' open' : ''}><summary><div><h2>${esc(u.nom)}</h2><small>${regPluriel(u.risques.length, 'risque')}</small></div>${aV ? regBadge(`${aV} à vérifier`, 'emise') : regBadge('Vérifié', 'actif')}</summary>
      ${u.description ? `<p class="muted">${esc(u.description)}</p>` : ''}
      <div class="reg-liste">${u.risques.map((r) => `<${m ? `button data-act="duRisque" data-a1="${esc(u.id)}" data-a2="${esc(r.id)}"` : 'div'} class="reg-ligne reg-risque"><div><strong>${esc(r.danger)}</strong><small>${esc(r.situation)}</small>
        <small><b>En place :</b> ${esc(r.mesures || (r.a_verifier ? 'à compléter' : 'aucune indiquée'))}</small><small><b>${r.fait ? 'Fait' : 'À faire'} :</b> ${esc(r.actions || 'rien')}${r.responsable ? ` · ${esc(r.responsable)}` : ''}${r.echeance ? ` · avant le ${dfr(r.echeance)}` : ''}</small></div>
        ${r.a_verifier ? regBadge('À vérifier', 'annulee') : ''}${regBadge(...duNiveau(r))}</${m ? 'button' : 'div'}>`).join('')}</div>
      ${m ? `<div class="reg-actions">${aV ? `<button class="btn btn-ghost btn-sm" data-act="duToutVerifie" data-a1="${esc(u.id)}">Tout est vérifié pour ce poste</button>` : ''}<button class="btn btn-ghost btn-sm" data-act="duRisque" data-a1="${esc(u.id)}">Ajouter un risque</button>
        <button class="btn btn-ghost btn-sm" data-act="duPoste" data-a1="${esc(u.id)}">Modifier le poste</button></div>` : ''}</details>`; }).join('')}
    ${m ? '<button class="btn btn-ghost" data-act="duPoste">Ajouter un poste de travail</button>' : ''}
    ${versions.length ? `<div class="card" style="margin-top:16px"><h2>Versions signées</h2><p class="muted" style="margin:6px 0 0">Elles doivent être conservées 40 ans : Locamp ne permet pas de les supprimer.</p><div class="reg-liste">${versions.map((v) => `<div class="reg-ligne"><div><strong>Version ${v.numero}</strong><small>Signée le ${dfr(v.signe_le)} par ${esc(v.signataire_nom)}${v.motif ? ` · ${esc(v.motif)}` : ''}</small></div>
      <button class="btn btn-ghost btn-sm" data-act="regImprimer" data-a1="duer" data-a2="${v.id}">Imprimer</button></div>`).join('')}</div></div>` : ''}`;
  document.querySelectorAll('[data-poste]').forEach((d) => d.addEventListener('toggle', () => { if (d.open) DU_OUVERTS.add(d.dataset.poste); else DU_OUVERTS.delete(d.dataset.poste); }));
}
/** Applique une modification à une copie, l'enregistre, puis l'affiche. */
async function duEnregistrer(modifier) {
  if (DU_ENVOI) throw new Error('Un enregistrement est déjà en cours.');
  DU_ENVOI = true;
  try {
    const c = JSON.parse(JSON.stringify(DU.contenu)); modifier(c);
    const r = await api('/api/registres/duer', { method: 'PUT', body: { contenu: c, updated_at: DU.brouillon.updated_at } });
    DU.contenu = c; DU.brouillon.updated_at = r.updated_at; closeDrawer(); duAfficher();
  } finally { DU_ENVOI = false; }
}
const duAgir = (modifier, message) => duEnregistrer(modifier).then(() => toast(message), (e) => toast(e.message, true));
const duId = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
window.duInfos = () => {
  const c = DU.contenu; const zone = (k, n, aide, l = 3) => `<label class="full">${n}<textarea name="${k}" rows="${l}">${esc(c[k])}</textarea>${aide ? `<small class="muted">${aide}</small>` : ''}</label>`;
  openDrawer(`<h2>Informations générales</h2><form id="f-du" class="form-grid" style="margin-top:14px">${zone('presentation', 'Présentation du camping', '', 6)}
    <label class="full">Effectif<input name="effectif" maxlength="300" value="${esc(c.effectif)}" placeholder="3 salariés permanents, 1 saisonnier"></label>${zone('participants', 'Personnes ayant participé à l’évaluation', 'Employeur, salariés, médecin du travail, conseil extérieur…')}
    ${zone('penibilite', 'Exposition aux facteurs de risques professionnels', 'Bruit, travail de nuit, températures extrêmes, gestes répétés… Indiquez les salariés exposés au-delà des seuils, ou qu’aucun ne l’est.')}${zone('consultation', 'Où consulter le document', 'Ce texte figure sur l’affichage destiné aux salariés.')}
    <div class="full"><button class="btn btn-primary btn-block" data-envoi>Enregistrer</button></div></form>`);
  regFormulaire('#f-du', async (d) => { await duEnregistrer((x) => Object.assign(x, d)); toast('Informations enregistrées'); });
};
window.duPoste = (uid) => {
  const u = uid ? DU.contenu.unites.find((x) => x.id === uid) : null;
  openDrawer(`<h2>${u ? 'Modifier le poste' : 'Ajouter un poste de travail'}</h2><form id="f-poste" class="form-grid" style="margin-top:14px"><label class="full">Nom<input name="nom" required maxlength="150" value="${esc(u?.nom || '')}"></label>
    <label class="full">Description<textarea name="description" rows="3" maxlength="1000">${esc(u?.description || '')}</textarea></label><div class="full"><button class="btn btn-primary btn-block" data-envoi>Enregistrer</button></div>
    ${u ? `<div class="full"><button type="button" class="btn btn-ghost btn-block" data-act="duRetirerPoste" data-a1="${esc(u.id)}">Retirer ce poste</button></div>` : ''}</form>`);
  regFormulaire('#f-poste', async (d) => {
    const id = u ? u.id : duId('u'); DU_OUVERTS.add(id);
    await duEnregistrer((c) => { if (u) Object.assign(c.unites.find((x) => x.id === uid), d); else c.unites.push({ id, ...d, risques: [] }); }); toast('Poste enregistré');
  });
};
window.duRetirerPoste = async (uid) => {
  if (!await askConfirm('Retirer ce poste et tous ses risques du document ?', { titre: 'Retirer le poste', ok: 'Retirer', danger: true })) return;
  duAgir((c) => { c.unites = c.unites.filter((u) => u.id !== uid); }, 'Poste retiré');
};
window.duToutVerifie = async (uid) => {
  const u = DU.contenu.unites.find((x) => x.id === uid); const sans = u.risques.filter((r) => !r.mesures).length;
  if (!await askConfirm(`Confirmez-vous avoir relu les ${u.risques.length} risques de ce poste ?${sans ? `\n${regPluriel(sans, 'risque')} n’${sans > 1 ? 'ont' : 'a'} aucune mesure en place indiquée : le document imprimé le dira.` : ''}`, { titre: u.nom, ok: 'Tout est vérifié' })) return;
  duAgir((c) => c.unites.find((x) => x.id === uid).risques.forEach((r) => { r.a_verifier = false; }), 'Poste vérifié');
};
window.duRisque = (uid, rid) => {
  const u = DU.contenu.unites.find((x) => x.id === uid); const r = rid ? u.risques.find((x) => x.id === rid) : { gravite: 2, probabilite: 2 };
  const choix = (n, noms, v) => `<select name="${n}">${noms.map((x, i) => `<option value="${i + 1}"${i + 1 === v ? ' selected' : ''}>${i + 1}. ${x}</option>`).join('')}</select>`;
  openDrawer(`<h2>${rid ? 'Risque' : 'Ajouter un risque'}</h2><p class="muted" style="margin:4px 0 0">${esc(u.nom)}</p><form id="f-risque" class="form-grid" style="margin-top:14px">
    <label class="full">Danger<input name="danger" required maxlength="200" value="${esc(r.danger || '')}"></label><label class="full">Situation de travail<textarea name="situation" rows="2" maxlength="1000">${esc(r.situation || '')}</textarea></label>
    <label>Gravité${choix('gravite', ['Gêne légère', 'Arrêt possible', 'Grave', 'Très grave'], r.gravite)}</label><label>Probabilité${choix('probabilite', ['Rare', 'Occasionnelle', 'Fréquente', 'Très fréquente'], r.probabilite)}</label>
    <label class="full">Mesures déjà en place<textarea name="mesures" rows="3" maxlength="1500" placeholder="Ce qui existe vraiment aujourd’hui dans le camping">${esc(r.mesures || '')}</textarea></label>
    <label class="full">Actions à mener<textarea name="actions" rows="3" maxlength="1500">${esc(r.actions || '')}</textarea></label>
    <label>Responsable<input name="responsable" maxlength="150" value="${esc(r.responsable || '')}"></label><label>Échéance<input type="date" name="echeance" value="${esc(r.echeance || '')}"></label>
    <label class="full reg-case"><input type="checkbox" name="fait"${r.fait ? ' checked' : ''}> Ces actions sont faites</label>
    <div class="full"><button class="btn btn-primary btn-block" data-envoi>${r.a_verifier ? 'Enregistrer comme vérifié' : 'Enregistrer'}</button></div>
    ${rid ? `<div class="full"><button type="button" class="btn btn-ghost btn-block" data-act="duRetirerRisque" data-a1="${esc(uid)}" data-a2="${esc(rid)}">Ce risque n’existe pas ici</button></div>` : ''}</form>`);
  regFormulaire('#f-risque', async (d) => {
    const v = { ...d, gravite: Number(d.gravite), probabilite: Number(d.probabilite), fait: d.fait === 'on', a_verifier: false }; DU_OUVERTS.add(uid);
    await duEnregistrer((c) => { const x = c.unites.find((y) => y.id === uid); if (rid) Object.assign(x.risques.find((y) => y.id === rid), v); else x.risques.push({ id: duId('r'), ...v }); }); toast('Risque enregistré');
  });
};
window.duRetirerRisque = async (uid, rid) => {
  if (!await askConfirm('Retirer ce risque du document ?', { titre: 'Retirer le risque', ok: 'Retirer', danger: true })) return;
  duAgir((c) => { const u = c.unites.find((x) => x.id === uid); u.risques = u.risques.filter((r) => r.id !== rid); }, 'Risque retiré');
};
window.duMettreAJour = async () => { try { await api('/api/registres/duer/brouillon', { method: 'POST' }); toast('Mise à jour commencée'); route(); } catch (e) { toast(e.message, true); } };
window.duSigner = () => {
  const c = DU.contenu; const reste = c.unites.reduce((s, u) => s + u.risques.filter((r) => r.a_verifier).length, 0);
  if (reste) { toast(`Il reste ${regPluriel(reste, 'risque')} à vérifier avant de signer.`, true); return; }
  if (!c.effectif || !c.participants || !c.penibilite) { toast('Complétez d’abord les informations générales.', true); window.duInfos(); return; }
  openDrawer(`<h2>Signer le DUER</h2><p class="muted" style="margin:6px 0 0">Une version signée ne peut plus être modifiée. Les changements suivants feront une nouvelle version.</p><form id="f-dusig" class="form-grid" style="margin-top:14px">
    ${DU.versions.length ? '<label class="full">Ce qui change dans cette version<textarea name="motif" rows="2" required maxlength="500"></textarea></label>' : ''}
    <label class="full">Nom de l’employeur ou de son représentant<input name="signataire_nom" required maxlength="150" value="${esc(regNom())}"></label>${regPadHtml}<div class="full"><button class="btn btn-primary btn-block" data-envoi>Signer</button></div></form>`);
  const pad = regPad();
  regFormulaire('#f-dusig', async (d) => {
    if (pad.vide()) throw new Error('Signez dans le cadre avant de valider.');
    await api('/api/registres/duer/signer', { method: 'POST', body: { ...d, updated_at: DU.brouillon.updated_at, signature_png: pad.image() } }); closeDrawer(); toast('DUER signé'); route();
  });
};
