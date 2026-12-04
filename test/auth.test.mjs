/**
 * Tests for the CodeM-token path.
 *
 * These cover the parts that decide whether the plugin can talk to the
 * Miaoda API at all: locating CodeM's config, decoding the JWT claims, and
 * turning every unavailability into an actionable message rather than a
 * thrown error.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { codemConfigPath, decodeJwtPayload, readCodemToken } from '../lib/auth.js';

/**
 * Build an unsigned JWT with the given claims.
 * @param {Record<string, unknown>} claims - payload.
 * @returns {string}
 */
function makeJwt(claims) {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.signature`;
}

/**
 * Run a body with CODEM_HOME pointed at a temp directory.
 * @param {import('node:test').TestContext} t - test context.
 * @param {Record<string, unknown>|string} config - config object, or raw text.
 * @param {() => void} body - assertions.
 */
function withCodemHome(t, config, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miaoda-link-codem-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (config !== undefined) {
    const text = typeof config === 'string' ? config : JSON.stringify(config);
    fs.writeFileSync(path.join(dir, 'config.json'), text, 'utf8');
  }
  const previous = process.env.CODEM_HOME;
  process.env.CODEM_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.CODEM_HOME;
    else process.env.CODEM_HOME = previous;
  });
  body();
}

test('codemConfigPath honours CODEM_HOME', (t) => {
  withCodemHome(t, {}, () => {
    assert.equal(path.basename(codemConfigPath()), 'config.json');
    assert.equal(path.dirname(codemConfigPath()), process.env.CODEM_HOME);
  });
});

test('decodeJwtPayload reads base64url claims', () => {
  const token = makeJwt({ exp: 1796347683, sub: 'ou_test' });
  const claims = decodeJwtPayload(token);
  assert.equal(claims.exp, 1796347683);
  assert.equal(claims.sub, 'ou_test');
});

test('decodeJwtPayload returns undefined for junk', () => {
  assert.equal(decodeJwtPayload('not-a-jwt'), undefined);
  assert.equal(decodeJwtPayload('a.!!!.c'), undefined);
  assert.equal(decodeJwtPayload(undefined), undefined);
});

test('readCodemToken reports a missing config with a hint', (t) => {
  withCodemHome(t, undefined, () => {
    const result = readCodemToken();
    assert.equal(result.ok, false);
    assert.match(result.reason, /读不到 CodeM 配置/);
    assert.ok(result.hint.length > 0);
  });
});

test('readCodemToken reports malformed JSON', (t) => {
  withCodemHome(t, '{ not json', () => {
    const result = readCodemToken();
    assert.equal(result.ok, false);
    assert.match(result.reason, /不是合法 JSON/);
  });
});

test('readCodemToken reports a config without a token', (t) => {
  withCodemHome(t, { auth: { oauth: {} } }, () => {
    const result = readCodemToken();
    assert.equal(result.ok, false);
    assert.match(result.reason, /没有用户 token/);
  });
});

test('readCodemToken returns a fresh token', (t) => {
  const token = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
  const config = {
    auth: { oauth: { userAccessToken: token, userInfo: { open_id: 'ou_abc' } } },
  };
  withCodemHome(t, config, () => {
    const result = readCodemToken();
    assert.equal(result.ok, true);
    assert.equal(result.token, token);
    assert.equal(result.openId, 'ou_abc');
    assert.ok(result.expiresAt > Date.now());
  });
});

test('readCodemToken rejects an expired token and says how to refresh', (t) => {
  const token = makeJwt({ exp: Math.floor(Date.now() / 1000) - 60 });
  const config = { auth: { oauth: { userAccessToken: token } } };
  withCodemHome(t, config, () => {
    const result = readCodemToken();
    assert.equal(result.ok, false);
    assert.match(result.reason, /已过期/);
    assert.match(result.hint, /CodeM/);
    assert.match(result.hint, /不需要重新扫码/);
  });
});

test('readCodemToken treats a token expiring within the skew as expired', (t) => {
  // 30s of life is inside the 60s grace window: using it would race the clock.
  const token = makeJwt({ exp: Math.floor(Date.now() / 1000) + 30 });
  const config = { auth: { oauth: { userAccessToken: token } } };
  withCodemHome(t, config, () => {
    const result = readCodemToken();
    assert.equal(result.ok, false);
    assert.match(result.reason, /已过期/);
  });
});

test('readCodemToken accepts a token whose claims cannot be decoded', (t) => {
  // No exp claim: we cannot prove it is stale, so let the server decide.
  const config = { auth: { oauth: { userAccessToken: 'opaque-token' } } };
  withCodemHome(t, config, () => {
    const result = readCodemToken();
    assert.equal(result.ok, true);
    assert.equal(result.token, 'opaque-token');
    assert.equal(result.expiresAt, undefined);
  });
});
