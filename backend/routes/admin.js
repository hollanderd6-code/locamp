const express = require('express');
const bcrypt = require('bcryptjs');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { sendEmail } = require('../lib/email');
const { blocApplisGestion } = require('../lib/applis');
const { auth, campingScope, requirePerm, droitsEffectifs, DROITS, DROITS_ROLE } = require('../middleware/auth');

const router = express.Router();
router.use(auth, campingScope);

const ROLES = ['admin', 'gestionnaire', 'comptabilite', 'lecture', 'salarie'];

/* ------------------------- Référentiel des droits ------------------------- */

// GET /api/admin/droits  -> libellés + matrice par rôle (pour l'écran d'admin)
router.get('/droits', requirePerm('admin'), (req, res) => {
  res.json({
    droits: DROITS,
    libelles: {
      encaisser: 'Encaisser des paiements',
      facturer: 'Créer et émettre des factures',
      gerer_residents: 'Gérer les résidents',
      gerer_emplacements: 'Gérer les emplacements et la carte',
      gerer_tarifs: 'Modifier les tarifs et paramètres',
      relancer: 'Envoyer des relances',
      messagerie: 'Écrire aux résidents',
      compta: 'Exporter la comptabilité',
      admin: 'Administrer les comptes',
      equipe: 'Gérer les salariés, ventes et stock',
    },
    roles: ROLES,
    droits_par_role: DROITS_ROLE,
  });
});

// GET /api/admin/mes-droits  -> droits de l'utilisateur courant (pour masquer l'UI)
router.get('/mes-droits', async (req, res) => {
  res.json({
    role: req.activeRole,
    droits: droitsEffectifs(req.activeRole, req.activePermissions),
  });
});

/* ------------------------------ Utilisateurs ------------------------------ */

// GET /api/admin/utilisateurs  -> comptes ayant accès au camping actif
router.get('/utilisateurs', requirePerm('admin'), async (req, res) => {
  try {
    const { data: liens, error } = await supabase.from('user_campings')
      .select('user_id, role, permissions').eq('camping_id', req.activeCampingId);
    if (error) throw error;
    const ids = (liens || []).map((l) => l.user_id);
    if (!ids.length) return res.json({ utilisateurs: [] });

    const { data: users } = await supabase.from('utilisateurs')
      .select('id,email,nom,prenom,actif,doit_changer_mdp,created_at').in('id', ids);
    const umap = {};
    (users || []).forEach((u) => { umap[u.id] = u; });

    const utilisateurs = (liens || []).map((l) => ({
      ...(umap[l.user_id] || { id: l.user_id }),
      role: l.role,
      permissions: l.permissions || {},
      droits: droitsEffectifs(l.role, l.permissions),
      est_moi: l.user_id === req.user.uid,
    })).sort((a, b) => (a.nom || '').localeCompare(b.nom || ''));

    res.json({ utilisateurs });
  } catch (e) { console.error('[admin:users]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// Mot de passe provisoire + e-mail d'identifiants, pour un compte qui n'a
// pas encore choisi son mot de passe (doit_changer_mdp). Renvoie le mot de
// passe provisoire (affiché si l'e-mail n'est pas configuré).
async function inviter(req, user, prenom) {
  const motDePasseTemp = Math.random().toString(36).slice(2, 10) + 'A9!';
  const hash = await bcrypt.hash(motDePasseTemp, 12);
  const { error } = await supabase.from('utilisateurs')
    .update({ hash_mdp: hash, doit_changer_mdp: true }).eq('id', user.id);
  if (error) throw error;

  const { data: camp } = await supabase.from('campings').select('nom,raison_sociale').eq('id', req.activeCampingId).maybeSingle();
  const nomCamping = camp?.nom || camp?.raison_sociale || 'le camping';
  const base = process.env.PUBLIC_APP_URL || '';
  sendEmail({
    to: user.email,
    subject: `Votre accès à Locamp — ${nomCamping}`,
    html: `<p>Bonjour ${esc(prenom || user.prenom || '')},</p><p>Un accès Locamp a été créé pour vous sur <b>${esc(nomCamping)}</b>.</p>`
      + `<p>Identifiant : <b>${esc(user.email)}</b><br>Mot de passe provisoire : <b>${motDePasseTemp}</b></p>`
      + `<p>Vous devrez le changer à la première connexion.</p>`
      + (base ? `<p><a href="${base}">Se connecter</a></p>` : '')
      + blocApplisGestion(),
  }).catch((e) => console.error('[admin:invite]', e.message));
  return motDePasseTemp;
}

// Compte qui a déjà son propre mot de passe : on le prévient seulement.
async function prevenirNouvelAcces(req, user) {
  const { data: camp } = await supabase.from('campings').select('nom,raison_sociale').eq('id', req.activeCampingId).maybeSingle();
  const nomCamping = camp?.nom || camp?.raison_sociale || 'le camping';
  const base = process.env.PUBLIC_APP_URL || '';
  sendEmail({
    to: user.email,
    subject: `Nouvel accès Locamp — ${nomCamping}`,
    html: `<p>Bonjour ${esc(user.prenom || '')},</p><p>Vous avez maintenant accès à <b>${esc(nomCamping)}</b> sur Locamp.</p>`
      + `<p>Connectez-vous avec votre adresse <b>${esc(user.email)}</b> et votre mot de passe habituel.</p>`
      + (base ? `<p><a href="${base}">Se connecter</a></p>` : '')
      + blocApplisGestion(),
  }).catch((e) => console.error('[admin:acces]', e.message));
}

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Crée (ou retrouve) le compte et lui donne accès au camping actif, puis
// envoie les identifiants. Partagé avec routes/equipe.js (salariés).
// Renvoie { status, json } prêt à répondre.
async function creerAcces(req, b) {
  const email = String(b.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) return { status: 400, json: { error: 'Adresse e-mail requise : elle sert d\u2019identifiant de connexion.' } };
  if (!ROLES.includes(b.role)) return { status: 400, json: { error: 'Rôle invalide' } };

  let { data: user } = await supabase.from('utilisateurs')
    .select('id,email,nom,prenom,doit_changer_mdp').eq('email', email).maybeSingle();
  const nouveau = !user;

  if (nouveau) {
    // mot de passe aléatoire non communiqué : remplacé juste après par inviter()
    const hash = await bcrypt.hash(Math.random().toString(36), 12);
    const ins = await supabase.from('utilisateurs').insert({
      email, nom: b.nom || null, prenom: b.prenom || null,
      hash_mdp: hash, doit_changer_mdp: true, actif: true,
    }).select('id,email,nom,prenom,doit_changer_mdp').single();
    if (ins.error) throw ins.error;
    user = ins.data;
  } else if (user.doit_changer_mdp) {
    // jamais connecté : l'administrateur peut encore corriger le nom saisi
    const identite = {};
    if (typeof b.prenom === 'string' && b.prenom.trim()) identite.prenom = b.prenom.trim();
    if (typeof b.nom === 'string' && b.nom.trim()) identite.nom = b.nom.trim();
    if (Object.keys(identite).length) {
      await supabase.from('utilisateurs').update(identite).eq('id', user.id);
      user = { ...user, ...identite };
    }
  }

  const { data: existant } = await supabase.from('user_campings')
    .select('user_id').eq('user_id', user.id).eq('camping_id', req.activeCampingId).maybeSingle();
  if (existant) return { status: 409, json: { error: 'Ce compte a déjà accès à ce camping' } };

  const perms = {};
  for (const d of DROITS) if (typeof b.permissions?.[d] === 'boolean') perms[d] = b.permissions[d];

  const { error: linkErr } = await supabase.from('user_campings')
    .insert({ user_id: user.id, camping_id: req.activeCampingId, role: b.role, permissions: perms });
  if (linkErr) throw linkErr;

  await writeAudit(req, { action: 'create', entite: 'user_campings', entite_id: user.id,
    apres: { email, role: b.role, permissions: perms } });

  let motDePasseTemp = null;
  if (nouveau || user.doit_changer_mdp) motDePasseTemp = await inviter(req, user, b.prenom);
  else await prevenirNouvelAcces(req, user);

  const { doit_changer_mdp, ...publicUser } = user;
  return { status: 201, json: {
    utilisateur: { ...publicUser, role: b.role, permissions: perms },
    mot_de_passe_temporaire: motDePasseTemp,   // affiché une seule fois si e-mail non configuré
    compte_existant: !nouveau,
  } };
}

// POST /api/admin/utilisateurs  { email, nom, prenom, role, permissions }
// Crée le compte s'il n'existe pas, puis lui donne accès au camping actif.
// Un compte qui existe déjà (par exemple après « Retirer » puis réajout)
// reçoit de nouveaux identifiants s'il n'a jamais choisi son mot de passe,
// sinon un simple e-mail l'informe de son nouvel accès.
router.post('/utilisateurs', requirePerm('admin'), async (req, res) => {
  try {
    const out = await creerAcces(req, req.body || {});
    res.status(out.status).json(out.json);
  } catch (e) { console.error('[admin:user-create]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/admin/utilisateurs/:id/invitation  -> renvoie des identifiants
// Seulement pour un compte du camping actif qui n'a pas encore choisi son
// mot de passe : on ne remplace jamais le mot de passe de quelqu'un d'autre.
router.post('/utilisateurs/:id/invitation', requirePerm('admin'), async (req, res) => {
  try {
    const { data: lien } = await supabase.from('user_campings').select('user_id')
      .eq('user_id', req.params.id).eq('camping_id', req.activeCampingId).maybeSingle();
    if (!lien) return res.status(404).json({ error: 'Accès introuvable' });

    const { data: user } = await supabase.from('utilisateurs')
      .select('id,email,nom,prenom,doit_changer_mdp').eq('id', req.params.id).maybeSingle();
    if (!user) return res.status(404).json({ error: 'Compte introuvable' });
    if (!user.doit_changer_mdp) {
      return res.status(409).json({ error: 'Ce compte a déjà choisi son mot de passe' });
    }

    const motDePasseTemp = await inviter(req, user);
    await writeAudit(req, { action: 'email', entite: 'utilisateurs', entite_id: user.id,
      apres: { invitation: 'renvoyée' } });
    res.json({ ok: true, mot_de_passe_temporaire: motDePasseTemp });
  } catch (e) { console.error('[admin:user-reinvite]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// PUT /api/admin/utilisateurs/:id  { role?, permissions?, prenom?, nom? }  -> sur le camping actif
// Le prénom et le nom sont ceux du compte : modifiables seulement pour un
// compte qui a accès au camping actif.
router.put('/utilisateurs/:id', requirePerm('admin'), async (req, res) => {
  try {
    const b = req.body || {};
    if (req.params.id === req.user.uid && (b.role && b.role !== 'admin')) {
      return res.status(400).json({ error: 'Impossible de retirer son propre rôle admin' });
    }

    const { data: lien } = await supabase.from('user_campings').select('user_id')
      .eq('user_id', req.params.id).eq('camping_id', req.activeCampingId).maybeSingle();
    if (!lien) return res.status(404).json({ error: 'Accès introuvable' });

    const identite = {};
    for (const k of ['prenom', 'nom']) {
      if (typeof b[k] === 'string') identite[k] = b[k].trim() || null;
    }
    if (Object.keys(identite).length) {
      const { error: idErr } = await supabase.from('utilisateurs').update(identite).eq('id', req.params.id);
      if (idErr) throw idErr;
      await writeAudit(req, { action: 'update', entite: 'utilisateurs', entite_id: req.params.id, apres: identite });
    }

    const patch = {};
    if (b.role) {
      if (!ROLES.includes(b.role)) return res.status(400).json({ error: 'Rôle invalide' });
      patch.role = b.role;
    }
    if (b.permissions && typeof b.permissions === 'object') {
      const perms = {};
      for (const d of DROITS) if (typeof b.permissions[d] === 'boolean') perms[d] = b.permissions[d];
      patch.permissions = perms;
    }
    if (!Object.keys(patch).length) {
      if (Object.keys(identite).length) return res.json({ ok: true });
      return res.status(400).json({ error: 'Rien à modifier' });
    }

    const { data, error } = await supabase.from('user_campings').update(patch)
      .eq('user_id', req.params.id).eq('camping_id', req.activeCampingId).select().single();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Accès introuvable' });

    await writeAudit(req, { action: 'update', entite: 'user_campings', entite_id: req.params.id, apres: patch });
    res.json({ ok: true });
  } catch (e) { console.error('[admin:user-update]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// DELETE /api/admin/utilisateurs/:id  -> retire l'accès AU CAMPING ACTIF (le compte subsiste)
router.delete('/utilisateurs/:id', requirePerm('admin'), async (req, res) => {
  try {
    if (req.params.id === req.user.uid) return res.status(400).json({ error: 'Impossible de retirer son propre accès' });
    const { error } = await supabase.from('user_campings')
      .delete().eq('user_id', req.params.id).eq('camping_id', req.activeCampingId);
    if (error) throw error;
    await writeAudit(req, { action: 'delete', entite: 'user_campings', entite_id: req.params.id });
    res.json({ ok: true });
  } catch (e) { console.error('[admin:user-delete]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* --------------------------- Journal d'activité --------------------------- */

const LIB_ACTION = {
  create: 'Création', update: 'Modification', delete: 'Suppression',
  login: 'Connexion', access: 'Consultation', email: 'Envoi e-mail',
  export: 'Export', run_relances: 'Relances',
};
const LIB_ENTITE = {
  reglements: 'Encaissement', factures: 'Facture', prestations: 'Prestation',
  residents: 'Résident', emplacements: 'Emplacement', articles: 'Article',
  messages: 'Message', campings: 'Camping', user_campings: 'Accès utilisateur',
  releves_compteurs: 'Relevé compteur', contrats: 'Contrat', documents: 'Document',
  remises: 'Remise en banque', compta: 'Comptabilité',
};

// GET /api/admin/journal?debut=&fin=&auteur=&entite=&action=&limit=
router.get('/journal', requirePerm('admin'), async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 200), 1000);
    let q = supabase.from('audit_log').select('*').eq('camping_id', req.activeCampingId);
    if (req.query.debut) q = q.gte('horodatage', req.query.debut);
    if (req.query.fin) q = q.lte('horodatage', req.query.fin + 'T23:59:59');
    if (req.query.auteur) q = q.eq('auteur_id', req.query.auteur);
    if (req.query.entite) q = q.eq('entite', req.query.entite);
    if (req.query.action) q = q.eq('action', req.query.action);

    const { data, error } = await q.order('horodatage', { ascending: false }).limit(limit);
    if (error) throw error;

    const entrees = (data || []).map((e) => ({
      ...e,
      action_lib: LIB_ACTION[e.action] || e.action,
      entite_lib: LIB_ENTITE[e.entite] || e.entite,
    }));
    res.json({ entrees, limite: limit, libelles: { actions: LIB_ACTION, entites: LIB_ENTITE } });
  } catch (e) { console.error('[admin:journal]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/admin/journal/export?debut=&fin=  -> CSV horodaté (contrôle fiscal)
// Trace l'export lui-même dans le journal (exigence d'auditabilité).
router.get('/journal/export', requirePerm('admin'), async (req, res) => {
  try {
    const debut = req.query.debut || '2000-01-01';
    const fin = req.query.fin || new Date().toISOString().slice(0, 10);

    const { data, error } = await supabase.from('audit_log').select('*')
      .eq('camping_id', req.activeCampingId)
      .gte('horodatage', debut).lte('horodatage', fin + 'T23:59:59')
      .order('horodatage', { ascending: true });
    if (error) throw error;

    const esc = (v) => {
      if (v == null) return '';
      const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const COLS = ['Horodatage', 'Auteur', 'Email', 'Action', 'Entite', 'Identifiant', 'Avant', 'Apres', 'IP'];
    const lignes = [COLS.join(';')];
    for (const e of (data || [])) {
      lignes.push([
        esc(new Date(e.horodatage).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })),
        esc(e.auteur_id), esc(e.auteur_email),
        esc(LIB_ACTION[e.action] || e.action),
        esc(LIB_ENTITE[e.entite] || e.entite),
        esc(e.entite_id), esc(e.avant), esc(e.apres), esc(e.ip),
      ].join(';'));
    }
    const csv = '\uFEFF' + lignes.join('\r\n');   // BOM : Excel FR

    await writeAudit(req, { action: 'export', entite: 'audit_log',
      apres: { debut, fin, lignes: (data || []).length } });

    const nom = `journal_activite_${debut}_${fin}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${nom}"`);
    res.send(csv);
  } catch (e) { console.error('[admin:journal-export]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

module.exports = router;
module.exports.creerAcces = creerAcces;
