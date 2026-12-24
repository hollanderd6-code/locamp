// ============================================================
//  Registres obligatoires : semaines, contrôles à prévoir, rappels
// ============================================================
const crypto = require('crypto');
const { supabase } = require('./supabase');
const { jourParis } = require('./fiscal');

/* Vérifications suivies dans le registre de sécurité. `mois` est une
   périodicité PROPOSÉE pour calculer la prochaine date, toujours modifiable :
   celle qui s'applique dépend du classement et des équipements du camping. */
const CATEGORIES = {
  extincteurs: { nom: 'Extincteurs', mois: 12 },
  electricite: { nom: 'Installations électriques', mois: 12 },
  gaz: { nom: 'Installations de gaz', mois: 12 },
  eau_incendie: { nom: 'Poteaux et robinets d’incendie', mois: 12 },
  alarme: { nom: 'Alarme et alerte incendie', mois: 12 },
  eclairage: { nom: 'Éclairage de sécurité', mois: 12 },
  chauffage: { nom: 'Chauffage, eau chaude et ventilation', mois: 12 },
  legionelles: { nom: 'Eau des douches (légionelles)', mois: 12 },
  barriere: { nom: 'Barrière et portail automatiques', mois: 6 },
  arbres: { nom: 'Arbres, élagage et débroussaillage', mois: 12 },
  jeux: { nom: 'Aire de jeux et équipements sportifs', mois: 12 },
  defibrillateur: { nom: 'Défibrillateur', mois: 12 },
  exercice: { nom: 'Exercice d’évacuation', mois: 6 },
  formation: { nom: 'Formation du personnel à la sécurité', mois: 12 },
  commission: { nom: 'Visite de la commission de sécurité', mois: null },
  travaux: { nom: 'Travaux et aménagements', mois: null },
  incident: { nom: 'Incident ou début d’incendie', mois: null },
  autre: { nom: 'Autre vérification', mois: null },
};

// Semaine du lundi au dimanche, en dates AAAA-MM-JJ.
function decaler(jour, n) { const d = new Date(jour + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const jourSemaine = (jour) => (new Date(jour + 'T12:00:00Z').getUTCDay() + 6) % 7;   // 0 = lundi
const lundi = (jour) => decaler(jour, -jourSemaine(jour));

const estDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v)) && new Date(v + 'T12:00:00Z').toISOString().slice(0, 10) === v;

/** Semaines sans vérification signée, de la première ligne du registre à la semaine passée. */
function semainesManquantes(entrees, aujourdhui) {
  const faites = new Set(entrees.filter((e) => !e.annulee_at).map((e) => lundi(e.date_constat)));
  if (!faites.size) return [];
  const out = [];
  for (let s = [...faites].sort()[0]; s < lundi(aujourdhui); s = decaler(s, 7)) if (!faites.has(s)) out.push(s);
  return out;
}

/** Dernier passage et prochaine date, par type de vérification. */
function etatControles(entrees, aujourdhui, nonConcernes = []) {
  return Object.entries(CATEGORIES).filter(([, c]) => c.mois).map(([cle, c]) => {
    const derniere = entrees.filter((e) => e.categorie === cle && !e.annulee_at)
      .sort((a, b) => (a.date_constat + a.created_at < b.date_constat + b.created_at ? 1 : -1))[0] || null;
    const prochaine = derniere?.date_prochaine || null;
    const etat = nonConcernes.includes(cle) ? 'non_concerne' : !derniere ? 'jamais' : !prochaine ? 'fait'
      : prochaine < aujourdhui ? 'retard' : prochaine <= decaler(aujourdhui, 30) ? 'bientot' : 'ok';
    return { cle, nom: c.nom, mois: c.mois, derniere: derniere && derniere.date_constat, entree_id: derniere && derniere.id, resultat: derniere && derniere.resultat, prochaine, etat };
  });
}

// Empreinte du contenu signé : une ligne modifiée après coup en base se verrait.
const trier = (v) => (Array.isArray(v) ? v.map(trier) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, trier(v[k])])) : v);
const empreinte = (o) => crypto.createHash('sha256').update(JSON.stringify(trier(o))).digest('hex');
const contenuSigne = (e) => ({ camping_id: e.camping_id, registre: e.registre, categorie: e.categorie, date_constat: e.date_constat, resultat: e.resultat,
  observations: e.observations || null, donnees: e.donnees || {}, entreprise: e.entreprise || null, date_prochaine: e.date_prochaine || null,
  observations_signataire: e.observations_signataire || null, signataire_nom: e.signataire_nom || null, signataire_qualite: e.signataire_qualite || null,
  signature_png: e.signature_png || null });

/* ---------- Rappels ---------- */
// Vrai si ce rappel n'était pas encore parti : la clé primaire tranche.
async function reserver(campingId, cle) {
  const { error } = await supabase.from('registre_rappels').insert({ camping_id: campingId, cle });
  if (!error) return true;
  if (error.code === '23505') return false;
  throw error;
}

async function rappelsCamping(campingId, aujourdhui) {
  const { creerNotifsStaff } = require('./notifications');
  const envoyer = async (cle, n) => {
    if (!await reserver(campingId, cle)) return 0;
    await creerNotifsStaff(campingId, { perm: 'gerer_residents', ...n });
    return 1;
  };
  let total = 0;

  // Laverie : le vendredi, si rien n'est signé depuis lundi.
  if (jourSemaine(aujourdhui) === 4) {
    const { data: machines, error } = await supabase.from('registre_machines').select('id').eq('camping_id', campingId).eq('actif', true);
    if (error) throw error;
    if ((machines || []).length) {
      const { data: faites, error: e2 } = await supabase.from('registre_entrees').select('id').eq('camping_id', campingId).eq('registre', 'laverie')
        .is('annulee_at', null).gte('date_constat', lundi(aujourdhui));
      if (e2) throw e2;
      if (!(faites || []).length) {
        total += await envoyer(`laverie:${lundi(aujourdhui)}`, { type: 'registre_laverie', lien: '#/registre-laverie',
          titre: 'Laverie : vérification de la semaine', corps: 'Contrôlez les machines et signez le registre avant la fin de la semaine.' });
      }
    }
  }

  // Sécurité : un mois avant la date prévue, puis quand elle est passée.
  const [{ data: entrees, error: e3 }, { data: fiche, error: e4 }] = await Promise.all([
    supabase.from('registre_entrees').select('id,categorie,date_constat,date_prochaine,resultat,created_at,annulee_at').eq('camping_id', campingId).eq('registre', 'securite').is('annulee_at', null),
    supabase.from('registre_fiches').select('contenu').eq('camping_id', campingId).maybeSingle(),
  ]);
  if (e3 || e4) throw (e3 || e4);
  for (const c of etatControles(entrees || [], aujourdhui, fiche?.contenu?.non_concernes || [])) {
    if (c.etat !== 'bientot' && c.etat !== 'retard') continue;
    total += await envoyer(`securite:${c.entree_id}:${c.etat}`, { type: 'registre_securite', lien: '#/registre-securite',
      titre: c.etat === 'retard' ? `Vérification en retard : ${c.nom}` : `Vérification à prévoir : ${c.nom}`,
      corps: `Date prévue : ${c.prochaine.split('-').reverse().join('/')}.` });
  }

  // DUER : relecture un an après la dernière signature.
  const { data: v, error: e5 } = await supabase.from('duer_versions').select('id,signe_le').eq('camping_id', campingId).eq('statut', 'signee').order('signe_le', { ascending: false }).limit(1);
  if (e5) throw e5;
  if (v && v[0] && jourParis(new Date(v[0].signe_le)) <= decaler(aujourdhui, -365)) {
    total += await envoyer(`duer:${v[0].id}`, { type: 'registre_duer', lien: '#/duer', titre: 'DUER : relecture annuelle',
      corps: 'La dernière version signée a un an. Relisez-la et signez la mise à jour.' });
  }
  return total;
}

async function envoyerRappels(aujourdhui = jourParis()) {
  const { data, error } = await supabase.from('campings').select('id').eq('actif', true);
  if (error) throw error;
  let envoyes = 0; let erreurs = 0;
  for (const c of (data || [])) {
    try { envoyes += await rappelsCamping(c.id, aujourdhui); }
    catch (e) { erreurs += 1; console.error('[registres:rappels]', e.message); }
  }
  return { envoyes, erreurs };
}

// Filet si le cron ne tourne pas : une vérification par heure, en journée.
let derniereVerif = 0;
function verifierRappels() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hour12: false }).format(new Date()));
  if (h < 9 || h >= 19 || Date.now() - derniereVerif < 3600000) return;
  derniereVerif = Date.now();
  envoyerRappels().catch((e) => console.error('[registres:rappels]', e.message));
}

module.exports = { CATEGORIES, lundi, decaler, jourSemaine, estDate, semainesManquantes, etatControles, empreinte, contenuSigne, envoyerRappels, verifierRappels };
