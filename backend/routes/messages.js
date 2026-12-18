const express = require('express');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { sendEmail } = require('../lib/email');
const { creerNotifResident } = require('../lib/notifications');
const { auth, campingScope, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(auth, campingScope);

// GET /api/messages/non-lus  -> compteurs de messages résidents non lus (badge)
router.get('/non-lus', async (req, res) => {
  try {
    const { data, error } = await supabase.from('messages')
      .select('resident_id')
      .eq('camping_id', req.activeCampingId).eq('auteur', 'resident').eq('lu', false);
    if (error) throw error;
    const parResident = {};
    (data || []).forEach((m) => { parResident[m.resident_id] = (parResident[m.resident_id] || 0) + 1; });
    res.json({ total: (data || []).length, par_resident: parResident });
  } catch (e) { console.error('[messages:non-lus]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/messages/conversations  -> boîte de réception : 1 ligne par résident
router.get('/conversations', async (req, res) => {
  try {
    const { data, error } = await supabase.from('messages')
      .select('resident_id,auteur,corps,lu,created_at')
      .eq('camping_id', req.activeCampingId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    const conv = new Map();
    (data || []).forEach((m) => {
      if (!conv.has(m.resident_id)) {
        conv.set(m.resident_id, { resident_id: m.resident_id, dernier: m, non_lus: 0 });
      }
      if (m.auteur === 'resident' && !m.lu) conv.get(m.resident_id).non_lus += 1;
    });
    const ids = [...conv.keys()];
    let noms = {};
    if (ids.length) {
      const { data: rs } = await supabase.from('residents').select('id,nom,prenom').in('id', ids);
      (rs || []).forEach((r) => { noms[r.id] = `${r.prenom || ''} ${r.nom}`.trim(); });
    }
    const conversations = [...conv.values()].map((c) => ({
      resident_id: c.resident_id,
      resident_nom: noms[c.resident_id] || 'Résident',
      non_lus: c.non_lus,
      dernier_message: { auteur: c.dernier.auteur, corps: c.dernier.corps.slice(0, 140), date: c.dernier.created_at },
    }));
    res.json({ conversations });
  } catch (e) { console.error('[messages:conversations]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/messages?resident_id=  -> fil complet (et marque lus les messages du résident)
router.get('/', async (req, res) => {
  try {
    const rid = req.query.resident_id;
    if (!rid) return res.status(400).json({ error: 'resident_id requis' });
    const { data, error } = await supabase.from('messages').select('*')
      .eq('camping_id', req.activeCampingId).eq('resident_id', rid)
      .order('created_at', { ascending: true });
    if (error) throw error;
    // marquer lus les messages entrants
    await supabase.from('messages').update({ lu: true })
      .eq('camping_id', req.activeCampingId).eq('resident_id', rid)
      .eq('auteur', 'resident').eq('lu', false);
    // Lire le fil vaut lecture des notifications « nouveau message » de ce
    // résident : la pastille de l'icone de l'app suit.
    const ids = (data || []).filter((m) => m.auteur === 'resident').map((m) => m.id);
    if (ids.length) {
      const { error: eN } = await supabase.from('notifications').update({ lu: true, lu_at: new Date().toISOString() })
        .eq('destinataire_user_id', req.user.uid).eq('type', 'nouveau_message').in('entite_id', ids).eq('lu', false);
      if (eN) console.error('[messages:notifs-lues]', eN.message);
    }
    res.json({ messages: data || [] });
  } catch (e) { console.error('[messages:list]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/messages  { resident_id, corps }  -> message du camping + notification e-mail
router.post('/', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { resident_id, corps } = req.body || {};
    if (!resident_id || !corps || !String(corps).trim()) return res.status(400).json({ error: 'resident_id et corps requis' });
    const { data, error } = await supabase.from('messages').insert({
      camping_id: req.activeCampingId, resident_id, auteur: 'camping', corps: String(corps).trim(),
    }).select().single();
    if (error) throw error;
    await writeAudit(req, { action: 'create', entite: 'messages', entite_id: data.id, apres: { resident_id } });

    // notification in-app portail (best-effort)
    creerNotifResident(req.activeCampingId, resident_id, {
      type: 'nouveau_message', titre: 'Nouveau message',
      corps: String(corps).trim().slice(0, 140),
      entite: 'message', entite_id: data.id,
    }).catch(() => {});

    // notification e-mail au résident (best-effort)
    Promise.resolve().then(async () => {
      const [{ data: r }, { data: c }] = await Promise.all([
        supabase.from('residents').select('email,prenom,nom').eq('id', resident_id).maybeSingle(),
        supabase.from('campings').select('nom,raison_sociale,parametres').eq('id', req.activeCampingId).maybeSingle(),
      ]);
      if (!r?.email) return;
      const nomCamping = c?.nom || c?.raison_sociale || 'Votre camping';
      const base = process.env.PUBLIC_APP_URL || '';
      await sendEmail({
        to: r.email,
        subject: `Nouveau message de ${nomCamping}`,
        html: `<p>Bonjour ${r.prenom || ''},</p><p>Vous avez reçu un nouveau message de ${nomCamping} :</p>`
          + `<blockquote style="border-left:3px solid #1A7A5E;margin:8px 0;padding:4px 12px;color:#333">${String(corps).trim().replace(/</g, '&lt;').replace(/\n/g, '<br>')}</blockquote>`
          + (base ? `<p><a href="${base}/portail/">Répondre depuis mon espace locataire</a></p>` : ''),
        sender: c?.parametres?.facturation?.email ? { email: c.parametres.facturation.email, name: nomCamping } : { name: nomCamping },
      });
    }).catch((e) => console.error('[messages:notif]', e.message));

    res.status(201).json({ message: data });
  } catch (e) { console.error('[messages:create]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* ---------- Annonces : message à tout le camping ou à des secteurs ----------
   POST /api/messages/groupe { titre, corps, categorie, secteurs:[], debut, fin, email }
   Chaque résident visé le reçoit dans sa messagerie, avec notification (cloche
   + push), et par e-mail si demandé. L'annonce est gardée (table annonces)
   pour le bandeau de l'espace locataire et l'historique. Sans titre (ancien
   écran), c'est un simple message à tous. */
const ANN = require('../lib/annonces');
const MIGRATION_ANN = /annonces|42P01|PGRST205/;

async function ciblesAnnonce(campingId, secteurs) {
  const [{ data: residents }, { data: emplacements }] = await Promise.all([
    supabase.from('residents').select('id,email,prenom,emplacement_id,actif').eq('camping_id', campingId).eq('actif', true),
    supabase.from('emplacements').select('id,secteur').eq('camping_id', campingId),
  ]);
  return ANN.destinataires(residents, emplacements, secteurs);
}

// GET /api/messages/groupe/secteurs -> secteurs du camping et nombre de résidents
router.get('/groupe/secteurs', async (req, res) => {
  try {
    const [{ data: residents }, { data: emplacements }] = await Promise.all([
      supabase.from('residents').select('id,emplacement_id,actif').eq('camping_id', req.activeCampingId).eq('actif', true),
      supabase.from('emplacements').select('id,secteur').eq('camping_id', req.activeCampingId),
    ]);
    const sect = {}; (emplacements || []).forEach((e) => { sect[e.id] = e.secteur || ''; });
    const nb = {};
    (residents || []).forEach((r) => { const s = r.emplacement_id ? sect[r.emplacement_id] : ''; if (s) nb[s] = (nb[s] || 0) + 1; });
    res.json({ total: (residents || []).length,
      secteurs: Object.keys(nb).sort((a, b) => a.localeCompare(b, 'fr', { numeric: true })).map((s) => ({ secteur: s, residents: nb[s] })) });
  } catch (e) { console.error('[messages:secteurs]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

router.post('/groupe', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const b = req.body || {};
    const corps = String(b.corps || '').trim();
    const titre = String(b.titre || '').trim().slice(0, 120);
    const annonce = !!titre;
    if (annonce) { const err = ANN.verifier({ ...b, titre, corps }); if (err) return res.status(400).json({ error: err }); }
    else if (!corps) return res.status(400).json({ error: 'Message vide' });
    const secteurs = Array.isArray(b.secteurs) ? b.secteurs.map(String).filter(Boolean).slice(0, 50) : [];
    const parEmail = b.email !== false;
    const residents = await ciblesAnnonce(req.activeCampingId, secteurs);
    if (!residents.length) return res.status(400).json({ error: secteurs.length ? 'Aucun résident actif dans ces secteurs' : 'Aucun résident actif' });

    const a = annonce ? { titre, corps, debut: b.debut || null, fin: b.fin || null } : null;
    const texte = annonce ? ANN.texteMessage(a) : corps;
    const { error } = await supabase.from('messages').insert(residents.map((r) => ({
      camping_id: req.activeCampingId, resident_id: r.id, auteur: 'camping', corps: texte,
    })));
    if (error) throw error;

    let annonceId = null;
    if (annonce) {
      const { data, error: e2 } = await supabase.from('annonces').insert({
        camping_id: req.activeCampingId, categorie: String(b.categorie || 'info').slice(0, 30), titre, corps,
        secteurs, debut: a.debut, fin: a.fin, par_email: parEmail, nb_destinataires: residents.length, auteur_id: req.user.uid,
      }).select('id').single();
      if (e2 && !MIGRATION_ANN.test(`${e2.code || ''} ${e2.message || ''}`)) throw e2;
      annonceId = data ? data.id : null;   // table pas encore créée : le message part quand même, sans bandeau
    }
    await writeAudit(req, { action: 'create', entite: annonce ? 'annonces' : 'messages', entite_id: annonceId,
      apres: { groupe: true, titre: titre || null, secteurs, destinataires: residents.length, email: parEmail } });

    // notifications et e-mails en arrière-plan
    Promise.resolve().then(async () => {
      const { data: c } = await supabase.from('campings').select('nom,raison_sociale,parametres').eq('id', req.activeCampingId).maybeSingle();
      const nomCamping = c?.nom || c?.raison_sociale || 'Votre camping';
      const base = process.env.PUBLIC_APP_URL || '';
      const sender = c?.parametres?.facturation?.email ? { email: c.parametres.facturation.email, name: nomCamping } : { name: nomCamping };
      const p = annonce ? ANN.periode(a) : '';
      for (const r of residents) {
        creerNotifResident(req.activeCampingId, r.id, annonce
          ? { type: 'annonce', titre: `${titre}${p ? ' — ' + p : ''}`, corps: corps.slice(0, 140), entite: 'annonce', entite_id: annonceId }
          : { type: 'nouveau_message', titre: 'Nouveau message', corps: corps.slice(0, 140), entite: 'message' }).catch(() => {});
        if (!parEmail || !r.email) continue;
        try {
          await sendEmail({
            to: r.email, subject: annonce ? `${nomCamping} : ${titre}` : `Message de ${nomCamping}`, sender,
            html: `<p>Bonjour ${r.prenom || ''},</p><p>${annonce ? `${nomCamping} vous informe${p ? ' (' + p + ')' : ''} :` : `${nomCamping} vous a adressé un message :`}</p>`
              + (annonce ? `<p style="font-size:16px;margin:10px 0 4px"><strong>${titre.replace(/</g, '&lt;')}</strong></p>` : '')
              + `<blockquote style="border-left:3px solid #1A7A5E;margin:8px 0;padding:4px 12px;color:#333">${corps.replace(/</g, '&lt;').replace(/\n/g, '<br>')}</blockquote>`
              + (base ? `<p><a href="${base}/portail/">Voir sur mon espace locataire</a></p>` : ''),
          });
        } catch (e) { console.error('[messages:groupe notif]', e.message); }
      }
    }).catch(() => {});

    res.status(201).json({ ok: true, destinataires: residents.length, annonce_id: annonceId });
  } catch (e) { console.error('[messages:groupe]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/messages/annonces -> historique
router.get('/annonces', async (req, res) => {
  try {
    const { data, error } = await supabase.from('annonces').select('id,categorie,titre,corps,secteurs,debut,fin,par_email,nb_destinataires,retiree_le,created_at')
      .eq('camping_id', req.activeCampingId).order('created_at', { ascending: false }).limit(100);
    if (error) {
      if (MIGRATION_ANN.test(`${error.code || ''} ${error.message || ''}`)) return res.json({ annonces: [], indisponible: true });
      throw error;
    }
    const auj = new Date().toISOString().slice(0, 10);
    res.json({ annonces: (data || []).map((a) => ({ ...a, active: ANN.active(a, auj) })) });
  } catch (e) { console.error('[messages:annonces]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/messages/annonces/:id/retirer -> le bandeau disparaît des espaces locataires
router.post('/annonces/:id/retirer', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const { error } = await supabase.from('annonces').update({ retiree_le: new Date().toISOString() })
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id);
    if (error) throw error;
    await writeAudit(req, { action: 'update', entite: 'annonces', entite_id: req.params.id, apres: { retiree: true } });
    res.json({ ok: true });
  } catch (e) { console.error('[messages:annonce-retirer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

module.exports = router;
