// Chiffrement des mots de passe des boîtes e-mail (AES-256-GCM).
// Le camping est lié au chiffré : un secret recopié sur un autre camping
// ne se déchiffre pas. Sans clé configurée, on refuse au lieu d'utiliser
// une clé connue de tous.
const crypto = require('crypto');

let _cle = null; let _source = null;
function cle() {
  const source = process.env.EMAILS_KEY || process.env.EFACTURE_KEY || process.env.JWT_SECRET;
  if (!source) throw new Error('Aucune clé de chiffrement configurée');
  if (_source !== source) { _cle = crypto.scryptSync(source, 'locamp-emails-v1', 32); _source = source; }
  return _cle;
}
function chiffrer(texte, contexte) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cle(), iv);
  c.setAAD(Buffer.from(String(contexte)));
  const data = Buffer.concat([c.update(String(texte), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join(':');
}
// Lève une erreur si le secret est illisible (clé changée, donnée altérée).
function dechiffrer(str, contexte) {
  const [iv, tag, data] = String(str).split(':').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', cle(), iv);
  d.setAAD(Buffer.from(String(contexte)));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}
module.exports = { chiffrer, dechiffrer };
