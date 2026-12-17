const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const { supabase } = require('../lib/supabase');
const { writeAudit } = require('../lib/audit');
const { sendEmail } = require('../lib/email');
const { uploadDocument, signedUrl } = require('../lib/storage');
const { sha256, nbPages, normaliserChamps, signerDocument, CONSENTEMENT } = require('../lib/signature');
const { auth, campingScope, requirePerm, requireRole } = require('../middleware/auth');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// Adresse IP réelle derrière le proxy Render
const ipDe = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  || req.ip || req.socket?.remoteAddress || 'inconnue';

const ajouterEvenement = (evts, libelle, ip) => [
  ...(evts || []),
  { date: new Date().toISOString(), libelle, ip: ip || null },
];

/* =====================  PARTIE PUBLIQUE (signataire)  ===================== */
/* Placée AVANT les middlewares d'authentification admin : le signataire n'a
   pas de compte, il arrive par un lien à usage unique.                       */

// GET /api/signatures/signer/:jeton  -> le document à signer
router.get('/signer/:jeton', async (req, res) => {
  try {
    const { data: doc } = await supabase.from('documents_signature').select('*')
      .eq('jeton', req.params.jeton).maybeSingle();
    if (!doc) return res.status(404).json({ error: 'Lien invalide' });
    if (doc.statut === 'signe') return res.status(409).json({ error: 'Ce document est déjà signé', deja: true });
    if (doc.statut === 'annule') return res.status(409).json({ error: 'Ce document a été annulé' });
    if (doc.jeton_expire && new Date(doc.jeton_expire) < new Date()) {
      return res.status(410).json({ error: 'Ce lien a expiré. Demandez-en un nouveau au camping.' });
    }

    const [{ data: resident }, { data: camping }] = await Promise.all([
      doc.resident_id
        ? supabase.from('residents').select('nom,prenom,civilite,email').eq('id', doc.resident_id).maybeSingle()
        : Promise.resolve({ data: null }),
      supabase.from('campings').select('nom,raison_sociale').eq('id', doc.camping_id).maybeSingle(),
    ]);

    // piste d'audit : ouverture du lien
    await supabase.from('documents_signature').update({}).eq('id', doc.id).then(() => {}, () => {});
    const url = await signedUrl(doc.storage_path, 1800);

    res.json({
      titre: doc.titre,
      message: doc.message,
      champs: doc.champs,
      nb_pages: doc.nb_pages,
      url,
      consentement: CONSENTEMENT,
      signataire: resident ? `${resident.prenom || ''} ${resident.nom}`.trim() : null,
      camping: camping?.nom || camping?.raison_sociale || 'Le camping',
    });
  } catch (e) { console.error('[sign:get]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/signatures/signer/:jeton  -> signature via le lien reçu par e-mail
router.post('/signer/:jeton', async (req, res) => {
  try {
    const out = await signerDocument({
      jeton: req.params.jeton,
      corps: req.body || {},
      ip: ipDe(req),
      userAgent: req.headers['user-agent'] || null,
      canal: 'lien_email',
    });
    if (out.error) return res.status(out.code || 400).json({ error: out.error });
    res.json({ ok: true, message: out.message });
  } catch (e) { console.error('[sign:post]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* =====================  PARTIE ADMIN  ===================== */
router.use(auth, campingScope);

// GET /api/signatures  -> liste
router.get('/', async (req, res) => {
  try {
    let q = supabase.from('documents_signature')
      .select('id,titre,statut,resident_id,nb_pages,date_envoi,date_signature,created_at,champs,date_debut,date_fin,contrat_id')
      .eq('camping_id', req.activeCampingId);
    if (req.query.debut && req.query.fin) {   // cadrage exercice : par date de création du document
      q = q.gte('created_at', req.query.debut).lte('created_at', `${req.query.fin}T23:59:59`);
    }
    const { data, error } = await q.order('created_at', { ascending: false }).limit(100);
    if (error) throw error;

    const ids = [...new Set((data || []).map((d) => d.resident_id).filter(Boolean))];
    const rmap = {};
    if (ids.length) {
      const { data: rs } = await supabase.from('residents').select('id,nom,prenom').in('id', ids);
      (rs || []).forEach((r) => { rmap[r.id] = `${r.prenom || ''} ${r.nom}`.trim(); });
    }
    res.json({ documents: (data || []).map((d) => ({ ...d, resident_nom: rmap[d.resident_id] || null })) });
  } catch (e) {
    console.error('[sign:list]', e.message);
    res.status(500).json({ error: 'Signature indisponible — la migration db/19_signature.sql a-t-elle été exécutée ?' });
  }
});

// POST /api/signatures  (dépôt du PDF)
router.post('/', requirePerm('gerer_residents'), upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Document PDF requis' });
    if (req.file.mimetype !== 'application/pdf') return res.status(400).json({ error: 'Le document doit être un PDF' });
    const titre = String(req.body.titre || req.file.originalname || 'Document').slice(0, 160);

    const id = crypto.randomUUID();
    const path = `signatures/${req.activeCampingId}/${id}.pdf`;
    await uploadDocument(path, req.file.buffer, 'application/pdf');

    const okDate = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? v : null);
    const { data, error } = await supabase.from('documents_signature').insert({
      id,
      camping_id: req.activeCampingId,
      resident_id: req.body.resident_id || null,
      date_debut: okDate(req.body.date_debut), date_fin: okDate(req.body.date_fin),
      titre,
      message: req.body.message || null,
      storage_path: path,
      hash_original: sha256(req.file.buffer),
      nb_pages: await nbPages(req.file.buffer),
      champs: [],
      statut: 'brouillon',
      auteur_id: req.user.uid,
    }).select().single();
    if (error) throw error;

    await writeAudit(req, { action: 'create', entite: 'documents_signature', entite_id: data.id,
      apres: { titre, hash: data.hash_original } });
    res.status(201).json({ document: data });
  } catch (e) { console.error('[sign:create]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/signatures/:id  -> détail + URL du PDF (pour l'éditeur de zones)
router.get('/:id', async (req, res) => {
  try {
    const { data: doc } = await supabase.from('documents_signature').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!doc) return res.status(404).json({ error: 'Document introuvable' });

    const url = await signedUrl(doc.storage_signe || doc.storage_path, 1800);
    const { data: preuve } = await supabase.from('signatures_preuves').select('*')
      .eq('document_id', doc.id).maybeSingle();

    res.json({ document: doc, url, preuve: preuve || null, consentement: CONSENTEMENT });
  } catch (e) { console.error('[sign:detail]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// PUT /api/signatures/:id/champs  { champs: [...] }
router.put('/:id/champs', requirePerm('gerer_residents'), async (req, res) => {
  try {
    const { data: doc } = await supabase.from('documents_signature').select('id,statut')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!doc) return res.status(404).json({ error: 'Document introuvable' });
    if (doc.statut === 'signe') return res.status(409).json({ error: 'Document déjà signé — non modifiable' });

    const champs = normaliserChamps(req.body?.champs);
    const { error } = await supabase.from('documents_signature').update({ champs })
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id);
    if (error) throw error;
    res.json({ ok: true, champs });
  } catch (e) { console.error('[sign:champs]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/signatures/:id/envoyer
router.post('/:id/envoyer', requirePerm('gerer_residents'), async (req, res) => {
  try {
    const { data: doc } = await supabase.from('documents_signature').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!doc) return res.status(404).json({ error: 'Document introuvable' });
    if (doc.statut === 'signe') return res.status(409).json({ error: 'Document déjà signé' });
    if (doc.statut === 'annule') return res.status(409).json({ error: 'Document annulé — il ne peut plus être envoyé' });
    if (!doc.resident_id) return res.status(400).json({ error: 'Aucun signataire désigné' });
    if (!(doc.champs || []).length) return res.status(400).json({ error: 'Place au moins une zone de signature' });

    const { data: resident } = await supabase.from('residents').select('nom,prenom,email')
      .eq('id', doc.resident_id).maybeSingle();
    if (!resident?.email) return res.status(400).json({ error: 'Le signataire n\u2019a pas d\u2019adresse e-mail' });

    const jeton = crypto.randomBytes(32).toString('hex');
    const expire = new Date(Date.now() + 30 * 86400000).toISOString();   // 30 jours

    await supabase.from('documents_signature').update({
      statut: 'envoye', jeton, jeton_expire: expire, date_envoi: new Date().toISOString(),
    }).eq('id', doc.id);

    const { data: camping } = await supabase.from('campings').select('nom,raison_sociale')
      .eq('id', req.activeCampingId).maybeSingle();
    const nomCamping = camping?.nom || camping?.raison_sociale || 'Votre camping';
    // URL de base : sans slash final. Fallback sur l'hôte de la requête si la
    // variable n'est pas définie (un lien RELATIF forcerait Brevo à le réécrire).
    const base = (process.env.PUBLIC_APP_URL
      || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const lien = `${base}/signature/?jeton=${jeton}`;

    await sendEmail({
      to: resident.email,
      subject: `Document à signer — ${doc.titre}`,
      html: `<p>Bonjour ${resident.prenom || ''},</p>`
        + `<p>${nomCamping} vous invite à signer électroniquement le document suivant :</p>`
        + `<p><b>${doc.titre}</b></p>`
        + (doc.message ? `<p>${String(doc.message).replace(/</g, '&lt;')}</p>` : '')
        + `<p><a href="${lien}" style="display:inline-block;padding:12px 22px;background:#175243;color:#fff;`
        + `border-radius:8px;text-decoration:none;font-weight:600">Lire et signer le document</a></p>`
        + `<p style="font-size:13px;color:#444;margin-top:14px">Si le bouton ne fonctionne pas, copiez-collez ce lien dans votre navigateur :<br>`
        + `<span style="font-size:12px;color:#175243;word-break:break-all">${lien}</span></p>`
        + `<p style="font-size:12px;color:#666">Ce lien vous est personnel et expire dans 30 jours. `
        + `La signature électronique a la même valeur qu\u2019une signature manuscrite (règlement eIDAS).</p>`,
    });

    // Notification dans l'espace locataire (cloche + push de l'appli Mon camping).
    // Best-effort : n'empêche jamais l'envoi.
    require('../lib/notifications').creerNotifResident(req.activeCampingId, doc.resident_id, {
      type: 'signature_demandee', titre: `Document à signer : ${doc.titre}`,
      corps: `${nomCamping} vous invite à le lire et le signer, dans Documents ou depuis le lien reçu par e-mail.`,
      entite: 'signature', entite_id: doc.id,
    }).catch(() => {});

    await writeAudit(req, { action: 'email', entite: 'documents_signature', entite_id: doc.id,
      apres: { envoye_a: resident.email } });

    res.json({ ok: true, envoye_a: resident.email });
  } catch (e) { console.error('[sign:envoyer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// DELETE /api/signatures/:id  (annulation ; le dossier de preuve est conservé)
router.delete('/:id', requirePerm('gerer_residents'), async (req, res) => {
  try {
    const { data: doc } = await supabase.from('documents_signature').select('id,statut')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!doc) return res.status(404).json({ error: 'Document introuvable' });
    if (doc.statut === 'signe') {
      return res.status(409).json({ error: 'Un document signé ne peut pas être supprimé (valeur probante)' });
    }
    await supabase.from('documents_signature').update({ statut: 'annule', jeton: null })
      .eq('id', doc.id);
    await writeAudit(req, { action: 'delete', entite: 'documents_signature', entite_id: doc.id });
    res.json({ ok: true });
  } catch (e) { console.error('[sign:delete]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});


// GET /api/signatures/:id/recap  -> PDF du dossier de preuve
// buildRecapPdf existait deja dans lib/pdf.js et le bouton appelait deja cette
// adresse : seul le fil entre les deux manquait.
router.get('/:id/recap', async (req, res) => {
  try {
    const { data: doc } = await supabase.from('documents_signature').select('*')
      .eq('camping_id', req.activeCampingId).eq('id', req.params.id).maybeSingle();
    if (!doc) return res.status(404).json({ error: 'Document introuvable' });
    if (doc.statut !== 'signe') {
      return res.status(400).json({ error: 'Le récapitulatif n\u2019existe qu\u2019une fois le document signé.' });
    }

    const [camping, resident, preuve] = await Promise.all([
      supabase.from('campings').select('nom,raison_sociale,adresse,email,siret')
        .eq('id', req.activeCampingId).maybeSingle(),
      doc.resident_id
        ? supabase.from('residents').select('civilite,nom,prenom,email,adresse')
            .eq('id', doc.resident_id).maybeSingle()
        : Promise.resolve({ data: {} }),
      supabase.from('signatures_preuves').select('*').eq('document_id', doc.id).maybeSingle(),
    ]);

    const { buildRecapPdf } = require('../lib/pdf');
    const pdf = await buildRecapPdf({
      camping: camping.data || {},
      resident: resident.data || {},
      document: doc,
      preuve: preuve.data || null,
    });

    /* Consulter un dossier de preuve est un acte : il laisse une trace, au
       meme titre que le telechargement d'un contrat. */
    await writeAudit(req, { action: 'access', entite: 'documents_signature',
      entite_id: doc.id, apres: { titre: doc.titre, piece: 'recapitulatif' } });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition',
      'inline; filename="recapitulatif-' + String(doc.id).slice(0, 8) + '.pdf"');
    res.send(pdf);
  } catch (e) {
    console.error('[sign:recap]', e.message);
    res.status(500).json({ error: 'Récapitulatif impossible : ' + e.message });
  }
});

module.exports = router;
