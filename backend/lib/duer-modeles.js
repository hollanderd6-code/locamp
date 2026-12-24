// ============================================================
//  DUER : première version proposée pour chaque camping
//
//  Les faits propres à chaque terrain viennent de leurs sites (surface,
//  cours d'eau, vente de gaz, salle commune…). Les cotations et les actions
//  sont des PROPOSITIONS : chaque risque arrive « à vérifier », et le
//  document ne peut pas être signé tant qu'il en reste. Les mesures déjà
//  en place ne sont jamais supposées : c'est à l'employeur de les écrire.
//
//  Risque : [danger, situation, gravité 1-4, probabilité 1-4, action proposée]
// ============================================================
const U = {
  accueil: { nom: 'Accueil et administration', description: 'Accueil des résidents et des visiteurs, téléphone, encaissement, travail de bureau.', risques: [
    ['Agression verbale ou physique', 'Résident mécontent, impayé, conflit de voisinage, personne extérieure au camping', 3, 2, 'Définir la conduite à tenir et qui appeler ; éviter de recevoir seul une personne agressive ; noter chaque incident.'],
    ['Vol et manipulation d’espèces', 'Encaissement en espèces ou en chèques, transport à la banque', 3, 2, 'Limiter le fond de caisse, coffre fermé, varier les horaires des dépôts en banque.'],
    ['Travail sur écran et posture assise', 'Saisie, facturation, gestion des contrats', 2, 3, 'Régler siège et écran, éviter les reflets, faire des pauses régulières.'],
    ['Charge mentale et stress', 'Interruptions, urgences des résidents, périodes de facturation', 2, 3, 'Répartir les tâches, prévoir des plages sans accueil, faire un point régulier avec l’équipe.'],
    ['Chute de plain-pied', 'Sol mouillé, câbles, seuils et marches de l’accueil', 2, 2, 'Fixer les câbles, tapis antidérapant, signaler les marches, éclairage suffisant.'],
  ] },
  exterieur: { nom: 'Entretien des extérieurs et des arbres', description: 'Tonte, débroussaillage, taille, ramassage, entretien d’un terrain boisé.', risques: [
    ['Chute de branche ou d’arbre', 'Travail ou passage sous les arbres, surtout après un coup de vent', 4, 2, 'Faire contrôler les arbres par un professionnel, interdire l’accès en cas de vent fort, garder les rapports dans le registre de sécurité.'],
    ['Coupure et projection', 'Tondeuse, débroussailleuse, taille-haie, tronçonneuse', 4, 2, 'Lunettes ou visière, gants, chaussures de sécurité, pantalon anticoupure pour la tronçonneuse ; éloigner les personnes ; former à chaque machine.'],
    ['Bruit et vibrations', 'Utilisation prolongée des machines à moteur', 2, 3, 'Casque antibruit, alterner les tâches, entretenir et remplacer le matériel par des modèles moins bruyants.'],
    ['Chute de hauteur', 'Taille à l’échelle, travail depuis une remorque ou un toit', 4, 2, 'Utiliser une plateforme stable, jamais l’échelle comme poste de travail ; confier l’élagage en hauteur à une entreprise.'],
    ['Manutention et postures', 'Branches, sacs de déchets, matériel, conteneurs', 2, 3, 'Diable ou brouette, sacs peu remplis, travail à deux pour les charges lourdes.'],
    ['Chaleur, froid et intempéries', 'Travail dehors toute l’année, vagues de chaleur', 3, 3, 'Suivre la vigilance météo, décaler les horaires, eau fraîche et ombre à disposition, vêtements adaptés, reporter les travaux.'],
    ['Piqûres, morsures et végétaux', 'Tiques, guêpes, chenilles processionnaires, animaux des résidents', 3, 2, 'Vêtements couvrants, inspection après le travail, trousse de secours, connaître les personnes allergiques.'],
    ['Produits de jardin et carburant', 'Stockage et remplissage des réservoirs', 3, 2, 'Bidons étiquetés dans un local ventilé et fermé, remplissage moteur froid, gants, ne pas fumer.'],
  ] },
  technique: { nom: 'Maintenance et dépannage', description: 'Petites réparations, réseaux d’eau et d’électricité, barrière, bâtiments communs.', risques: [
    ['Électrisation ou électrocution', 'Intervention sur une borne, un coffret, un compteur ou un appareil', 4, 2, 'Réserver ces interventions à une personne habilitée ou à un électricien, couper et condamner avant d’intervenir, coffrets fermés à clé.'],
    ['Chute de hauteur', 'Éclairage, toitures, gouttières', 4, 2, 'Escabeau ou plateforme conforme, jamais seul, ne pas monter sur une toiture fragile.'],
    ['Outils portatifs', 'Perceuse, meuleuse, scie', 3, 2, 'Lunettes et gants adaptés, carters en place, matériel contrôlé et rangé.'],
    ['Eaux usées et agents biologiques', 'Débouchage, regards, réseau d’assainissement', 3, 2, 'Gants étanches, lunettes, lavage des mains, vaccinations à voir avec le médecin du travail ; ne jamais descendre dans une fosse.'],
    ['Écrasement par la barrière ou le portail', 'Dépannage ou passage pendant le mouvement', 3, 2, 'Couper l’alimentation avant d’intervenir, faire entretenir l’automatisme et conserver le rapport.'],
    ['Amiante, plomb, poussières', 'Perçage ou démolition dans un bâtiment ancien', 4, 1, 'Consulter les diagnostics avant travaux, arrêter en cas de doute, faire intervenir une entreprise certifiée.'],
    ['Travail isolé', 'Dépannage seul, tôt, tard ou hors saison', 3, 2, 'Téléphone chargé, prévenir de son départ et de son retour, pas de travail dangereux seul.'],
  ] },
  menage: { nom: 'Ménage, sanitaires et laverie', description: 'Nettoyage des sanitaires et locaux communs, entretien et vérification de la laverie.', risques: [
    ['Produits d’entretien', 'Détartrant, javel, désinfectants ; mélange de produits', 3, 2, 'Fiches de données de sécurité disponibles, ne jamais mélanger, gants et lunettes, produits moins nocifs, stockage fermé à clé.'],
    ['Glissade et chute', 'Sols mouillés des sanitaires et de la laverie', 2, 3, 'Chaussures antidérapantes, panneau de sol mouillé, nettoyer aux heures creuses.'],
    ['Gestes répétés et postures', 'Lavage des sols, sacs, linge', 2, 3, 'Matériel à manche réglable, chariot, alterner les tâches.'],
    ['Agents biologiques', 'Sanitaires, déchets, seringue abandonnée', 3, 2, 'Gants, pince et boîte pour objets piquants, lavage des mains, conduite à tenir affichée en cas de piqûre.'],
    ['Légionelles', 'Douches peu utilisées, eau chaude tiède, aérosols', 4, 1, 'Suivre la température de l’eau, purger les points peu utilisés, détartrer, faire analyser l’eau et classer les résultats.'],
    ['Machines de la laverie', 'Essorage, porte ouverte en marche, brûlure, eau au sol près de l’électricité', 3, 2, 'Vérification signée chaque semaine dans le registre, machine en défaut arrêtée, prises et sols contrôlés.'],
  ] },
  gaz: { nom: 'Vente et stockage des bouteilles de gaz', description: 'Réception, stockage, manutention et vente de bouteilles aux résidents.', risques: [
    ['Incendie ou explosion', 'Fuite, choc, stockage près d’une flamme ou d’une source de chaleur', 4, 2, 'Stockage extérieur ventilé, grillagé et fermé, loin des ouvertures et des avaloirs ; interdiction de fumer ; extincteur à proximité.'],
    ['Manutention de charges lourdes', 'Déchargement et livraison des bouteilles', 3, 3, 'Chariot à bouteilles, travail à deux, chaussures de sécurité, gants.'],
    ['Circulation du camion de livraison', 'Manœuvre et recul lors des livraisons', 3, 2, 'Zone de livraison dégagée, éloigner les piétons, protocole de sécurité signé avec le livreur.'],
  ] },
  deplacements: { nom: 'Déplacements et circulation sur le terrain', description: 'Déplacements à pied ou en véhicule dans le camping et à l’extérieur.', risques: [
    ['Heurt par un véhicule', 'Allées partagées entre voitures, piétons et enfants', 4, 2, 'Vitesse limitée et affichée, gilet visible, éclairage des allées, rappel aux résidents.'],
    ['Accident de la route', 'Banque, courses, fournisseurs', 4, 1, 'Véhicule entretenu, pas de téléphone au volant, temps de trajet suffisant.'],
    ['Chute de plain-pied', 'Racines, trous, verglas, feuilles mouillées, obscurité', 2, 3, 'Reboucher et signaler, saler en hiver, lampe et chaussures adaptées.'],
    ['Chien agressif', 'Passage sur les parcelles', 3, 2, 'Prévenir avant de passer, chiens attachés selon le règlement intérieur, ne pas entrer en cas de doute.'],
  ] },
  general: { nom: 'Ensemble du camping', description: 'Risques communs à tous les postes.', risques: [
    ['Incendie', 'Mobil-homes proches, installations électriques des résidents, barbecue, végétation sèche', 4, 2, 'Extincteurs vérifiés, accès des secours dégagés, consignes affichées, exercice régulier, suivi dans le registre de sécurité.'],
    ['Intervention d’entreprises extérieures', 'Travaux, livraison ou levage de mobil-homes, élagage', 4, 2, 'Visite préalable et plan de prévention si nécessaire, zone balisée, entreprise signataire du registre de sécurité.'],
    ['Secours insuffisants', 'Accident sans personne formée ou sans matériel', 3, 2, 'Trousse complète, numéros d’urgence affichés, former au moins une personne aux premiers secours.'],
    ['Nouvel arrivant ou saisonnier', 'Méconnaissance des lieux, des machines et des consignes', 3, 2, 'Accueil sécurité le premier jour, présentation des risques et du DUER, accompagnement au départ.'],
    ['Relations de travail', 'Désaccord, isolement, harcèlement', 3, 1, 'Personne à contacter identifiée, écoute rapide, affichage des coordonnées utiles.'],
  ] },
};
const avec = (unite, ajouts = [], description) => ({ ...unite, ...(description ? { description } : {}), risques: [...unite.risques, ...ajouts] });

const COURS_EAU = [
  ['Noyade', 'Entretien des berges et passage près des cours d’eau, sol glissant, nuit', 4, 2, 'Ne pas travailler seul au bord de l’eau, bottes antidérapantes, bouée de secours, signaler et protéger les passages dangereux.'],
  ['Inondation', 'Montée des eaux, terrain et installations électriques sous l’eau', 4, 2, 'Suivre Météo-France et Vigicrues, consigne d’évacuation écrite, coupure de l’électricité repérée, vérifier les prescriptions de la mairie.'],
];
const MOBILHOMES = { nom: 'Préparation et remise en état des mobil-homes loués', description: 'Ménage entre deux locations, états des lieux, petites réparations dans les mobil-homes en location.', risques: [
  ['Intoxication au monoxyde de carbone', 'Appareil à gaz mal réglé ou aération bouchée', 4, 2, 'Entretien annuel des appareils, aérations dégagées, détecteur de monoxyde, aérer avant d’entrer.'],
  ['Fuite de gaz', 'Changement de bouteille, flexible périmé', 4, 2, 'Contrôler la date des flexibles et le joint à chaque location, fermer la bouteille à chaque départ.'],
  ['Manutention de meubles et d’électroménager', 'Remplacement de literie, canapé, réfrigérateur dans un espace étroit', 3, 3, 'Travail à deux, sangles et diable, vider les meubles avant de les déplacer.'],
  ['Chute sur la terrasse ou les marches', 'Bois mouillé, marche instable', 2, 3, 'Contrôler marches et garde-corps à chaque état des lieux, réparer aussitôt, traitement antidérapant.'],
  ['Produits de nettoyage en espace réduit', 'Ménage complet, moisissures', 3, 2, 'Aérer, gants, masque pour les moisissures, pas de mélange de produits.'],
  ['Conflit lors d’un état des lieux', 'Désaccord sur la caution ou les dégâts', 3, 2, 'État des lieux signé avec photos, ne pas rester seul en cas de tension.'],
] };

const MODELES = {
  princes: { cle: 'princes', presentation: 'Camping 2 étoiles classé tourisme à Asnières-sur-Oise, à côté de l’abbaye de Royaumont. Terrain boisé de 2,5 hectares traversé par de nombreux cours d’eau. 74 emplacements : 63 mobil-homes, dont 56 en location, et 11 emplacements loisirs non desservis. Sanitaires chauffés de 100 m² accessibles aux personnes à mobilité réduite, laverie, vente de bouteilles de gaz, terrain fermé par une barrière.',
    unites: [U.accueil, avec(U.exterieur, [COURS_EAU[0]], 'Tonte, taille et entretien d’un terrain boisé de 2,5 hectares et des abords des cours d’eau.'), U.technique, U.menage, MOBILHOMES, U.gaz, U.deplacements, avec(U.general, [COURS_EAU[1]])] },
  grandsclos: { cle: 'grandsclos', presentation: 'Camping 2 étoiles classé loisirs à Asnières-sur-Oise, ouvert toute l’année. Terrain boisé de plus de 4,5 hectares dédié aux mobil-homes résidentiels, avec un espace pour les caravanes et camping-cars de passage. Électricité avec compteur individuel jusqu’à 45 ampères, sanitaires communs, salle commune animée par l’association des résidents, portail ou barrière en permanence.',
    unites: [U.accueil, avec(U.exterieur, [], 'Tonte, taille et entretien d’un terrain boisé de plus de 4,5 hectares, toute l’année.'),
      avec(U.technique, [['Déneigement et verglas', 'Camping ouvert tout l’hiver : allées, réseaux gelés', 2, 3, 'Stock de sel, chaussures à crampons, protéger les réseaux avant l’hiver.']]),
      { nom: 'Relevé des compteurs et passage sur les parcelles', description: 'Relevé des compteurs individuels et visites sur les parcelles résidentielles.', risques: [
        ['Contact électrique', 'Coffret ouvert ou abîmé, installation du résident modifiée, jusqu’à 45 ampères', 4, 2, 'Lire sans toucher aux raccordements, signaler et condamner un coffret abîmé, faire intervenir un électricien.'],
        ['Chien ou accueil hostile', 'Entrée sur une parcelle occupée', 3, 2, 'Annoncer la tournée, ne pas entrer si le chien est libre, renoncer en cas de tension.'],
        ['Chute et postures', 'Compteurs bas ou encombrés, terrain irrégulier', 2, 3, 'Accès dégagé demandé au résident, lampe, genouillère, chaussures adaptées.'],
      ] },
      U.menage, { nom: 'Salle commune et animations', description: 'Mise à disposition de la salle aux résidents et à leur association.', risques: [
        ['Incendie ou panique pendant une réunion', 'Issue encombrée, trop de monde, appareil de cuisson', 4, 1, 'Afficher le nombre maximal de personnes, issues dégagées, extincteur et éclairage de secours vérifiés.'],
        ['Manutention des tables et chaises', 'Installation et rangement', 2, 3, 'Chariot, rangement à hauteur, travail à deux.'],
        ['Bruit et tensions en soirée', 'Fin de soirée, alcool, voisinage', 2, 2, 'Convention écrite avec l’association, horaire de fin, personne joignable.'],
      ] }, U.gaz, U.deplacements, U.general] },
  standard: { cle: 'standard', presentation: '', unites: [U.accueil, U.exterieur, U.technique, U.menage, U.deplacements, U.general] },
};

// Le nom du camping seulement : les deux terrains partagent la même société.
function modelePour(camping = {}) {
  const nom = String(camping.nom || camping.raison_sociale || '').toLowerCase();
  if (/\bprinces\b/.test(nom)) return MODELES.princes;
  return /grands[\s-]*clos/.test(nom) ? MODELES.grandsclos : MODELES.standard;
}

let n = 0;
const idCourt = (p) => `${p}${Date.now().toString(36)}${(n += 1).toString(36)}`;
function duerInitial(camping) {
  const m = modelePour(camping);
  return {
    modele: m.cle, presentation: m.presentation, effectif: '', participants: '', penibilite: '',
    consultation: 'Le document unique est consultable à l’accueil du camping, aux heures d’ouverture, sur simple demande.',
    unites: m.unites.map((u) => ({ id: idCourt('u'), nom: u.nom, description: u.description,
      risques: u.risques.map(([danger, situation, gravite, probabilite, actions]) => ({ id: idCourt('r'), danger, situation, gravite, probabilite,
        mesures: '', actions, responsable: '', echeance: '', fait: false, a_verifier: true })) })),
  };
}

const niveau = (r) => { const c = (Number(r.gravite) || 1) * (Number(r.probabilite) || 1); return c >= 8 ? 'Élevé' : c >= 4 ? 'Moyen' : 'Faible'; };

// Contenu reçu du navigateur : champs connus seulement, tailles bornées.
const t = (v, max) => String(v ?? '').trim().slice(0, max);
const note = (v) => Math.min(4, Math.max(1, Math.round(Number(v)) || 1));
function nettoyerDuer(c = {}) {
  return {
    modele: t(c.modele, 30), presentation: t(c.presentation, 3000), effectif: t(c.effectif, 300), participants: t(c.participants, 1000),
    penibilite: t(c.penibilite, 3000), consultation: t(c.consultation, 1000),
    unites: (Array.isArray(c.unites) ? c.unites : []).slice(0, 40).map((u) => ({
      id: t(u.id, 40) || idCourt('u'), nom: t(u.nom, 150) || 'Poste sans nom', description: t(u.description, 1000),
      risques: (Array.isArray(u.risques) ? u.risques : []).slice(0, 80).map((r) => ({
        id: t(r.id, 40) || idCourt('r'), danger: t(r.danger, 200) || 'Risque à décrire', situation: t(r.situation, 1000), gravite: note(r.gravite), probabilite: note(r.probabilite),
        mesures: t(r.mesures, 1500), actions: t(r.actions, 1500), responsable: t(r.responsable, 150),
        echeance: /^\d{4}-\d{2}-\d{2}$/.test(r.echeance) ? r.echeance : '', fait: r.fait === true, a_verifier: r.a_verifier === true })) })),
  };
}
const aVerifier = (c) => (c.unites || []).reduce((s, u) => s + u.risques.filter((r) => r.a_verifier).length, 0);

module.exports = { duerInitial, nettoyerDuer, modelePour, niveau, aVerifier };
