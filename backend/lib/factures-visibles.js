// Quelles factures un locataire voit dans son espace.
// - Un brouillon (proforma) reste côté gestion : il peut encore changer.
// - Une facture d'un mois pas encore commencé n'apparaît qu'à partir du 1er de ce mois
//   (la facture de janvier préparée en décembre se voit le 1er janvier).
// - Une facture datée dans le futur n'apparaît qu'à sa date.
const { jourParis } = require('./fiscal');

function visibleAuLocataire(f, aujourdhui = jourParis()) {
  if (!f || f.statut === 'brouillon') return false;
  const mois = aujourdhui.slice(0, 7);
  const p = String(f.periode || '');
  if (/^\d{4}-\d{2}$/.test(p) && p > mois) return false;
  if (/^\d{4}$/.test(p) && p > aujourdhui.slice(0, 4)) return false;
  if (f.date_emission && String(f.date_emission).slice(0, 10) > aujourdhui) return false;
  return true;
}

module.exports = { visibleAuLocataire };
