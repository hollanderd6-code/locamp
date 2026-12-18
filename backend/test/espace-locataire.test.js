'use strict';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
const test = require('node:test');
const assert = require('node:assert/strict');
const { blocApplis } = require('../lib/portail-auth');

test('e-mail d’invitation : bloc « installez l’application » avec le lien Google Play', () => {
  const h = blocApplis();
  assert.match(h, /Mon camping/);
  assert.match(h, /play\.google\.com\/store\/apps\/details\?id=com\.locamp\.portail/);
  assert.match(h, /notification/);
});
