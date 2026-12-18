// ============================================================
//  Annonces aux résidents : destinataires, texte, période d'affichage.
// ============================================================
const dfr = (d) => String(d).split('-').reverse().join('/');

// Résidents actifs visés : tout le camping, ou ceux dont l'emplacement est
// dans l'un des secteurs choisis.
function destinataires(residents, emplacements, secteurs) {
  const actifs = (residents || []).filter((r) => r.actif !== false);
  const liste = (secteurs || []).filter(Boolean);
  if (!liste.length) return actifs;
  const sect = {}; (emplacements || []).forEach((e) => { sect[e.id] = e.secteur || ''; });
  return actifs.filter((r) => r.emplacement_id && liste.includes(sect[r.emplacement_id]));
}

function periode({ debut, fin }) {
  if (debut && fin && debut !== fin) return `du ${dfr(debut)} au ${dfr(fin)}`;
  if (debut) return `le ${dfr(debut)}`;
  if (fin) return `jusqu’au ${dfr(fin)}`;
  return '';
}

// Le texte posé dans la messagerie de chaque résident.
function texteMessage(a) {
  const p = periode(a);
  return `📢 ${a.titre}${p ? ` — ${p}` : ''}\n\n${a.corps}`;
}

// Bandeau affiché tant que la date de fin n'est pas passée ; sans date de
// fin, pendant 14 jours. Une annonce retirée ne s'affiche plus.
function active(a, aujourdHui) {
  if (a.retiree_le) return false;
  if (a.fin) return a.fin >= aujourdHui;
  const d = new Date(String(a.created_at).slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 14);
  return d.toISOString().slice(0, 10) >= aujourdHui;
}

function verifier({ titre, corps, debut, fin }) {
  if (!String(titre || '').trim()) return 'Donnez un titre à l’annonce.';
  if (!String(corps || '').trim()) return 'Le message est vide.';
  if (String(corps).length > 4000) return 'Message trop long (4000 caractères max).';
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if ((debut && !re.test(debut)) || (fin && !re.test(fin))) return 'Date invalide.';
  if (debut && fin && fin < debut) return 'La date de fin est avant la date de début.';
  return null;
}

module.exports = { destinataires, texteMessage, periode, active, verifier };
