// ============================================================
//  Demande de signature : envoi, renvoi et rappels tous les 7 jours
//
//  L'historique vit dans documents_signature.evenements : la date du
//  dernier rappel s'y lit, sans colonne supplémentaire.
// ============================================================
const crypto = require('crypto');
const { supabase } = require('./supabase');
const { sendEmail } = require('./email');
const { creerNotifResident } = require('./notifications');
const { jourParis } = require('./fiscal');

const JOURS_RAPPEL = 7;
const ENVOI = 'Envoi pour signature';
const RENVOI = 'Nouvel envoi pour signature';
const RAPPEL = 'Rappel automatique envoyé';
const ECHEC = 'Échec de l’envoi d’un rappel';

const echapper = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const evenements = (doc) => (Array.isArray(doc.evenements) ? doc.evenements : []);
const dernier = (doc, libelles) => evenements(doc).filter((e) => libelles.includes(e.libelle)).map((e) => e.date).sort().pop() || null;
const dernierRappel = (doc) => dernier(doc, [RAPPEL]);
const joursEntre = (a, b) => Math.round((new Date(jourParis(new Date(b))) - new Date(jourParis(new Date(a)))) / 86400000);

/** Un rappel est-il dû ? Compté en jours de calendrier, à Paris. */
function rappelDu(doc, maintenant = new Date()) {
  if (doc.statut !== 'envoye' || !doc.date_envoi) return false;
  const depuis = [doc.date_envoi, dernier(doc, [RAPPEL, RENVOI])].filter(Boolean).sort().pop();
  if (joursEntre(depuis, maintenant) < JOURS_RAPPEL) return false;
  const echec = dernier(doc, [ECHEC]);   // un essai par jour au plus
  return !echec || joursEntre(echec, maintenant) >= 1;
}

function corpsMail({ resident, camping, doc, lien, rappel }) {
  return `<p>Bonjour ${echapper(resident.prenom)},</p>`
    + `<p>${rappel ? `Sauf erreur de notre part, vous n’avez pas encore signé ce document envoyé par ${echapper(camping)} :`
      : `${echapper(camping)} vous invite à signer électroniquement le document suivant :`}</p>`
    + `<p><b>${echapper(doc.titre)}</b></p>`
    + (doc.message && !rappel ? `<p>${echapper(doc.message)}</p>` : '')
    + `<p><a href="${lien}" style="display:inline-block;padding:12px 22px;background:#175243;color:#fff;`
    + `border-radius:8px;text-decoration:none;font-weight:600">Lire et signer le document</a></p>`
    + `<p style="font-size:13px;color:#444;margin-top:14px">Si le bouton ne fonctionne pas, copiez-collez ce lien dans votre navigateur :<br>`
    + `<span style="font-size:12px;color:#175243;word-break:break-all">${lien}</span></p>`
    + `<p style="font-size:12px;color:#666">Ce lien vous est personnel et expire dans 30 jours. `
    + `La signature électronique a la même valeur qu’une signature manuscrite (règlement eIDAS).</p>`;
}

/**
 * Envoie (ou renvoie, ou rappelle) la demande : e-mail avec le lien, puis
 * notification dans l'espace locataire. Si l'e-mail ne part pas, le document
 * reprend son état d'avant : il n'est jamais marqué « envoyé » à tort.
 */
async function envoyerDemande(original, { base, rappel = false }) {
  const doc = { ...original };   // état d'avant, pour pouvoir y revenir
  const [{ data: resident }, { data: camp }] = await Promise.all([
    supabase.from('residents').select('nom,prenom,email,portail_active_le').eq('id', doc.resident_id).maybeSingle(),
    supabase.from('campings').select('nom,raison_sociale').eq('id', doc.camping_id).maybeSingle(),
  ]);
  if (!resident?.email) return { error: 'Le signataire n’a pas d’adresse e-mail', code: 400 };
  const camping = camp?.nom || camp?.raison_sociale || 'Votre camping';

  const deja = doc.statut === 'envoye' && doc.jeton;
  const jeton = deja ? doc.jeton : crypto.randomBytes(32).toString('hex');   // les liens déjà reçus restent valables
  const now = new Date();
  const libelle = rappel ? RAPPEL : deja ? RENVOI : ENVOI;
  const suivi = [...evenements(doc), { date: now.toISOString(), libelle, ip: null, detail: resident.email }].slice(-100);

  // Réservation : si le document a changé entre-temps (signé, annulé, rappel
  // déjà parti), rien n'est modifié et rien ne part.
  let q = supabase.from('documents_signature').update({
    statut: 'envoye', jeton, jeton_expire: new Date(now.getTime() + 30 * 86400000).toISOString(),
    date_envoi: deja ? doc.date_envoi : now.toISOString(), evenements: suivi,
  }).eq('id', doc.id).eq('statut', doc.statut);
  q = doc.jeton_expire ? q.eq('jeton_expire', doc.jeton_expire) : q.is('jeton_expire', null);
  const { data: pris, error } = await q.select('id').maybeSingle();
  if (error) throw error;
  if (!pris) return { error: 'Ce document vient de changer. Rechargez la page.', code: 409 };

  let mail;
  try {
    mail = await sendEmail({
      to: resident.email, subject: `${rappel ? 'Rappel : document' : 'Document'} à signer — ${doc.titre}`,
      html: corpsMail({ resident, camping, doc, rappel, lien: `${base}/signature/?jeton=${jeton}` }),
    });
  } catch (e) {
    console.error('[signature:envoi]', e.message);
    await supabase.from('documents_signature').update({
      statut: doc.statut, jeton: doc.jeton || null, jeton_expire: doc.jeton_expire || null, date_envoi: doc.date_envoi || null,
      evenements: rappel ? [...evenements(doc), { date: now.toISOString(), libelle: ECHEC, ip: null, detail: resident.email }].slice(-100) : evenements(doc),
    }).eq('id', doc.id).eq('jeton', jeton).eq('statut', 'envoye');
    return { error: `L’e-mail n’a pas pu partir vers ${resident.email}. Vérifiez l’adresse, puis réessayez.`, code: 502 };
  }

  const notif = await creerNotifResident(doc.camping_id, doc.resident_id, {
    type: 'signature_demandee', titre: `${rappel ? 'Rappel : document' : 'Document'} à signer : ${doc.titre}`,
    corps: rappel ? `${camping} attend votre signature. Ouvrez Documents pour le lire et le signer.`
      : `${camping} vous invite à le lire et le signer, dans Documents ou depuis le lien reçu par e-mail.`,
    entite: 'signature', entite_id: doc.id,
  });
  return { ok: true, envoye_a: resident.email, email: !mail?.skipped, notification: !!notif?.inseree, espace: !!resident.portail_active_le };
}

/* ---------- Rappels ---------- */
async function envoyerRappels(maintenant = new Date()) {
  const base = String(process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
  if (!base) return { envoyes: 0, ignore: 'PUBLIC_APP_URL absente' };
  const { data, error } = await supabase.from('documents_signature').select('*')
    .eq('statut', 'envoye').not('contrat_id', 'is', null).not('resident_id', 'is', null);
  if (error) throw error;
  let dus = (data || []).filter((d) => rappelDu(d, maintenant));
  if (!dus.length) return { envoyes: 0 };

  const ids = (k) => [...new Set(dus.map((d) => d[k]))];
  const [ctr, res, camps] = await Promise.all([
    supabase.from('contrats').select('id,statut,date_fin').in('id', ids('contrat_id')),
    supabase.from('residents').select('id,actif').in('id', ids('resident_id')),
    supabase.from('campings').select('id,actif').in('id', ids('camping_id')),
  ]);
  if (ctr.error || res.error || camps.error) throw (ctr.error || res.error || camps.error);
  // Signé sur papier, terminé, résident parti : on ne relance pas.
  const aujourdhui = jourParis(maintenant);
  const contrats = new Set((ctr.data || []).filter((c) => c.statut === 'emis' && !(c.date_fin && c.date_fin < aujourdhui)).map((c) => c.id));
  const actifs = (r) => new Set((r.data || []).filter((x) => x.actif !== false).map((x) => x.id));
  const residents = actifs(res); const campings = actifs(camps);
  dus = dus.filter((d) => contrats.has(d.contrat_id) && residents.has(d.resident_id) && campings.has(d.camping_id));

  let envoyes = 0; let echecs = 0;
  for (const d of dus) {
    try { const r = await envoyerDemande(d, { base, rappel: true }); if (r.ok) envoyes += 1; else echecs += 1; }
    catch (e) { echecs += 1; console.error('[signature:rappel]', e.message); }
  }
  return { envoyes, echecs };
}

// Filet si le cron ne tourne pas : une vérification par heure, en journée.
let derniereVerif = 0;
function verifierRappels() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hour12: false }).format(new Date()));
  if (h < 9 || h >= 19 || Date.now() - derniereVerif < 3600000) return;
  derniereVerif = Date.now();
  envoyerRappels().catch((e) => console.error('[signature:rappels]', e.message));
}

/* ---------- Suivi affiché sur les contrats ---------- */
// { contrat_id: { id, statut, date_envoi, dernier_rappel, zones } } — le document en cours, sinon le brouillon.
async function suiviContrats(campingId, contratIds) {
  const out = {};
  if (!contratIds.length) return out;
  const { data, error } = await supabase.from('documents_signature')
    .select('id,contrat_id,statut,date_envoi,evenements,champs,created_at')
    .eq('camping_id', campingId).not('contrat_id', 'is', null).in('statut', ['brouillon', 'envoye']).order('created_at', { ascending: true });
  if (error) throw error;
  const voulus = new Set(contratIds);
  for (const d of (data || [])) {
    if (!voulus.has(d.contrat_id)) continue;
    if (out[d.contrat_id]?.statut === 'envoye' && d.statut !== 'envoye') continue;
    out[d.contrat_id] = { id: d.id, statut: d.statut, date_envoi: d.date_envoi, dernier_rappel: dernierRappel(d), zones: (d.champs || []).length };
  }
  return out;
}

module.exports = { envoyerDemande, envoyerRappels, verifierRappels, suiviContrats, rappelDu, dernierRappel, RAPPEL, JOURS_RAPPEL };
