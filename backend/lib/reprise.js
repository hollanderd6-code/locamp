// Soldes de reprise (db/22) : le solde d'un résident au démarrage sur Locamp.
//   montant > 0 : débiteur (le résident doit) ; montant < 0 : créditeur (avance).
// Ce n'est pas une facture (ni TVA, ni CA, ni journal fiscal). Un règlement
// rembourse d'abord une reprise débitrice : l'imputation est notée dans
// reglements.affectations sous la forme { reprise_id, montant }.
//
// Toutes les lectures tolèrent l'absence de la table (migration pas encore
// passée) : on renvoie alors « aucune reprise », sans casser l'écran.
const { supabase } = require('./supabase');

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

// Reprises d'un camping (ou de quelques résidents) : Map resident_id -> reprise.
async function lireReprises(campingId, residentIds) {
  let q = supabase.from('soldes_reprise').select('id,resident_id,montant,date_reprise,libelle')
    .eq('camping_id', campingId);
  if (Array.isArray(residentIds)) {
    if (!residentIds.length) return new Map();
    q = q.in('resident_id', residentIds);
  }
  const { data, error } = await q;
  if (error) {
    if (!/soldes_reprise/.test(error.message || '')) console.error('[reprise:lire]', error.message);
    return new Map();
  }
  return new Map((data || []).map((r) => [r.resident_id, { ...r, montant: r2(r.montant) }]));
}

// Part d'une liste de règlements imputée à chaque reprise : Map reprise_id -> montant.
function regleParReprise(reglements) {
  const m = new Map();
  for (const g of (reglements || [])) {
    for (const a of (g.affectations || [])) {
      if (a && a.reprise_id) m.set(a.reprise_id, r2((m.get(a.reprise_id) || 0) + Number(a.montant || 0)));
    }
  }
  return m;
}

// Reste dû sur la reprise débitrice d'un résident (0 s'il n'y en a pas).
async function resteReprise(campingId, residentId) {
  const reps = await lireReprises(campingId, [residentId]);
  const rep = reps.get(residentId);
  if (!rep || rep.montant <= 0) return { reprise: rep || null, reste: 0 };
  const { data: regs } = await supabase.from('reglements').select('affectations')
    .eq('camping_id', campingId).eq('resident_id', residentId);
  const deja = regleParReprise(regs).get(rep.id) || 0;
  return { reprise: rep, reste: r2(Math.max(0, rep.montant - deja)) };
}

module.exports = { lireReprises, regleParReprise, resteReprise };
