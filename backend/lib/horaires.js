// ============================================================
//  Horaires de notification (messages)
//
//  Un membre de l'équipe peut limiter ses notifications de messages à un
//  créneau (ex. 08:00–18:00, heure de Paris). En dehors :
//    - le message arrive normalement, mais sans push : la notification est
//      marquée push_differe ;
//    - à l'ouverture du créneau, un seul push résume ce qui est arrivé
//      (envoyerDifferes, appelée par /api/cron/notifs-differees et, au plus
//      toutes les 5 minutes, par l'activité du serveur) ;
//    - un résident qui écrit alors que personne n'est joignable reçoit une
//      réponse automatique (reponseAutomatique).
//  Sans la migration 23, aucune préférence n'est lue : tout part à toute heure.
// ============================================================
const { supabase } = require('./supabase');

const TYPES_MESSAGES = ['nouveau_message', 'message_salarie', 'message_equipe', 'nouvel_email'];
const FORMAT = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutes(hhmm) {
  const m = FORMAT.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// Minutes écoulées depuis minuit, heure de Paris.
function minutesParis(d = new Date()) {
  const [h, m] = d.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour12: false, hour: '2-digit', minute: '2-digit' })
    .split(':').map(Number);
  return (h % 24) * 60 + m;
}

// Normalise une préférence ; null = pas de restriction.
function horairesValides(h) {
  if (!h || !h.actif) return null;
  const debut = minutes(h.debut); const fin = minutes(h.fin);
  if (debut === null || fin === null || debut === fin) return null;
  return { actif: true, debut: h.debut, fin: h.fin };
}

// Le moment d est-il dans le créneau ? Un créneau peut passer minuit (22:00–06:00).
function dansCreneau(h, d = new Date()) {
  const v = horairesValides(h);
  if (!v) return true;
  const t = minutesParis(d); const debut = minutes(v.debut); const fin = minutes(v.fin);
  return debut < fin ? (t >= debut && t < fin) : (t >= debut || t < fin);
}

// userId -> horaires (null si aucune restriction ou colonne absente).
async function lireHoraires(userIds) {
  const res = new Map();
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length) return res;
  try {
    const { data, error } = await supabase.from('utilisateurs').select('id,preferences').in('id', ids);
    if (error) throw error;
    (data || []).forEach((u) => res.set(u.id, horairesValides(u.preferences && u.preferences.horaires)));
  } catch { /* migration 23 absente : aucune restriction */ }
  return res;
}

function estMessage(type) { return TYPES_MESSAGES.includes(type); }

/* Pushs retenus dont le créneau est ouvert : un push par personne (le
   message s'il est seul, sinon un résumé). Le drapeau est levé AVANT
   l'envoi, ligne par ligne : deux serveurs ne peuvent pas envoyer deux fois. */
async function envoyerDifferes(d = new Date()) {
  let envoyes = 0;
  try {
    const { data, error } = await supabase.from('notifications')
      .select('id,destinataire_user_id,type,titre,corps,entite,entite_id,lu')
      .eq('push_differe', true).order('created_at').limit(500);
    if (error) throw error;
    if (!data || !data.length) return { envoyes: 0 };
    const horaires = await lireHoraires(data.map((n) => n.destinataire_user_id));
    const parUser = new Map();
    data.forEach((n) => {
      if (!dansCreneau(horaires.get(n.destinataire_user_id), d)) return;
      if (!parUser.has(n.destinataire_user_id)) parUser.set(n.destinataire_user_id, []);
      parUser.get(n.destinataire_user_id).push(n);
    });
    const { pushStaff } = require('./push');
    for (const [uid, notifs] of parUser) {
      const { data: leves } = await supabase.from('notifications').update({ push_differe: false })
        .in('id', notifs.map((n) => n.id)).eq('push_differe', true).select('id');
      const ids = new Set((leves || []).map((n) => n.id));
      const aEnvoyer = notifs.filter((n) => ids.has(n.id) && !n.lu);
      if (!aEnvoyer.length) continue;
      const n = aEnvoyer[aEnvoyer.length - 1];
      const seul = aEnvoyer.length === 1;
      const r = await pushStaff([uid], {
        titre: seul ? n.titre : `${aEnvoyer.length} messages reçus en dehors de vos horaires`,
        corps: seul ? n.corps : aEnvoyer.map((x) => x.titre).slice(-3).join(' · '),
        donnees: { type: n.type, entite: n.entite || '', entite_id: n.entite_id || '' },
        notifIds: seul ? { [uid]: n.id } : {},
        immediat: true,
      });
      envoyes += r.envoyes || 0;
    }
  } catch (e) {
    if (!/push_differe/.test(e.message || '')) console.error('[horaires:differes]', e.message);
  }
  return { envoyes };
}

// Déclenchement opportuniste, au plus toutes les 5 minutes par serveur.
let dernier = 0;
function verifierDifferes() {
  const now = Date.now();
  if (now - dernier < 5 * 60 * 1000) return;
  dernier = now;
  envoyerDifferes().catch(() => {});
}

/* Un résident vient d'écrire. Si tous ceux qui reçoivent les messages ont
   des horaires et qu'aucun n'est dans son créneau, on lui répond
   automatiquement — au plus une fois toutes les 12 heures. */
const PREFIXE_AUTO = 'Message automatique';
async function reponseAutomatique(campingId, residentId, d = new Date()) {
  try {
    const { membresNotifies } = require('./notifications');
    const ids = await membresNotifies(campingId, 'messagerie');
    if (!ids.length) return null;
    const horaires = await lireHoraires(ids);
    const liste = ids.map((id) => horaires.get(id));
    if (liste.some((h) => !h || dansCreneau(h, d))) return null;   // quelqu'un est joignable

    const depuis = new Date(d.getTime() - 12 * 3600 * 1000).toISOString();
    const { data: deja } = await supabase.from('messages').select('id')
      .eq('camping_id', campingId).eq('resident_id', residentId).eq('auteur', 'camping')
      .like('corps', `${PREFIXE_AUTO}%`).gte('created_at', depuis).limit(1);
    if (deja && deja.length) return null;

    // Prochaine ouverture : le plus tôt des créneaux.
    const t = minutesParis(d);
    const attente = (h) => (minutes(h.debut) - t + 1440) % 1440;
    const prochain = liste.reduce((a, h) => (attente(h) < attente(a) ? h : a));
    const heure = prochain.debut.replace(/^0/, '').replace(':', 'h').replace(/h00$/, 'h');
    const corps = `${PREFIXE_AUTO} : votre message est bien reçu. Le camping vous répondra dès ${heure}.`;
    const { data, error } = await supabase.from('messages').insert({
      camping_id: campingId, resident_id: residentId, auteur: 'camping', corps,
    }).select().single();
    if (error) throw error;
    return data;
  } catch (e) { console.error('[horaires:reponse-auto]', e.message); return null; }
}

module.exports = {
  TYPES_MESSAGES, estMessage, minutes, minutesParis, horairesValides, dansCreneau,
  lireHoraires, envoyerDifferes, verifierDifferes, reponseAutomatique, PREFIXE_AUTO,
};
