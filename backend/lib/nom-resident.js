'use strict';
/* Nom affiché d'un résident, co-titulaire compris.
   Un couple signe souvent ensemble : « M. et Mme Jean et Marie Dupont »,
   ou « M. Jean Dupont et Mme Marie Martin » s'ils ne portent pas le même nom.
   Sans co-titulaire, on retombe sur « M. Jean Dupont ». */

const net = (s) => String(s == null ? '' : s).trim();

function aUnCoTitulaire(r) {
  return !!(r && (net(r.co_nom) || net(r.co_prenom)));
}

// Civilité commune d'un couple : « M. et Mme », « Mmes », « MM. ».
function civiliteCouple(c1, c2) {
  if (!c1 || !c2) return c1 || c2 || '';
  if (c1 === c2) return c1 === 'Mme' ? 'Mmes' : c1 === 'M.' ? 'MM.' : c1;
  return `${c1} et ${c2}`;
}

function nomResident(r, { civilite = true } = {}) {
  if (!r) return '';
  const civ1 = civilite ? net(r.civilite) : '';
  const p1 = net(r.prenom);
  const n1 = net(r.nom);
  if (!aUnCoTitulaire(r)) return [civ1, p1, n1].filter(Boolean).join(' ');

  const civ2 = civilite ? net(r.co_civilite) : '';
  const p2 = net(r.co_prenom);
  const n2 = net(r.co_nom) || n1;
  if (n2.toLowerCase() === n1.toLowerCase()) {
    const prenoms = [p1, p2].filter(Boolean).join(' et ');
    return [civiliteCouple(civ1, civ2), prenoms, n1].filter(Boolean).join(' ');
  }
  const un = [civ1, p1, n1].filter(Boolean).join(' ');
  const deux = [civ2, p2, n2].filter(Boolean).join(' ');
  return `${un} et ${deux}`;
}

module.exports = { nomResident, aUnCoTitulaire, civiliteCouple };
