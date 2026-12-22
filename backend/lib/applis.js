// Bloc « Installez l'application » des e-mails d'invitation.
// Liens des stores surchargeables par variables d'environnement.
const LOCATAIRE = {
  ios: process.env.APPLI_LOCATAIRE_IOS_URL || 'https://apps.apple.com/fr/app/locamp-locataire/id6790809673',
  android: process.env.APPLI_LOCATAIRE_ANDROID_URL || 'https://play.google.com/store/apps/details?id=com.locamp.portail',
};
// Équipe et salariés : l'appli de gestion, jamais celle des locataires.
const GESTION = {
  ios: process.env.APPLI_GESTION_IOS_URL || 'https://apps.apple.com/fr/app/locamp-gestion/id6790808916',
  android: process.env.APPLI_GESTION_ANDROID_URL || 'https://play.google.com/store/apps/details?id=locamp.onrender.com',
};

function bloc({ ios, android }, nom, texte) {
  const btn = (url, txt) => `<a href="${url}" style="display:inline-block;margin:4px 8px 4px 0;padding:10px 16px;background:#fff;`
    + `color:#175243;border:1.5px solid #175243;border-radius:8px;text-decoration:none;font-weight:600">${txt}</a>`;
  const boutons = [ios ? btn(ios, 'Télécharger sur l’App Store (iPhone)') : '',
    android ? btn(android, 'Télécharger sur Google Play (Android)') : ''].join('');
  if (!boutons) return '';
  return `<div style="margin-top:22px;padding:16px 18px;background:#EAF3EE;border-radius:10px">`
    + `<p style="margin:0 0 6px;font-weight:700;color:#175243">📱 Installez l’application « ${nom} »</p>`
    + `<p style="margin:0 0 10px;font-size:14px;color:#333">${texte}</p>`
    + `<p style="margin:0">${boutons}</p></div>`;
}

const blocApplis = () => bloc(LOCATAIRE, 'Locamp Locataire',
  'Recevez une notification dès qu’une facture, un message ou un document à signer vous attend. '
  + 'Connectez-vous dans l’application avec votre adresse e-mail et le mot de passe de votre espace.');
const blocApplisGestion = () => bloc(GESTION, 'Locamp Gestion',
  'Connectez-vous dans l’application avec l’identifiant ci-dessus.');

module.exports = { blocApplis, blocApplisGestion };
