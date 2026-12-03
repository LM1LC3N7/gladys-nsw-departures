// The configuration read strictly: a refused field is named, never echoed;
// the key is never echoed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, readKey, readNumber, readRoutes } from '../src/config.js';
import { configErrors } from '../src/i18n.js';
import { KEY } from './helpers/setup.js';

test('defaults; the watches in slot order; ids kept as typed digits', () => {
  const c = normalizeConfig({
    stop3_stop: ' 2000335 ',
    stop1_stop: 200060,
    stop2_stop: '0123',
    api_key: ` ${KEY} `,
  });
  assert.equal(c.language, 'en');
  assert.equal(c.refreshSeconds, 60);
  assert.equal(c.dailyBudget, 10000);
  assert.equal(c.key, KEY);
  assert.deepEqual(
    c.watches.map((w) => `${w.kind}${w.slot}:${w.id}`),
    ['stop1:200060', 'stop2:0123', 'stop3:2000335'],
  );
  assert.deepEqual(c.errors, []);
});

test('a name or routes without a stop id: said on the stop field, the stop ignored', () => {
  const c = normalizeConfig({
    stop1_stop: '200060',
    stop2_name: 'Home',
    stop3_routes: 'T1',
    stop4_name: '  ',
    api_key: KEY,
  });
  assert.deepEqual(
    c.watches.map((w) => w.slot),
    [1],
  );
  assert.deepEqual(c.errors, [
    { field: 'stop2_stop', code: 'stop_missing' },
    { field: 'stop3_stop', code: 'stop_missing' },
  ]);
  assert.match(configErrors(c.errors).en, /Field stop2_stop is empty while the name or the routes/);
  assert.match(configErrors(c.errors).fr, /Le champ stop2_stop est vide/);
});

test('the key: "apikey " typed before it is taken away; CR, LF, spaces and short keys refused', () => {
  assert.equal(readKey(`apikey ${KEY}`), KEY);
  assert.equal(readKey(`ApiKey  ${KEY}`), KEY);
  for (const bad of [`${KEY}\r\nX-Evil: 1`, `${KEY} x`, 'short', `${KEY}\u0000`, 12345]) {
    assert.equal(readKey(bad), undefined, String(bad));
  }
  assert.equal(readKey('  '), null);
  assert.equal(readKey('a'.repeat(2049)), undefined);
});

test('numbers are plain decimals in range; blank is the default, never 0', () => {
  assert.equal(readNumber(''), null);
  assert.equal(readNumber('  '), null);
  assert.ok(Number.isNaN(readNumber('1e3')));
  assert.ok(Number.isNaN(readNumber('0x10')));
  assert.equal(normalizeConfig({ refresh_seconds: '' }).refreshSeconds, 60);
  for (const bad of ['29', '601', '45.5', 'abc', '1e2']) {
    const c = normalizeConfig({ refresh_seconds: bad });
    assert.equal(c.refreshSeconds, 60, bad);
    assert.deepEqual(c.errors, [{ field: 'refresh_seconds', code: 'refresh' }], bad);
  }
  for (const bad of ['499', '60001', '1000.5']) {
    const c = normalizeConfig({ daily_budget: bad });
    assert.equal(c.dailyBudget, 10000, bad);
    assert.deepEqual(c.errors, [{ field: 'daily_budget', code: 'budget' }]);
  }
  assert.equal(normalizeConfig({ daily_budget: '60000' }).dailyBudget, 60000);
  assert.equal(normalizeConfig({ daily_budget: '500' }).dailyBudget, 500);
});

test('stop ids: 3 to 10 digits only', () => {
  for (const bad of [
    '12',
    '12345678901',
    '20006a',
    '200 060',
    '../1',
    '2000\u000060',
    'G200060',
    '2.5',
  ]) {
    const c = normalizeConfig({ stop1_stop: bad });
    assert.equal(c.watches.length, 0, bad);
    assert.equal(c.errors[0].code, 'stop_invalid');
  }
  assert.equal(normalizeConfig({ stop1_stop: '100' }).watches.length, 1);
  assert.equal(normalizeConfig({ stop1_stop: '1234567890' }).watches.length, 1);
});

test('routes: upper-cased, unique, bounded', () => {
  assert.deepEqual(readRoutes('t1, T1 ;333,f1'), { routes: ['T1', '333', 'F1'] });
  assert.deepEqual(readRoutes('T1-A'), { error: 'routes_invalid' });
  assert.deepEqual(readRoutes('ABCDEFGHI'), { error: 'routes_invalid' });
  assert.deepEqual(readRoutes('1,2,3,4,5,6,7,8,9'), { error: 'routes_too_many' });
  assert.deepEqual(readRoutes('1,2,3,4,5,6,7,8'), {
    routes: ['1', '2', '3', '4', '5', '6', '7', '8'],
  });
});

test('a refused key or name is named, never echoed; a refused key is no key', () => {
  const secret = 'abc def-ghi!12345';
  const c = normalizeConfig({ api_key: secret, stop1_stop: '200060', stop1_name: 'Home\u0007' });
  assert.equal(c.key, null);
  const text = JSON.stringify([c, configErrors(c.errors)]);
  assert.ok(!text.includes(secret));
  assert.deepEqual(
    c.errors.map((e) => `${e.field}:${e.code}`),
    ['api_key:key_invalid', 'stop1_name:name_invalid'],
  );
});
