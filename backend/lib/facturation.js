const { supabase } = require('./supabase');
const { buildFacturePdf } = require('./pdf');
const { uploadDocument, downloadDocument, BUCKET } = require('./storage');
const { sendEmail } = require('./email');
const { nomResident } = require('./nom-resident');
const { inscrireFacture, chainageEnBase, jourParis } = require('./fiscal');

const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

function daysInMonth(y, m) { return new Date(y, m, 0).getDate(); }        // m : 1-12
// Ajoute n jours à une date 'YYYY-MM-DD' (UTC, sans dérive de fuseau).
function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function currentPeriode() { return new Date().toISOString().slice(0, 7); } // 'YYYY-MM'
function periodeLabel(p) { const [y, m] = p.split('-').map(Number); return `${MOIS[m - 1]} ${y}`; }

// La facture de PÉRIODE d'un résident (loyer du mois), par opposition à une
// facture manuelle qui porte la même période (électricité, prestation…).
// Une facture manuelle ne doit ni bloquer la facture du mois (loyer non
// facturé), ni, si elles sont plusieurs, provoquer un doublon.
// Les factures émises avant le marqueur « origine » sont reconnues à leurs
// libellés, que seule la facturation de période produit.
function estFactureDePeriode(f, periode) {
  const lignes = Array.isArray(f?.lignes) ? f.lignes : [];
  if (lignes.some((l) => l && l.origine === 'periodique')) return true;
  const label = periode ? periodeLabel(periode) : null;
  return lignes.some((l) => {
    const d = String(l?.designation || '');
    return d.startsWith('Loyer emplacement')
      || (label && (d.endsWith(`— ${label}`) || d.includes(`— ${label} (prorata`)));
  });
}

async function factureDePeriodeExistante(campingId, residentId, periode) {
  const { data, error } = await supabase.from('factures').select('id,numero,lignes')
    .eq('camping_id', campingId).eq('resident_id', residentId).eq('periode', periode)
    .neq('statut', 'avoir').neq('statut', 'annulee');
  if (error) throw error;
  return (data || []).find((f) => estFactureDePeriode(f, periode)) || null;
}

// Calcule montant_ht par ligne + totaux HT/TVA/TTC (arrondi 2 décimales).
// Conserve les champs de période (date_debut/date_fin) et déduit les nuits.
// HT dérivé d'un prix TTC : HT = TTC / (1 + taux/100)
function htDepuisTtc(ttc, taux) {
  const t = Number(taux || 0);
  return Math.round((Number(ttc || 0) / (1 + t / 100)) * 100) / 100;
}

function computeTotals(lignes) {
  let ht = 0, tva = 0;
  const out = (lignes || []).map((l) => {
    const q = Number(l.quantite || 1);
    const taux = Number(l.taux_tva || 0);
    // Saisie TTC prioritaire. On calcule d'abord le TOTAL TTC de la ligne
    // (quantité × PU TTC), PUIS on en déduit le HT. Ne JAMAIS arrondir le PU HT
    // avant de multiplier : sur un petit PU (0,39 €/kWh -> 0,35 arrondi) on perdrait
    // 0,005 €/unité × quantité (100 kWh -> 39,00 € et non 38,50 €).
    const hasTtc = l.pu_ttc !== undefined && l.pu_ttc !== null && l.pu_ttc !== '';
    let pu, mHt, mTva;
    if (hasTtc) {
      const mTtc = Math.round(q * Number(l.pu_ttc) * 100) / 100;
      mHt = htDepuisTtc(mTtc, taux);
      mTva = Math.round((mTtc - mHt) * 100) / 100;   // TVA = TTC - HT : la ligne retombe pile sur le TTC saisi
      pu = q ? Math.round((mHt / q) * 100) / 100 : mHt; // PU HT indicatif (affichage)
    } else {
      pu = Number(l.pu_ht || 0);
      mHt = Math.round(q * pu * 100) / 100;
      mTva = Math.round(mHt * taux) / 100;
    }
    ht += mHt;
    tva += mTva;
    let nuits = l.nuits != null && l.nuits !== '' ? Number(l.nuits) : null;
    if (nuits == null && l.date_debut && l.date_fin) {
      const d = Math.round((new Date(l.date_fin) - new Date(l.date_debut)) / 86400000);
      nuits = d > 0 ? d : null;
    }
    return {
      designation: l.designation, quantite: q, pu_ht: pu, taux_tva: taux, montant_ht: mHt,
      // On conserve le PU TTC source sur les lignes saisies en TTC : un ré-enregistrement
      // du brouillon repart du TTC exact (et non du PU HT arrondi) -> pas de dérive.
      ...(hasTtc ? { pu_ttc: Math.round(Number(l.pu_ttc) * 10000) / 10000 } : {}),
      date_debut: l.date_debut || null, date_fin: l.date_fin || null, nuits,
      // Marqueur interne des lignes produites par la facturation de période
      // (loyer, lignes récurrentes, taxe de séjour) : distingue la facture
      // du mois d'une facture manuelle portant la même période.
      ...(l.origine === 'periodique' ? { origine: 'periodique' } : {}),
      // Ligne reprise d'une prestation (charge de compteur, vente…) : permet de
      // la retirer du brouillon si le relevé est corrigé ou supprimé.
      ...(l.prestation_id ? { prestation_id: l.prestation_id } : {}),
      // Vente de marchandise (gaz, épicerie…) : sert à la « nature de l'opération ».
      ...(l.vente ? { vente: true } : {}),
    };
  });
  ht = Math.round(ht * 100) / 100;
  tva = Math.round(tva * 100) / 100;
  return { lignes: out, total_ht: ht, total_tva: tva, total_ttc: Math.round((ht + tva) * 100) / 100 };
}

// Construit les lignes de facture d'un résident pour une période.
//
// Les MONTANTS (loyer + lignes récurrentes) viennent de resident.facturation :
// c'est la configuration vivante, modifiable à tout moment (révision de tarif).
// Le CONTRAT (optionnel) ne sert qu'aux DATES de présence, pour le prorata d'un
// mois partiel (entrée/sortie). Sans contrat -> mois entier, résident facturable.
function buildLignes(contrat, resident, periode, parametres) {
  const fa = (resident && resident.facturation) || {};
  if (fa.periodicite === 'annuel') return buildLignesAnnuel(resident, periode, parametres);
  const [y, m] = periode.split('-').map(Number);
  const dim = daysInMonth(y, m);
  const start = `${periode}-01`;
  const end = `${periode}-${String(dim).padStart(2, '0')}`;
  const c = contrat || {};
  const fact = (resident && resident.facturation) || {};

  let first = 1, last = dim;
  if (c.date_debut && c.date_debut > start && c.date_debut <= end) first = Number(c.date_debut.slice(8, 10));
  if (c.date_fin && c.date_fin >= start && c.date_fin < end) last = Number(c.date_fin.slice(8, 10));
  const activeDays = last - first + 1;
  const factor = (activeDays > 0 && activeDays < dim) ? activeDays / dim : 1;

  const lignes = [];
  const dDebut = `${periode}-${String(first).padStart(2, '0')}`;
  // Convention hôtelière : « Au » = jour de DÉPART (entrée + nuits), pas le dernier
  // jour de présence. Un mois complet va donc du 01/09 au 01/10 (30 nuits).
  const dFin = addDays(dDebut, activeDays);
  // Loyer : configuré sur le résident ; repli sur le contrat pour les fiches pas encore migrées.
  const loyer = Number(fact.loyer_mensuel != null ? fact.loyer_mensuel : (c.montant_mensuel || 0));
  const tvaLoyer = Number(fact.loyer_tva != null ? fact.loyer_tva : (parametres?.facturation?.tva_taux_loyer || 0));
  const loyerProrata = fact.loyer_prorata !== false;   // prorata par défaut
  if (loyer > 0) {
    const proratise = loyerProrata && factor < 1;
    const montant = proratise ? Math.round(loyer * factor * 100) / 100 : Math.round(loyer * 100) / 100;
    lignes.push({
      designation: proratise
        ? `Loyer emplacement — ${periodeLabel(periode)} (prorata ${activeDays}/${dim} j)`
        : `Loyer emplacement — ${periodeLabel(periode)}`,
      date_debut: dDebut, date_fin: dFin, nuits: activeDays,
      quantite: 1, pu_ttc: montant, taux_tva: tvaLoyer,   // loyer saisi TTC -> HT dérivé
      origine: 'periodique',
    });
  }

  // --- Lignes récurrentes du contrat ("montant type" du résident) ---
  // Saisies une fois sur le contrat, reprises à chaque facturation mensuelle.
  // prorata:true -> ajustées au nombre de jours de présence, comme le loyer.
  for (const r of (fact.lignes || c.lignes_recurrentes || [])) {
    const pu = Number(r.pu_ttc || 0);
    if (!r.designation || pu === 0) continue;
    const auProrata = r.prorata === true && factor < 1;
    const montant = auProrata ? Math.round(pu * factor * 100) / 100 : Math.round(pu * 100) / 100;
    if (montant === 0) continue;
    lignes.push({
      designation: auProrata
        ? `${r.designation} — ${periodeLabel(periode)} (prorata ${activeDays}/${dim} j)`
        : `${r.designation} — ${periodeLabel(periode)}`,
      date_debut: dDebut, date_fin: dFin, nuits: activeDays,
      quantite: Number(r.quantite || 1),
      pu_ttc: montant,
      taux_tva: Number(r.taux_tva || 0),
      origine: 'periodique',
    });
  }

  const ts = parametres?.taxe_sejour;
  if (ts && ts.actif && Number(ts.tarif_nuit_personne) > 0) {
    const { personnes, nuits } = taxeSejourResident(resident, periode, activeDays);
    const montant = Math.round(Number(ts.tarif_nuit_personne) * personnes * nuits * 100) / 100;
    if (montant > 0) {
      lignes.push({
        designation: `Taxe de séjour (${personnes} pers. × ${nuits} nuits)`,
        date_debut: dDebut, date_fin: dFin, nuits,
        quantite: 1, pu_ht: montant, taux_tva: 0,
        origine: 'periodique',
      });
    }
  }
  return lignes;
}

// Forfait ANNUEL (tarif propre au résident) : facturé une seule fois par an,
// le mois choisi (facturation.mois_annuel, 1-12), pour les 12 mois qui
// suivent. Les autres mois, rien. Pas de prorata. La taxe de séjour de
// l'année y est jointe (adultes × nuits des 12 mois).
function buildLignesAnnuel(resident, periode, parametres) {
  const fact = resident.facturation || {};
  const [y, m] = periode.split('-').map(Number);
  const moisAnnuel = Math.min(12, Math.max(1, Number(fact.mois_annuel) || 1));
  if (m !== moisAnnuel) return [];
  const debut = `${periode}-01`;
  const fin = `${y + 1}-${String(m).padStart(2, '0')}-01`;
  const nuits = Math.round((new Date(fin) - new Date(debut)) / 86400000);
  const finLabel = periodeLabel(m === 1 ? `${y}-12` : `${y + 1}-${String(m - 1).padStart(2, '0')}`);
  const plage = `${periodeLabel(periode)} à ${finLabel}`;
  const lignes = [];
  const loyer = Number(fact.loyer_mensuel || 0);
  if (loyer > 0) {
    lignes.push({ designation: `Forfait annuel — ${plage}`, date_debut: debut, date_fin: fin, nuits,
      quantite: 1, pu_ttc: Math.round(loyer * 100) / 100, taux_tva: Number(fact.loyer_tva || 0), origine: 'periodique' });
  }
  for (const r of (fact.lignes || [])) {
    const pu = Number(r.pu_ttc || 0);
    if (!r.designation || pu === 0) continue;
    lignes.push({ designation: `${r.designation} — ${plage}`, date_debut: debut, date_fin: fin, nuits,
      quantite: Number(r.quantite || 1), pu_ttc: Math.round(pu * 100) / 100, taux_tva: Number(r.taux_tva || 0), origine: 'periodique' });
  }
  const ts = parametres?.taxe_sejour;
  if (lignes.length && ts && ts.actif && Number(ts.tarif_nuit_personne) > 0) {
    const { personnes } = taxeSejourResident(resident, periode, nuits);
    const montant = Math.round(Number(ts.tarif_nuit_personne) * personnes * nuits * 100) / 100;
    if (montant > 0) {
      lignes.push({ designation: `Taxe de séjour (${personnes} pers. × ${nuits} nuits)`, date_debut: debut, date_fin: fin, nuits,
        quantite: 1, pu_ht: montant, taux_tva: 0, origine: 'periodique' });
    }
  }
  return lignes;
}

// Taxe de séjour d'un résident pour un mois : personnes = adultes du foyer
// (les mineurs en sont exonérés) ; nuits = jours de présence du mois, sauf si
// un nombre a été saisi pour ce mois (foyer.nuits['AAAA-MM'], absence).
function taxeSejourResident(resident, periode, joursPresence) {
  const f = (resident && resident.foyer) || {};
  const occ = f.adultes ?? f.occupants ?? f.personnes ?? 1;
  const personnes = Math.max(1, Math.floor(Number(occ)) || 1);
  const saisi = f.nuits && f.nuits[periode];
  const n = Math.floor(Number(saisi));
  const nuits = saisi != null && saisi !== '' && Number.isFinite(n) && n >= 0 ? Math.min(n, joursPresence) : joursPresence;
  return { personnes, nuits };
}

// Composition du foyer utile au tarif : adultes (1 au moins), enfants de
// moins de 7 ans, animaux. Stockée dans residents.foyer.
function compositionFoyer(resident) {
  const f = (resident && resident.foyer) || {};
  const n = (v, min) => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x >= min ? Math.min(x, 20) : min; };
  return { adultes: n(f.adultes, 1), enfants: n(f.enfants, 0), animaux: n(f.animaux, 0) };
}

// Tarif du camping (parametres.tarif_mensuel), appliqué à chaque résident
// d'un emplacement : loyer pour une personne, lignes fixes, puis suppléments
// selon le foyer (adulte au-delà du premier, enfant, animal). Prix TTC.
// Loyer propre à une parcelle (« Loyer de base » de l'emplacement), s'il y en a un.
function loyerParcelle(emplacement) {
  const v = Number(emplacement && emplacement.loyer_base);
  return v > 0 ? Math.round(v * 100) / 100 : 0;
}

// Le loyer de la parcelle, s'il est renseigné, remplace le « prix de la
// parcelle » du tarif ; forfaits et suppléments restent ceux du tarif.
function facturationDepuisTarif(tarif, resident, emplacement = null) {
  const parcelle = loyerParcelle(emplacement);
  if (parcelle > 0 && !(tarif && tarif.actif)) {
    // Pas de tarif du camping actif : le loyer de la parcelle seul (TVA hébergement 10 %).
    const tva = tarif && tarif.tva != null && tarif.tva !== '' ? Number(tarif.tva) : 10;
    return { loyer_mensuel: parcelle, loyer_tva: tva, loyer_prorata: true, lignes: [], _tarif_camping: true, _loyer_parcelle: true };
  }
  if (!tarif || !tarif.actif || !(parcelle > 0 || Number(tarif.loyer) > 0)) return null;
  const tva = Number(tarif.tva || 0);
  const foyer = compositionFoyer(resident);
  // Ligne « par personne et par mois » (ex. provision d'eau) : × chaque occupant, enfants compris.
  const personnes = foyer.adultes + foyer.enfants;
  const lignes = (Array.isArray(tarif.lignes) ? tarif.lignes : [])
    .filter((l) => l && l.designation && Number(l.pu_ttc) > 0)
    .map((l) => ({ designation: l.designation, quantite: l.par_personne ? personnes : 1, pu_ttc: Number(l.pu_ttc), taux_tva: tva, prorata: true }));
  const s = tarif.supplements || {};
  const sup = [
    ['Personne supplémentaire', Number(s.adulte), foyer.adultes - 1],
    ['Enfant de moins de 7 ans', Number(s.enfant), foyer.enfants],
    ['Animal domestique', Number(s.animal), foyer.animaux],
  ];
  for (const [designation, pu, q] of sup) {
    if (pu > 0 && q > 0) lignes.push({ designation, quantite: q, pu_ttc: pu, taux_tva: tva, prorata: true });
  }
  return {
    loyer_mensuel: parcelle > 0 ? parcelle : Number(tarif.loyer), loyer_tva: tva, loyer_prorata: true, lignes,
    _tarif_camping: true, ...(parcelle > 0 ? { _loyer_parcelle: true } : {}),
  };
}

// Résout la configuration de facturation applicable à un résident, dans l'ordre :
//   1. config PROPRE du résident (tarif négocié) si elle porte un loyer ou des lignes ;
//   2. sinon le MODÈLE de facturation rattaché à son emplacement
//      (parametres.factures_types[], référencé par emplacement.meta.facture_type_id) — live ;
//   3. sinon le TARIF DU CAMPING (parametres.tarif_mensuel) s'il a un emplacement,
//      avec le loyer propre de la parcelle (emplacement.loyer_base) s'il existe ;
//   4. sinon rien : buildLignes retombera sur le contrat.
function resoudreFacturation(resident, emplacement, parametres) {
  const own = (resident && resident.facturation) || {};
  const aOwn = Number(own.loyer_mensuel || 0) > 0 || (own.lignes || []).length > 0;
  if (aOwn) return own;
  const typeId = emplacement && emplacement.meta && emplacement.meta.facture_type_id;
  if (typeId) {
    const t = ((parametres && parametres.factures_types) || []).find((x) => x && x.id === typeId);
    if (t) {
      return {
        loyer_mensuel: Number(t.loyer_mensuel || 0),
        loyer_tva: Number(t.loyer_tva || 0),
        loyer_prorata: t.loyer_prorata !== false,
        lignes: Array.isArray(t.lignes) ? t.lignes : [],
        _modele_id: t.id, _modele_nom: t.nom,
      };
    }
  }
  if (resident && resident.emplacement_id) {
    const parTarif = facturationDepuisTarif(parametres && parametres.tarif_mensuel, resident, emplacement);
    if (parTarif) return parTarif;
  }
  return own;
}

// Numéro de facture atomique et continu : F-AAAA-NNNNN
async function nextNumeroFacture(campingId) {
  const year = new Date().getFullYear();
  const { data, error } = await supabase.rpc('next_compteur', { p_camping: campingId, p_cle: `facture:${year}` });
  if (error) throw error;
  const seq = Array.isArray(data) ? data[0] : data;
  return `F-${year}-${String(seq).padStart(5, '0')}`;
}

// Génère le PDF d'une facture, l'archive, met à jour pdf_path.
// Génère un PDF proforma (aucune écriture en base facture) et renvoie son chemin de stockage.
async function genererProformaPdf(campingId, residentId, lignes) {
  const t = computeTotals(lignes);
  const [camping, resident] = await Promise.all([
    supabase.from('campings').select('nom,raison_sociale,adresse,email,telephone,siret,tva,parametres,logo_path').eq('id', campingId).maybeSingle(),
    supabase.from('residents').select('*').eq('id', residentId).maybeSingle(),
  ]);
  const campData = camping.data || {};
  const resData = resident.data || {};
  if (resData.emplacement_id) {
    const { data: emp } = await supabase.from('emplacements').select('numero').eq('id', resData.emplacement_id).maybeSingle();
    if (emp) resData.emplacement = emp.numero;
  }
  if (campData.logo_path) {
    try { campData.logo = await downloadDocument(campData.logo_path); }
    catch (e) { console.error('[pdf logo]', e.message); }
  }
  const facture = {
    proforma: true, numero: null, date_emission: new Date().toISOString().slice(0, 10),
    lignes: t.lignes, total_ht: t.total_ht, total_tva: t.total_tva, total_ttc: t.total_ttc, statut: 'emise',
  };
  const pdf = await buildFacturePdf({ camping: campData, resident: resData, facture });
  const path = `proformas/${campingId}/${residentId}.pdf`;
  const { error: upErr } = await supabase.storage.from(BUCKET)
    .upload(path, pdf, { contentType: 'application/pdf', upsert: true });
  if (upErr) throw upErr;
  return path;
}

// Libellés par défaut des modes de règlement (surchargés par moyens_paiement si défini).
const LIB_MODE = { espece: 'Espèces', cheque: 'Chèque', virement: 'Virement', tpe: 'Carte bancaire', stripe: 'Paiement en ligne', ancv: 'ANCV' };

// Récupère le détail de paiement d'une facture (pour la mention d'acquit sur le PDF).
// Renvoie { regle, reste, acquittee, lignes:[{date,label,montant}] } ou null.
async function construirePaiement(campingId, facture) {
  try {
    if (!facture || !facture.id || facture.proforma) return null;
    if (['avoir', 'annulee'].includes(facture.statut)) return null;
    const ttc = Number(facture.total_ttc || 0);
    if (ttc <= 0) return null;
    const { data: regs } = await supabase.from('reglements')
      .select('mode,montant,date_reglement,affectations')
      .eq('camping_id', campingId)
      .contains('affectations', [{ facture_id: facture.id }]);
    if (!regs || !regs.length) return null;
    const { data: moyens } = await supabase.from('moyens_paiement').select('code,libelle').eq('camping_id', campingId);
    const lib = { ...LIB_MODE };
    (moyens || []).forEach((m) => { if (m.libelle) lib[m.code] = m.libelle; });
    let regle = 0; const lignes = [];
    for (const r of regs) {
      const aff = (r.affectations || []).find((a) => a.facture_id === facture.id);
      const m = Math.round(Number((aff && aff.montant) || 0) * 100) / 100;
      if (m <= 0) continue;
      regle += m;
      lignes.push({ date: r.date_reglement, label: lib[r.mode] || r.mode, montant: m });
    }
    regle = Math.round(regle * 100) / 100;
    lignes.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const reste = Math.round((ttc - regle) * 100) / 100;
    return { regle, reste, acquittee: reste <= 0.004 && regle > 0, lignes };
  } catch (e) { console.error('[paiement pdf]', e.message); return null; }
}

async function genererPdfFacture(campingId, facture) {
  const [camping, resident] = await Promise.all([
    supabase.from('campings').select('nom,raison_sociale,adresse,email,telephone,siret,tva,parametres,logo_path').eq('id', campingId).maybeSingle(),
    facture.resident_id
      // '*' : les champs entreprise (raison sociale, SIRET, TVA, ville) changent la facture
      ? supabase.from('residents').select('*').eq('id', facture.resident_id).maybeSingle()
      : Promise.resolve({ data: {} }),
  ]);
  const campData = camping.data || {};
  const resData = resident.data || {};
  if (resData.emplacement_id) {
    const { data: emp } = await supabase.from('emplacements').select('numero').eq('id', resData.emplacement_id).maybeSingle();
    if (emp) resData.emplacement = emp.numero;
  }
  if (campData.logo_path) {
    try { campData.logo = await downloadDocument(campData.logo_path); }
    catch (e) { console.error('[pdf logo]', e.message); }
  }
  const paiement = await construirePaiement(campingId, facture);
  // Un brouillon s'imprime en PROFORMA (pas de n° comptable, mention « ne vaut pas facture »).
  const pdf = await buildFacturePdf({
    camping: campData, resident: resData,
    facture: { ...facture, paiement, proforma: facture.statut === 'brouillon' },
  });
  const path = `factures/${campingId}/${facture.id}.pdf`;
  const { error: upErr } = await supabase.storage.from(BUCKET)
    .upload(path, pdf, { contentType: 'application/pdf', upsert: true });
  if (upErr) throw upErr;
  await supabase.from('factures').update({ pdf_path: path }).eq('id', facture.id);
  return path;
}

// Envoie une facture par e-mail au résident (PDF en pièce jointe).
// Idempotent : ne renvoie pas si déjà envoyée, sauf force:true.
async function envoyerFactureEmail(campingId, factureId, { force = false } = {}) {
  const { data: facture } = await supabase.from('factures').select('*')
    .eq('camping_id', campingId).eq('id', factureId).maybeSingle();
  if (!facture) return { error: 'introuvable' };
  if (['avoir', 'annulee'].includes(facture.statut)) return { skipped: 'statut' };
  if (!force && facture.email_envoye_at) return { skipped: 'deja_envoye' };

  const [campR, resR] = await Promise.all([
    supabase.from('campings').select('nom,raison_sociale,email,parametres').eq('id', campingId).maybeSingle(),
    facture.resident_id
      ? supabase.from('residents').select('*').eq('id', facture.resident_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const camping = campR.data || {};
  const resident = resR.data;
  if (!resident?.email) return { skipped: 'sans_email' };

  const path = facture.pdf_path || await genererPdfFacture(campingId, facture);
  const buffer = await downloadDocument(path);

  const nomCamping = camping.nom || camping.raison_sociale || 'Votre camping';
  const fparams = (camping.parametres && camping.parametres.facturation) || {};
  const sender = fparams.email ? { email: fparams.email, name: nomCamping } : { name: nomCamping };
  const periode = facture.periode ? periodeLabel(facture.periode) : null;

  const subject = `Votre facture ${facture.numero}${periode ? ' — ' + periode : ''}`;
  const html = `<p>Bonjour ${nomResident(resident, { civilite: false })},</p>`
    + `<p>Veuillez trouver ci-joint votre facture <b>${facture.numero}</b>${periode ? ` (${periode})` : ''} `
    + `d'un montant de <b>${Number(facture.total_ttc).toFixed(2)} €</b>.</p>`
    + (fparams.message_email ? `<p>${fparams.message_email}</p>` : '')
    + `<p>Cordialement,<br>${nomCamping}</p>`;

  const out = await sendEmail({
    to: resident.email, subject, html, sender,
    attachments: [{ name: `${facture.numero}.pdf`, content: buffer }],
  });
  if (out.skipped) return { skipped: 'email_non_configure' };

  await supabase.from('factures').update({ email_envoye_at: new Date().toISOString() }).eq('id', factureId);
  return { sent: true, to: resident.email };
}

// Crée une facture à partir de lignes déjà prêtes. Renvoie la facture (avec PDF).
async function creerFacture({ campingId, resident_id, contrat_id, periode, lignes, statut = 'emise', avoir_de = null, req = null }) {
  const t = computeTotals(lignes);
  const brouillon = statut === 'brouillon';
  // Un brouillon ne consomme AUCUN numéro de la séquence fiscale (la numérotation
  // doit rester continue) : il porte un numéro provisoire jusqu'à son émission.
  const numero = brouillon
    ? `PROFORMA-${require('crypto').randomUUID().slice(0, 8)}`
    : await nextNumeroFacture(campingId);
  const nouvelle = {
    camping_id: campingId, resident_id: resident_id || null, contrat_id: contrat_id || null,
    numero, periode: periode || null, date_emission: jourParis(),
    lignes: t.lignes, total_ht: t.total_ht, total_tva: t.total_tva, total_ttc: t.total_ttc,
    statut, avoir_de,
  };
  // emis_par (db/16) : l'auteur que le trigger de chaînage inscrit au journal fiscal
  if (!brouillon && req?.user?.uid && await chainageEnBase()) nouvelle.emis_par = req.user.uid;
  const { data: facture, error } = await supabase.from('factures').insert(nouvelle).select().single();
  if (error) throw error;

  // Un brouillon reste hors chaîne fiscale, sans e-mail ni notification :
  // rien n'est définitif tant qu'il n'est pas émis.
  if (brouillon) {
    await genererPdfFacture(campingId, facture).catch((e) => console.error('[pdf brouillon]', e.message));
    return facture;
  }

  // Inaltérabilité (art. 286-I-3° bis du CGI) : la facture entre dans la chaîne fiscale.
  await inscrireFacture(campingId, facture, req);

  // Auto-lettrage : consomme le crédit d'avance du résident sur ses factures impayées
  // (dont celle-ci). Sans effet sur la chaîne fiscale. Avant le PDF pour qu'il reflète l'acquit.
  if (facture.statut === 'emise' && !avoir_de && resident_id) {
    try { await require('./lettrage').appliquerCredit(campingId, resident_id); }
    catch (e) { console.error('[auto-lettrage]', e.message); }
  }

  await genererPdfFacture(campingId, facture).catch((e) => console.error('[pdf facture]', e.message));

  // Notification in-app portail : nouvelle facture (pas les avoirs) — best-effort.
  if (facture.statut === 'emise' && !avoir_de && resident_id) {
    Promise.resolve().then(async () => {
      const { creerNotifResident } = require('./notifications');
      const reste = Math.round((Number(facture.total_ttc) || 0) * 100) / 100;
      await creerNotifResident(campingId, resident_id, {
        type: 'nouvelle_facture',
        titre: `Nouvelle facture ${facture.numero}`,
        corps: `Montant : ${reste.toFixed(2)} €. Consultable dans votre espace locataire.`,
        entite: 'facture', entite_id: facture.id,
        donnees: { numero: facture.numero, total_ttc: facture.total_ttc },
      });
    }).catch((e) => console.error('[facture notif]', e.message));
  }

  // Envoi automatique au résident (si activé) — best-effort, ne bloque ni ne casse la création.
  if (facture.statut === 'emise') {
    Promise.resolve().then(async () => {
      const { data: camp } = await supabase.from('campings').select('parametres').eq('id', campingId).maybeSingle();
      if (camp?.parametres?.facturation?.email_auto === false) return;   // activé par défaut
      const out = await envoyerFactureEmail(campingId, facture.id, {});
      if (out.error || (out.skipped && out.skipped !== 'deja_envoye')) console.log('[facture email]', facture.numero, out);
    }).catch((e) => console.error('[facture email]', e.message));
  }

  return facture;
}

// Émission d'un brouillon : c'est ICI que tout devient définitif.
//   - numéro définitif attribué (la séquence n'est consommée qu'à cet instant)
//   - entrée dans la chaîne d'inaltérabilité (art. 286-I-3° bis du CGI)
//   - lettrage du crédit d'avance, PDF, e-mail au locataire, notification portail
async function emettreFacture(campingId, factureId, req = null) {
  const { data: f } = await supabase.from('factures').select('*')
    .eq('camping_id', campingId).eq('id', factureId).maybeSingle();
  if (!f) return { error: 'Facture introuvable', code: 404 };
  if (f.statut !== 'brouillon') return { error: 'Cette facture est déjà émise', code: 409 };
  if (!(f.lignes || []).length) return { error: 'Facture vide : ajoutez au moins une ligne', code: 400 };

  const numero = await nextNumeroFacture(campingId);
  const maj = { numero, statut: 'emise', date_emission: jourParis() };
  if (req?.user?.uid && await chainageEnBase()) maj.emis_par = req.user.uid;
  const { data: facture, error } = await supabase.from('factures').update(maj)
    .eq('camping_id', campingId).eq('id', factureId).select().single();
  if (error) throw error;

  await inscrireFacture(campingId, facture, req);

  if (facture.resident_id) {
    try { await require('./lettrage').appliquerCredit(campingId, facture.resident_id); }
    catch (e) { console.error('[emission:lettrage]', e.message); }
  }

  await genererPdfFacture(campingId, facture).catch((e) => console.error('[pdf emission]', e.message));

  // Notification portail (best-effort)
  if (facture.resident_id) {
    Promise.resolve().then(async () => {
      const { creerNotifResident } = require('./notifications');
      await creerNotifResident(campingId, facture.resident_id, {
        type: 'nouvelle_facture',
        titre: `Nouvelle facture ${facture.numero}`,
        corps: `Montant : ${Number(facture.total_ttc).toFixed(2)} €. Consultable dans votre espace locataire.`,
        entite: 'facture', entite_id: facture.id,
        donnees: { numero: facture.numero, total_ttc: facture.total_ttc },
      });
    }).catch((e) => console.error('[emission notif]', e.message));
  }

  // E-mail au locataire — uniquement à l'émission.
  Promise.resolve().then(async () => {
    const { data: camp } = await supabase.from('campings').select('parametres').eq('id', campingId).maybeSingle();
    if (camp?.parametres?.facturation?.email_auto === false) return;
    const out = await envoyerFactureEmail(campingId, facture.id, {});
    if (out.error || (out.skipped && out.skipped !== 'deja_envoye')) console.log('[emission email]', facture.numero, out);
  }).catch((e) => console.error('[emission email]', e.message));

  return { facture };
}

// Facturation mensuelle d'UN résident (bouton « Générer la facture du mois »).
// Même logique que le batch : loyer + lignes récurrentes + taxe de séjour, anti-doublon.
async function runFacturationResident(campingId, residentId, periode) {
  periode = periode || currentPeriode();
  const [y, m] = periode.split('-').map(Number);
  const dim = daysInMonth(y, m);
  const start = `${periode}-01`;
  const end = `${periode}-${String(dim).padStart(2, '0')}`;

  const { data: camp } = await supabase.from('campings').select('parametres').eq('id', campingId).maybeSingle();
  const parametres = camp?.parametres || {};

  const { data: resident } = await supabase.from('residents')
    .select('id,foyer,facturation,emplacement_id').eq('camping_id', campingId).eq('id', residentId).maybeSingle();
  if (!resident) return { error: 'Résident introuvable', code: 404 };

  // Le contrat est FACULTATIF : il ne sert qu'aux dates de présence (prorata).
  const { data: contrats } = await supabase.from('contrats').select('*')
    .eq('camping_id', campingId).eq('resident_id', residentId)
    .in('statut', ['signe', 'actif']).order('created_at', { ascending: false });
  const c = (contrats || []).find((x) =>
    !(x.date_debut && x.date_debut > end) && !(x.date_fin && x.date_fin < start)) || null;

  // Anti-doublon : une seule facture de période par résident (avec ou sans contrat).
  const existing = await factureDePeriodeExistante(campingId, residentId, periode);
  if (existing) return { error: `Facture déjà émise pour cette période (${existing.numero})`, code: 409 };

  // Config applicable : résident > modèle du logement (live). Résolue AVANT le garde-fou
  // pour qu'un logement doté d'un modèle soit facturable sans config propre au résident.
  let emplacement = null;
  if (resident.emplacement_id) {
    const { data: emp } = await supabase.from('emplacements').select('meta,loyer_base')
      .eq('camping_id', campingId).eq('id', resident.emplacement_id).maybeSingle();
    emplacement = emp || null;
  }
  resident.facturation = resoudreFacturation(resident, emplacement, parametres);

  // Garde-fou : sans loyer ni ligne récurrente configurés, il n'y a rien à facturer.
  // (Sans ce contrôle, on émettrait une facture ne contenant que la taxe de séjour.)
  const fact = resident.facturation || {};
  if (!(Number(fact.loyer_mensuel || 0) > 0) && !(fact.lignes || []).length) {
    return { error: 'Aucun montant configuré pour ce résident, ni de modèle sur son logement. Configurez le loyer via « Configurer », ou rattachez un modèle de facturation à l\'emplacement.', code: 400 };
  }

  const lignes = buildLignes(c, resident, periode, parametres);

  // Prestations non facturées (charges eau/élec, ventes...) : reprises dans le
  // même brouillon. Les cautions ne sont pas facturables.
  // NB : la colonne pu_ttc n'existe pas — la source de vérité est montant_ttc,
  // dont on redéduit le PU TTC (évite les lignes à 0 € et la dérive d'arrondi).
  const { data: prestas } = await supabase.from('prestations')
    .select('id,type,designation,quantite,pu_ht,taux_tva,montant_ttc,date_debut,date_fin')
    .eq('camping_id', campingId).eq('resident_id', residentId)
    .neq('type', 'caution').neq('statut', 'facturee').neq('statut', 'annulee');
  for (const p of (prestas || [])) lignes.push(lignePrestation(p));

  if (!lignes.length) return { error: 'Rien à facturer pour cette période.', code: 400 };

  // Créée en BROUILLON : rien de définitif tant qu'elle n'est pas émise.
  const facture = await creerFacture({
    campingId, resident_id: residentId, contrat_id: c ? c.id : null,
    periode, lignes, statut: 'brouillon',
  });

  // Les prestations reprises sont rattachées au brouillon (libérées s'il est supprimé).
  const ids = (prestas || []).map((p) => p.id);
  if (ids.length) {
    await supabase.from('prestations').update({ statut: 'facturee', facture_id: facture.id })
      .eq('camping_id', campingId).in('id', ids);
  }

  return { facture, prestations: ids.length };
}

// Ligne de facture issue d'une prestation. Le montant TTC stocké est la source de
// vérité : on en redéduit le PU TTC (pas de dérive d'arrondi, pas de ligne à 0 €).
function lignePrestation(p) {
  const q = Number(p.quantite || 1);
  const ttc = Number(p.montant_ttc);
  const l = {
    designation: p.designation, quantite: q, taux_tva: Number(p.taux_tva || 0),
    date_debut: p.date_debut || null, date_fin: p.date_fin || null, prestation_id: p.id,
    ...(p.type === 'vente' ? { vente: true } : {}),
  };
  if (Number.isFinite(ttc) && ttc > 0) l.pu_ttc = Math.round((ttc / q) * 10000) / 10000;
  else l.pu_ht = Number(p.pu_ht || 0);
  return l;
}

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

// Ajoute des prestations EN COURS à un brouillon. Additif : les lignes déjà
// présentes gardent leurs montants stockés ; seules les nouvelles sont calculées.
async function ajouterPrestationsAuBrouillon(campingId, f, prestas) {
  const tNew = computeTotals(prestas.map(lignePrestation));
  const maj = {
    lignes: [...(f.lignes || []), ...tNew.lignes],
    total_ht: r2(Number(f.total_ht) + tNew.total_ht),
    total_tva: r2(Number(f.total_tva) + tNew.total_tva),
    total_ttc: r2(Number(f.total_ttc) + tNew.total_ttc),
  };
  const { data, error } = await supabase.from('factures').update(maj)
    .eq('camping_id', campingId).eq('id', f.id).eq('statut', 'brouillon').select().single();
  if (error) throw error;
  // rattache les prestations au brouillon (libérées s'il est supprimé)
  await supabase.from('prestations').update({ statut: 'facturee', facture_id: f.id, updated_at: new Date().toISOString() })
    .eq('camping_id', campingId).in('id', prestas.map((p) => p.id));
  await genererPdfFacture(campingId, data).catch((e) => console.error('[pdf brouillon]', e.message));
  return data;
}

// Dernier brouillon du résident (null s'il n'en a pas).
async function brouillonDuResident(campingId, residentId) {
  if (!residentId) return null;
  const { data } = await supabase.from('factures').select('id,statut,resident_id,lignes,total_ht,total_tva,total_ttc')
    .eq('camping_id', campingId).eq('resident_id', residentId).eq('statut', 'brouillon')
    .order('created_at', { ascending: false }).limit(1);
  return (data && data[0]) || null;
}

// Retire une charge du brouillon qui la porte, pour pouvoir la recalculer ou la
// supprimer. Renvoie l'id du brouillon, ou null si la charge n'est sur aucun
// brouillon (ou que sa ligne n'y est plus repérable : brouillon retouché à la main).
async function retirerPrestationDuBrouillon(campingId, prestationId) {
  if (!prestationId) return null;
  const { data: p } = await supabase.from('prestations').select('id,statut,facture_id')
    .eq('camping_id', campingId).eq('id', prestationId).maybeSingle();
  if (!p || p.statut !== 'facturee' || !p.facture_id) return null;
  const { data: f } = await supabase.from('factures').select('id,statut,lignes,total_ht,total_tva,total_ttc')
    .eq('camping_id', campingId).eq('id', p.facture_id).maybeSingle();
  if (!f || f.statut !== 'brouillon') return null;
  const lignes = f.lignes || [];
  const retirees = lignes.filter((l) => l.prestation_id === prestationId);
  if (!retirees.length) return null;
  const tOld = computeTotals(retirees);
  const { data, error } = await supabase.from('factures').update({
    lignes: lignes.filter((l) => l.prestation_id !== prestationId),
    total_ht: r2(Number(f.total_ht) - tOld.total_ht),
    total_tva: r2(Number(f.total_tva) - tOld.total_tva),
    total_ttc: r2(Number(f.total_ttc) - tOld.total_ttc),
  }).eq('camping_id', campingId).eq('id', f.id).eq('statut', 'brouillon').select().single();
  if (error) throw error;
  await supabase.from('prestations').update({ statut: 'en_cours', facture_id: null, updated_at: new Date().toISOString() })
    .eq('camping_id', campingId).eq('id', prestationId);
  await genererPdfFacture(campingId, data).catch((e) => console.error('[pdf brouillon]', e.message));
  return f.id;
}

// Nom du fichier PDF d'une facture : « Facture F-2027-0001.pdf », « Avoir … »,
// « Proforma Dupont janvier 2027.pdf » pour un brouillon (pas encore de numéro).
function nomFichierFacture(f, resident) {
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const m = /^(\d{4})-(\d{2})$/.exec(String(f.periode || ''));
  const periode = m ? `${MOIS[Number(m[2]) - 1]} ${m[1]}` : '';
  const nom = resident ? [resident.nom, resident.prenom].filter(Boolean).join(' ') : '';
  const base = f.statut === 'brouillon' || !f.numero
    ? ['Proforma', nom, periode].filter(Boolean).join(' ')
    : `${f.statut === 'avoir' ? 'Avoir' : 'Facture'} ${f.numero}`;
  // Sans accents : certains navigateurs abîment les noms accentués à l'enregistrement.
  return base.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim() + '.pdf';
}

// Échec pendant la création : les ventes réservées redeviennent facturables,
// sauf si la facture existe quand même (erreur survenue après son enregistrement).
async function liberer(campingId, residentId, periode, prises) {
  if (!prises.length) return;
  const ventesFacture = require('./ventes-facture');
  try {
    const f = await factureDePeriodeExistante(campingId, residentId, periode);
    if (f) await ventesFacture.rattacher(campingId, prises, f.id);
    else await ventesFacture.liberer(campingId, prises);
  } catch (e) { console.error('[facturation:liberer]', e.message); }
}

// Facturation mensuelle d'un camping pour une période.
async function runFacturationMensuelle(campingId, periode) {
  periode = periode || currentPeriode();
  const [y, m] = periode.split('-').map(Number);
  const dim = daysInMonth(y, m);
  const start = `${periode}-01`;
  const end = `${periode}-${String(dim).padStart(2, '0')}`;

  const { data: camp } = await supabase.from('campings').select('parametres').eq('id', campingId).maybeSingle();
  const parametres = camp?.parametres || {};

  // On parcourt les RÉSIDENTS actifs (la facturation vit sur le résident) ;
  // le contrat, s'il existe, ne fournit que les dates de présence (prorata).
  const { data: residents, error } = await supabase.from('residents')
    .select('id,foyer,facturation,emplacement_id').eq('camping_id', campingId).eq('actif', true);
  if (error) throw error;

  // Modèles de facturation par emplacement (résolution live du "montant type" du logement).
  const { data: emps } = await supabase.from('emplacements').select('id,meta,loyer_base').eq('camping_id', campingId);
  const empMap = {}; (emps || []).forEach((e) => { empMap[e.id] = e; });

  const { data: contrats } = await supabase.from('contrats').select('*')
    .eq('camping_id', campingId).in('statut', ['signe', 'actif']).not('resident_id', 'is', null);
  const parRes = {};
  for (const c of (contrats || [])) if (!parRes[c.resident_id]) parRes[c.resident_id] = c;

  // Ventes de l'équipe « paiement plus tard » (require tardif : dépendance croisée).
  const ventesFacture = require('./ventes-facture');
  const ventes = await ventesFacture.ventesAFacturer(campingId);

  const res = { periode, crees: 0, ignores: 0, erreurs: 0, factures: [] };
  for (const r of (residents || [])) {
    const c = parRes[r.id] || null;
    // hors période (entrée postérieure / départ antérieur) : rien à facturer
    if (c && c.date_debut && c.date_debut > end) { res.ignores++; continue; }
    if (c && c.date_fin && c.date_fin < start) { res.ignores++; continue; }

    const existing = await factureDePeriodeExistante(campingId, r.id, periode);
    if (existing) { res.ignores++; continue; }

    // Résout la config applicable (résident > modèle du logement) avant construction.
    r.facturation = resoudreFacturation(r, empMap[r.emplacement_id] || null, parametres);
    const lignes = buildLignes(c, r, periode, parametres);
    if (!lignes.length) { res.ignores++; continue; }

    let prises = [];
    try {
      prises = await ventesFacture.reserver(campingId, ventes[r.id]);
      const f = await creerFacture({ campingId, resident_id: r.id, contrat_id: c ? c.id : null, periode,
        lignes: [...lignes, ...prises.map(lignePrestation)] });
      await ventesFacture.rattacher(campingId, prises, f.id);
      res.crees++;
      res.factures.push({ id: f.id, numero: f.numero, total_ttc: f.total_ttc, resident_id: r.id });
    } catch (e) {
      console.error('[facturation]', r.id, e.message);
      await liberer(campingId, r.id, periode, prises);
      res.erreurs++;
    }
  }
  return res;
}

module.exports = {
  loyerParcelle, estFactureDePeriode, runFacturationMensuelle, runFacturationResident, emettreFacture, creerFacture, buildLignes, computeTotals, htDepuisTtc, resoudreFacturation, facturationDepuisTarif, compositionFoyer, taxeSejourResident, genererPdfFacture, genererProformaPdf, envoyerFactureEmail, currentPeriode, lignePrestation, ajouterPrestationsAuBrouillon, brouillonDuResident, retirerPrestationDuBrouillon, nomFichierFacture };
