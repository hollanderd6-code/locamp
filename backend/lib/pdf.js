const PDFDocument = require('pdfkit');

const GREEN = '#0E6E63';
const INK = '#17201C';
const SAPIN = '#1E5A46';
const LAITON = '#5B665F';   // ancien accent dore : neutre depuis la refonte 2026
const IVOIRE = '#F5F6F4';
const GRIS = '#5B665F';
const HAIR = '#E3E7E2';

// Détecte le motif d'index compteur "[ancien→nouveau|conso]" dans une désignation.
// Renvoie { titre, sous } — sous = 'Index : ancien → nouveau · conso' ou null.
function parseDesignation(designation) {
  const d = String(designation || '');
  const m = d.match(/^(.*?)\s*\[\s*([^\]|]+?)\s*(?:\u2192|\u203a|->)\s*([^\]|]+?)\s*(?:\|\s*([^\]]+?))?\s*\]\s*$/);
  if (!m) return { titre: d, sous: null };
  const titre = m[1].trim() || 'Charges';
  const sous = `Index : ${m[2].trim()} › ${m[3].trim()}${m[4] ? '   ·   ' + m[4].trim() : ''}`;
  return { titre, sous };
}

// échéance = date_emission + délai (jours). Renvoie une date FR ou ''.
function echeanceStr(dateEmission, delai) {
  if (!dateEmission) return '';
  const d = new Date(dateEmission);
  d.setDate(d.getDate() + Number(delai || 0));
  return d.toLocaleDateString('fr-FR');
}

function fmtDate(d) {
  if (!d) return '—';
  const s = String(d).slice(0, 10);
  const [y, m, j] = s.split('-');
  return (y && m && j) ? `${j}/${m}/${y}` : s;
}
function fmtDateShort(d) {
  if (!d) return '';
  const s = String(d).slice(0, 10);
  const [y, m, j] = s.split('-');
  return (y && m && j) ? `${j}/${m}/${y.slice(2)}` : s;
}
function fmtEur(n) {
  return `${Number(n || 0).toFixed(2).replace('.', ',')} €`;
}
// Remplace {{variable}} par la valeur du contexte.
function mergeClauses(tpl, ctx) {
  if (!tpl) return '';
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (ctx[k] != null ? String(ctx[k]) : ''));
}

// Découpe le texte d'un modèle en blocs : titres (lignes en majuscules),
// articles numérotés, puces et paragraphes. Les retours à la ligne venus d'un
// PDF importé (phrase coupée en deux lignes) sont recollés.
function blocsContrat(texte) {
  const blocs = [];
  let cur = null;
  for (const brut of String(texte || '').replace(/\r/g, '').split('\n')) {
    const l = brut.trim();
    if (!l) { cur = null; continue; }
    const lettres = l.replace(/[^A-Za-zÀ-ÿ]/g, '');
    const titre = l.length <= 80 && lettres.length >= 3 && lettres === lettres.toUpperCase() && !/^\d/.test(l);
    const puce = /^[-•–]\s+/.test(l);
    const num = /^(\d{1,2})[.)]\s+/.exec(l);
    if (titre) { blocs.push({ t: 'titre', s: l.replace(/\s*:$/, '') }); cur = null; continue; }
    if (puce) { cur = { t: 'puce', s: l.replace(/^[-•–]\s+/, '') }; blocs.push(cur); continue; }
    if (num) { cur = { t: 'num', n: num[1], s: l.slice(num[0].length) }; blocs.push(cur); continue; }
    // Suite de phrase : commence en minuscule, ou la ligne précédente finit sur un mot
    // qui appelle une suite (« à », « de », « Saint »…) ou sur un chiffre sans ponctuation.
    const motDeLiaison = /(\s|^)(à|a|de|du|des|d’|d'|la|le|les|l’|l'|un|une|et|ou|au|aux|en|par|pour|sur|sous|avec|dans|Saint|Sainte|St)$/i;
    const suite = cur && (/^[a-zà-ÿ(«"]/.test(l) || motDeLiaison.test(cur.s) || (/^\d/.test(l) && !/[.:;!?]$/.test(cur.s)));
    if (suite) { cur.s += ' ' + l; continue; }
    cur = { t: 'p', s: l }; blocs.push(cur);
  }
  return blocs;
}

// Construit le PDF du contrat. Si `signature` est fourni, ajoute le pavé
// de signature électronique et l'empreinte. `texteComplet` : le modèle est le
// contrat entier (importé), sinon ses clauses complètent le contrat standard.
// `camping.logo` et `camping.signature` (Buffers) : logo et signature/tampon.
function buildContratPdf({ camping = {}, resident = {}, emplacement = {}, contrat = {}, signature = null, texteComplet = false }) {
  return new Promise((resolve, reject) => {
    try {
      const VERT = SAPIN, MENTHE = '#EAF3EE', OR = '#C98A1B', BLANC_VERT = '#E4F0EA';
      const L = 56, R = 539, W = R - L;
      const doc = new PDFDocument({ size: 'A4', margins: { top: 62, bottom: 64, left: L, right: 595.28 - R }, bufferPages: true });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      const nomCamping = camping.raison_sociale || camping.nom || 'Camping';
      doc.info.Title = `Contrat ${contrat.numero || ''}`.trim();
      doc.info.Author = nomCamping;

      const bandeau = () => { doc.rect(0, 0, doc.page.width, 6).fill(VERT); doc.rect(0, 6, doc.page.width, 1.5).fill(OR); };
      doc.on('pageAdded', () => { bandeau(); doc.fillColor(INK); });
      bandeau();

      // ===== En-tête (page 1) =====
      const headerY = 32;
      let logoH = 0;
      if (camping.logo && Buffer.isBuffer(camping.logo)) {
        try {
          const img = doc.openImage(camping.logo);
          const s = Math.min(150 / img.width, 70 / img.height);
          logoH = img.height * s;
          doc.image(img, L, headerY, { width: img.width * s, height: logoH });
        } catch (_) { logoH = 0; }
      }
      let ey = headerY + (logoH ? logoH + 8 : 0);
      doc.fillColor(VERT).font('Helvetica-Bold').fontSize(11.5).text(nomCamping, L, ey, { width: 270 });
      ey = doc.y + 2;
      doc.font('Helvetica').fontSize(8.5).fillColor(GRIS);
      [camping.adresse, [camping.telephone, camping.email].filter(Boolean).join('   ·   '),
        [camping.siret ? 'SIRET ' + fmtSiret(camping.siret) : null, camping.tva ? 'TVA ' + camping.tva : null].filter(Boolean).join('   ·   ')].filter(Boolean)
        .forEach((t) => { doc.text(t, L, ey, { width: 270 }); ey = doc.y + 1; });

      // Titre : la première ligne « CONTRAT … » du modèle, sinon un titre standard.
      let blocs = texteComplet ? blocsContrat(contrat.clauses) : [];
      let titre = 'CONTRAT DE LOCATION D’EMPLACEMENT';
      if (texteComplet) {
        const i = blocs.findIndex((b) => b.t === 'titre' && /CONTRAT/.test(b.s));
        // Les lignes avant ce titre (en-tête du camping recopié) sont déjà dans notre en-tête.
        if (i >= 0 && i < 12) { titre = blocs[i].s; blocs = blocs.slice(i + 1); }
        // « Fait en deux exemplaires… / LE BAILLEUR : LE PRENEUR » : remplacés par les cadres de signature.
        while (blocs.length && /^(fait\b|le bailleur|le preneur|le locataire|l['’]exploitant|lu et approuv)/i.test(blocs[blocs.length - 1].s)) blocs.pop();
      }
      // Intitulés des parties tels que le modèle les nomme (« ci-après dénommé
      // L'EXPLOITANT / LE LOCATAIRE »…) : 1re mention = camping, 2e = signataire.
      const parties = ['LE BAILLEUR', 'LE PRENEUR'];
      if (texteComplet) {
        const re = /d[ée]nomm[ée]+s?(?:\s+ci-apr[èe]s)?\s*[«"“]?\s*((?:L['’]\s?|LE\s+|LA\s+)[A-ZÀ-Ý][A-ZÀ-Ý-]+)/g;
        const vus = [...String(contrat.clauses || '').matchAll(re)].map((m) => m[1].replace(/\s+/g, ' ').replace('\'', '’').toUpperCase());
        if (vus.length >= 2 && vus[0] !== vus[1]) { parties[0] = vus[0]; parties[1] = vus[1]; }
      }
      const metaX = 330, metaW = R - metaX;
      doc.roundedRect(metaX, headerY, metaW, 58, 8).fill(MENTHE);
      doc.fillColor(VERT).font('Helvetica-Bold').fontSize(8).text('CONTRAT N°', metaX + 14, headerY + 11, { characterSpacing: 0.8 });
      doc.fillColor(INK).font('Helvetica-Bold').fontSize(13).text(contrat.numero || '—', metaX + 14, headerY + 23, { width: metaW - 28 });
      const periode = contrat.date_debut ? `Du ${fmtDate(contrat.date_debut)}${contrat.date_fin ? ' au ' + fmtDate(contrat.date_fin) : ''}` : '';
      if (periode) doc.fillColor(GRIS).font('Helvetica').fontSize(8.5).text(periode, metaX + 14, headerY + 41, { width: metaW - 28 });

      let y = Math.max(ey, headerY + 58) + 22;
      doc.roundedRect(L, y, W, 40, 8).fill(VERT);
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(13)
        .text(titre, L + 16, y + 13.5, { width: W - 32, align: 'center', characterSpacing: 0.6, lineBreak: false, ellipsis: true });
      doc.y = y + 58;
      doc.x = L;

      // ===== Corps =====
      const corps = { width: W, align: 'justify', lineGap: 2.2 };
      const assezDePlace = (h) => { if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage(); };
      const section = (t) => {
        doc.moveDown(0.5);
        assezDePlace(50);
        const sy = doc.y;
        doc.rect(L, sy + 1, 3, 13).fill(VERT);
        doc.fillColor(VERT).font('Helvetica-Bold').fontSize(10.5).text(t, L + 11, sy + 2, { width: W - 11, characterSpacing: 0.4 });
        doc.moveDown(0.45);
        doc.x = L;
      };
      const para = (t) => { doc.fillColor('#2A332E').font('Helvetica').fontSize(9.5).text(t, L, doc.y, corps); doc.moveDown(0.35); };
      const numero = (n, t) => {
        assezDePlace(24);
        const ny = doc.y;
        doc.circle(L + 7, ny + 5.5, 7).fill(MENTHE);
        doc.fillColor(VERT).font('Helvetica-Bold').fontSize(7.5).text(n, L, ny + 2.3, { width: 14, align: 'center' });
        doc.fillColor('#2A332E').font('Helvetica').fontSize(9.5).text(t, L + 20, ny, { ...corps, width: W - 20 });
        doc.moveDown(0.35); doc.x = L;
      };
      const puce = (t) => {
        const py = doc.y;
        doc.circle(L + 12, py + 5, 1.8).fill(VERT);
        doc.fillColor('#2A332E').font('Helvetica').fontSize(9.5).text(t, L + 20, py, { ...corps, width: W - 20 });
        doc.moveDown(0.15); doc.x = L;
      };

      const loc = `${resident.civilite || ''} ${resident.prenom || ''} ${resident.nom || ''}`.trim();
      if (texteComplet) {
        for (const b of blocs) {
          if (b.t === 'titre') section(b.s);
          else if (b.t === 'num') numero(b.n, b.s);
          else if (b.t === 'puce') puce(b.s);
          else para(b.s);
        }
      } else {
        section('ENTRE LES SOUSSIGNÉS');
        para(`Le bailleur : ${nomCamping}${camping.adresse ? ', ' + camping.adresse : ''}${camping.siret ? ', SIRET ' + camping.siret : ''}.`);
        const nele = resident.date_naissance ? ` né(e) le ${fmtDate(resident.date_naissance)}` : '';
        para(`Le locataire : ${loc || '—'}${nele}${resident.adresse ? ', demeurant ' + resident.adresse : ''}${resident.email ? ', ' + resident.email : ''}${resident.telephone ? ', ' + resident.telephone : ''}.`);
        section('ARTICLE 1 — OBJET');
        para(`Le bailleur donne en location l'emplacement n° ${emplacement.numero || '—'}${emplacement.secteur ? ' (' + emplacement.secteur + ')' : ''}${emplacement.type ? ', de type ' + emplacement.type : ''}, au sein du camping résidentiel.`);
        section('ARTICLE 2 — DURÉE');
        para(contrat.date_fin
          ? `Le présent contrat est conclu du ${fmtDate(contrat.date_debut)} au ${fmtDate(contrat.date_fin)}.`
          : `Le présent contrat prend effet le ${fmtDate(contrat.date_debut)} pour une durée indéterminée, chaque partie pouvant y mettre fin dans les conditions prévues.`);
        section('ARTICLE 3 — LOYER ET CHARGES');
        para(`Le loyer mensuel est fixé à ${fmtEur(contrat.montant_mensuel)}, payable mensuellement. Les charges et consommations sont refacturées selon les modalités en vigueur.`);
        section('ARTICLE 4 — RÈGLEMENT INTÉRIEUR');
        para(`Le locataire déclare avoir pris connaissance et accepter le règlement intérieur du camping${contrat.reglement_interieur_ver ? ' (version ' + contrat.reglement_interieur_ver + ')' : ''}, qui fait partie intégrante du présent contrat.`);
        if (contrat.clauses && contrat.clauses.trim()) {
          section('ARTICLE 5 — CLAUSES PARTICULIÈRES');
          for (const b of blocsContrat(contrat.clauses)) {
            if (b.t === 'titre') section(b.s);
            else if (b.t === 'num') numero(b.n, b.s);
            else if (b.t === 'puce') puce(b.s);
            else para(b.s);
          }
        }
      }

      // ===== Coordonnées bancaires (RIB des Réglages › Facturation) =====
      const paramsFact = (camping.parametres && camping.parametres.facturation) || {};
      const rib = paramsFact.rib || {};
      if (rib.iban || rib.bic || rib.titulaire) {
        const ribH = 30 + (rib.titulaire ? 13 : 0) + (rib.iban ? 13 : 0) + (rib.bic ? 13 : 0);
        doc.moveDown(0.8);
        assezDePlace(ribH + 10);
        const ribY = doc.y;
        doc.roundedRect(L, ribY, W, ribH, 8).fill(MENTHE);
        doc.fillColor(VERT).font('Helvetica-Bold').fontSize(8)
          .text('COORDONNÉES BANCAIRES POUR LE RÈGLEMENT DES LOYERS', L + 16, ribY + 10, { characterSpacing: 0.6 });
        let by = ribY + 24;
        doc.fontSize(9);
        const ribLigne = (label, val) => {
          doc.fillColor(GRIS).font('Helvetica-Bold').text(label, L + 16, by, { width: 66 });
          doc.fillColor(INK).font('Helvetica').text(val, L + 86, by, { width: W - 100 });
          by += 13;
        };
        if (rib.titulaire) ribLigne('Titulaire', rib.titulaire);
        if (rib.iban) ribLigne('IBAN', String(rib.iban).replace(/\s+/g, ' ').toUpperCase());
        if (rib.bic) ribLigne('BIC', String(rib.bic).replace(/\s+/g, '').toUpperCase());
        doc.y = ribY + ribH; doc.x = L;
      }

      // ===== Signatures =====
      doc.moveDown(0.8);
      assezDePlace(160);
      doc.fillColor('#2A332E').font('Helvetica').fontSize(9.5)
        .text(`Fait en deux exemplaires, le ${fmtDate(signature ? String(signature.horodatage || '').slice(0, 10) || new Date().toISOString() : new Date().toISOString())}.`, L, doc.y, { width: W });
      doc.moveDown(0.6);
      const sy = doc.y, sw = (W - 14) / 2, sh = 128;
      const cadre = (x, titreCadre, sousTitre) => {
        doc.roundedRect(x, sy, sw, sh, 8).lineWidth(1).strokeColor('#CFE0D6').stroke();
        doc.roundedRect(x, sy, sw, 24, 8).fill(MENTHE);
        doc.rect(x, sy + 16, sw, 8).fill(MENTHE);
        doc.fillColor(VERT).font('Helvetica-Bold').fontSize(8.5).text(titreCadre, x + 12, sy + 8, { width: sw - 24, characterSpacing: 0.8 });
        if (sousTitre) doc.fillColor(GRIS).font('Helvetica').fontSize(8).text(sousTitre, x + 12, sy + 30, { width: sw - 24 });
      };
      // Bailleur : signature et tampon du camping
      cadre(L, parties[0], nomCamping);
      if (camping.signature && Buffer.isBuffer(camping.signature)) {
        try {
          const img = doc.openImage(camping.signature);
          const s = Math.min((sw - 24) / img.width, (sh - 52) / img.height);
          doc.image(img, L + (sw - img.width * s) / 2, sy + 44, { width: img.width * s, height: img.height * s });
        } catch (_) { /* image illisible : cadre vide, à signer à la main */ }
      }
      // Preneur
      const xP = L + sw + 14;
      cadre(xP, parties[1], `${loc || '—'} — « lu et approuvé »`);
      if (signature) {
        doc.fillColor(VERT).font('Helvetica-Bold').fontSize(9).text('Signé électroniquement', xP + 12, sy + 48, { width: sw - 24 });
        doc.fillColor('#2A332E').font('Helvetica').fontSize(8)
          .text(`Par : ${signature.signataire_nom || loc}`, xP + 12, sy + 62, { width: sw - 24 })
          .text(`Le : ${signature.horodatage}`, { width: sw - 24 })
          .text(`Consentement explicite : oui${signature.ip ? '  ·  IP ' + signature.ip : ''}`, { width: sw - 24 });
      }
      doc.y = sy + sh + 8; doc.x = L;
      if (signature) {
        doc.fillColor('#8A948E').font('Helvetica').fontSize(7)
          .text(`Empreinte du document (SHA-256) : ${signature.hash_document || '—'}`, L, doc.y, { width: W });
      }

      // ===== Pied de page : identité légale complète + pagination, sur chaque page =====
      const range = doc.bufferedPageRange();
      const footLignes = piedLegal(camping, (camping.parametres && camping.parametres.facturation) || {});
      for (let p = range.start; p < range.start + range.count; p++) {
        doc.switchToPage(p);
        const bas = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;            // écrire dans la marge sans créer de page
        const lignes = [...footLignes, `${contrat.numero ? contrat.numero + '  ·  ' : ''}Page ${p - range.start + 1} / ${range.count}`];
        const fh = 12 + lignes.length * 9.5;
        const fy = doc.page.height - fh;
        doc.rect(0, fy, doc.page.width, fh).fill(VERT);
        doc.rect(0, fy, doc.page.width, 1.5).fill(OR);
        lignes.forEach((ligne, i) => {
          const dernier = i === lignes.length - 1;
          let fs = i === 0 ? 7.5 : 7;
          doc.font(dernier ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs);
          while (fs > 5.5 && doc.widthOfString(ligne) > W + 20) { fs -= 0.25; doc.fontSize(fs); }
          doc.fillColor(i === 0 ? '#FFFFFF' : BLANC_VERT)
            .text(ligne, L - 10, fy + 7 + i * 9.5, { width: W + 20, align: 'center', lineBreak: false });
        });
        doc.page.margins.bottom = bas;
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

// Construit le PDF d'une facture (ou avoir si statut='avoir'). Mentions légales FR.
const MOIS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
// « 2026-10 » -> « octobre 2026 » ; toute autre forme est rendue telle quelle.
function periodeLisible(p) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(p || ''));
  return m ? `${MOIS_FR[Number(m[2]) - 1]} ${m[1]}` : String(p || '');
}

// SIRET lisible : 504 537 713 00035 (un SIREN à 9 chiffres reste tel quel).
function fmtSiret(s) {
  const d = String(s || '').replace(/\s+/g, '');
  if (/^\d{14}$/.test(d)) return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}`;
  if (/^\d{9}$/.test(d)) return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  return String(s || '');
}

// N° d'une proforma : repère pour le client, hors numérotation des factures.
// PRO-AAAAMM-<emplacement> pour un brouillon de période, sinon PRO-AAAAMMJJ.
function refProforma(facture = {}, resident = {}) {
  if (facture.numero) return facture.numero;
  const base = facture.periode ? String(facture.periode).replace('-', '').slice(0, 6)
    : String(facture.date_emission || new Date().toISOString()).slice(0, 10).replace(/-/g, '');
  const emp = resident.emplacement ? '-' + String(resident.emplacement).replace(/\s+/g, '') : '';
  return `PRO-${base}${emp}`;
}

// Lignes du pied de page : identité, puis mentions légales de la société
// (forme, capital, RCS, SIRET, TVA intracommunautaire, code NAF, régime de TVA).
function piedLegal(camping = {}, params = {}) {
  const adresse = camping.adresse && !/france/i.test(camping.adresse) ? `${camping.adresse}, France` : camping.adresse;
  const l1 = [camping.raison_sociale || camping.nom, adresse].filter(Boolean).join('  ·  ');
  const l2 = [String(params.mentions_societe || '').trim(),
    camping.siret ? 'SIRET ' + fmtSiret(camping.siret) : null,
    camping.tva ? 'TVA intracom. ' + camping.tva : null].filter(Boolean).join('  ·  ');
  const l3 = [params.code_naf ? 'Code NAF ' + String(params.code_naf).trim() : null,
    params.regime_tva ? String(params.regime_tva).trim() : null].filter(Boolean).join('  ·  ');
  return [l1, l2, l3].filter(Boolean);
}

function buildFacturePdf({ camping = {}, resident = {}, facture = {} }) {
  return new Promise((resolve, reject) => {
    try {
      const params = (camping.parametres && camping.parametres.facturation) || {};
      const isAvoir = facture.statut === 'avoir';
      const isProforma = !!facture.proforma || facture.nature === 'proforma';
      const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true });
      // Titre du document : affiché dans l'onglet du navigateur à la place d'un identifiant.
      doc.info.Title = isProforma ? 'Proforma' : `${isAvoir ? 'Avoir' : 'Facture'} ${facture.numero || ''}`.trim();
      doc.info.Author = camping.raison_sociale || camping.nom || 'Locamp';
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const L = 56, R = 539, W = R - L;     // largeur utile 483

      // ===== Palette =====
      const VERT = SAPIN;            // vert sapin Locamp
      const MENTHE = '#EAF3EE';      // fonds des cartes
      const MENTHE2 = '#F5FAF7';     // lignes alternées
      const OR = '#C98A1B';          // touche chaude : filet, échéance
      const BLANC_VERT = '#E4F0EA';

      // ===== Bandeau de tête =====
      doc.rect(0, 0, doc.page.width, 6).fill(VERT);
      doc.rect(0, 6, doc.page.width, 1.5).fill(OR);

      // Client professionnel : raison sociale ou SIRET renseignes sur la fiche.
      // Il change ce que la facture doit dire (identite, penalites, indemnite).
      const pro = !!(resident.raison_sociale || resident.siret);

      const headerY = 32;
      // Logo en grand, sans cadre (les logos ont souvent un fond blanc).
      let logoH = 0;
      if (camping.logo && Buffer.isBuffer(camping.logo)) {
        try {
          const img = doc.openImage(camping.logo);
          const s = Math.min(170 / img.width, 82 / img.height);
          logoH = img.height * s;
          doc.image(img, L, headerY, { width: img.width * s, height: logoH });
        } catch (_) { logoH = 0; }
      }
      if (!logoH && (camping.nom || camping.raison_sociale)) {
        logoH = 52;
        doc.circle(L + 26, headerY + 26, 26).fill(VERT);
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(24)
          .text(((camping.raison_sociale || camping.nom || 'C')[0] || 'C').toUpperCase(),
            L, headerY + 14, { width: 52, align: 'center' });
      }

      // Émetteur, sous le logo
      let ey = headerY + (logoH ? logoH + 10 : 0);
      doc.fillColor(VERT).font('Helvetica-Bold').fontSize(12.5)
        .text(camping.raison_sociale || camping.nom || 'Camping', L, ey, { width: 260 });
      ey = doc.y + 3;
      doc.font('Helvetica').fontSize(8.5).fillColor(GRIS);
      [camping.adresse,
        [camping.telephone, camping.email].filter(Boolean).join('   ·   '),
        [camping.siret ? 'SIRET ' + fmtSiret(camping.siret) : null, camping.tva ? 'TVA ' + camping.tva : null].filter(Boolean).join('   ·   ')]
        .filter(Boolean)
        .forEach((t) => { doc.text(t, L, ey, { width: 260 }); ey = doc.y + 1.5; });

      // Titre et références, à droite
      doc.fillColor(VERT).font('Helvetica-Bold').fontSize(28)
        .text(isProforma ? 'PROFORMA' : (isAvoir ? 'AVOIR' : 'FACTURE'), 320, headerY - 2, { width: R - 320, align: 'right', characterSpacing: 1 });
      const metas = [];
      metas.push(['N°', isProforma ? refProforma(facture, resident) : (facture.numero || '—')]);
      metas.push(['Date', fmtDate(facture.date_emission)]);
      if (facture.periode) metas.push(['Période', periodeLisible(facture.periode)]);
      // Nature de l'opération (mention de la réforme de la facturation électronique) :
      // services (loyer, charges, taxe…), biens (ventes) ou les deux.
      {
        const ls = facture.lignes || [];
        const nbVentes = ls.filter((l) => l.vente).length;
        if (ls.length) metas.push(['Opération', nbVentes === 0 ? 'Prestation de services' : (nbVentes === ls.length ? 'Livraison de biens' : 'Mixte')]);
      }
      const ech = echeanceStr(facture.date_emission, params.delai_paiement);
      if (ech && !isProforma && !isAvoir) metas.push(['Échéance', ech, OR]);
      const metaX = 345, metaW = R - metaX, metaY = headerY + 40;
      const metaH = 12 + metas.length * 16;
      doc.roundedRect(metaX, metaY, metaW, metaH, 8).fill(MENTHE);
      let my = metaY + 8;
      metas.forEach(([label, val, couleur]) => {
        doc.fillColor(GRIS).font('Helvetica').fontSize(9).text(label, metaX + 12, my, { width: 70 });
        doc.fillColor(couleur || INK).font('Helvetica-Bold').fontSize(9.5).text(val, metaX + 70, my - 0.5, { width: metaW - 82, align: 'right' });
        my += 16;
      });

      // ===== Bloc client + montant =====
      const clientY = Math.max(ey, metaY + metaH) + 22;
      const lignesClient = [];
      if (pro) {
        lignesClient.push({ t: resident.raison_sociale || '—', b: true });
        const contact = `${resident.civilite || ''} ${resident.prenom || ''} ${resident.nom || ''}`.trim();
        if (contact) lignesClient.push({ t: 'À l’attention de ' + contact });
      } else {
        lignesClient.push({ t: `${resident.civilite || ''} ${resident.prenom || ''} ${resident.nom || ''}`.trim() || '—', b: true });
      }
      const ville = [resident.adresse_cp, resident.adresse_ville].filter(Boolean).join(' ');
      if (resident.adresse) lignesClient.push({ t: resident.adresse });
      if (ville && !(resident.adresse || '').includes(ville)) lignesClient.push({ t: ville });
      if (resident.emplacement) lignesClient.push({ t: 'Emplacement ' + resident.emplacement });
      if (pro && resident.siret) lignesClient.push({ t: 'SIRET ' + resident.siret, petit: true });
      if (pro && resident.tva_intra) lignesClient.push({ t: 'TVA ' + resident.tva_intra, petit: true });
      if (!resident.adresse && resident.email) lignesClient.push({ t: resident.email });
      const hClient = Math.max(88, 32 + lignesClient.length * 12 + 5);
      const clientW = 290;
      doc.roundedRect(L, clientY, clientW, hClient, 8).fill(MENTHE);
      doc.rect(L, clientY + 10, 3.5, hClient - 20).fill(VERT);
      doc.fillColor(VERT).font('Helvetica-Bold').fontSize(8).text(isAvoir ? 'AVOIR ÉMIS À' : 'FACTURÉ À', L + 16, clientY + 12, { characterSpacing: 0.8 });
      let cy = clientY + 26;
      lignesClient.forEach((l, i) => {
        if (i === 0) { doc.fillColor(INK).font('Helvetica-Bold').fontSize(12).text(l.t, L + 16, cy, { width: clientW - 28 }); cy += 17; return; }
        doc.fillColor(l.petit ? GRIS : '#333').font('Helvetica').fontSize(l.petit ? 8 : 9).text(l.t, L + 16, cy, { width: clientW - 28 }); cy += 12;
      });

      // Carte montant (à droite du client)
      const amX = L + clientW + 14, amW = R - amX;
      doc.roundedRect(amX, clientY, amW, hClient, 8).fill(VERT);
      doc.fillColor(BLANC_VERT).font('Helvetica-Bold').fontSize(8)
        .text(isProforma ? 'MONTANT TTC' : (isAvoir ? 'MONTANT DE L’AVOIR' : 'MONTANT À RÉGLER'), amX + 16, clientY + 14, { width: amW - 32, characterSpacing: 0.8 });
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(22)
        .text(fmtEur(facture.total_ttc), amX + 16, clientY + 32, { width: amW - 32 });
      const sousMontant = ech && !isProforma && !isAvoir ? 'avant le ' + ech
        : (facture.periode ? periodeLisible(facture.periode) : '');
      if (sousMontant) {
        doc.fillColor(BLANC_VERT).font('Helvetica').fontSize(9).text(sousMontant, amX + 16, clientY + hClient - 24, { width: amW - 32 });
      }

      // ===== Tableau =====
      let y = clientY + hClient + 26;
      const hasDates = (facture.lignes || []).some((l) => l.date_debut || l.date_fin || l.nuits != null);
      const C = { des: L, du: 222, au: 264, nu: 304, qte: 332, puht: 356, totht: 408, tva: 460, ttc: 488 };
      const desW = (hasDates ? C.du : C.qte - 20) - L - 18;
      // « Loyer — janvier 2027 » : le mois est déjà en tête, on l'ôte pour aérer.
      const suffixe = facture.periode ? ' — ' + periodeLisible(facture.periode) : null;

      const drawHeader = () => {
        doc.roundedRect(L, y, W, 24, 6).fill(VERT);
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
        const ty0 = y + 8.5;
        doc.text('DÉSIGNATION', C.des + 10, ty0, { width: desW, characterSpacing: 0.5 });
        if (hasDates) {
          doc.text('DU', C.du, ty0, { width: 40 });
          doc.text('AU', C.au, ty0, { width: 40 });
          doc.text('NUITS', C.nu, ty0, { width: 26, align: 'right' });
        }
        doc.text('QTÉ', C.qte, ty0, { width: 22, align: 'right' });
        doc.text('PU HT', C.puht, ty0, { width: 50, align: 'right' });
        doc.text('TOTAL HT', C.totht, ty0, { width: 50, align: 'right' });
        doc.text('TVA', C.tva, ty0, { width: 26, align: 'right' });
        doc.text('TTC', C.ttc, ty0, { width: R - 8 - C.ttc, align: 'right' });
        y += 30;
      };
      drawHeader();

      const recap = {};
      (facture.lignes || []).forEach((l, i) => {
        const q = Number(l.quantite || 1);
        const pu = Number(l.pu_ht || 0);
        const taux = Number(l.taux_tva || 0);
        const ht = l.montant_ht != null ? Number(l.montant_ht) : Math.round(q * pu * 100) / 100;
        const tvaM = Math.round(ht * taux) / 100;
        const ttc = Math.round((ht + tvaM) * 100) / 100;
        recap[taux] = recap[taux] || { base: 0, tva: 0 };
        recap[taux].base += ht; recap[taux].tva += tvaM;

        const dg = parseDesignation(l.designation);
        if (suffixe && dg.titre.endsWith(suffixe) && dg.titre.length > suffixe.length) dg.titre = dg.titre.slice(0, -suffixe.length);
        doc.font('Helvetica-Bold').fontSize(9);
        const hTitre = doc.heightOfString(dg.titre, { width: desW });
        const hSous = dg.sous ? 11 : 0;
        const rowH = Math.max(hTitre + hSous, 11) + 12;
        if (y + rowH > 690) { doc.addPage(); doc.rect(0, 0, doc.page.width, 6).fill(VERT); doc.rect(0, 6, doc.page.width, 1.5).fill(OR); y = 40; drawHeader(); }
        if (i % 2 === 1) doc.roundedRect(L, y - 6, W, rowH, 4).fill(MENTHE2);
        doc.fillColor(INK).font('Helvetica-Bold').fontSize(9);
        doc.text(dg.titre, C.des + 10, y, { width: desW });
        if (dg.sous) doc.fillColor(GRIS).font('Helvetica').fontSize(7.5).text(dg.sous, C.des + 10, y + hTitre + 1, { width: desW });
        doc.font('Helvetica').fontSize(8.5).fillColor('#4A544E');
        if (hasDates) {
          doc.text(fmtDateShort(l.date_debut), C.du, y + 0.5, { width: 40 });
          doc.text(fmtDateShort(l.date_fin), C.au, y + 0.5, { width: 40 });
          doc.text(l.nuits != null ? String(l.nuits) : '', C.nu, y + 0.5, { width: 26, align: 'right' });
        }
        doc.fontSize(9);
        doc.text(String(q), C.qte, y, { width: 22, align: 'right' });
        doc.text(fmtEur(pu), C.puht, y, { width: 50, align: 'right' });
        doc.fillColor(INK).text(fmtEur(ht), C.totht, y, { width: 50, align: 'right' });
        doc.fillColor('#4A544E').text(`${taux} %`, C.tva, y, { width: 26, align: 'right' });
        doc.font('Helvetica-Bold').fillColor(VERT).text(fmtEur(ttc), C.ttc, y, { width: R - 8 - C.ttc, align: 'right' });
        y += rowH;
      });
      doc.moveTo(L, y - 4).lineTo(R, y - 4).lineWidth(1).strokeColor(VERT).stroke();

      y += 14;
      const blockY = y;

      // Récap TVA (gauche)
      const tauxList = Object.keys(recap).map(Number).sort((a, b) => a - b);
      if (tauxList.length) {
        const boxH = 26 + tauxList.length * 14;
        doc.roundedRect(L, blockY, 240, boxH, 8).fill(MENTHE);
        doc.fillColor(VERT).font('Helvetica-Bold').fontSize(7.5);
        doc.text('TAUX TVA', L + 14, blockY + 11, { width: 50 });
        doc.text('BASE HT', L + 64, blockY + 11, { width: 74, align: 'right' });
        doc.text('MONTANT TVA', L + 142, blockY + 11, { width: 84, align: 'right' });
        let ry = blockY + 26;
        doc.font('Helvetica').fontSize(8.5).fillColor(INK);
        tauxList.forEach((t) => {
          doc.text(`${t} %`, L + 14, ry, { width: 50 });
          doc.text(fmtEur(recap[t].base), L + 64, ry, { width: 74, align: 'right' });
          doc.text(fmtEur(recap[t].tva), L + 142, ry, { width: 84, align: 'right' });
          ry += 14;
        });
      }

      // Totaux (droite)
      const totX = 330;
      let ty = blockY + 3;
      const totRow = (label, val) => {
        doc.font('Helvetica').fontSize(9.5).fillColor(GRIS).text(label, totX, ty, { width: 110, align: 'right' });
        doc.font('Helvetica-Bold').fillColor(INK).text(fmtEur(val), 444, ty, { width: R - 12 - 444, align: 'right' });
        ty += 17;
      };
      totRow('Total HT', facture.total_ht);
      totRow('TVA', facture.total_tva);
      ty += 3;
      doc.roundedRect(totX, ty, R - totX, 36, 8).fill(VERT);
      doc.rect(totX + 10, ty + 9, 3, 18).fill(OR);
      doc.fillColor(BLANC_VERT).font('Helvetica-Bold').fontSize(9)
        .text(isAvoir ? 'TOTAL AVOIR TTC' : 'TOTAL TTC', totX + 22, ty + 13.5, { width: 100, characterSpacing: 0.6 });
      doc.fillColor('#fff').font('Helvetica-Bold').fontSize(15)
        .text(fmtEur(facture.total_ttc), totX + 100, ty + 10.5, { width: R - totX - 112, align: 'right' });

      y = Math.max(ty + 36, blockY + (tauxList.length ? 26 + tauxList.length * 14 : 0)) + 26;
      const accent = VERT;

      // ===== Mention de paiement / acquit =====
      const pay = facture.paiement;
      if (pay && !isProforma && !isAvoir && pay.lignes && pay.lignes.length) {
        const detail = pay.lignes
          .map((l) => `${l.label} ${fmtEur(l.montant)}${l.date ? ' (' + fmtDateShort(l.date) + ')' : ''}`)
          .join('   \u00b7   ');
        if (pay.acquittee) {
          const bh = 40;
          doc.roundedRect(L, y, W, bh, 8).fill('#E8F0EC');
          doc.fillColor(accent).font('Helvetica-Bold').fontSize(11)
            .text('FACTURE ACQUITT\u00c9E', L + 16, y + 9, { characterSpacing: 1 });
          doc.fillColor(GRIS).font('Helvetica').fontSize(8.5)
            .text(`R\u00e9gl\u00e9e par : ${detail}`, L + 16, y + 24, { width: W - 32 });
          y = y + bh + 14;
        } else {
          doc.fillColor(GRIS).font('Helvetica').fontSize(8.5)
            .text(`R\u00e8glement(s) re\u00e7u(s) : ${detail}   \u2014   Reste d\u00fb : ${fmtEur(pay.reste)}`, L, y, { width: W });
          y = doc.y + 8;
        }
      }

      // ===== Pied de page (préparé d'abord : sa hauteur fixe le bas de la zone utile) =====
      const footLignes = piedLegal(camping, params);
      const footH = 14 + footLignes.length * 10;
      const basUtile = doc.page.height - footH - 14;

      // ===== Mentions, mentions libres et RIB : regroupés en bas de la dernière page =====
      const mentions = [];
      if (isProforma) mentions.push('Proforma établie à titre indicatif — ne vaut pas facture et n’ouvre aucun droit à déduction de TVA.');
      if (Number(facture.total_tva || 0) === 0 && params.mention_tva) mentions.push(params.mention_tva);
      mentions.push(`Conditions de règlement : ${params.conditions_reglement || 'À réception de facture.'}${ech && !isProforma && !isAvoir ? '  ·  Échéance : ' + ech : ''}`);
      /* L'indemnite forfaitaire de 40 EUR ne vaut qu'entre professionnels
         (art. L441-10 du code de commerce) : l'annoncer a un particulier est
         trompeur. Un texte saisi dans les reglages l'emporte toujours. */
      if (!isProforma && !isAvoir) {
        mentions.push(params.penalites || (pro
          ? 'Pénalités de retard : taux d’intérêt appliqué par la BCE à son opération de refinancement la plus récente, majoré de 10 points. Indemnité forfaitaire pour frais de recouvrement : 40 € (art. L441-10 du code de commerce). Pas d’escompte pour paiement anticipé.'
          : 'En cas de retard de paiement, des intérêts au taux légal pourront être appliqués.'));
      }
      if (isAvoir && facture.avoir_de) mentions.push('Avoir émis en correction d’une facture antérieure.');
      const libres = params.mentions_libres && String(params.mentions_libres).trim() ? String(params.mentions_libres).trim() : '';
      const rib = params.rib || {};
      const hasRib = !isAvoir && (rib.iban || rib.bic || rib.titulaire);   // factures et proformas
      const ribH = hasRib ? 42 + (rib.titulaire ? 13 : 0) + (rib.iban ? 13 : 0) + (rib.bic ? 13 : 0) : 0;

      doc.font('Helvetica').fontSize(8);
      let hBloc = 0;
      mentions.forEach((m) => { hBloc += doc.heightOfString(m, { width: W }) + 2; });
      if (libres) { doc.fontSize(8.5); hBloc += 8 + doc.heightOfString(libres, { width: W }); }
      if (hasRib) hBloc += 12 + ribH;
      // En bas de page s'il y a la place sous le total ; sinon à la suite (nouvelle page si besoin).
      if (y + hBloc <= basUtile) y = basUtile - hBloc;
      else if (y + Math.min(hBloc, 200) > basUtile) { doc.addPage(); y = 50; }

      doc.fillColor(GRIS).font('Helvetica').fontSize(8);
      mentions.forEach((m) => { doc.text(m, L, y, { width: W }); y = doc.y + 2; });

      // ===== Mentions libres (paramétrables) =====
      if (libres) {
        doc.fillColor('#555').font('Helvetica').fontSize(8.5).text(libres, L, y + 6, { width: W });
      }

      // ===== Coordonnées bancaires (RIB) — factures uniquement =====
      if (hasRib) {
        const ribY = doc.y + 12;
        doc.roundedRect(L, ribY, W, ribH, 8).fill(MENTHE);
        doc.fillColor(VERT).font('Helvetica-Bold').fontSize(8)
          .text('COORDONNÉES BANCAIRES', L + 16, ribY + 10, { characterSpacing: 0.6 });
        let by = ribY + 24;
        doc.fontSize(9);
        const ribLine = (label, val) => {
          doc.fillColor(GRIS).font('Helvetica-Bold').text(label, L + 16, by, { width: 66, continued: false });
          doc.fillColor(INK).font('Helvetica').text(val, L + 86, by, { width: W - 100 });
          by += 13;
        };
        if (rib.titulaire) ribLine('Titulaire', rib.titulaire);
        if (rib.iban) ribLine('IBAN', String(rib.iban).replace(/\s+/g, ' ').toUpperCase());
        if (rib.bic) ribLine('BIC', String(rib.bic).replace(/\s+/g, '').toUpperCase());
        doc.fillColor('#8A8A8A').font('Helvetica').fontSize(7.5)
          .text(`Merci d’indiquer ${isProforma ? 'la référence ' + refProforma(facture, resident) : 'le numéro de facture'} en référence de votre virement.`, L + 16, by + 1, { width: W - 32 });
      }

      // ===== Pied de page : identité légale complète, sur chaque page =====
      const piedPage = () => {
        const fy = doc.page.height - footH;
        doc.rect(0, fy, doc.page.width, footH).fill(VERT);
        doc.rect(0, fy, doc.page.width, 1.5).fill(OR);
        footLignes.forEach((ligne, i) => {
          let fs = i === 0 ? 7.5 : 7;
          doc.font('Helvetica').fontSize(fs);
          while (fs > 5.5 && doc.widthOfString(ligne) > W + 20) { fs -= 0.25; doc.fontSize(fs); }
          doc.fillColor(i === 0 ? '#FFFFFF' : BLANC_VERT)
            .text(ligne, L - 10, fy + 8 + i * 10, { width: W + 20, align: 'center', lineBreak: false });
        });
      };
      const range = doc.bufferedPageRange();
      for (let p = range.start; p < range.start + range.count; p++) { doc.switchToPage(p); piedPage(); }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

// Bordereau de remise de chèques en banque. Renvoie un Buffer.
function buildRemisePdf({ camping = {}, remise = {}, cheques = [] }) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 56 });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fillColor(INK).font('Helvetica-Bold').fontSize(13).text(camping.raison_sociale || camping.nom || 'Camping');
      doc.font('Helvetica').fontSize(8.5).fillColor('#555');
      if (camping.adresse) doc.text(camping.adresse);
      if (camping.siret) doc.text(`SIRET ${camping.siret}`);

      doc.fillColor(GREEN).font('Helvetica-Bold').fontSize(18)
        .text((remise.moyen_libelle || 'Chèques').toUpperCase() === 'CHÈQUE'
          ? 'REMISE DE CHÈQUES'
          : `REMISE — ${(remise.moyen_libelle || '').toUpperCase()}`, 300, 56, { width: 242, align: 'right' });
      doc.fillColor('#222').font('Helvetica').fontSize(9);
      doc.text(`Bordereau n° ${remise.numero || '—'}`, 300, undefined, { width: 242, align: 'right' });
      doc.text(`Date de remise : ${fmtDate(remise.date_remise)}`, 300, undefined, { width: 242, align: 'right' });
      if (remise.statut === 'annulee') {
        doc.fillColor('#A8402A').font('Helvetica-Bold').fontSize(11)
          .text('BORDEREAU ANNULÉ', 300, undefined, { width: 242, align: 'right' });
        if (remise.motif_annulation) {
          doc.font('Helvetica').fontSize(8)
            .text(`Motif : ${remise.motif_annulation}`, 300, undefined, { width: 242, align: 'right' });
        }
        doc.fillColor('#222').font('Helvetica').fontSize(9);
      }
      if (remise.banque) doc.text(`Banque : ${remise.banque}`, 300, undefined, { width: 242, align: 'right' });

      let y = 170;
      const X = { n: 56, tireur: 96, ref: 300, date: 400, mont: 480 };
      doc.rect(56, y, 486, 20).fill(GREEN);
      doc.fillColor('#fff').font('Helvetica-Bold').fontSize(9);
      doc.text('#', X.n + 4, y + 6);
      doc.text('Tireur', X.tireur, y + 6);
      doc.text(((remise.moyen_libelle || '').toLowerCase().includes('ancv') ? 'N° titre' : 'N° chèque'), X.ref, y + 6);
      doc.text('Date', X.date, y + 6);
      doc.text('Montant', X.mont, y + 6, { width: 58, align: 'right' });
      y += 26;

      let total = 0;
      doc.font('Helvetica').fontSize(9).fillColor('#222');
      cheques.forEach((c, i) => {
        if (i % 2 === 1) { doc.rect(56, y - 4, 486, 18).fillOpacity(0.05).fill(GREEN).fillOpacity(1); }
        doc.fillColor('#222');
        doc.text(String(i + 1), X.n + 4, y);
        doc.text(String(c.tireur || '—').slice(0, 34), X.tireur, y);
        doc.text(String(c.reference || '—').slice(0, 16), X.ref, y);
        doc.text(fmtDate(c.date_reglement), X.date, y);
        doc.text(fmtEur(c.montant), X.mont, y, { width: 58, align: 'right' });
        total += Number(c.montant || 0);
        y += 18;
      });

      y += 8;
      doc.font('Helvetica-Bold').fontSize(11).fillColor(GREEN);
      const uniteLib = (remise.moyen_libelle || 'chèque').toLowerCase().includes('ancv') ? 'titre' : 'chèque';
      doc.text(`Total (${cheques.length} ${uniteLib}${cheques.length > 1 ? 's' : ''})`, 300, y, { width: 160, align: 'right' });
      doc.text(fmtEur(total), 462, y, { width: 80, align: 'right' });

      doc.moveDown(3);
      doc.font('Helvetica').fontSize(8.5).fillColor('#666')
        .text('Bordereau à joindre à la remise. Conserver une copie.', 56, y + 40);

      doc.end();
    } catch (err) { reject(err); }
  });
}


// Relevé de compte client : mouvements chronologiques et solde progressif.
function buildRelevePdf({ camping = {}, resident = {}, annee, report_a_nouveau = 0,
                          lignes = [], totaux = {}, solde_total = 0, par_annee = {} }) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 46 });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const nomCamping = camping.raison_sociale || camping.nom || 'Camping';
      const nomClient = `${resident.civilite || ''} ${resident.prenom || ''} ${resident.nom || ''}`.trim();

      doc.fillColor('#111').font('Helvetica-Bold').fontSize(13).text(nomCamping, 46, 46);
      doc.font('Helvetica').fontSize(8.5).fillColor('#666');
      if (camping.adresse) doc.text(camping.adresse, 46, 64, { width: 280 });
      if (camping.siret) doc.text(`SIRET ${camping.siret}`, 46, doc.y);

      doc.fillColor(GREEN).font('Helvetica-Bold').fontSize(16)
        .text('RELEVÉ DE COMPTE', 300, 46, { width: 249, align: 'right' });
      doc.fillColor('#222').font('Helvetica').fontSize(10)
        .text(`Année ${annee}`, 300, doc.y, { width: 249, align: 'right' });

      const cy = 116;
      doc.roundedRect(340, cy, 209, 62, 5).lineWidth(1).stroke('#DADED9');
      doc.fillColor('#666').font('Helvetica-Bold').fontSize(8).text('CLIENT', 350, cy + 8);
      doc.fillColor('#222').font('Helvetica-Bold').fontSize(11).text(nomClient || '—', 350, cy + 20, { width: 189 });
      doc.font('Helvetica').fontSize(8.5).fillColor('#555');
      if (resident.compte_comptable) doc.text(`Compte ${resident.compte_comptable}`, 350, doc.y, { width: 189 });
      if (resident.adresse) doc.text(resident.adresse, 350, doc.y, { width: 189 });

      let y = cy + 76;
      const X = { date: 50, lib: 108, deb: 372, cre: 442, sol: 549 };
      const entete = () => {
        doc.rect(46, y, 503, 17).fill(GREEN);
        doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8);
        doc.text('Date', X.date, y + 5, { width: 54 });
        doc.text('Libellé', X.lib, y + 5, { width: 250 });
        doc.text('Débit', X.deb - 56, y + 5, { width: 56, align: 'right' });
        doc.text('Crédit', X.cre - 56, y + 5, { width: 56, align: 'right' });
        doc.text('Solde', X.sol - 62, y + 5, { width: 62, align: 'right' });
        y += 21;
      };
      entete();

      doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#555');
      doc.text('Report à nouveau au 1er janvier', X.lib, y, { width: 250 });
      doc.font('Helvetica-Bold').fillColor('#222')
        .text(fmtEur(report_a_nouveau), X.sol - 62, y, { width: 62, align: 'right' });
      y += 14;
      doc.moveTo(46, y - 2).lineTo(549, y - 2).lineWidth(0.5).stroke('#E7E1D4');
      y += 3;

      doc.font('Helvetica').fontSize(8.5);
      lignes.forEach((l, i) => {
        if (y > 730) { doc.addPage(); y = 46; entete(); doc.font('Helvetica').fontSize(8.5); }
        if (i % 2 === 1) doc.rect(46, y - 3, 503, 14).fillOpacity(0.045).fill(GREEN).fillOpacity(1);
        doc.fillColor('#555').text(fmtDate(l.date), X.date, y, { width: 54 });
        doc.fillColor(l.type === 'reglement' ? '#1E5C4A' : '#222')
          .text(l.libelle, X.lib, y, { width: 250, ellipsis: true });
        doc.fillColor('#222');
        doc.text(l.debit ? fmtEur(l.debit) : '', X.deb - 56, y, { width: 56, align: 'right' });
        doc.text(l.credit ? fmtEur(l.credit) : '', X.cre - 56, y, { width: 56, align: 'right' });
        doc.font('Helvetica-Bold').text(fmtEur(l.solde), X.sol - 62, y, { width: 62, align: 'right' });
        doc.font('Helvetica');
        y += 14;
      });

      y += 6;
      doc.rect(46, y, 503, 20).fill('#EFEAE0');
      doc.fillColor('#111').font('Helvetica-Bold').fontSize(9);
      doc.text(`Total ${annee}`, X.lib, y + 6, { width: 250 });
      doc.text(fmtEur(totaux.facture), X.deb - 56, y + 6, { width: 56, align: 'right' });
      doc.text(fmtEur(totaux.regle), X.cre - 56, y + 6, { width: 56, align: 'right' });
      doc.text(fmtEur(totaux.solde_fin), X.sol - 62, y + 6, { width: 62, align: 'right' });
      y += 30;

      const du = Number(solde_total) > 0.004;
      const avoirFav = Number(solde_total) < -0.004;
      doc.roundedRect(46, y, 503, 40, 6).fill(du ? '#F6E7E2' : '#E8F0EC');
      doc.fillColor(du ? '#A8402A' : '#175243').font('Helvetica-Bold').fontSize(11)
        .text(du ? `Solde restant dû : ${fmtEur(solde_total)}`
                 : (avoirFav ? `Avoir en votre faveur : ${fmtEur(Math.abs(solde_total))}`
                             : 'Compte soldé — aucun montant dû'),
          56, y + 8, { width: 483 });
      doc.font('Helvetica').fontSize(8).fillColor('#666')
        .text('Situation à la date d\u2019édition, toutes années confondues.', 56, y + 24, { width: 483 });
      y += 52;

      const annees = Object.keys(par_annee).sort().reverse();
      if (annees.length > 1) {
        doc.fillColor('#111').font('Helvetica-Bold').fontSize(9).text('Historique par année', 46, y);
        y += 14;
        doc.fontSize(8).fillColor('#666').font('Helvetica-Bold');
        doc.text('Année', 50, y, { width: 50 });
        doc.text('Facturé', 200, y, { width: 70, align: 'right' });
        doc.text('Réglé', 290, y, { width: 70, align: 'right' });
        doc.text('Solde fin d\u2019année', 380, y, { width: 100, align: 'right' });
        y += 12;
        doc.font('Helvetica').fillColor('#222');
        annees.forEach((a) => {
          const v = par_annee[a];
          doc.text(a, 50, y, { width: 50 });
          doc.text(fmtEur(v.facture), 200, y, { width: 70, align: 'right' });
          doc.text(fmtEur(v.regle), 290, y, { width: 70, align: 'right' });
          doc.font('Helvetica-Bold').text(fmtEur(v.solde), 380, y, { width: 100, align: 'right' });
          doc.font('Helvetica');
          y += 12;
        });
      }

      doc.fontSize(7).fillColor('#999')
        .text(`Relevé édité le ${new Date().toLocaleDateString('fr-FR')} — ${nomCamping}`,
          46, 790, { width: 503, align: 'center' });

      doc.end();
    } catch (err) { reject(err); }
  });
}

/* ============================================================
   RÉCAPITULATIF DE TRANSACTION — dossier de preuve d'une signature
   Reprend la structure d'un prestataire de services de confiance :
   émetteur · signataire · détail chronologique horodaté · empreintes.
   ============================================================ */
function buildRecapPdf({ camping = {}, resident = {}, document = {}, preuve = null }) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 46 });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const L = 46;
      const W = 595.28 - L * 2;
      const nomCamping = camping.raison_sociale || camping.nom || 'Camping';
      const signataire = preuve?.signataire_nom
        || `${resident.civilite || ''} ${resident.prenom || ''} ${resident.nom || ''}`.trim()
        || '—';
      // Le serveur tourne en UTC : sans fuseau explicite, les horodatages seraient
      // affichés avec 1 à 2 h de décalage selon la saison.
      const TZ = { timeZone: 'Europe/Paris' };
      const dt = (iso) => {
        if (!iso) return '—';
        const d = new Date(iso);
        return `${d.toLocaleDateString('fr-FR', TZ)} — ${d.toLocaleTimeString('fr-FR', { ...TZ, hour12: false })}`;
      };

      // ---- En-tête ----
      doc.rect(0, 0, 595.28, 4).fill(SAPIN);
      doc.fillColor(INK).font('Helvetica-Bold').fontSize(17)
        .text('RÉCAPITULATIF DE TRANSACTION', L, 40);
      doc.fillColor(GRIS).font('Helvetica').fontSize(8.5)
        .text('Dossier de preuve — signature électronique (règlement eIDAS UE n° 910/2014)', L, doc.y + 2);
      let y = doc.y + 16;

      const paire = (k, v, opts = {}) => {
        doc.fillColor(GRIS).font('Helvetica-Bold').fontSize(8.5).text(k, L, y, { width: 150 });
        doc.fillColor(opts.color || INK).font(opts.mono ? 'Courier' : 'Helvetica').fontSize(opts.size || 9)
          .text(String(v == null ? '—' : v), L + 155, y, { width: W - 155 });
        y = Math.max(doc.y, y + 13) + 2;
      };
      const titre = (t) => {
        y += 6;
        doc.fillColor(SAPIN).font('Helvetica-Bold').fontSize(9)
          .text(t.toUpperCase(), L, y, { characterSpacing: 0.8 });
        y = doc.y + 4;
        doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.7).stroke(HAIR);
        y += 8;
      };

      paire('Transaction', document.id || '—', { mono: true, size: 8 });
      paire('Document', document.titre);
      paire('Statut', document.statut === 'signe' ? 'Signé' : (document.statut || '—'));
      paire('Créée le', dt(document.created_at));
      paire('Envoyée le', dt(document.date_envoi));
      if (document.date_signature) paire('Signée le', dt(document.date_signature));

      titre('Émetteur');
      paire('Espace de travail', nomCamping);
      if (camping.adresse) paire('Adresse', camping.adresse);
      if (camping.email) paire('E-mail', camping.email);
      if (camping.siret) paire('SIRET', camping.siret);

      titre('Signataire');
      paire('Nom complet', signataire);
      paire('E-mail', preuve?.signataire_email || resident.email || '—');
      paire('Action', 'Signature');
      const ident = preuve?.identification || {};
      paire('Niveau de signature', 'Signature électronique simple');
      paire('Identification', ident.methode === 'otp_sms'
        ? `Code à usage unique par SMS — ${ident.telephone || ''}`
        : 'Lien personnel reçu par e-mail');
      if (preuve?.ip) paire('Adresse IP', preuve.ip);
      if (preuve?.user_agent) paire('Navigateur', String(preuve.user_agent).slice(0, 90), { size: 8 });

      // ---- Détail chronologique ----
      titre('Détail de la transaction');
      const evts = Array.isArray(document.evenements) ? document.evenements : [];
      if (!evts.length) {
        doc.fillColor(GRIS).font('Helvetica-Oblique').fontSize(9)
          .text('Aucun événement enregistré pour cette transaction.', L, y, { width: W });
        y = doc.y + 6;
      }
      for (const e of evts) {
        if (y > 720) { doc.addPage(); y = 50; }
        const yLigne = y;
        doc.fillColor(GRIS).font('Helvetica').fontSize(7.5)
          .text(dt(e.date), L, y, { width: 118 });
        if (e.ip) doc.fillColor(GRIS).fontSize(7).text(`IP ${e.ip}`, L, doc.y, { width: 118 });
        doc.fillColor(INK).font('Helvetica-Bold').fontSize(9)
          .text(e.libelle || '—', L + 126, yLigne, { width: W - 126 });
        if (e.detail) {
          doc.fillColor(GRIS).font('Helvetica').fontSize(7.5)
            .text(String(e.detail), L + 126, doc.y + 1, { width: W - 126 });
        }
        y = Math.max(doc.y, yLigne + 18) + 7;
        doc.moveTo(L, y - 4).lineTo(L + W, y - 4).lineWidth(0.4).stroke('#F0ECE2');
      }

      // ---- Empreintes ----
      if (y > 640) { doc.addPage(); y = 50; }
      titre('Intégrité du document');
      doc.fillColor(GRIS).font('Helvetica-Bold').fontSize(8).text('Empreinte du document présenté (SHA-256)', L, y);
      y = doc.y + 2;
      doc.fillColor(INK).font('Courier').fontSize(7.5)
        .text(document.hash_original || '—', L, y, { width: W });
      y = doc.y + 8;
      if (document.hash_signe) {
        doc.fillColor(GRIS).font('Helvetica-Bold').fontSize(8).text('Empreinte du document signé (SHA-256)', L, y);
        y = doc.y + 2;
        doc.fillColor(INK).font('Courier').fontSize(7.5).text(document.hash_signe, L, y, { width: W });
        y = doc.y + 8;
      }

      if (preuve?.consentement) {
        titre('Consentement recueilli');
        doc.fillColor(INK).font('Helvetica').fontSize(8).text(preuve.consentement, L, y, { width: W, lineHeight: 11 });
        y = doc.y + 6;
      }

      // ---- Pied de page ----
      const pied = 'Ce récapitulatif est extrait des journaux techniques de la plateforme Locamp. Il atteste des '
        + "événements survenus pendant la session de signature et de l'intégrité du document par empreinte SHA-256. "
        + 'La signature électronique simple tire sa valeur juridique du faisceau de preuves réuni ici '
        + '(art. 1366 et 1367 du Code civil).';
      const range = doc.bufferedPageRange ? doc.bufferedPageRange() : { start: 0, count: 1 };
      doc.fillColor(GRIS).font('Helvetica').fontSize(6.5)
        .text(pied, L, 780, { width: W, lineHeight: 8 });
      doc.text(`${nomCamping}${camping.siret ? ' — SIRET ' + camping.siret : ''}`, L, 806, { width: W, align: 'center' });

      doc.end();
    } catch (e) { reject(e); }
  });
}

// Attestation sur l'honneur d'absence (taxe de séjour), signée dans l'espace locataire.
function buildAbsencePdf({ camping = {}, resident = {}, emplacement = null, absence = {} }) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 56 });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      const W = doc.page.width - 112;

      doc.fillColor(INK).font('Helvetica-Bold').fontSize(13).text(camping.raison_sociale || camping.nom || 'Camping');
      doc.font('Helvetica').fontSize(8.5).fillColor(GRIS);
      if (camping.adresse) doc.text(camping.adresse);
      if (camping.siret) doc.text(`SIRET ${fmtSiret(camping.siret)}`);

      doc.moveDown(2.2);
      doc.fillColor(SAPIN).font('Helvetica-Bold').fontSize(17).text('Attestation sur l’honneur d’absence', { align: 'center' });
      doc.fillColor(GRIS).font('Helvetica').fontSize(9.5).text('Taxe de séjour', { align: 'center' });
      doc.moveDown(2);

      const nom = absence.signataire || [resident.civilite, resident.prenom, resident.nom].filter(Boolean).join(' ');
      const empl = emplacement && emplacement.numero ? `, résidant à l’emplacement ${emplacement.numero}` : '';
      const n = Number(absence.nuits || 0);
      doc.fillColor(INK).font('Helvetica').fontSize(11.5).text(
        `Je soussigné(e) ${nom}${empl} du camping ${camping.nom || camping.raison_sociale || ''}, atteste sur l’honneur que mon foyer et moi-même étions absents du camping`,
        { width: W, lineGap: 4 });
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').fontSize(12.5).text(
        `du ${fmtDate(absence.date_depart)} au ${fmtDate(absence.date_retour)}, soit ${n} nuit${n > 1 ? 's' : ''}.`,
        { width: W, align: 'center' });
      doc.moveDown(0.8);
      if (absence.motif) doc.font('Helvetica').fontSize(11).fillColor(INK).text(`Motif : ${absence.motif}`, { width: W });
      doc.moveDown(0.6);
      doc.font('Helvetica').fontSize(10.5).fillColor(INK).text(
        'Je demande que ces nuits ne soient pas comptées dans la taxe de séjour. Je certifie l’exactitude de ces informations '
        + 'et suis informé(e) qu’une fausse déclaration m’expose aux sanctions prévues par la loi (article 441-7 du Code pénal).',
        { width: W, lineGap: 3 });

      doc.moveDown(2);
      doc.font('Helvetica').fontSize(10).fillColor(GRIS).text(`Fait le ${fmtDate(String(absence.signe_le || '').slice(0, 10))}, signé électroniquement.`);
      doc.moveDown(0.6);
      const y = doc.y;
      try {
        const b64 = String(absence.signature_png || '').split(',')[1];
        if (b64) doc.image(Buffer.from(b64, 'base64'), 56, y, { fit: [220, 90] });
      } catch { /* signature illisible : la preuve reste en base */ }
      doc.rect(56, y, 220, 90).lineWidth(0.6).strokeColor(HAIR).stroke();
      doc.y = y + 104;

      // Statut côté camping
      const st = { envoyee: 'Reçue, en attente de validation', acceptee: 'Acceptée par le camping', refusee: 'Refusée par le camping' }[absence.statut] || '';
      if (st) {
        doc.font('Helvetica-Bold').fontSize(10).fillColor(absence.statut === 'refusee' ? '#A03A2C' : SAPIN)
          .text(`${st}${absence.traite_le ? ' le ' + fmtDate(String(absence.traite_le).slice(0, 10)) : ''}`);
        if (absence.reponse) doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(absence.reponse, { width: W });
      }

      doc.font('Helvetica').fontSize(7.5).fillColor(GRIS);
      doc.text(`Preuve de signature : session authentifiée de l’espace locataire · ${new Date(absence.signe_le).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}`
        + `${absence.ip ? ' · IP ' + absence.ip : ''}${absence.empreinte ? ' · empreinte SHA-256 ' + absence.empreinte : ''}`,
      56, doc.page.height - 90, { width: W, lineGap: 2 });
      doc.end();
    } catch (err) { reject(err); }
  });
}

module.exports = {
  buildAbsencePdf, fmtSiret, refProforma, piedLegal, buildContratPdf, buildFacturePdf, buildRelevePdf, buildRemisePdf, buildRecapPdf, mergeClauses, blocsContrat, fmtDate, fmtEur, canEmbedImage };

// Vérifie qu'une image est décodable par le moteur PDF (PNG/JPEG standard, non-CMYK).
function canEmbedImage(buffer) {
  try {
    const d = new PDFDocument();
    d.image(buffer, 0, 0, { width: 10 });
    return true;
  } catch (_) {
    return false;
  }
}
