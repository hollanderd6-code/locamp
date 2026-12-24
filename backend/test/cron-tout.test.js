const test = require('node:test');
const assert = require('node:assert/strict');
const { makeSupabaseMock } = require('./helpers-mock');

test('CRON /tout — chaque tâche à son heure de Paris', () => {
  require.cache[require.resolve('../lib/supabase')] = { exports: { supabase: makeSupabaseMock({}) } };
  const { tachesDues } = require('../routes/cron');
  assert.deepEqual(tachesDues({ jour: 12, h: 3, m: 30 }), ['notifs-differees', 'emails']);
  assert.deepEqual(tachesDues({ jour: 12, h: 5, m: 0 }), ['notifs-differees', 'cloture-fiscale', 'emails']);
  assert.deepEqual(tachesDues({ jour: 12, h: 5, m: 15 }), ['notifs-differees', 'emails'], 'une seule fois par jour');
  assert.deepEqual(tachesDues({ jour: 12, h: 6, m: 5 }), ['notifs-differees', 'emails']);
  assert.deepEqual(tachesDues({ jour: 1, h: 6, m: 5 }), ['notifs-differees', 'facturation-mensuelle', 'emails']);
  assert.deepEqual(tachesDues({ jour: 1, h: 7, m: 14 }), ['notifs-differees', 'relances', 'emails']);
  assert.deepEqual(tachesDues({ jour: 9, h: 8, m: 0 }), ['notifs-differees', 'echeances', 'emails']);
  assert.deepEqual(tachesDues({ jour: 9, h: 9, m: 0 }), ['notifs-differees', 'signatures', 'registres', 'emails']);
});
