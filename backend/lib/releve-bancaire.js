// ============================================================
//  Relevé bancaire : lecture du fichier de la banque, et propositions de
//  pointage.
//
//  Fichiers acceptés : CSV (export « tableur » de la plupart des banques :
//  CIC, Crédit Mutuel, Crédit Agricole, BNP, Caisse d'Épargne…) et OFX/QFX.
//  Le CSV est reconnu par ses en-têtes : une colonne de date, un libellé,
//  et soit une colonne « montant », soit deux colonnes « débit » / « crédit ».
// ============================================================
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const sansAccents = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// « 1 234,56 » « -1234.56 » « 1.234,56 » « 1 234,56 € » → nombre
function lireMontant(s) {
  let v = String(s == null ? '' : s).replace(/[\s  €]/g, '').replace(/^\+/, '');
  if (!v) return null;
  let neg = false;
  if (/^\(.*\)$/.test(v)) { neg = true; v = v.slice(1, -1); }
  if (v.endsWith('-')) { neg = true; v = v.slice(0, -1); }
  if (v.includes(',') && v.includes('.')) {
    v = v.lastIndexOf(',') > v.lastIndexOf('.') ? v.replace(/\./g, '').replace(',', '.') : v.replace(/,/g, '');
  } else if (v.includes(',')) v = v.replace(',', '.');
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return r2(neg ? -n : n);
}

// « 05/12/2026 » « 05-12-26 » « 2026-12-05 » « 20261205 » → « 2026-12-05 »
function lireDate(s) {
  const v = String(s || '').trim();
  let m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) {
    const a = m[3].length === 2 ? '20' + m[3] : m[3];
    return `${a}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  m = v.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

// Découpe une ligne CSV (guillemets gérés).
function decouper(ligne, sep) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < ligne.length; i++) {
    const c = ligne[i];
    if (q) {
      if (c === '"' && ligne[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

function lireCsv(texte) {
  const lignes = String(texte).replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lignes.length) return { lignes: [], erreur: 'Fichier vide.' };
  // En-tête : la première ligne (dans les 15) qui contient « date » et un montant.
  let iEnt = -1; let sep = ';'; let cols = null;
  for (let i = 0; i < Math.min(lignes.length, 15); i++) {
    for (const s of [';', '\t', ',']) {
      const c = decouper(lignes[i], s).map(sansAccents);
      if (c.length >= 3 && c.some((x) => x.includes('date')) && c.some((x) => /montant|debit|credit/.test(x))) {
        iEnt = i; sep = s; cols = c; break;
      }
    }
    if (iEnt >= 0) break;
  }
  if (iEnt < 0) return { lignes: [], erreur: 'En-têtes introuvables : le fichier doit avoir une colonne Date, un Libellé et un Montant (ou Débit / Crédit).' };
  const idx = (re, sauf) => cols.findIndex((c) => re.test(c) && !(sauf && sauf.test(c)));
  const iDate = (() => { const o = idx(/date.*op|operation/); return o >= 0 ? o : idx(/date/, /valeur/) >= 0 ? idx(/date/, /valeur/) : idx(/date/); })();
  const iLib = idx(/libell|intitul|description|designation|detail|operation|nature/, /date/);
  const iMontant = idx(/montant/);
  const iDebit = idx(/debit/);
  const iCredit = idx(/credit/);
  const out = [];
  for (let i = iEnt + 1; i < lignes.length; i++) {
    const c = decouper(lignes[i], sep);
    const date = lireDate(c[iDate]);
    if (!date) continue;
    let montant = null;
    if (iMontant >= 0) montant = lireMontant(c[iMontant]);
    if (montant == null && (iDebit >= 0 || iCredit >= 0)) {
      const d = iDebit >= 0 ? lireMontant(c[iDebit]) : null;
      const cr = iCredit >= 0 ? lireMontant(c[iCredit]) : null;
      if (cr) montant = Math.abs(cr);
      else if (d) montant = -Math.abs(d);
    }
    if (montant == null || montant === 0) continue;
    const libelle = (iLib >= 0 ? c[iLib] : c.filter((x, k) => k !== iDate && k !== iMontant && k !== iDebit && k !== iCredit).join(' ')).replace(/\s+/g, ' ').trim();
    out.push({ date_operation: date, libelle, montant });
  }
  return { lignes: out, erreur: out.length ? null : 'Aucune opération lue dans le fichier.' };
}

function lireOfx(texte) {
  const out = [];
  const blocs = String(texte).split(/<STMTTRN>/i).slice(1);
  const champ = (b, n) => { const m = b.match(new RegExp(`<${n}>([^<\\r\\n]*)`, 'i')); return m ? m[1].trim() : ''; };
  for (const b of blocs) {
    const date = lireDate(champ(b, 'DTPOSTED'));
    const montant = lireMontant(champ(b, 'TRNAMT'));
    if (!date || !montant) continue;
    const libelle = [champ(b, 'NAME'), champ(b, 'MEMO')].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    out.push({ date_operation: date, libelle, montant });
  }
  return { lignes: out, erreur: out.length ? null : 'Aucune opération lue dans le fichier OFX.' };
}

function lireReleve(texte) {
  return /<OFX>|<STMTTRN>/i.test(String(texte)) ? lireOfx(texte) : lireCsv(texte);
}

// Empreinte stable : deux lignes identiques le même jour restent distinctes (rang).
function empreintes(lignes) {
  const vus = {};
  return lignes.map((l) => {
    const base = `${l.date_operation}|${l.montant.toFixed(2)}|${sansAccents(l.libelle).replace(/\s+/g, ' ')}`;
    vus[base] = (vus[base] || 0) + 1;
    return { ...l, empreinte: `${base}#${vus[base]}` };
  });
}

/* ---------- Propositions de pointage ----------
   Pour une ligne créditrice du relevé :
   1. un bordereau de remise non encore vu, du même total, déposé 0 à 15 j avant ;
   2. un encaissement (virement…) du même montant, reçu 10 j avant à 5 j après ;
      mieux noté si le nom du client ou la référence figure dans le libellé ;
   3. les cartes bancaires d'un ou plusieurs jours consécutifs dont le total
      tombe pile (le TPE verse les paiements du jour en un seul montant).
   Chaque proposition : { type, ids, libelle, montant, score }. */
const jours = (a, b) => Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 86400000);

function proposer(ligne, { remises = [], reglements = [], dejaPointes = new Set(), nomDe = () => '' } = {}) {
  if (!(ligne.montant > 0)) return [];
  const lib = sansAccents(ligne.libelle);
  const out = [];
  for (const r of remises) {
    if (dejaPointes.has(r.id) || Math.abs(r.total - ligne.montant) > 0.004) continue;
    const d = jours(r.date_remise, ligne.date_operation);
    if (d < 0 || d > 15) continue;
    out.push({ type: 'remise', ids: [r.id], montant: r.total, libelle: `Remise ${r.numero} du ${r.date_remise.split('-').reverse().join('/')}`, score: 90 - d });
  }
  const libres = reglements.filter((g) => !dejaPointes.has(g.id) && !g.remise_id && !g.remisable && Number(g.montant) > 0);
  for (const g of libres) {
    if (Math.abs(Number(g.montant) - ligne.montant) > 0.004) continue;
    const d = jours(g.date_reglement, ligne.date_operation);
    if (d < -5 || d > 10) continue;
    const nom = sansAccents(nomDe(g.resident_id));
    const mots = nom.split(/[\s-]+/).filter((m) => m.length >= 3);
    const ref = sansAccents(g.reference || '');
    let score = 60 - Math.abs(d);
    if (mots.some((m) => lib.includes(m))) score += 30;
    if (ref.length >= 4 && lib.includes(ref)) score += 25;
    out.push({ type: 'reglements', ids: [g.id], montant: Number(g.montant),
      libelle: `${g.mode_libelle || g.mode} · ${nomDe(g.resident_id) || '—'} · ${String(g.date_reglement).split('-').reverse().join('/')}`, score });
  }
  // Lots de cartes bancaires : 1 à 3 jours consécutifs avant la date du relevé.
  const cartes = libres.filter((g) => g.type === 'carte');
  const parJour = {};
  for (const g of cartes) (parJour[String(g.date_reglement).slice(0, 10)] ||= []).push(g);
  const dates = Object.keys(parJour).sort();
  for (let i = 0; i < dates.length; i++) {
    let tot = 0; const ids = [];
    for (let k = i; k < Math.min(dates.length, i + 3); k++) {
      if (k > i && jours(dates[k - 1], dates[k]) > 1) break;
      parJour[dates[k]].forEach((g) => { tot += Number(g.montant); ids.push(g.id); });
      const d = jours(dates[k], ligne.date_operation);
      if (d < 0 || d > 5 || ids.length < 2) continue;
      if (Math.abs(r2(tot) - ligne.montant) <= 0.004) {
        const du = dates[i].split('-').reverse().join('/'), au = dates[k].split('-').reverse().join('/');
        out.push({ type: 'reglements', ids: [...ids], montant: r2(tot),
          libelle: `Cartes bancaires ${du === au ? 'du ' + du : 'du ' + du + ' au ' + au} (${ids.length} paiements)`,
          score: 70 - d + (/cb|carte|tpe|remise/.test(lib) ? 15 : 0) });
      }
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

module.exports = { lireReleve, lireCsv, lireOfx, lireMontant, lireDate, empreintes, proposer };
