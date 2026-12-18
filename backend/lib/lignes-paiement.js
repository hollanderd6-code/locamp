// ============================================================
//  Paiement d'une ligne précise d'une facture
//
//  Un résident peut payer la bouteille de gaz sans payer le loyer qui est
//  sur la même facture. L'affectation du règlement porte alors le détail :
//    { facture_id, montant, lignes: [{ index, montant }] }
//  `montant` reste la somme imputée à la facture : tout ce qui lit les
//  affectations au niveau facture (solde, statut, relances) est inchangé.
//
//  Ce qu'il reste dû sur chaque ligne :
//    TTC de la ligne − ce qui a été payé sur elle précisément
//    − sa part des paiements faits « sur la facture » sans précision,
//      répartis au prorata de ce qui restait sur chaque ligne.
//  Le même prorata sert à la TVA sur encaissements : une ligne payée seule
//  l'est à son taux exact ; le reste, au prorata de ce qui reste à payer.
// ============================================================
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

// TTC de chaque ligne, recalé pour que la somme tombe pile sur total_ttc.
function ttcLignes(f) {
  const lignes = (Array.isArray(f.lignes) ? f.lignes : []).map((l, index) => {
    const q = Number(l.quantite || 1);
    const taux = Number(l.taux_tva || 0);
    const ht = Number(l.montant_ht != null ? l.montant_ht : q * Number(l.pu_ht || 0));
    const ttc = l.pu_ttc != null && l.pu_ttc !== ''
      ? r2(q * Number(l.pu_ttc))
      : r2(ht + Math.round(ht * taux) / 100);
    return { index, designation: l.designation || `Ligne ${index + 1}`, taux, ttc };
  });
  const total = Number(f.total_ttc);
  if (lignes.length && Number.isFinite(total)) {
    const ecart = r2(total - lignes.reduce((s, l) => s + l.ttc, 0));
    if (Math.abs(ecart) > 0.004 && Math.abs(ecart) < 0.05 * lignes.length) {
      const der = lignes[lignes.length - 1];
      der.ttc = r2(der.ttc + ecart);
    }
  }
  return lignes;
}

// Affectations (de tous les règlements) qui touchent cette facture.
function affectationsDe(factureId, reglements) {
  const out = [];
  for (const g of (reglements || [])) {
    for (const a of (g.affectations || [])) if (a && a.facture_id === factureId) out.push(a);
  }
  return out;
}

/* État de chaque ligne : { index, designation, taux, ttc, explicite, reste }.
   `explicite` = payé sur cette ligne précisément ; `reste` tient compte aussi
   des paiements sans précision. */
function etatLignes(f, affs) {
  const lignes = ttcLignes(f);
  const expl = {};
  let global = 0;
  for (const a of (affs || [])) {
    if (Array.isArray(a.lignes) && a.lignes.length) {
      let somme = 0;
      for (const x of a.lignes) {
        expl[x.index] = r2((expl[x.index] || 0) + Number(x.montant || 0));
        somme += Number(x.montant || 0);
      }
      // Une affectation dont la somme des lignes est inférieure à son montant :
      // l'écart est traité comme un paiement sans précision.
      global += Math.max(0, Number(a.montant || 0) - somme);
    } else global += Number(a.montant || 0);
  }
  for (const l of lignes) l.explicite = r2(expl[l.index] || 0);
  const restants = lignes.map((l) => Math.max(0, l.ttc - l.explicite));
  const base = restants.reduce((s, v) => s + v, 0);
  lignes.forEach((l, i) => {
    const partGlobale = base > 0 ? global * (restants[i] / base) : 0;
    l.reste = r2(Math.max(0, restants[i] - partGlobale));
  });
  return lignes;
}

/* Poids par taux d'un paiement « sur la facture » sans précision : ce qui
   reste après les paiements ligne à ligne. Sans paiement ligne à ligne, c'est
   exactement la répartition de la facture (comportement d'origine). */
function poidsParTaux(f, affs) {
  const lignes = etatLignes(f, affs);
  const out = {};
  for (const l of lignes) out[l.taux] = (out[l.taux] || 0) + Math.max(0, l.ttc - l.explicite);
  if (!Object.values(out).some((v) => v > 0)) {
    for (const l of lignes) out[l.taux] = (out[l.taux] || 0) + l.ttc;
  }
  return out;
}

/* Contrôle d'une affectation ligne à ligne avant enregistrement.
   Renvoie un message d'erreur, ou null. */
function verifierLignes(f, a, affsExistantes) {
  if (!Array.isArray(a.lignes) || !a.lignes.length) return null;
  const etat = etatLignes(f, affsExistantes);
  let somme = 0;
  const vues = new Set();
  for (const x of a.lignes) {
    const l = etat.find((e) => e.index === Number(x.index));
    if (!l) return `Ligne introuvable sur la facture ${f.numero || ''}.`;
    if (vues.has(l.index)) return 'Une même ligne est indiquée deux fois.';
    vues.add(l.index);
    const m = Number(x.montant);
    if (!Number.isFinite(m) || m <= 0) return 'Montant de ligne invalide.';
    if (m > l.reste + 0.004) return `« ${l.designation} » : il reste ${l.reste.toFixed(2).replace('.', ',')} € à payer.`;
    somme += m;
  }
  if (Math.abs(r2(somme) - Number(a.montant)) > 0.004) return 'Le détail par ligne ne correspond pas au montant imputé à la facture.';
  return null;
}

module.exports = { ttcLignes, etatLignes, poidsParTaux, verifierLignes, affectationsDe };
