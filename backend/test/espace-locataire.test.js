'use strict';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
const test = require('node:test');
const assert = require('node:assert/strict');
const { blocApplis } = require('../lib/portail-auth');

test('e-mail d’invitation : bloc « installez l’application », App Store et Google Play', () => {
  const h = blocApplis();
  assert.match(h, /Locamp Locataire/);
  assert.match(h, /apps\.apple\.com\/fr\/app\/locamp-locataire\/id6790809673/);
  assert.match(h, /play\.google\.com\/store\/apps\/details\?id=com\.locamp\.portail/);
  assert.match(h, /notification/);
});

test('e-mail d’un salarié ou d’un membre de l’équipe : Locamp Gestion, pas l’appli locataire', () => {
  const h = require('../lib/applis').blocApplisGestion();
  assert.match(h, /Locamp Gestion/);
  assert.match(h, /locamp-gestion\/id6790808916/);
  assert.match(h, /id=locamp\.onrender\.com/);
  assert.doesNotMatch(h, /locataire|com\.locamp\.portail/i);
});
