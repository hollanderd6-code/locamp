const express = require('express');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
const { supabase } = require('../lib/supabase');
const { resteReprise } = require('../lib/reprise');
const { sendEmail } = require('../lib/email');
const { checkoutFacture } = require('../lib/stripe');
const { genererPdfFacture, nomFichierFacture } = require('../lib/facturation');
const { visibleAuLocataire } = require('../lib/factures-visibles');
const { uploadDocument, signedUrl } = require('../lib/storage');
const { authResident } = require('../middleware/auth');

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// Journalisation légère des actions du portail (le résident n'est pas un utilisateur staff).
async function auditPortail(req, resident, action, extra = {}) {
  try {
    await supabase.from('audit_log').insert({
      camping_id: resident.camping_id, auteur_id: null, auteur_email: resident.email,
      action, entite: extra.entite || 'portail', entite_id: extra.entite_id || null, apres: extra.apres || null,
      ip: req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || null,
    });
  } catch (e) { console.error('[portail audit]', e.message); }
}

// ---------- Demande d'accès (lien magique) ----------
// POST /api/portail/demande-acces { email }
// Une adresse peut porter plusieurs fiches (deux emplacements, deux campings) :
// un seul e-mail part, avec un lien par espace.
router.post('/demande-acces', async (req, res) => {
  try {
    const email = (req.body?.email || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'email requis' });

    // Réponse générique (pas d'énumération d'emails)
    const generic = { ok: true, message: 'Si un compte existe, un e-mail de connexion a été envoyé.' };

    const pauthM = require('../lib/portail-auth');
    const fiches = await pauthM.parEmail(email);
    if (fiches.length) {
      const base = (process.env.PUBLIC_APP_URL || `https://${req.headers.host}`).replace(/\/$/, '');
      const noms = fiches.length > 1 ? await pauthM.libelles(fiches) : {};
      const liens = fiches.map((r) => {
        const magic = jwt.sign({ typ: 'resident-magic', rid: r.id, cid: r.camping_id, email: r.email },
          JWT_SECRET, { expiresIn: '30m' });
        return { r, magic, lien: `${base}/portail/?token=${magic}` };
      });
      const prenom = String(fiches[0].prenom || '').replace(/[&<>"']/g, '');
      const html = `<p>Bonjour ${prenom},</p>`
        + `<p>Voici votre lien de connexion à votre espace locataire (valable 30 minutes) :</p>`
        + liens.map((l) => `<p><a href="${l.lien}">Accéder à mon espace${fiches.length > 1
          ? ' — ' + String(noms[l.r.id] || '').replace(/[&<>"']/g, '') : ''}</a></p>`).join('');
      const out = await sendEmail({ to: email, subject: 'Votre accès à l\u2019espace locataire', html });
      for (const l of liens) await auditPortail(req, { camping_id: l.r.camping_id, email }, 'portail_demande_acces');
      // Aide au test si e-mail non configuré et mode dev activé
      if (process.env.PORTAIL_DEV === 'true' && out.skipped) {
        return res.json({ ...generic, dev_token: liens[0].magic, dev_lien: liens[0].lien });
      }
    }
    res.json(generic);
  } catch (e) { console.error('[portail:demande]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// ---------- Échange du lien magique contre une session ----------
// POST /api/portail/session { token }
router.post('/session', async (req, res) => {
  try {
    const token = req.body?.token;
    if (!token) return res.status(400).json({ error: 'token requis' });
    let p;
    try { p = jwt.verify(token, JWT_SECRET); } catch { return res.status(401).json({ error: 'Lien invalide ou expiré' }); }
    if (p.typ !== 'resident-magic') return res.status(401).json({ error: 'Lien invalide' });

    const { data: resident } = await supabase.from('residents')
      .select('id,camping_id,nom,prenom,email').eq('id', p.rid).eq('actif', true).maybeSingle();
    if (!resident) return res.status(401).json({ error: 'Compte introuvable' });

    const session = jwt.sign({ typ: 'resident', rid: resident.id, cid: resident.camping_id, email: resident.email },
      JWT_SECRET, { expiresIn: '7d' });
    await auditPortail(req, resident, 'portail_connexion');
    res.json({ token: session, resident: { id: resident.id, nom: resident.nom, prenom: resident.prenom, email: resident.email } });
  } catch (e) { console.error('[portail:session]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// ===== À partir d'ici : routes protégées par session résident =====
/* ============ AUTHENTIFICATION (routes publiques) ============ */
const pauth = require('../lib/portail-auth');

// GET /api/portail/activation/:jeton  -> vérifie le lien avant d'afficher le formulaire
router.get('/activation/:jeton', async (req, res) => {
  try {
    const out = await pauth.verifierActivation(req.params.jeton);
    if (out.error) return res.status(400).json({ error: out.error });
    res.json(out);
  } catch (e) { console.error('[portail:activation]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/portail/activation  { jeton, mot_de_passe }
// Le clic sur le lien reçu par e-mail VAUT vérification de l'adresse.
router.post('/activation', async (req, res) => {
  try {
    const out = await pauth.activerCompte(req.body?.jeton, req.body?.mot_de_passe);
    if (out.error) return res.status(out.code || 400).json({ error: out.error });
    res.json({ token: out.token, message: 'Espace activé. Bienvenue !' });
  } catch (e) { console.error('[portail:activer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/portail/connexion  { email, mot_de_passe }
router.post('/connexion', async (req, res) => {
  try {
    const out = await pauth.connexion(req.body?.email, req.body?.mot_de_passe);
    if (out.error) return res.status(out.code || 401).json({ error: out.error, non_active: out.non_active });
    await auditPortail(req, { email: pauth.norm(req.body?.email) }, 'portail_connexion');
    // Plusieurs espaces pour la même adresse : le portail web fait choisir.
    // « token » (le premier espace) reste fourni pour les apps natives déjà
    // installées, qui ne lisent que ce champ.
    if (out.espaces) return res.json({ token: out.espaces[0].token, espaces: out.espaces });
    res.json({ token: out.token });
  } catch (e) { console.error('[portail:connexion]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/portail/mdp-oublie  { email }
router.post('/mdp-oublie', async (req, res) => {
  try {
    const out = await pauth.demanderReset(req.body?.email);
    res.json(out);
  } catch (e) { console.error('[portail:oubli]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/portail/mdp-reinit  { jeton, mot_de_passe }
router.post('/mdp-reinit', async (req, res) => {
  try {
    const out = await pauth.reinitialiser(req.body?.jeton, req.body?.mot_de_passe);
    if (out.error) return res.status(out.code || 400).json({ error: out.error });
    res.json({ token: out.token, message: 'Mot de passe modifié.' });
  } catch (e) { console.error('[portail:reinit]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

router.use(authResident);

// Dernière visite de l'espace (site ou appli) : au plus une écriture par
// résident toutes les 10 minutes, sans retarder la réponse.
const visites = new Map();
router.use((req, res, next) => {
  const id = req.resident && req.resident.id;
  const now = Date.now();
  if (id && (!visites.has(id) || now - visites.get(id) > 10 * 60 * 1000)) {
    visites.set(id, now);
    if (visites.size > 5000) visites.clear();
    pauth.noterSuivi(id, { portail_derniere_visite: new Date(now).toISOString() });
  }
  next();
});

// GET /api/portail/moi
router.get('/moi', async (req, res) => {
  try {
    const [{ data: resident }, { data: camping }] = await Promise.all([
      supabase.from('residents')
        .select('id,civilite,nom,prenom,email,telephone,adresse,emplacement_id,solde')
        .eq('id', req.resident.id).eq('camping_id', req.resident.camping_id).maybeSingle(),
      supabase.from('campings').select('nom,raison_sociale,parametres').eq('id', req.resident.camping_id).maybeSingle(),
    ]);
    if (!resident) return res.status(404).json({ error: 'Introuvable' });
    let emplacement = null;
    if (resident.emplacement_id) {
      const { data } = await supabase.from('emplacements').select('numero,secteur,type').eq('id', resident.emplacement_id).maybeSingle();
      emplacement = data || null;
    }
    // Solde repris d'avant Locamp : ce qu'il reste à régler (débiteur) ou l'avance (créditeur).
    // Les applis l'ajoutent au total des factures ; un champ absent = rien à reprendre.
    let solde_repris = null;
    const { reprise, reste } = await resteReprise(req.resident.camping_id, resident.id);
    if (reprise) {
      solde_repris = {
        date_reprise: reprise.date_reprise,
        reste: reprise.montant > 0 ? reste : 0,
        avance: reprise.montant < 0 ? Math.round(-reprise.montant * 100) / 100 : 0,
      };
    }
    res.json({
      resident, emplacement, solde_repris,
      camping: { nom: camping?.nom || camping?.raison_sociale || 'Votre camping' },
      paiement_en_ligne: !!process.env.STRIPE_SECRET_KEY,
      delai_paiement: Number(camping?.parametres?.facturation?.delai_paiement ?? 30),
      taxe_sejour: !!(camping?.parametres?.taxe_sejour?.actif),
    });
  } catch (e) { console.error('[portail:moi]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/portail/factures
router.get('/factures', async (req, res) => {
  try {
    const [{ data, error }, { data: camping }] = await Promise.all([
      supabase.from('factures')
        .select('id,numero,periode,date_emission,total_ttc,montant_regle,statut')
        .eq('camping_id', req.resident.camping_id).eq('resident_id', req.resident.id)
        .order('date_emission', { ascending: false }),
      supabase.from('campings').select('parametres').eq('id', req.resident.camping_id).maybeSingle(),
    ]);
    if (error) throw error;
    const delai = Number(camping?.parametres?.facturation?.delai_paiement ?? 30);
    const today = new Date();
    const factures = (data || []).filter((f) => visibleAuLocataire(f)).map((f) => {
      const reste = Math.round((Number(f.total_ttc) - Number(f.montant_regle)) * 100) / 100;
      let date_echeance = null, jours_retard = 0;
      if (f.date_emission) {
        const e = new Date(f.date_emission);
        e.setDate(e.getDate() + delai);
        date_echeance = e.toISOString().slice(0, 10);
        if (reste > 0.004 && !['avoir', 'annulee', 'reglee'].includes(f.statut)) {
          jours_retard = Math.max(0, Math.floor((today - e) / 86400000));
        }
      }
      return { ...f, reste, date_echeance, jours_retard };
    });
    res.json({ factures });
  } catch (e) { console.error('[portail:factures]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/portail/factures/:id/pdf  (génère à la volée si absent)
router.get('/factures/:id/pdf', async (req, res) => {
  try {
    const { data: f } = await supabase.from('factures').select('*')
      .eq('camping_id', req.resident.camping_id).eq('resident_id', req.resident.id).eq('id', req.params.id).maybeSingle();
    if (!f || !visibleAuLocataire(f)) return res.status(404).json({ error: 'Facture introuvable' });
    const path = f.pdf_path || await genererPdfFacture(req.resident.camping_id, f);
    const url = await signedUrl(path, 120, nomFichierFacture(f, null));
    res.json({ url, expires_in: 120 });
  } catch (e) { console.error('[portail:facture-pdf]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/portail/prestations  -> séjours & prestations en préparation (non facturées)
router.get('/prestations', async (req, res) => {
  try {
    const { data, error } = await supabase.from('prestations')
      .select('id,type,designation,date_debut,date_fin,quantite,montant_ttc,statut')
      .eq('camping_id', req.resident.camping_id).eq('resident_id', req.resident.id)
      .eq('statut', 'en_cours')
      .order('date_debut', { ascending: true, nullsFirst: false });
    if (error) throw error;
    res.json({ prestations: data || [] });
  } catch (e) {
    // table absente (migration pas encore passée) : ne pas casser le portail
    console.error('[portail:prestations]', e.message);
    res.json({ prestations: [] });
  }
});

// POST /api/portail/factures/:id/payer  -> lien Stripe
router.post('/factures/:id/payer', async (req, res) => {
  try {
    const { data: f } = await supabase.from('factures').select('*')
      .eq('camping_id', req.resident.camping_id).eq('resident_id', req.resident.id).eq('id', req.params.id).maybeSingle();
    if (!f || !visibleAuLocataire(f)) return res.status(404).json({ error: 'Facture introuvable' });
    const base = process.env.PUBLIC_APP_URL || `https://${req.headers.host}`;
    const out = await checkoutFacture(f, req.resident.camping_id, base);
    if (!out) return res.status(400).json({ error: 'Paiement en ligne non disponible' });
    if (out.error) return res.status(400).json({ error: out.error });
    await auditPortail(req, req.resident, 'portail_paiement', { entite: 'factures', entite_id: f.id, apres: { numero: f.numero } });
    res.json({ url: out.url });
  } catch (e) { console.error('[portail:payer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/portail/documents
router.get('/documents', async (req, res) => {
  try {
    const { data, error } = await supabase.from('documents')
      .select('id,type,nom_fichier,date_expiration,created_at')
      .eq('camping_id', req.resident.camping_id).eq('resident_id', req.resident.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ documents: data });
  } catch (e) { console.error('[portail:documents]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/portail/documents/:id/url
router.get('/documents/:id/url', async (req, res) => {
  try {
    const { data: doc } = await supabase.from('documents').select('id,storage_path')
      .eq('camping_id', req.resident.camping_id).eq('resident_id', req.resident.id).eq('id', req.params.id).maybeSingle();
    if (!doc) return res.status(404).json({ error: 'Document introuvable' });
    const url = await signedUrl(doc.storage_path, 120);
    res.json({ url, expires_in: 120 });
  } catch (e) { console.error('[portail:doc-url]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/portail/documents  (multipart: file + type) -> le résident dépose un document
router.post('/documents', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Fichier manquant (champ "file")' });
    const type = req.body?.type || 'depot_locataire';
    const fname = (req.file.originalname || 'fichier').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
    const path = `portail/${req.resident.camping_id}/${req.resident.id}/${crypto.randomUUID()}_${fname}`;
    await uploadDocument(path, req.file.buffer, req.file.mimetype);
    const { data, error } = await supabase.from('documents').insert({
      camping_id: req.resident.camping_id, resident_id: req.resident.id, type,
      nom_fichier: req.file.originalname, storage_path: path, taille: req.file.size, mime: req.file.mimetype,
    }).select('id,type,nom_fichier,created_at').single();
    if (error) throw error;
    await auditPortail(req, req.resident, 'portail_depot_document', { entite: 'documents', entite_id: data.id });
    res.status(201).json({ document: data });
  } catch (e) { console.error('[portail:doc-upload]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/portail/messages  -> fil du résident (et marque lus les messages du camping)
router.get('/messages', async (req, res) => {
  try {
    const { data, error } = await supabase.from('messages').select('id,auteur,corps,created_at,lu')
      .eq('camping_id', req.resident.camping_id).eq('resident_id', req.resident.id)
      .order('created_at', { ascending: true });
    if (error) throw error;
    await supabase.from('messages').update({ lu: true })
      .eq('camping_id', req.resident.camping_id).eq('resident_id', req.resident.id)
      .eq('auteur', 'camping').eq('lu', false);
    // Lire le fil vaut lecture des notifications « nouveau message ».
    const { error: eN } = await supabase.from('notifications').update({ lu: true, lu_at: new Date().toISOString() })
      .eq('destinataire_resident_id', req.resident.id).eq('type', 'nouveau_message').eq('lu', false);
    if (eN) console.error('[portail:notifs-lues]', eN.message);
    res.json({ messages: data || [] });
  } catch (e) {
    console.error('[portail:messages]', e.message);
    res.json({ messages: [] });   // table absente : ne pas casser le portail
  }
});

// POST /api/portail/messages { corps }
router.post('/messages', async (req, res) => {
  try {
    const corps = String(req.body?.corps || '').trim();
    if (!corps) return res.status(400).json({ error: 'Message vide' });
    if (corps.length > 4000) return res.status(400).json({ error: 'Message trop long (4000 caractères max)' });
    const { data, error } = await supabase.from('messages').insert({
      camping_id: req.resident.camping_id, resident_id: req.resident.id, auteur: 'resident', corps,
    }).select('id,auteur,corps,created_at').single();
    if (error) throw error;
    await auditPortail(req, req.resident, 'portail_message', { entite: 'messages', entite_id: data.id });

    // Notifier le staff (cloche + push). Best-effort : ne bloque jamais l'envoi du message.
    (async () => {
      const { creerNotifsStaff } = require('../lib/notifications');
      const { data: r } = await supabase.from('residents').select('nom,prenom')
        .eq('id', req.resident.id).maybeSingle();
      const nom = `${(r && r.prenom) || ''} ${(r && r.nom) || ''}`.trim() || 'Un résident';
      await creerNotifsStaff(req.resident.camping_id, {
        type: 'nouveau_message', perm: 'messagerie',
        titre: `Nouveau message de ${nom}`,
        corps: corps.slice(0, 140),
        entite: 'message', entite_id: data.id,
        donnees: { resident_id: req.resident.id },
      });
    })().catch((e) => console.error('[portail:message notif]', e.message));

    // Personne de l'équipe n'est dans ses horaires : réponse automatique.
    const auto = await require('../lib/horaires').reponseAutomatique(req.resident.camping_id, req.resident.id);

    res.status(201).json({ message: data, reponse_auto: auto ? { id: auto.id, auteur: auto.auteur, corps: auto.corps, created_at: auto.created_at } : null });
  } catch (e) { console.error('[portail:message]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/portail/annonces -> annonces en cours pour ce résident (bandeau d'accueil)
router.get('/annonces', async (req, res) => {
  try {
    const ANN = require('../lib/annonces');
    const { data, error } = await supabase.from('annonces').select('id,categorie,titre,corps,secteurs,debut,fin,retiree_le,created_at')
      .eq('camping_id', req.resident.camping_id).is('retiree_le', null).order('created_at', { ascending: false }).limit(30);
    if (error) return res.json({ annonces: [] });   // table pas encore créée
    const { data: r } = await supabase.from('residents').select('emplacement_id').eq('id', req.resident.id).maybeSingle();
    let secteur = null;
    if (r && r.emplacement_id) {
      const { data: e } = await supabase.from('emplacements').select('secteur').eq('id', r.emplacement_id).maybeSingle();
      secteur = (e && e.secteur) || null;
    }
    const auj = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
    const annonces = (data || []).filter((a) => ANN.active(a, auj)
      && (!(a.secteurs || []).length || (secteur && a.secteurs.includes(secteur))))
      .map(({ id, categorie, titre, corps, debut, fin, created_at }) => ({ id, categorie, titre, corps, debut, fin, created_at }));
    res.json({ annonces });
  } catch (e) { console.error('[portail:annonces]', e.message); res.json({ annonces: [] }); }
});

/* ---------- Absences (taxe de séjour) ----------
   Le résident déclare sur l'honneur une absence de tout son foyer et la signe.
   Le camping la reçoit dans Facturation › Absences, l'accepte (les nuits
   sont retirées de la taxe de séjour) ou la refuse. */
const ABS_ERR_MIGRATION = /absences_declarees|42P01|PGRST205/;

// GET /api/portail/absences
router.get('/absences', async (req, res) => {
  try {
    const { data, error } = await supabase.from('absences_declarees')
      .select('id,date_depart,date_retour,nuits,motif,statut,signe_le,traite_le,reponse')
      .eq('camping_id', req.resident.camping_id).eq('resident_id', req.resident.id)
      .order('date_depart', { ascending: false }).limit(50);
    if (error) {
      if (ABS_ERR_MIGRATION.test(`${error.code || ''} ${error.message || ''}`)) return res.json({ absences: [], indisponible: true });
      throw error;
    }
    res.json({ absences: data || [] });
  } catch (e) { console.error('[portail:absences]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/portail/absences { date_depart, date_retour, motif, signature_png, consentement }
router.post('/absences', async (req, res) => {
  try {
    const { verifierDeclaration, totalNuits, empreinteDeclaration } = require('../lib/absences');
    const b = req.body || {};
    if (b.consentement !== true) return res.status(400).json({ error: 'Cochez l’attestation sur l’honneur.' });
    const err = verifierDeclaration(b);
    if (err) return res.status(400).json({ error: err });

    const { data: r } = await supabase.from('residents').select('id,civilite,nom,prenom')
      .eq('id', req.resident.id).eq('camping_id', req.resident.camping_id).maybeSingle();
    if (!r) return res.status(404).json({ error: 'Introuvable' });

    // Une absence qui en chevauche une autre déjà envoyée ou acceptée : on le dit.
    const { data: autres } = await supabase.from('absences_declarees').select('date_depart,date_retour,statut')
      .eq('camping_id', req.resident.camping_id).eq('resident_id', r.id).neq('statut', 'refusee');
    if ((autres || []).some((a) => a.date_depart < b.date_retour && b.date_depart < a.date_retour)) {
      return res.status(409).json({ error: 'Vous avez déjà déclaré une absence sur une partie de ces dates.' });
    }

    const ligne = {
      camping_id: req.resident.camping_id, resident_id: r.id,
      date_depart: b.date_depart, date_retour: b.date_retour, nuits: totalNuits(b.date_depart, b.date_retour),
      motif: String(b.motif || '').trim().slice(0, 300) || null,
      signature_png: b.signature_png, statut: 'envoyee',
      signataire: [r.civilite, r.prenom, r.nom].filter(Boolean).join(' '),
      signe_le: new Date().toISOString(),
      ip: req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || null,
      user_agent: String(req.headers['user-agent'] || '').slice(0, 300) || null,
    };
    ligne.empreinte = empreinteDeclaration(ligne);
    const { data, error } = await supabase.from('absences_declarees').insert(ligne)
      .select('id,date_depart,date_retour,nuits,motif,statut,signe_le').single();
    if (error) {
      if (ABS_ERR_MIGRATION.test(`${error.code || ''} ${error.message || ''}`)) return res.status(503).json({ error: 'Ce service n’est pas encore ouvert par votre camping.' });
      throw error;
    }
    await auditPortail(req, req.resident, 'portail_absence', { entite: 'absences_declarees', entite_id: data.id,
      apres: { du: data.date_depart, au: data.date_retour, nuits: data.nuits } });

    const dfr = (d) => d.split('-').reverse().join('/');
    const { creerNotifsStaff } = require('../lib/notifications');
    creerNotifsStaff(req.resident.camping_id, {
      type: 'absence_declaree', perm: 'facturer',
      titre: `Absence déclarée par ${[r.prenom, r.nom].filter(Boolean).join(' ') || 'un résident'}`,
      corps: `Du ${dfr(data.date_depart)} au ${dfr(data.date_retour)} (${data.nuits} nuit${data.nuits > 1 ? 's' : ''}) — à valider pour la taxe de séjour.`,
      entite: 'absence', entite_id: data.id, lien: '#/absences', donnees: { resident_id: r.id },
    }).catch((e) => console.error('[portail:absence notif]', e.message));

    res.status(201).json({ absence: data });
  } catch (e) { console.error('[portail:absence]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// GET /api/portail/mes-donnees  -> droit d'accès et portabilité (art. 15 & 20 du RGPD)
// Le résident exerce son droit lui-même, sans intermédiaire.
router.get('/mes-donnees', async (req, res) => {
  try {
    const { exporterDonnees } = require('../lib/rgpd');
    const data = await exporterDonnees(req.resident.camping_id, req.resident.id);
    if (!data) return res.status(404).json({ error: 'Introuvable' });

    // la demande est tracée (art. 12 : le responsable doit pouvoir la démontrer)
    try {
      await supabase.from('demandes_rgpd').insert({
        camping_id: req.resident.camping_id, resident_id: req.resident.id,
        type: 'acces', origine: 'portail', statut: 'traitee',
      });
    } catch (e) { console.error('[portail:rgpd]', e.message); }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="mes_donnees.json"');
    res.send(JSON.stringify(data, null, 2));
  } catch (e) { console.error('[portail:mes-donnees]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/portail/demande-suppression  { motif? }
// Le resident demande l'effacement de son compte depuis l'app (exigence
// App Store 5.1.1(v)). Ses donnees appartiennent au camping, responsable du
// traitement : la demande est tracee (RGPD, art. 12) et transmise au camping,
// qui l'execute en conservant ce que la loi impose (factures : 10 ans).
router.post('/demande-suppression', async (req, res) => {
  try {
    const motif = String(req.body?.motif || '').trim().slice(0, 1000) || null;
    const { error } = await supabase.from('demandes_rgpd').insert({
      camping_id: req.resident.camping_id, resident_id: req.resident.id,
      type: 'effacement', origine: 'portail', statut: 'recue',
    });
    if (error) throw error;
    await auditPortail(req, req.resident, 'portail_demande_suppression', { entite: 'residents', entite_id: req.resident.id });

    (async () => {
      const { creerNotifsStaff } = require('../lib/notifications');
      const { data: r } = await supabase.from('residents').select('nom,prenom')
        .eq('id', req.resident.id).maybeSingle();
      const nom = `${(r && r.prenom) || ''} ${(r && r.nom) || ''}`.trim() || 'Un résident';
      await creerNotifsStaff(req.resident.camping_id, {
        type: 'demande_rgpd', perm: 'gerer_residents',
        titre: `${nom} demande la suppression de son compte`,
        corps: motif ? motif.slice(0, 140) : 'Demande envoyée depuis l\u2019app locataire.',
        entite: 'resident', entite_id: req.resident.id,
        donnees: { resident_id: req.resident.id },
      });
    })().catch((e) => console.error('[portail:suppression notif]', e.message));

    res.status(201).json({ ok: true, message: 'Votre demande a été transmise à votre camping. Elle sera traitée sous 30 jours au plus.' });
  } catch (e) { console.error('[portail:suppression]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

/* ==================== SIGNATURE ÉLECTRONIQUE ====================
   Le résident signe DEPUIS SON ESPACE, déjà authentifié par le portail.
   Preuve d'identité plus forte qu'un simple lien : la session vaut
   authentification (lien à usage unique envoyé à son adresse e-mail).
   ================================================================ */

// GET /api/portail/signatures  -> documents en attente de sa signature
router.get('/signatures', async (req, res) => {
  try {
    const { data, error } = await supabase.from('documents_signature')
      .select('id,titre,message,nb_pages,champs,statut,date_envoi,date_signature,storage_signe')
      .eq('camping_id', req.resident.camping_id)
      .eq('resident_id', req.resident.id)
      .in('statut', ['envoye', 'signe'])
      .order('created_at', { ascending: false });
    if (error) throw error;
    const docs = data || [];
    res.json({
      a_signer: docs.filter((d) => d.statut === 'envoye'),
      signes: docs.filter((d) => d.statut === 'signe'),
    });
  } catch (e) {
    console.error('[portail:signatures]', e.message);
    res.json({ a_signer: [], signes: [] });   // table absente : ne casse pas le portail
  }
});

// GET /api/portail/signatures/:id  -> le document à lire et signer
router.get('/signatures/:id', async (req, res) => {
  try {
    const { data: doc } = await supabase.from('documents_signature').select('*')
      .eq('camping_id', req.resident.camping_id)
      .eq('resident_id', req.resident.id)
      .eq('id', req.params.id).maybeSingle();
    if (!doc) return res.status(404).json({ error: 'Document introuvable' });

    const { CONSENTEMENT } = require('../lib/signature');
    const chemin = doc.statut === 'signe' && doc.storage_signe ? doc.storage_signe : doc.storage_path;
    res.json({
      id: doc.id, titre: doc.titre, message: doc.message,
      champs: doc.champs || [], nb_pages: doc.nb_pages, statut: doc.statut,
      url: await signedUrl(chemin, 1800),
      consentement: CONSENTEMENT,
    });
  } catch (e) { console.error('[portail:signature]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/portail/signatures/:id/signer  { valeurs, signature_png, consentement }
router.post('/signatures/:id/signer', async (req, res) => {
  try {
    const { signerDocument } = require('../lib/signature');
    const out = await signerDocument({
      campingId: req.resident.camping_id,
      documentId: req.params.id,
      residentId: req.resident.id,
      corps: req.body || {},
      ip: (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'inconnue',
      userAgent: req.headers['user-agent'] || null,
      canal: 'portail',              // authentifié : preuve d'identité renforcée
    });
    if (out.error) return res.status(out.code || 400).json({ error: out.error });

    await auditPortail(req, req.resident, 'portail_signature',
      { entite: 'documents_signature', entite_id: req.params.id });

    res.json({ ok: true, message: out.message });
  } catch (e) { console.error('[portail:signer]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// ---------- Notifications du portail locataire ----------

// GET /api/portail/notifications?statut=non-lus&limit=30
router.get('/notifications', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 30, 100);
    let q = supabase.from('notifications')
      .select('id,type,titre,corps,entite,entite_id,lien,donnees,lu,lu_at,created_at')
      .eq('camping_id', req.resident.camping_id)
      .eq('destinataire_resident_id', req.resident.id)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (req.query.statut === 'non-lus') q = q.eq('lu', false);
    const { data, error } = await q;
    if (error) throw error;
    res.json({ notifications: data || [] });
  } catch (e) {
    console.error('[portail:notifications]', e.message);
    res.json({ notifications: [] });   // table absente : ne pas casser le portail
  }
});

// GET /api/portail/notifications/compteur
router.get('/notifications/compteur', async (req, res) => {
  try {
    const { count, error } = await supabase.from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('camping_id', req.resident.camping_id)
      .eq('destinataire_resident_id', req.resident.id)
      .eq('lu', false);
    if (error) throw error;
    res.json({ non_lues: count || 0 });
  } catch (e) {
    console.error('[portail:notif-compteur]', e.message);
    res.json({ non_lues: 0 });
  }
});

// POST /api/portail/notifications/:id/lu
router.post('/notifications/:id/lu', async (req, res) => {
  try {
    const { data, error } = await supabase.from('notifications')
      .update({ lu: true, lu_at: new Date().toISOString() })
      .eq('camping_id', req.resident.camping_id)
      .eq('destinataire_resident_id', req.resident.id)
      .eq('id', req.params.id)
      .select('id').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Notification introuvable' });
    res.json({ ok: true });
  } catch (e) { console.error('[portail:notif-lu]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// POST /api/portail/notifications/tout-lu
router.post('/notifications/tout-lu', async (req, res) => {
  try {
    const { error } = await supabase.from('notifications')
      .update({ lu: true, lu_at: new Date().toISOString() })
      .eq('camping_id', req.resident.camping_id)
      .eq('destinataire_resident_id', req.resident.id)
      .eq('lu', false);
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { console.error('[portail:notif-tout-lu]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

// ---------- Notifications push (app locataire) ----------

// POST /api/portail/push/register  { token, platform }
// Enregistre le jeton FCM de l'appareil du résident (idempotent : upsert sur le jeton).
router.post('/push/register', async (req, res) => {
  try {
    const { token, platform } = req.body || {};
    if (!token) return res.status(400).json({ error: 'token requis' });
    const { enregistrerToken } = require('../lib/push');
    const out = await enregistrerToken({
      campingId: req.resident.camping_id, canal: 'portail',
      residentId: req.resident.id, token, platform, app: 'portail',
    });
    if (out.error) throw new Error(out.error);
    res.json({ ok: true });
  } catch (e) {
    console.error('[portail:push-register]', e.message);
    res.status(500).json({ error: 'Erreur serveur — la migration db/16_push_tokens.sql a-t-elle été exécutée ?' });
  }
});

// DELETE /api/portail/push/register  { token }  -> à la déconnexion
router.delete('/push/register', async (req, res) => {
  try {
    const token = (req.body && req.body.token) || req.query.token;
    if (!token) return res.status(400).json({ error: 'token requis' });
    await supabase.from('push_tokens').delete()
      .eq('resident_id', req.resident.id).eq('token', token);
    res.json({ ok: true });
  } catch (e) { console.error('[portail:push-delete]', e.message); res.status(500).json({ error: 'Erreur serveur' }); }
});

module.exports = router;
