// ============================================================
//  Vente d'équipe « paiement plus tard » -> facture du résident
//
//  La vente devient une prestation de sa fiche (type « vente »), posée sur
//  son brouillon s'il en a un, sinon reprise à la prochaine facture. Si le
//  résident paie avant ou si la vente est annulée, elle en est retirée :
//  un article n'est jamais à la fois encaissé et facturé.
// ============================================================
const { supabase } = require('./supabase');
const { htDepuisTtc, ajouterPrestationsAuBrouillon, brouillonDuResident, retirerPrestationDuBrouillon } = require('./facturation');

const TVA_VENTES = 20;   // gaz, jetons… : taux normal (le reste du camping est à 10 %)

const jourParis = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

async function poserSurBrouillon(campingId, prestation) {
  try {
    const f = await brouillonDuResident(campingId, prestation.resident_id);
    if (f) await ajouterPrestationsAuBrouillon(campingId, f, [prestation]);
  } catch (e) { console.error('[ventes-facture:brouillon]', e.message); }
}

// Renvoie true si la vente ira sur la facture. Un échec laisse simplement la
// vente dans « Paiements à recevoir » : elle n'est jamais perdue.
async function porterSurFacture(campingId, vente) {
  // Colonne absente : db/29 pas encore exécutée.
  if (!vente || !('prestation_id' in vente) || !vente.resident_id || !(Number(vente.montant) > 0)) return false;
  let prestation = null;
  try {
    const ttc = Number(vente.montant);
    const { data, error } = await supabase.from('prestations').insert({
      camping_id: campingId, resident_id: vente.resident_id, type: 'vente', designation: vente.produit_nom,
      date_debut: jourParis(new Date(vente.created_at)), quantite: vente.quantite, taux_tva: TVA_VENTES,
      pu_ht: htDepuisTtc(vente.prix_unitaire, TVA_VENTES), montant_ht: htDepuisTtc(ttc, TVA_VENTES), montant_ttc: ttc,
      notes: 'Vente de l’équipe, paiement plus tard',
    }).select().single();
    if (error) throw error;
    prestation = data;
    const { error: errL } = await supabase.from('equipe_ventes').update({ prestation_id: prestation.id })
      .eq('camping_id', campingId).eq('id', vente.id);
    if (errL) throw errL;
  } catch (e) {
    console.error('[ventes-facture:porter]', e.message);
    // Sans lien avec la vente, la prestation serait facturée même une fois payée.
    if (prestation) await supabase.from('prestations').delete().eq('camping_id', campingId).eq('id', prestation.id);
    return false;
  }
  await poserSurBrouillon(campingId, prestation);
  return true;
}

// Retire la vente de la facture à venir. { ok: false } si elle est déjà facturée.
// `annulee` : la prestation retirée, à redonner à remettreSurFacture en cas d'échec ensuite.
async function retirerDeLaFacture(campingId, vente) {
  if (!vente.prestation_id) return { ok: true, annulee: null };
  const lire = () => supabase.from('prestations').select('id,statut')
    .eq('camping_id', campingId).eq('id', vente.prestation_id).maybeSingle();
  let { data: p, error } = await lire();
  if (error) throw error;
  if (p && p.statut === 'facturee') {
    await retirerPrestationDuBrouillon(campingId, p.id);
    ({ data: p, error } = await lire());
    if (error) throw error;
  }
  if (!p || p.statut === 'annulee') return { ok: true, annulee: null };
  if (p.statut !== 'en_cours') return { ok: false };
  const { data: annulee, error: errA } = await supabase.from('prestations')
    .update({ statut: 'annulee', updated_at: new Date().toISOString() })
    .eq('camping_id', campingId).eq('id', p.id).eq('statut', 'en_cours').select().maybeSingle();
  if (errA) throw errA;
  return annulee ? { ok: true, annulee } : { ok: false };   // reprise sur une facture entre-temps
}

async function remettreSurFacture(campingId, prestation) {
  if (!prestation) return;
  const { data, error } = await supabase.from('prestations')
    .update({ statut: 'en_cours', updated_at: new Date().toISOString() })
    .eq('camping_id', campingId).eq('id', prestation.id).eq('statut', 'annulee').select().maybeSingle();
  if (error) { console.error('[ventes-facture:remettre]', error.message); return; }
  if (data) await poserSurBrouillon(campingId, data);
}

// État de facturation de chaque vente liée : { [prestation_id]: { etat, numero } }
//   prevue : sera sur la prochaine facture ; brouillon : sur une facture en
//   préparation ; facturee : sur une facture émise (elle se règle avec elle).
async function etatsFacturation(campingId, ventes) {
  const ids = [...new Set(ventes.map((v) => v.prestation_id).filter(Boolean))];
  if (!ids.length) return {};
  const { data: ps, error } = await supabase.from('prestations').select('id,statut,facture_id')
    .eq('camping_id', campingId).in('id', ids);
  if (error) throw error;
  const fids = [...new Set((ps || []).map((p) => p.facture_id).filter(Boolean))];
  const factures = {};
  if (fids.length) {
    const { data: fs, error: errF } = await supabase.from('factures').select('id,statut,numero')
      .eq('camping_id', campingId).in('id', fids);
    if (errF) throw errF;
    (fs || []).forEach((f) => { factures[f.id] = f; });
  }
  const out = {};
  (ps || []).forEach((p) => {
    if (p.statut === 'en_cours') out[p.id] = { etat: 'prevue', numero: null };
    else if (p.statut === 'facturee') {
      const f = factures[p.facture_id];
      out[p.id] = f && f.statut === 'brouillon' ? { etat: 'brouillon', numero: null } : { etat: 'facturee', numero: f ? f.numero : null };
    }
  });
  return out;
}

// --- Facturation du mois pour tout le camping (factures émises d'un coup) ---

// Ventes à facturer : { [resident_id]: [prestation_id…] }
async function ventesAFacturer(campingId) {
  const { data, error } = await supabase.from('equipe_ventes').select('resident_id,prestation_id')
    .eq('camping_id', campingId).eq('mode_paiement', 'plus_tard').is('annulee_at', null).not('prestation_id', 'is', null);
  if (error) return {};   // db/21 ou db/29 absente : aucune vente liée
  const out = {};
  (data || []).forEach((v) => { if (v.resident_id) (out[v.resident_id] ||= []).push(v.prestation_id); });
  return out;
}

// Réserve ces prestations AVANT de créer la facture : une vente encaissée au
// même moment ne peut plus y entrer, une vente réservée ne peut plus être encaissée.
async function reserver(campingId, prestationIds) {
  const prises = [];
  for (const id of prestationIds || []) {
    const { data } = await supabase.from('prestations').update({ statut: 'facturee', updated_at: new Date().toISOString() })
      .eq('camping_id', campingId).eq('id', id).eq('statut', 'en_cours').select().maybeSingle();
    if (data) prises.push({ ...data });
  }
  return prises;
}

async function rattacher(campingId, prestations, factureId) {
  if (!prestations.length) return;
  const { error } = await supabase.from('prestations').update({ facture_id: factureId })
    .eq('camping_id', campingId).in('id', prestations.map((p) => p.id));
  if (error) console.error('[ventes-facture:rattacher]', error.message);
}

async function liberer(campingId, prestations) {
  if (!prestations.length) return;
  const { error } = await supabase.from('prestations').update({ statut: 'en_cours', facture_id: null })
    .eq('camping_id', campingId).in('id', prestations.map((p) => p.id));
  if (error) console.error('[ventes-facture:liberer]', error.message);
}

module.exports = { ventesAFacturer, reserver, rattacher, liberer, porterSurFacture, retirerDeLaFacture, remettreSurFacture, etatsFacturation, TVA_VENTES };
