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

// POST /api/messages/groupe  { corps }  -> message à tous les résidents actifs (+ notif e-mail)
router.post('/groupe', requireRole('admin', 'gestionnaire'), async (req, res) => {
  try {
    const corps = String(req.body?.corps || '').trim();
    if (!corps) return res.status(400).json({ error: 'Message vide' });
    const { data: residents } = await supabase.from('residents').select('id,email,prenom')
      .eq('camping_id', req.activeCampingId).eq('actif', true);
    if (!residents?.length) return res.status(400).json({ error: 'Aucun résident actif' });

    const rows = residents.map((r) => ({
      camping_id: req.activeCampingId, resident_id: r.id, auteur: 'camping', corps,
    }));
    const { error } = await supabase.from('messages').insert(rows);
    if (error) throw error;
    await writeAudit(req, { action: 'create', entite: 'messages', apres: { groupe: true, destinataires: residents.length } });

    // notifications e-mail en arrière-plan
    Promise.resolve().then(async () => {
      const { data: c } = await supabase.from('campings').select('nom,raison_sociale,parametres').eq('id', req.activeCampingId).maybeSingle();
      const nomCamping = c?.nom || c?.raison_sociale || 'Votre camping';
      const base = process.env.PUBLIC_APP_URL || '';
      const sender = c?.parametres?.facturation?.email ? { email: c.parametres.facturation.email, name: nomCamping } : { name: nomCamping };
      for (const r of residents) {
        creerNotifResident(req.activeCampingId, r.id, {
          type: 'nouveau_message', titre: 'Nouveau message',
          corps: corps.slice(0, 140), entite: 'message',
        }).catch(() => {});
        if (!r.email) continue;
        try {
          await sendEmail({
            to: r.email, subject: `Message de ${nomCamping}`, sender,
            html: `<p>Bonjour ${r.prenom || ''},</p><p>${nomCamping} vous a adressé un message :</p>`
              + `<blockquote style="border-left:3px solid #1A7A5E;margin:8px 0;padding:4px 12px;color:#333">${corps.replace(/</g, '&lt;').replace(/\n/g, '<br>')}</blockquote>`
              + (base ? `<p><a href="${base}/portail/">Voir sur mon espace locataire</a></p>` : ''),
          });
        } catch (e) { console.error('[messages:groupe notif]', e.message); }
      }
    }).catch(() => {});

    res.status(201).json({ ok: true, destinataires: residents.length });
  } catch (e) { console.error('[messages:groupe]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

module.exports = router;
