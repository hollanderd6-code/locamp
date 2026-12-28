// ============================================================
//  Notifications push (Firebase Cloud Messaging)
//
//  Deux projets Firebase distincts :
//    - canal 'portail' -> projet de l'app locataire  (FIREBASE_SA_PORTAIL)
//    - canal 'staff'   -> projet de l'app gestion    (FIREBASE_SA_GESTION)
//  Chaque variable contient le JSON du compte de service, sur une seule ligne.
//
//  Tout est « best-effort » : un push qui échoue ne doit jamais casser
//  l'action métier (facture, message, encaissement...).
// ============================================================
const { supabase } = require('./supabase');

const APPS = {};        // canal -> app firebase-admin (initialisée à la demande)
const ECHECS = {};      // canal -> true si l'init a déjà échoué (on n'insiste pas)

function getApp(canal) {
  if (APPS[canal]) return APPS[canal];
  if (ECHECS[canal]) return null;
  const raw = canal === 'portail' ? process.env.FIREBASE_SA_PORTAIL : process.env.FIREBASE_SA_GESTION;
  if (!raw) { ECHECS[canal] = true; return null; }   // push non configuré : silencieux
  try {
    // firebase-admin v13+ : API modulaire (plus de admin.credential / admin.messaging).
    const { initializeApp, getApp, cert } = require('firebase-admin/app');
    const cred = JSON.parse(raw);
    // Chaque projet a sa propre app NOMMÉE (les deux projets Firebase cohabitent).
    // getApp(nom) lève une exception tant que l'app n'existe pas.
    let app;
    try { app = getApp(canal); }
    catch { app = initializeApp({ credential: cert(cred) }, canal); }
    APPS[canal] = app;
    console.log(`[push] projet ${canal} initialisé (${cred.project_id})`);
    return app;
  } catch (e) {
    console.error(`[push] init ${canal} impossible :`, e.message);
    ECHECS[canal] = true;
    return null;
  }
}

// Supprime les jetons devenus invalides (app désinstallée, jeton périmé).
async function purgerTokens(tokens) {
  if (!tokens.length) return;
  try { await supabase.from('push_tokens').delete().in('token', tokens); }
  catch (e) { console.error('[push] purge :', e.message); }
}

// Envoi bas niveau vers une liste de jetons d'un même canal.
async function envoyer(canal, tokens, { titre, corps, donnees = {}, badge = 1 }) {
  const app = getApp(canal);
  if (!app || !tokens.length) return { envoyes: 0 };
  try {
    const { getMessaging } = require('firebase-admin/messaging');
    // Les data FCM doivent être des chaînes.
    const data = {};
    for (const [k, v] of Object.entries(donnees || {})) {
      if (v !== null && v !== undefined) data[k] = String(v);
    }
    const res = await getMessaging(app).sendEachForMulticast({
      tokens,
      notification: { title: titre, body: corps || '' },
      data,
      // Pastille de l'icone iOS : le nombre reel de notifications non lues du
      // destinataire (et non un « 1 » fixe que rien ne venait effacer).
      apns: { payload: { aps: { sound: 'default', badge: Math.max(0, Number(badge) || 0) } } },
      // Pas de channelId : un canal inexistant fait jeter la notification
      // silencieusement par Android 8+. Le canal par defaut existe toujours.
      android: { priority: 'high', notification: { sound: 'default' } },
    });

    // Nettoyage des jetons refusés définitivement
    const morts = [];
    res.responses.forEach((r, i) => {
      const code = r.error && r.error.code;
      if (code === 'messaging/registration-token-not-registered'
        || code === 'messaging/invalid-registration-token'
        || code === 'messaging/invalid-argument') morts.push(tokens[i]);
    });
    if (morts.length) await purgerTokens(morts);

    // Motif des refus dans les journaux (jamais le jeton) : sans cela, une cle
    // Apple absente ou revoquee dans Firebase passait inapercue.
    const refus = {};
    res.responses.forEach((r, i) => {
      if (!r.error) return;
      const detail = String(r.error.message || '').split(tokens[i]).join('[jeton]').slice(0, 160);
      const cle = `${r.error.code || 'inconnu'} (${detail})`;
      refus[cle] = (refus[cle] || 0) + 1;
    });
    for (const [motif, nb] of Object.entries(refus)) {
      console.error(`[push] ${canal} : ${nb} refus sur ${tokens.length} — ${motif}`);
    }
    if (res.successCount) console.log(`[push] ${canal} : ${res.successCount} envoi(s) accepte(s) sur ${tokens.length}`);

    return { envoyes: res.successCount, echecs: res.failureCount };
  } catch (e) {
    console.error(`[push] envoi ${canal} :`, e.message);
    return { envoyes: 0, error: e.message };
  }
}

// Nombre de notifications non lues d'un destinataire, tous campings
// confondus : c'est la pastille de l'icone. En cas d'erreur, 1 (au moins
// la notification qui part).
async function nonLues({ userId = null, residentId = null }) {
  try {
    let q = supabase.from('notifications').select('id', { count: 'exact', head: true }).eq('lu', false);
    q = residentId ? (Array.isArray(residentId) ? q.in('destinataire_resident_id', residentId) : q.eq('destinataire_resident_id', residentId))
      : q.eq('destinataire_user_id', userId);
    const { count, error } = await q;
    if (error) throw error;
    return Math.max(1, count || 0);
  } catch { return 1; }
}

// Les fiches d'un même locataire dans un camping (même adresse e-mail) : le
// téléphone est enregistré sur l'une, il doit sonner pour toutes.
async function fichesSoeurs(residentId) {
  try {
    const { data: r } = await supabase.from('residents').select('id,camping_id,email').eq('id', residentId).maybeSingle();
    const e = String((r && r.email) || '').trim().toLowerCase();
    if (!r || !e) return [residentId];
    const { data } = await supabase.from('residents').select('id,email').eq('camping_id', r.camping_id).ilike('email', e);
    const ids = (data || []).filter((x) => String(x.email || '').trim().toLowerCase() === e).map((x) => x.id);
    return ids.includes(residentId) ? ids : [residentId, ...ids];
  } catch { return [residentId]; }
}

// Push à un résident (app portail).
async function pushResident(residentId, { titre, corps, donnees } = {}) {
  try {
    if (!residentId || !titre) return { envoyes: 0 };
    const ids = await fichesSoeurs(residentId);
    const { data } = await supabase.from('push_tokens').select('token')
      .eq('canal', 'portail').in('resident_id', ids);
    const tokens = [...new Set((data || []).map((t) => t.token))];
    if (!tokens.length) return { envoyes: 0 };
    const badge = await nonLues({ residentId: ids });
    return await envoyer('portail', tokens, { titre, corps, donnees, badge });
  } catch (e) { console.error('[push:resident]', e.message); return { envoyes: 0 }; }
}

// Push à des membres du staff (app gestion). Chacun recoit sa propre
// pastille ; notifIds (facultatif) associe a chacun l'id de SA notification,
// que l'app marque lue quand on touche le push.
//
// Messages : un membre hors de ses horaires (lib/horaires.js) ne recoit pas
// le push maintenant ; sa notification est marquee push_differe et partira
// a l'ouverture de son creneau. `immediat` : envoi de ces pushs retenus.
async function pushStaff(userIds, { titre, corps, donnees = {}, notifIds = {}, immediat = false } = {}) {
  try {
    let ids = [...new Set((userIds || []).filter(Boolean))];
    if (!ids.length || !titre) return { envoyes: 0 };
    const horaires = require('./horaires');
    if (!immediat && horaires.estMessage(donnees.type)) {
      const prefs = await horaires.lireHoraires(ids);
      const absents = ids.filter((id) => !horaires.dansCreneau(prefs.get(id)));
      const retenues = absents.map((id) => notifIds[id]).filter(Boolean);
      if (retenues.length) {
        const { error } = await supabase.from('notifications').update({ push_differe: true }).in('id', retenues);
        if (error) console.error('[push:differe]', error.message);
      }
      ids = ids.filter((id) => !absents.includes(id));
      if (!ids.length) return { envoyes: 0, differes: absents.length };
    }
    const { data } = await supabase.from('push_tokens').select('token,user_id')
      .eq('canal', 'staff').in('user_id', ids);
    const parUser = new Map();
    (data || []).forEach((t) => {
      if (!parUser.has(t.user_id)) parUser.set(t.user_id, new Set());
      parUser.get(t.user_id).add(t.token);
    });
    let envoyes = 0;
    for (const [uid, jetons] of parUser) {
      const badge = await nonLues({ userId: uid });
      const d = notifIds[uid] ? { ...donnees, notif_id: notifIds[uid] } : donnees;
      const r = await envoyer('staff', [...jetons], { titre, corps, donnees: d, badge });
      envoyes += r.envoyes || 0;
    }
    return { envoyes };
  } catch (e) { console.error('[push:staff]', e.message); return { envoyes: 0 }; }
}

// Enregistre (ou rafraîchit) le jeton d'un appareil. Un même jeton = une seule ligne.
async function enregistrerToken({ campingId, canal, userId = null, residentId = null, token, platform, app }) {
  if (!token || !canal) return { error: 'token et canal requis' };
  const row = {
    camping_id: campingId || null, canal,
    user_id: canal === 'staff' ? userId : null,
    resident_id: canal === 'portail' ? residentId : null,
    token, platform: platform || null, app: app || null,
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabase.from('push_tokens').upsert(row, { onConflict: 'token' });
  if (error) return { error: error.message };
  return { ok: true };
}

module.exports = { pushResident, pushStaff, enregistrerToken };
