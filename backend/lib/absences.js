// ============================================================
//  Absences déclarées (taxe de séjour)
//  Départ le 10, retour le 15 : absent les nuits du 10, 11, 12, 13 et 14,
//  soit 5 nuits — même convention que les séjours (le jour du retour, on
//  dort au camping). Chaque nuit compte dans le mois de sa date.
// ============================================================
const crypto = require('crypto');

const iso = (d) => d.toISOString().slice(0, 10);

function nuitsParMois(depart, retour) {
  const out = {};
  const d = new Date(depart + 'T00:00:00Z');
  const fin = new Date(retour + 'T00:00:00Z');
  if (!(d < fin)) return out;
  for (; d < fin; d.setUTCDate(d.getUTCDate() + 1)) {
    const m = iso(d).slice(0, 7);
    out[m] = (out[m] || 0) + 1;
  }
  return out;
}

function totalNuits(depart, retour) {
  return Object.values(nuitsParMois(depart, retour)).reduce((s, n) => s + n, 0);
}

function joursDuMois(periode) {
  const [y, m] = periode.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// Vérifie la saisie du résident. Renvoie un message d'erreur, ou null.
function verifierDeclaration({ date_depart, date_retour, signature_png }, aujourdHui = iso(new Date())) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(date_depart || '') || !re.test(date_retour || '')) return 'Indiquez la date de départ et la date de retour.';
  if (date_retour <= date_depart) return 'La date de retour doit être après la date de départ.';
  const n = totalNuits(date_depart, date_retour);
  if (n > 366) return 'Une déclaration couvre au plus un an.';
  const limite = new Date(aujourdHui + 'T00:00:00Z'); limite.setUTCFullYear(limite.getUTCFullYear() - 1);
  if (date_depart < iso(limite)) return 'Cette absence est trop ancienne pour être déclarée ici : contactez le camping.';
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature_png || '')) return 'La signature est obligatoire.';
  if (signature_png.length > 400000) return 'Signature trop lourde : effacez et signez à nouveau.';
  return null;
}

/* Nuits de taxe retirées en acceptant une absence.
   `actuelles(periode)` donne les nuits comptées aujourd'hui pour ce mois
   (saisie existante, sinon le mois entier). Renvoie les nouvelles valeurs
   à enregistrer dans foyer.nuits et, pour pouvoir annuler, ce qui a été
   retiré mois par mois. */
function appliquerAbsence(parMois, actuelles) {
  const nuits = {}; const ajustements = {};
  for (const [periode, absent] of Object.entries(parMois)) {
    const avant = actuelles(periode);
    const apres = Math.max(0, avant - absent);
    nuits[periode] = apres;
    ajustements[periode] = avant - apres;
  }
  return { nuits, ajustements };
}

function empreinteDeclaration(d) {
  return crypto.createHash('sha256').update(JSON.stringify({
    resident_id: d.resident_id, signataire: d.signataire, date_depart: d.date_depart, date_retour: d.date_retour,
    nuits: d.nuits, motif: d.motif || null, signe_le: d.signe_le, signature: d.signature_png,
  })).digest('hex');
}

module.exports = { nuitsParMois, totalNuits, joursDuMois, verifierDeclaration, appliquerAbsence, empreinteDeclaration };
