// ============================================================
//  Registres : PDF à présenter en cas de contrôle
// ============================================================
const PDFDocument = require('pdfkit');
const { fmtSiret } = require('./pdf');
const { niveau } = require('./duer-modeles');
const { CATEGORIES } = require('./registres');

const INK = '#17201C'; const SAPIN = '#1E5A46'; const GRIS = '#5B665F'; const HAIR = '#D5DBD5'; const PALE = '#EEF3EF'; const ROUGE = '#A03A2C'; const AMBRE = '#7A5A22';
const RESULTATS = { conforme: 'Conforme', reserves: 'Avec réserves', non_conforme: 'Non conforme', information: 'Pour information' };
const TYPES = { lave_linge: 'Lave-linge', seche_linge: 'Sèche-linge', essoreuse: 'Essoreuse' };

// Polices standard du PDF : tout caractère hors Windows-1252 serait illisible.
const txt = (v) => String(v ?? '').replace(/\r/g, '').replace(/[\u202f\u2009]/g, '\u00a0').replace(/→/g, '>').replace(/[≥≤]/g, (c) => (c === '≥' ? '>=' : '<='))
  .replace(/[^\n\x20-\x7e\u00a0-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/gu, '');
const jour = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '—');
const moment = (d) => (d ? new Date(d).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }) : '—');
const png = (s) => { const m = /^data:image\/png;base64,(.+)$/.exec(String(s || '')); return m ? Buffer.from(m[1], 'base64') : null; };

function creer({ paysage = false, camping, titre, sousTitre, projet = false }, remplir) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', layout: paysage ? 'landscape' : 'portrait', margins: { top: 44, left: 40, right: 40, bottom: 50 }, bufferPages: true, info: { Title: txt(titre) } });
      const morceaux = [];
      doc.on('data', (c) => morceaux.push(c)); doc.on('end', () => resolve(Buffer.concat(morceaux))); doc.on('error', reject);
      doc.fillColor(INK).font('Helvetica-Bold').fontSize(12).text(txt(camping.nom || camping.raison_sociale || 'Camping'));
      doc.font('Helvetica').fontSize(8.5).fillColor(GRIS);
      const id = [camping.raison_sociale && camping.raison_sociale !== camping.nom ? camping.raison_sociale : null, camping.adresse, camping.siret ? `SIRET ${fmtSiret(camping.siret)}` : null].filter(Boolean);
      if (id.length) doc.text(txt(id.join(' · ')));
      doc.moveDown(0.9).fillColor(SAPIN).font('Helvetica-Bold').fontSize(18).text(txt(titre));
      if (sousTitre) doc.fillColor(GRIS).font('Helvetica').fontSize(9.5).text(txt(sousTitre));
      if (projet) doc.moveDown(0.3).fillColor(ROUGE).font('Helvetica-Bold').fontSize(10.5).text('PROJET : ce document n’est pas encore vérifié ni signé.');
      doc.moveDown(0.9);
      remplir(doc);
      const { start, count } = doc.bufferedPageRange();
      for (let i = start; i < start + count; i += 1) {
        doc.switchToPage(i);
        doc.page.margins.bottom = 0;   // sinon écrire dans le pied crée une page
        const y = doc.page.height - 32;
        doc.font('Helvetica').fontSize(7.5).fillColor(GRIS)
          .text(txt(`${camping.nom || ''} · ${titre}${projet ? ' · PROJET' : ''} · imprimé le ${moment(new Date())}`), 40, y, { width: doc.page.width - 160, lineBreak: false })
          .text(`Page ${i - start + 1} / ${count}`, doc.page.width - 120, y, { width: 80, align: 'right', lineBreak: false });
      }
      doc.end();
    } catch (e) { reject(e); }
  });
}

const bas = (doc) => doc.page.height - doc.page.margins.bottom;
function place(doc, h) { if (doc.y + h > bas(doc)) doc.addPage(); doc.x = doc.page.margins.left; }
function sousTitre(doc, t, h = 60) {
  place(doc, h); doc.moveDown(0.5).fillColor(SAPIN).font('Helvetica-Bold').fontSize(12).text(txt(t), 40); doc.moveDown(0.35);
}
function paragraphe(doc, t, o = {}) { doc.fillColor(o.couleur || INK).font(o.gras ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.taille || 9.5).text(txt(t), 40, doc.y, { width: doc.page.width - 80, lineGap: 2 }); }

/* Tableau : la ligne passe entière à la page suivante, l'en-tête y est répété.
   Une ligne plus haute qu'une page est découpée. Cellule : texte ou { t, couleur, gras, image }. */
function tableau(doc, colonnes, lignes, vide = 'Aucune ligne.') {
  const W = doc.page.width - 80; const somme = colonnes.reduce((s, c) => s + c.l, 0); const l = colonnes.map((c) => (c.l / somme) * W);
  const P = 4; const T = 8;
  const police = (c) => doc.font(c && c.gras ? 'Helvetica-Bold' : 'Helvetica').fontSize(T);
  const entete = () => {
    let x = 40; const y = doc.y;
    doc.rect(40, y, W, 18).fill(SAPIN);
    colonnes.forEach((c, i) => { doc.fillColor('#fff').font('Helvetica-Bold').fontSize(T).text(txt(c.t), x + P, y + 5, { width: l[i] - 2 * P, height: 10, ellipsis: true, lineBreak: false }); x += l[i]; });
    doc.x = 40; doc.y = y + 18;
  };
  place(doc, 60); entete();
  if (!lignes.length) { doc.fillColor(GRIS).font('Helvetica-Oblique').fontSize(9).text(txt(vide), 44, doc.y + 6); doc.moveDown(0.8); return; }
  const maxi = doc.page.height - 44 - doc.page.margins.bottom - 24;
  // Découpe un texte trop haut pour une page.
  const couper = (cel, i) => {
    const o = typeof cel === 'object' && cel ? cel : { t: cel }; if (o.image) return [o];
    police(o); const larg = l[i] - 2 * P; const parts = []; let reste = txt(o.t);
    while (reste && doc.heightOfString(reste, { width: larg }) > maxi - 2 * P) {
      let a = 1; let b = reste.length;
      while (a < b) { const m = Math.ceil((a + b) / 2); if (doc.heightOfString(reste.slice(0, m), { width: larg }) <= maxi - 2 * P) a = m; else b = m - 1; }
      const esp = reste.lastIndexOf(' ', a); const c = esp > a * 0.6 ? esp : a;
      parts.push({ ...o, t: reste.slice(0, c) }); reste = reste.slice(c).trimStart();
    }
    parts.push({ ...o, t: reste }); return parts;
  };
  lignes.forEach((ligne, n) => {
    const dec = ligne.map(couper);
    for (let k = 0; k < Math.max(...dec.map((d) => d.length)); k += 1) {
      const cel = dec.map((d) => d[k] || { t: '' });
      const h = Math.max(18, ...cel.map((c, i) => { if (c.image) return 40; police(c); return doc.heightOfString(c.t || ' ', { width: l[i] - 2 * P }) + 2 * P; }));
      if (doc.y + h > bas(doc)) { doc.addPage(); entete(); }
      const y = doc.y; let x = 40;
      if (n % 2) doc.rect(40, y, W, h).fill('#F7F9F7');
      cel.forEach((c, i) => {
        if (c.image) { try { doc.image(c.image, x + P, y + 3, { fit: [l[i] - 2 * P, 34] }); } catch { /* signature illisible */ } }
        else { police(c); doc.fillColor(c.couleur || INK).text(c.t || '', x + P, y + P, { width: l[i] - 2 * P }); }
        x += l[i];
      });
      doc.moveTo(40, y + h).lineTo(40 + W, y + h).lineWidth(0.5).strokeColor(HAIR).stroke();
      doc.x = 40; doc.y = y + h;
    }
  });
  doc.moveDown(0.8);
}

const couleurResultat = (r) => (r === 'non_conforme' ? ROUGE : r === 'reserves' ? AMBRE : SAPIN);
const annulation = (e) => (e.annulee_at ? `\nLIGNE ANNULÉE le ${jour(e.annulee_at)} par ${e.annulee_par || '—'} : ${e.annulee_motif || ''}` : '');

/* ---------- Laverie ---------- */
function pdfLaverie({ camping, machines, entrees, manquantes, debut, fin }) {
  return creer({ camping, titre: 'Registre de vérification de la laverie', sousTitre: `Du ${jour(debut)} au ${jour(fin)} · vérification au moins une fois par semaine (décret n° 2012-412 du 23 mars 2012)` }, (doc) => {
    sousTitre(doc, 'Machines mises à disposition');
    tableau(doc, [{ t: 'Machine', l: 3 }, { t: 'Type', l: 2 }, { t: 'Numéro de série', l: 3 }, { t: 'En service', l: 1.4 }],
      machines.map((m) => [m.nom, TYPES[m.type] || m.type, m.numero_serie || '—', m.actif ? 'Oui' : 'Retirée']), 'Aucune machine déclarée.');
    sousTitre(doc, 'Points contrôlés');
    paragraphe(doc, 'Lave-linge et essoreuse : la machine ne démarre pas porte ou couvercle ouvert ; la porte reste verrouillée jusqu’à l’arrêt complet. Sèche-linge : il s’arrête à l’ouverture de la porte. Une machine en défaut est mise hors service jusqu’à sa réparation.');
    sousTitre(doc, 'Vérifications');
    tableau(doc, [{ t: 'Date', l: 1.3 }, { t: 'Machines', l: 4 }, { t: 'Observations', l: 3.4 }, { t: 'Vérifié par', l: 1.9 }, { t: 'Signature', l: 1.9 }],
      entrees.map((e) => {
        const ms = e.donnees?.machines || [];
        return [{ t: jour(e.date_constat), gras: true }, { t: ms.map((m) => `${m.nom} : ${{ ok: 'conforme', defaut: 'DÉFAUT, mise hors service', arret: 'hors service' }[m.etat] || m.etat}${m.remarque ? ` (${m.remarque})` : ''}`).join('\n'), couleur: e.annulee_at ? GRIS : undefined },
          { t: `${e.donnees?.affiches === false ? 'Affiches de sécurité à remettre. ' : ''}${e.observations || 'Rien à signaler.'}${annulation(e)}`, couleur: e.annulee_at ? GRIS : e.resultat === 'non_conforme' ? ROUGE : undefined },
          `${e.signataire_nom || '—'}\nsigné le ${moment(e.signe_le)}`, png(e.signature_png) ? { image: png(e.signature_png) } : '—'];
      }), 'Aucune vérification sur cette période.');
    if (manquantes.length) paragraphe(doc, `Semaines sans vérification enregistrée : ${manquantes.map((s) => `du ${jour(s)}`).join(', ')}.`, { taille: 8.5, couleur: GRIS });
  });
}

/* ---------- Sécurité ---------- */
const CHAMPS_FICHE = [
  ['exploitant', 'Exploitant'], ['classement', 'Classement de l’établissement'], ['capacite', 'Capacité (emplacements, personnes)'], ['responsable', 'Responsable de la sécurité'],
  ['personnel', 'Personnel chargé du service d’incendie'], ['moyens', 'Moyens de secours (extincteurs, points d’eau, alarme, défibrillateur)'], ['coupures', 'Coupures d’urgence (électricité, gaz, eau)'],
  ['rassemblement', 'Point de rassemblement et accès des secours'], ['consignes', 'Consignes en cas d’incendie ou d’évacuation'], ['consignes_handicap', 'Consignes pour les personnes en situation de handicap'],
  ['telephones', 'Numéros utiles'],
];
function pdfSecurite({ camping, fiche, controles, entrees, documents, debut, fin }) {
  return creer({ camping, titre: 'Registre de sécurité', sousTitre: `Interventions du ${jour(debut)} au ${jour(fin)}` }, (doc) => {
    sousTitre(doc, 'Renseignements et consignes');
    tableau(doc, [{ t: 'Rubrique', l: 2.4 }, { t: 'Contenu', l: 7 }], CHAMPS_FICHE.map(([k, n]) => [{ t: n, gras: true }, fiche[k] ? fiche[k] : { t: 'À compléter', couleur: AMBRE }]));
    sousTitre(doc, 'Vérifications périodiques');
    const ETAT = { ok: ['À jour', SAPIN], fait: ['Faite', SAPIN], bientot: ['À prévoir', AMBRE], retard: ['En retard', ROUGE], jamais: ['Aucune enregistrée', AMBRE] };
    tableau(doc, [{ t: 'Vérification', l: 4 }, { t: 'Dernière', l: 1.6 }, { t: 'Résultat', l: 2 }, { t: 'Prochaine', l: 1.6 }, { t: 'État', l: 2 }],
      controles.filter((c) => c.etat !== 'non_concerne').map((c) => [c.nom, jour(c.derniere), RESULTATS[c.resultat] || '—', jour(c.prochaine), { t: ETAT[c.etat][0], couleur: ETAT[c.etat][1], gras: true }]));
    sousTitre(doc, 'Interventions, travaux et événements');
    const pieces = (id) => documents.filter((d) => d.entree_id === id).map((d) => d.titre);
    tableau(doc, [{ t: 'Date', l: 1.35 }, { t: 'Objet', l: 2.3 }, { t: 'Observations', l: 4.4 }, { t: 'Entreprise et signataire', l: 2.3 }, { t: 'Signature', l: 1.8 }],
      entrees.map((e) => [{ t: jour(e.date_constat), gras: true },
        { t: `${CATEGORIES[e.categorie]?.nom || e.categorie}\n${RESULTATS[e.resultat]}`, couleur: e.annulee_at ? GRIS : couleurResultat(e.resultat), gras: !e.annulee_at },
        { t: [e.observations, e.observations_signataire ? `Observations de l’entreprise : ${e.observations_signataire}` : '', pieces(e.id).length ? `Documents joints : ${pieces(e.id).join(', ')}` : ''].filter(Boolean).join('\n') + annulation(e) || '—', couleur: e.annulee_at ? GRIS : undefined },
        [e.entreprise, e.signataire_nom ? `${e.signataire_nom}${e.signataire_qualite ? `, ${e.signataire_qualite}` : ''}` : '', e.signe_le ? `signé le ${moment(e.signe_le)}` : ''].filter(Boolean).join('\n') || '—',
        png(e.signature_png) ? { image: png(e.signature_png) } : 'Non signé']), 'Aucune intervention sur cette période.');
    sousTitre(doc, 'Documents conservés');
    tableau(doc, [{ t: 'Document', l: 5 }, { t: 'Ajouté le', l: 1.5 }, { t: 'Par', l: 2 }], documents.map((d) => [d.titre, jour(d.created_at), d.auteur_nom || '—']), 'Aucun document.');
  });
}

/* ---------- DUER ---------- */
function pdfDuer({ camping, version, historique = [] }) {
  const c = version.contenu || {}; const projet = version.statut !== 'signee';
  return creer({ paysage: true, camping, projet, titre: 'Document unique d’évaluation des risques professionnels',
    sousTitre: projet ? 'Mise à jour en préparation' : `Version ${version.numero} signée le ${moment(version.signe_le)}` }, (doc) => {
    if (c.presentation) { sousTitre(doc, 'Présentation'); paragraphe(doc, c.presentation); }
    sousTitre(doc, 'Conditions de l’évaluation');
    tableau(doc, [{ t: 'Rubrique', l: 2 }, { t: 'Contenu', l: 7 }], [['Effectif', c.effectif], ['Personnes ayant participé', c.participants], ['Consultation du document', c.consultation],
      ['Exposition aux facteurs de risques professionnels', c.penibilite]].map(([k, v]) => [{ t: k, gras: true }, v || { t: 'À compléter', couleur: AMBRE }]));
    paragraphe(doc, 'Cotation : gravité de 1 (gêne légère) à 4 (très grave) multipliée par la probabilité de 1 (rare) à 4 (fréquente). Risque faible de 1 à 3, moyen de 4 à 7, élevé à partir de 8.', { taille: 8.5, couleur: GRIS });
    const coul = { Élevé: ROUGE, Moyen: AMBRE, Faible: SAPIN };
    (c.unites || []).forEach((u, i) => {
      sousTitre(doc, `${i + 1}. ${u.nom}`, 130);
      if (u.description) { paragraphe(doc, u.description, { taille: 9, couleur: GRIS }); doc.moveDown(0.4); }
      tableau(doc, [{ t: 'Danger', l: 2 }, { t: 'Situation', l: 2.7 }, { t: 'G x P', l: 0.75 }, { t: 'Niveau', l: 0.95 }, { t: 'Mesures en place', l: 2.9 }, { t: 'Actions à mener', l: 3.4 }, { t: 'Qui, quand', l: 1.6 }],
        u.risques.map((r) => [{ t: r.danger + (r.a_verifier ? '\n(à vérifier)' : ''), gras: true }, r.situation, `${r.gravite} x ${r.probabilite}`, { t: niveau(r), couleur: coul[niveau(r)], gras: true },
          r.mesures || { t: r.a_verifier ? 'À compléter' : 'Aucune indiquée', couleur: AMBRE }, r.actions || '—', [r.responsable, r.echeance ? jour(r.echeance) : '', r.fait ? 'Fait' : ''].filter(Boolean).join('\n') || '—']), 'Aucun risque.');
    });
    const actions = (c.unites || []).flatMap((u) => u.risques.filter((r) => r.actions && !r.fait).map((r) => ({ ...r, unite: u.nom }))).sort((a, b) => b.gravite * b.probabilite - a.gravite * a.probabilite);
    sousTitre(doc, 'Actions de prévention et de protection, par priorité', 90);
    tableau(doc, [{ t: 'Niveau', l: 0.9 }, { t: 'Risque', l: 2.4 }, { t: 'Poste', l: 2.4 }, { t: 'Action', l: 5 }, { t: 'Responsable', l: 1.6 }, { t: 'Échéance', l: 1.1 }],
      actions.map((r) => [{ t: niveau(r), couleur: coul[niveau(r)], gras: true }, r.danger, r.unite, r.actions, r.responsable || '—', jour(r.echeance)]), 'Aucune action en cours.');
    if (!projet) {
      sousTitre(doc, 'Signature de l’employeur', 150);
      paragraphe(doc, `${version.signataire_nom}, le ${moment(version.signe_le)}${version.motif ? `\nMotif de cette version : ${version.motif}` : ''}`);
      const s = png(version.signature_png); if (s) { const y = doc.y + 6; try { doc.image(s, 40, y, { fit: [200, 70] }); } catch { /* signature illisible */ } doc.y = y + 74; }
      paragraphe(doc, `Empreinte SHA-256 : ${version.empreinte}`, { taille: 7, couleur: GRIS });
    }
    if (historique.length) {
      sousTitre(doc, 'Versions conservées (40 ans)', 80);
      tableau(doc, [{ t: 'Version', l: 1 }, { t: 'Signée le', l: 2 }, { t: 'Par', l: 3 }, { t: 'Motif', l: 6 }], historique.map((v) => [String(v.numero), moment(v.signe_le), v.signataire_nom, v.motif || '—']));
    }
  });
}

// Affichage obligatoire : où et comment consulter le document unique.
function pdfAffiche({ camping, consultation }) {
  return creer({ camping, titre: 'Document unique d’évaluation des risques' }, (doc) => {
    doc.moveDown(3).fillColor(INK).font('Helvetica-Bold').fontSize(22).text('Avis aux salariés', { align: 'center' }).moveDown(1.2);
    doc.font('Helvetica').fontSize(16).text(txt(consultation), { align: 'center', lineGap: 7 });
  });
}

// Dernière page d'un dossier : pièces qui n'ont pas pu y être jointes.
function pdfManquants({ camping, titres }) {
  return creer({ camping, titre: 'Pièces à imprimer séparément' }, (doc) => {
    paragraphe(doc, 'Ces documents sont bien conservés dans le registre, mais ils n’ont pas pu être ajoutés à ce fichier (document protégé, illisible ou dossier trop lourd). Ouvrez-les un par un depuis le registre de sécurité.');
    doc.moveDown(0.6); tableau(doc, [{ t: 'Document', l: 1 }], titres.map((x) => [x]));
  });
}

/* Réunit plusieurs PDF et images en un seul fichier. Une pièce illisible
   (PDF protégé…) n'empêche pas l'impression : elle est signalée. */
async function assembler(parties) {
  const { PDFDocument: Lib } = require('pdf-lib');
  const out = await Lib.create(); const ecartes = [];
  for (const p of parties) {
    try {
      const buffer = typeof p.buffer === 'function' ? await p.buffer() : p.buffer;
      if (p.mime === 'image/jpeg') {
        const img = await out.embedJpg(buffer); const page = out.addPage([595.28, 841.89]);
        const r = Math.min(515 / img.width, 762 / img.height, 1); page.drawImage(img, { x: (595.28 - img.width * r) / 2, y: 841.89 - 40 - img.height * r, width: img.width * r, height: img.height * r });
      } else {
        const src = await Lib.load(buffer); (await out.copyPages(src, src.getPageIndices())).forEach((x) => out.addPage(x));
      }
    } catch (e) { console.error('[registres:assembler]', p.titre, e.message); ecartes.push(p.titre); }
  }
  return { pdf: Buffer.from(await out.save()), ecartes };
}

module.exports = { pdfLaverie, pdfSecurite, pdfDuer, pdfAffiche, pdfManquants, assembler, CHAMPS_FICHE, TYPES };
