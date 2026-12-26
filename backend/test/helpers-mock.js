// Faux client Supabase minimal pour tester la logique métier sans vraie base.
// Supporte : from().select().eq().neq().not().in().filter('cs').order().contains().maybeSingle()/then, update().eq().
const crypto = require('crypto');
// rpc() renvoie `version` (1 par défaut : le code se comporte comme avant db/16).
function makeSupabaseMock(store, { version = 1, cles = {} } = {}) {
  function query(table) {
    let rows = [...(store[table] || [])];
    let compter = false; // select('id', { count: 'exact', head: true })
    const api = {
      select(_c, o) { if (o && o.count) compter = true; return api; },
      eq(k, v) { rows = rows.filter((r) => r[k] === v); return api; },
      in(k, vals) { rows = rows.filter((r) => vals.includes(r[k])); return api; },
      ilike(k, pat) { // % et _ comme en SQL, insensible à la casse
        const rx = new RegExp('^' + String(pat).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 'i');
        rows = rows.filter((r) => r[k] != null && rx.test(r[k])); return api;
      },
      like(k, pat) { const rx = new RegExp('^' + String(pat).replace(/%/g, '.*') + '$'); rows = rows.filter((r) => r[k] != null && rx.test(r[k])); return api; },
      neq(k, v) { rows = rows.filter((r) => r[k] !== v); return api; },
      not(k, op, v) { if (op === 'is' && v === null) rows = rows.filter((r) => r[k] != null); return api; },
      filter(k, op, v) { // seul « cs » (containment jsonb) est utilisé par le code
        if (op === 'cs') {
          const needle = JSON.parse(v)[0];
          rows = rows.filter((r) => Array.isArray(r[k]) && r[k].some((x) => Object.entries(needle).every(([kk, vv]) => x[kk] === vv)));
        }
        return api;
      },
      is(k, v) { rows = rows.filter((r) => (v === null ? r[k] == null : r[k] === v)); return api; },
      gte(k, v) { rows = rows.filter((r) => String(r[k]) >= String(v)); return api; },
      lte(k, v) { rows = rows.filter((r) => String(r[k]) <= String(v)); return api; },
      lt(k, v) { rows = rows.filter((r) => String(r[k]) < String(v)); return api; },
      limit(n) { rows = rows.slice(0, n); return api; },
      order(k, opts) { const asc = !opts || opts.ascending !== false; rows.sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * (asc ? 1 : -1)); return api; },
      contains(k, val) { // jsonb contains [{facture_id}]
        const needle = val[0];
        rows = rows.filter((r) => Array.isArray(r[k]) && r[k].some((x) => Object.entries(needle).every(([kk, vv]) => x[kk] === vv)));
        return api;
      },
      maybeSingle() { return Promise.resolve({ data: rows[0] || null, error: null }); },
      single() { return Promise.resolve({ data: rows[0] || null, error: null }); },
      then(res) { return Promise.resolve(compter ? { data: null, count: rows.length, error: null } : { data: rows, error: null }).then(res); },
      insert(lignes) { // identifiant et date posés ; une clé primaire (cles[table]) déjà prise renvoie 23505
        const l = (Array.isArray(lignes) ? lignes : [lignes]).map((x) => ({ ...(cles[table] ? {} : { id: crypto.randomUUID() }), created_at: new Date().toISOString(), ...x }));
        const dup = cles[table] && l.some((x) => (store[table] || []).some((r) => cles[table].every((k) => r[k] === x[k])));
        if (!dup) store[table] = [...(store[table] || []), ...l];
        const rep = { data: dup ? null : l, error: dup ? { code: '23505', message: 'duplicate key' } : null };
        const i = { select() { return i; }, single() { return Promise.resolve({ ...rep, data: rep.data && rep.data[0] }); }, then(res) { return Promise.resolve(rep).then(res); } };
        return i;
      },
      upsert(ligne) { // sur camping_id
        const ex = (store[table] || []).find((r) => r.camping_id === ligne.camping_id);
        if (ex) Object.assign(ex, ligne); else store[table] = [...(store[table] || []), { ...ligne }];
        return Promise.resolve({ data: null, error: null });
      },
      delete() {
        const filtres = [];
        const run = () => { const ote = rows.filter((r) => filtres.every((f) => f(r))); store[table] = (store[table] || []).filter((r) => !ote.includes(r)); return { data: ote, error: null }; };
        const d = {
          eq(k, v) { filtres.push((r) => r[k] === v); return d; },
          in(k, vals) { filtres.push((r) => vals.includes(r[k])); return d; },
          select() { return d; },
          then(res) { return Promise.resolve(run()).then(res); },
        };
        return d;
      },
      update(patch) {
        // Filtres chaînables (.eq().eq()…), appliqués à l'exécution ; .select().single() renvoie la ligne modifiée.
        const targets = rows;
        const filtres = [];
        const run = () => {
          const hit = (store[table] || []).filter((r) => targets.includes(r) && filtres.every((f) => f(r)));
          hit.forEach((r) => Object.assign(r, patch));
          return hit;
        };
        const u = {
          eq(k, v) { filtres.push((r) => r[k] === v); return u; },
          in(k, vals) { filtres.push((r) => vals.includes(r[k])); return u; },
          is(k, v) { filtres.push((r) => (v === null ? r[k] == null : r[k] === v)); return u; },
          select() { return u; },
          maybeSingle() { return u.single(); },
          single() { const hit = run(); return Promise.resolve({ data: hit[0] || null, error: null }); },
          then(res) { run(); return Promise.resolve({ data: null, error: null }).then(res); },
        };
        return u;
      },
    };
    return api;
  }
  return { from: query, rpc: () => Promise.resolve({ data: version, error: null }) };
}
module.exports = { makeSupabaseMock };
