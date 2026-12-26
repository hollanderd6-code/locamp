// Variables des modèles de contrat : tout ce que Locamp sait déjà du résident,
// de son emplacement et du tarif qui lui est appliqué. Une variable s'écrit
// {{cle}} dans le modèle et est remplacée à la création du contrat.
const { resoudreFacturation, compositionFoyer } = require('./facturation');
const { nomResident } = require('./nom-resident');

// « Redevance ordure ménagère » -> « redevance_ordure_menagere »
function slug(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}
// Montant lisible, espaces ordinaires (les polices du PDF n'ont pas l'espace fine).
function eur(n) {
  const v = Math.round(Number(n || 0) * 100) / 100;
  const [e, c] = v.toFixed(2).split('.');
  return `${e.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')},${c} €`;
}
function dateFr(d) {
  if (!d) return '';
  const [y, m, j] = String(d).slice(0, 10).split('-');
  return y && m && j ? `${j}/${m}/${y}` : String(d);
}
// PU TTC d'une ligne de facturation (saisie TTC, ou HT + TVA).
function ttcLigne(l) {
  if (l.pu_ttc != null && l.pu_ttc !== '') return Number(l.pu_ttc);
  return Math.round(Number(l.pu_ht || 0) * (1 + Number(l.taux_tva || 0) / 100) * 100) / 100;
}

// Liste ordonnée { cle, libelle, valeur, groupe }. Sans résident (éditeur),
// les valeurs propres au résident sont vides mais les clés restent listées.
function variablesContrat({ camping = {}, parametres = {}, resident = null, emplacement = null, contrat = {} } = {}) {
  const out = [];
  const add = (groupe, cle, libelle, valeur) => {
    if (out.some((v) => v.cle === cle)) return;
    out.push({ groupe, cle, libelle, valeur: valeur == null ? '' : String(valeur) });
  };
  const r = resident || {};
  const e = emplacement || {};

  add('Locataire', 'civilite', 'Civilité', r.civilite);
  add('Locataire', 'nom', 'Nom', r.nom);
  add('Locataire', 'prenom', 'Prénom', r.prenom);
  add('Locataire', 'nom_complet', 'Civilité, prénom et nom (co-titulaire compris)', nomResident(r));
  add('Locataire', 'co_civilite', 'Civilité du co-titulaire', r.co_civilite);
  add('Locataire', 'co_nom', 'Nom du co-titulaire', r.co_nom);
  add('Locataire', 'co_prenom', 'Prénom du co-titulaire', r.co_prenom);
  add('Locataire', 'adresse', 'Adresse', [r.adresse, [r.adresse_cp, r.adresse_ville].filter(Boolean).join(' ')].filter(Boolean).join(', '));
  add('Locataire', 'telephone', 'Téléphone', r.telephone);
  add('Locataire', 'email', 'E-mail', r.email);
  add('Locataire', 'date_naissance', 'Date de naissance', dateFr(r.date_naissance));

  const foyer = resident ? compositionFoyer(r) : { adultes: '', enfants: '', animaux: '' };
  add('Foyer', 'adultes', 'Nombre d’adultes', foyer.adultes);
  add('Foyer', 'enfants', 'Enfants de moins de 7 ans', foyer.enfants);
  add('Foyer', 'animaux', 'Animaux', foyer.animaux);
  add('Foyer', 'personnes', 'Nombre de personnes', resident ? Number(foyer.adultes || 0) + Number(foyer.enfants || 0) : '');

  add('Emplacement', 'emplacement', 'N° d’emplacement', e.numero);
  add('Emplacement', 'secteur', 'Secteur', e.secteur);
  add('Emplacement', 'surface', 'Surface (m²)', e.meta && e.meta.surface);

  add('Contrat', 'numero_contrat', 'N° du contrat', contrat.numero);
  add('Contrat', 'date_debut', 'Début du contrat', dateFr(contrat.date_debut));
  add('Contrat', 'date_fin', 'Fin du contrat', dateFr(contrat.date_fin));
  add('Contrat', 'date_jour', 'Date du jour', dateFr(new Date().toISOString()));

  // Tarif appliqué : celui du résident, du modèle de son emplacement ou du camping.
  // Sans résident (éditeur), on montre le tarif du camping.
  const fact = resident
    ? resoudreFacturation({ ...r, emplacement_id: r.emplacement_id || e.id }, emplacement, parametres) || {}
    : (() => {
      const t = parametres.tarif_mensuel || {};
      return { loyer_mensuel: t.loyer, lignes: (t.lignes || []).map((l) => ({ ...l, taux_tva: t.tva })) };
    })();
  const loyer = Number(contrat.montant_mensuel) > 0 ? Number(contrat.montant_mensuel) : Number(fact.loyer_mensuel || 0);
  const lignes = (fact.lignes || []).filter((l) => l && l.designation);
  const totalLignes = lignes.reduce((s, l) => s + ttcLigne(l) * Number(l.quantite || 1), 0);
  add('Tarif', 'montant', 'Loyer mensuel', loyer ? eur(loyer) : '');
  add('Tarif', 'loyer_mensuel', 'Loyer mensuel', loyer ? eur(loyer) : '');
  add('Tarif', 'loyer_annuel', 'Loyer annuel (× 12)', loyer ? eur(loyer * 12) : '');
  add('Tarif', 'total_mensuel', 'Total mensuel (loyer + forfaits)', loyer || totalLignes ? eur(loyer + totalLignes) : '');
  // Les suppléments du foyer ont leurs propres variables (plus bas).
  const AUTO = ['Personne supplémentaire', 'Enfant de moins de 7 ans', 'Animal domestique'];
  for (const l of lignes) {
    if (AUTO.includes(l.designation)) continue;
    const cle = slug(l.designation);
    if (cle) add('Tarif', cle, l.designation, eur(ttcLigne(l) * Number(l.quantite || 1)));
  }
  // Suppléments du tarif du camping, même s'ils ne s'appliquent pas à ce foyer.
  const sup = (parametres.tarif_mensuel && parametres.tarif_mensuel.supplements) || {};
  if (Number(sup.adulte) > 0) add('Tarif', 'supplement_adulte', 'Supplément par adulte', eur(sup.adulte));
  if (Number(sup.enfant) > 0) add('Tarif', 'supplement_enfant', 'Supplément enfant', eur(sup.enfant));
  if (Number(sup.animal) > 0) add('Tarif', 'supplement_animal', 'Supplément animal', eur(sup.animal));

  const en = parametres.energie || {};
  // Prix unitaires : jusqu'à 4 décimales (0,2516 € le kWh).
  if (Number(en.prix_kwh) > 0) add('Tarif', 'prix_kwh', 'Prix du kWh', `${String(Number(en.prix_kwh)).replace('.', ',')} €`);
  if (Number(en.prix_m3_eau) > 0) add('Tarif', 'prix_m3', 'Prix du m³ d’eau', eur(en.prix_m3_eau));
  const ts = parametres.taxe_sejour || {};
  if (ts.actif && Number(ts.tarif_nuit_personne) > 0) add('Tarif', 'taxe_sejour', 'Taxe de séjour (par nuit et par personne)', eur(ts.tarif_nuit_personne));

  add('Camping', 'camping', 'Nom du camping', camping.raison_sociale || camping.nom);
  add('Camping', 'camping_adresse', 'Adresse du camping', camping.adresse);
  add('Camping', 'siret', 'SIRET', camping.siret);
  return out;
}

// { cle: valeur } pour mergeClauses
function contexteContrat(args) {
  const ctx = {};
  for (const v of variablesContrat(args)) ctx[v.cle] = v.valeur;
  return ctx;
}

module.exports = { variablesContrat, contexteContrat, slug, eur };
