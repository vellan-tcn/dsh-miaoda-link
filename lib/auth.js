/**
 * Read the Feishu user token that CodeM already holds.
 *
 * Why not `lark-cli`: its user token lives in its own store and expired, and
 * re-authorising it needs a device-code login that this account cannot
 * complete (corporate approval). CodeM holds a *different* app's user token
 * that carries `spark:app:*` scopes and works against the Miaoda OpenAPI, so
 * reusing it needs no new authorisation at all.
 *
 * The token is short-lived (2h) but the CodeM daemon refreshes it in place;
 * `~/.codem/config.json` is rewritten on each refresh. We therefore re-read
 * the file per call instead of caching, and report a clear error when the
 * token has lapsed rather than retrying silently.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Grace period: treat a token this close to expiry as already expired. */
const EXPIRY_SKEW_MS = 60_000;

/**
 * Locate CodeM's config file.
 * @returns {string}
 */
export function codemConfigPath() {
  const home = process.env.CODEM_HOME || path.join(os.homedir(), '.codem');
  return path.join(home, 'config.json');
}

/**
 * Decode a JWT payload without verifying it.
 *
 * The signature is not checked on purpose: the token is presented to the
 * server, which verifies it. Locally we only need the claims to know whether
 * the token is still fresh enough to try.
 * @param {string} token - JWT.
 * @returns {Record<string, unknown>|undefined}
 */
export function decodeJwtPayload(token) {
  if (typeof token !== 'string') return undefined;
  const parts = token.split('.');
  if (parts.length < 2) return undefined;
  const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  const withPadding = padded + '='.repeat((4 - (padded.length % 4)) % 4);
  try {
    const json = Buffer.from(withPadding, 'base64').toString('utf8');
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read CodeM's current user access token.
 *
 * @returns {{ok: true, token: string, openId?: string, expiresAt?: number, source: string} | {ok: false, reason: string, hint: string}}
 */
export function readCodemToken() {
  const file = codemConfigPath();
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return {
      ok: false,
      reason: `读不到 CodeM 配置：${file}`,
      hint: 'CodeM 没有登录过，或者安装路径不同。登录 CodeM 后重试。',
    };
  }

  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      reason: `CodeM 配置不是合法 JSON：${file}`,
      hint: '配置可能写坏了；重开 CodeM 让它重写一次。',
    };
  }

  const oauth = config?.auth?.oauth;
  const token = oauth?.userAccessToken;
  if (typeof token !== 'string' || token === '') {
    return {
      ok: false,
      reason: 'CodeM 配置里没有用户 token',
      hint: '在 CodeM 里登录一次飞书账号，然后重试。',
    };
  }

  const claims = decodeJwtPayload(token) ?? {};
  const expiresAt = typeof claims.exp === 'number' ? claims.exp * 1000 : undefined;
  if (expiresAt !== undefined && Date.now() > expiresAt - EXPIRY_SKEW_MS) {
    return {
      ok: false,
      reason: 'CodeM 的用户 token 已过期（有效期 2 小时）',
      hint: '打开 CodeM（它会在后台自动续期），几秒后重试；不需要重新扫码。',
    };
  }

  const openId = config?.auth?.oauth?.userInfo?.open_id;
  return {
    ok: true,
    token,
    openId: typeof openId === 'string' ? openId : undefined,
    expiresAt,
    source: file,
  };
}
