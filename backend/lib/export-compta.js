const { supabase } = require('./supabase');
const { reglementsComptables } = require('./fiscal');
// Ventilation partagee avec le FEC : une seule table de correspondance.
const { chargerPlan: chargerPlanVent, ventilerLigne, compteTva } = require('./ventilation');

/* ============================================================
   Export comptable — format d'import Ciel Compta « XIMPORT » (Ciel > 2002,
   Sage 50) : colonnes fixes de 142 caractères, ISO-8859-1, fin de ligne CRLF.

   Position  Larg.  Contenu
   [  0:  5]   5    n° de mouvement (une écriture équilibrée = un numéro)
   [  5:  7]   2    journal (VT = ventes, BQ = banque)
   [  7: 15]   8    date d'écriture AAAAMMJJ
   [ 15: 23]   8    date d'échéance (vide)
   [ 23: 35]  12    n° de pièce (n° de facture, de remise…), cadré à gauche
   [ 35: 46]  11    compte, cadré à gauche
   [ 46: 71]  25    libellé de l'écriture
   [ 71: 84]  13    montant, zéros à gauche, virgule décimale, toujours positif
   [ 84: 85]   1    sens : D (débit) ou C (crédit)
   [ 85: 97]  12    n° de pointage (vide)
   [ 97:103]   6    code analytique (vide)
   [103:137]  34    libellé du compte (nom du client, nature du produit)
   [137:142]   5    « O2003 » : montants en euros, format Ciel 2003

   Les anciennes versions mettaient le n° de facture à cheval sur la date
   d'échéance et s'arrêtaient au libellé : Ciel lisait alors une échéance
   fantaisiste et ignorait la marque « euro ».
   ============================================================ */

const LARG = { piece: 5, journal: 2, date: 8, echeance: 8, numero: 12, compte: 11, libelle: 25, montant: 13, nom: 34 };
const FIN_CIEL = 'O2003';

// Plan comptable par défaut (surchargeable : parametres.compta)
const PLAN_DEFAUT = {
  journal_ventes: 'VT',
  journal_banque: 'BQ',
  compte_banque: '512001',
  compte_client_defaut: '411000',
  comptes_tva: { 10: '445716', 20: '445717', 5.5: '445715' },
  // Règles de ventilation : première règle dont un mot-clé est contenu dans la désignation.
  regles: [
    { contient: 'taxe de séjour', compte: '708021', libelle: 'Taxes de séjour' },
    { contient: 'électricité',    compte: '708011', libelle: 'Electricité Maison' },
    { contient: 'electricite',    compte: '708011', libelle: 'Electricité Maison' },
    { contient: 'energie',        compte: '708004', libelle: 'Energies' },
    { contient: 'énergie',        compte: '708004', libelle: 'Energies' },
    { contient: 'gaz',            compte: '707001', libelle: 'Vente gaz' },
    { contient: 'lave',           compte: '708002', libelle: 'Lave Linge' },
    { contient: 'internet',       compte: '706007', libelle: 'Internet' },
    { contient: 'loyer',          compte: '706000', libelle: 'Résident' },
    { contient: 'séjour',         compte: '706000', libelle: 'Résident' },
  ],
  compte_produit_defaut: '706000',
  libelle_produit_defaut: 'Camping',
};

// Retire les accents pour la comparaison des règles (mais PAS pour l'écriture du fichier).
const sansAccents = (s) => String(s || '').toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Montant : 13 caractères, zéros à gauche, virgule décimale, toujours positif.
function fmtMontant(n) {
  const v = Math.abs(Math.round(Number(n || 0) * 100) / 100);
  const s = v.toFixed(2).replace('.', ',');
  return s.padStart(LARG.montant, '0');
}

/* Le fichier est en ISO-8859-1 : un caractère hors de ce jeu (apostrophe
   typographique, « œ », tiret long, euro) deviendrait un octet quelconque.
   On le remplace par son équivalent simple ; le reste perd ses accents
   seulement s'il n'a pas d'équivalent latin-1. */
const REMPL = { '\u2019': "'", '\u2018': "'", '\u201c': '"', '\u201d': '"', '\u2013': '-', '\u2014': '-',
  '\u2026': '...', '\u0153': 'oe', '\u0152': 'OE', '\u20ac': 'EUR', '\u00a0': ' ', '\u202f': ' ' };
function latin1(s) {
  return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u2018\u2019\u201c\u201d\u2013\u2014\u2026\u0153\u0152\u20ac\u00a0\u202f]/g, (c) => REMPL[c])
    .replace(/[^\x00-\xff]/g, (c) => c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x00-\xff]/g, '?'));
}
const cadreG = (s, n) => latin1(s).slice(0, n).padEnd(n);

function ligne({ piece, journal, date, numero = '', compte, libelle, montant, sens, nom = '' }) {
  return String(piece).padStart(LARG.piece, '0').slice(-LARG.piece)
    + cadreG(journal, LARG.journal)
    + date                                   // AAAAMMJJ, déjà 8 car.
    + ' '.repeat(LARG.echeance)
    + cadreG(numero, LARG.numero)
    + cadreG(compte, LARG.compte)
    + cadreG(libelle, LARG.libelle)
    + fmtMontant(montant)
    + sens
    + ' '.repeat(18)
    + cadreG(nom, LARG.nom)
    + FIN_CIEL;
}

const ymd = (d) => String(d).slice(0, 10).replace(/-/g, '');
const jjmmaaaa = (d) => {
  const [a, m, j] = String(d).slice(0, 10).split('-');
  return `${j}/${m}/${a}`;
};
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
// « Paiements 01/12-17/12/26 » : la période entière tient dans les 25 caractères.
function libPeriode(debut, fin) {
  const d = jjmmaaaa(debut), f = jjmmaaaa(fin);
  if (d === f) return `Paiements ${d}`;
  return `Paiements ${d.slice(0, 5)}-${f.slice(0, 6)}${f.slice(8)}`;
}

// Ventilation d'une ligne de facture -> { compte, libelle }
function ventiler(designation, plan) {
  // Delegue au module partage. La signature est conservee : ventiler() est
  // exportee et utilisee ailleurs.
  return ventilerLigne(designation, plan.ventilation || plan);
}

/**
 * Génère le fichier d'import comptable pour une période.
 * @returns {Buffer} contenu ISO-8859-1, lignes CRLF
 */
async function exportCompta(campingId, debut, fin) {
  const [{ data: camping }, { data: factures }, { data: reglements }, { data: residents }, { data: moyens }] =
    await Promise.all([
      supabase.from('campings').select('parametres').eq('id', campingId).maybeSingle(),
      // Les factures annulées par un avoir RESTENT dans l'export : elles ont bien été
      // émises, et c'est l'avoir (déjà négatif) qui les contrepasse. Les exclure ferait
      // disparaître leur produit tout en gardant l'avoir → CA faussé.
      supabase.from('factures').select('*').eq('camping_id', campingId).neq('statut', 'brouillon')
        .gte('date_emission', debut).lte('date_emission', fin)
        .order('date_emission').order('numero'),
      // annulations comprises, en écriture inverse (voir lib/fiscal.js)
      reglementsComptables(campingId, debut, fin).then((data) => ({ data })),
      supabase.from('residents').select('id,nom,prenom,compte_comptable').eq('camping_id', campingId),
      supabase.from('moyens_paiement').select('code,libelle,compte_comptable').eq('camping_id', campingId)
        .then((r) => r, () => ({ data: [] })),
    ]);

  const plan = { ...PLAN_DEFAUT, ...((camping?.parametres || {}).compta || {}) };
  // Le plan de ventilation vient du module partage (parametres.ventilation,
  // a defaut parametres.compta) : le FEC et cet export ne peuvent plus diverger.
  plan.ventilation = await chargerPlanVent(campingId);
  plan.comptes_tva = { ...PLAN_DEFAUT.comptes_tva, ...((camping?.parametres?.compta || {}).comptes_tva || {}) };
  if (!plan.regles?.length) plan.regles = PLAN_DEFAUT.regles;

  const rmap = {};
  (residents || []).forEach((r) => {
    rmap[r.id] = {
      nom: `${r.nom || ''}${r.prenom ? ' ' + r.prenom : ''}`.trim(),
      compte: r.compte_comptable || plan.compte_client_defaut,
    };
  });
  const mmap = {};
  (moyens || []).forEach((m) => { mmap[m.code] = m; });

  const out = [];
  let piece = 0;

  /* ---------- Journal des VENTES : une pièce par jour ---------- */
  const parJour = {};
  for (const f of (factures || [])) {
    const j = String(f.date_emission).slice(0, 10);
    (parJour[j] ||= []).push(f);
  }

  for (const jour of Object.keys(parJour).sort()) {
    piece += 1;
    const date = ymd(jour);
    const lot = parJour[jour];
    const produits = {};   // "compte|libelle" -> HT cumulé
    const tva = {};        // taux -> TVA cumulée

    for (const f of lot) {
      const cli = rmap[f.resident_id] || { nom: '—', compte: plan.compte_client_defaut };
      const avoir = f.statut === 'avoir';
      const num = String(f.numero || '').replace(/^\D+/, '').replace(/^0+/, '') || String(f.numero || '');

      // Écriture client : facture au débit, avoir au crédit.
      out.push(ligne({
        piece, journal: plan.journal_ventes, date, numero: num,
        compte: cli.compte,
        libelle: `${avoir ? 'Avoir' : 'Facture'} ${num} ${cli.nom}`,
        montant: f.total_ttc, sens: avoir ? 'C' : 'D',
        nom: cli.nom,
      }));

      // Les montants d'un avoir sont DÉJÀ négatifs (lignes à PU négatif) :
      // n'applique aucun signe supplémentaire, sous peine d'inverser l'écriture.
      for (const l of (f.lignes || [])) {
        const v = ventiler(l.designation, plan);
        const ht = Number(l.montant_ht != null ? l.montant_ht : (l.quantite || 1) * (l.pu_ht || 0));
        const k = `${v.compte}|${v.libelle}`;
        produits[k] = r2((produits[k] || 0) + ht);
        const taux = Number(l.taux_tva || 0);
        if (taux > 0) tva[taux] = r2((tva[taux] || 0) + r2(ht * taux / 100));
      }
    }

    const libVentes = `Ventes du ${jjmmaaaa(jour)}`;
    // Produits (crédit) puis TVA (crédit) — un montant négatif bascule au débit.
    for (const k of Object.keys(produits)) {
      const mt = produits[k];
      if (Math.abs(mt) < 0.005) continue;
      const [compte, libelle] = k.split('|');
      out.push(ligne({ piece, journal: plan.journal_ventes, date, compte,
        libelle: libVentes, montant: mt, sens: mt >= 0 ? 'C' : 'D', nom: libelle }));
    }
    for (const taux of Object.keys(tva).sort((a, b) => a - b)) {
      const mt = tva[taux];
      if (Math.abs(mt) < 0.005) continue;
      const compte = compteTva(taux, plan.ventilation);
      out.push(ligne({ piece, journal: plan.journal_ventes, date, compte,
        libelle: libVentes, montant: mt, sens: mt >= 0 ? 'C' : 'D',
        nom: `TVA à ${taux}` }));
    }
  }

  /* ---------- Journal de BANQUE ----------
     Une pièce par moyen de paiement : chaque règlement au crédit du compte
     client, puis la contrepartie au débit de la banque.
     Pour un moyen qui se remet en banque (chèques, ANCV…), la contrepartie est
     faite PAR BORDEREAU de remise, à sa date et sous son numéro : c'est la
     ligne qui apparaît sur le relevé bancaire, donc celle que l'on pointe.
     Les titres pas encore remis gardent une contrepartie commune. */
  const remiseDe = {};   // reglement_id -> { numero, date }
  const idsRegs = [...new Set((reglements || []).map((r) => r.id).filter(Boolean))];
  if (idsRegs.length) {
    try {
      const { data: liens } = await supabase.from('reglements').select('id,remise_id')
        .eq('camping_id', campingId).in('id', idsRegs).not('remise_id', 'is', null);
      const idsRem = [...new Set((liens || []).map((l) => l.remise_id))];
      if (idsRem.length) {
        const { data: rems } = await supabase.from('remises_banque').select('id,numero,date_remise,statut')
          .eq('camping_id', campingId).in('id', idsRem);
        const rm = {}; (rems || []).forEach((x) => { if (x.statut !== 'annulee') rm[x.id] = x; });
        (liens || []).forEach((l) => { if (rm[l.remise_id]) remiseDe[l.id] = rm[l.remise_id]; });
      }
    } catch (e) { /* sans remises : contrepartie par moyen, comme avant */ }
  }

  const parMoyen = {};
  for (const r of (reglements || [])) (parMoyen[r.mode] ||= []).push(r);

  for (const code of Object.keys(parMoyen).sort()) {
    piece += 1;
    const regs = parMoyen[code].sort((a, b) => String(a.date_reglement).localeCompare(String(b.date_reglement)));
    const moyen = mmap[code] || { libelle: code, compte_comptable: null };
    const libMoyen = moyen.libelle || code;
    const groupes = {};   // clé de contrepartie -> { total, debut, fin, remise }

    for (const r of regs) {
      const cli = rmap[r.resident_id] || { nom: '—', compte: plan.compte_client_defaut };
      // Une annulation se contrepasse avec le paiement qu'elle annule, hors remise.
      const rem = !r.annulation && remiseDe[r.id];
      const cle = rem ? 'R' + rem.numero : '-';
      const g = (groupes[cle] ||= { total: 0, debut: r.date_reglement, fin: r.date_reglement, remise: rem || null });
      g.total = r2(g.total + Number(r.montant));
      if (String(r.date_reglement) > String(g.fin)) g.fin = r.date_reglement;
      // Pour un chèque, le libellé porte le n° du chèque (comme dans le fichier d'origine).
      const lib = (r.reference && /cheque|ancv/i.test(code)) ? String(r.reference) : libMoyen;
      out.push(ligne({
        piece, journal: plan.journal_banque, date: ymd(r.date_reglement),
        numero: rem ? rem.numero : '',
        compte: cli.compte, libelle: r.annulation ? `Annulation ${lib}` : lib,
        // fmtMontant écrit la valeur absolue : le signe passe dans le sens
        montant: r.montant, sens: Number(r.montant) < 0 ? 'D' : 'C', nom: cli.nom,
      }));
    }

    // Contrepartie : total encaissé au débit de la banque.
    for (const cle of Object.keys(groupes).sort()) {
      const g = groupes[cle];
      if (Math.abs(g.total) < 0.005) continue;
      const remise = g.remise;
      const dateCp = remise ? (remise.date_remise || g.fin) : g.fin;
      out.push(ligne({
        piece, journal: plan.journal_banque, date: ymd(dateCp),
        numero: remise ? remise.numero : '',
        compte: moyen.compte_comptable || plan.compte_banque,
        libelle: remise ? `Remise ${remise.numero}` : libPeriode(g.debut, g.fin),
        montant: g.total, sens: g.total < 0 ? 'C' : 'D', nom: libMoyen,
      }));
    }
  }

  const texte = out.map((l) => l).join('\r\n') + (out.length ? '\r\n' : '');
  return { buffer: Buffer.from(texte, 'latin1'), lignes: out.length, pieces: piece };
}

module.exports = { exportCompta, ligne, fmtMontant, ventiler, PLAN_DEFAUT, latin1, libPeriode };
