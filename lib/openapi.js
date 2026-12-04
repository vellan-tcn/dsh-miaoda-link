/**
 * Direct calls to the Miaoda OpenAPI, using the token CodeM already holds.
 *
 * `lark-cli` is the documented path, but it needs its own device-code login,
 * which this account cannot complete. The OpenAPI is the same surface
 * `lark-cli` wraps, and CodeM's user token carries the `spark:app:*` scopes,
 * so calling it directly removes the authorisation blocker entirely.
 *
 * Only the two reads this plugin needs live here: list releases and get one
 * release. Publishing still goes through `dsh-miaoda`, which owns the
 * commit / push / release pipeline.
 */

import { readCodemToken } from './auth.js';

/** Miaoda OpenAPI host. */
const API_BASE = 'https://open.feishu.cn/open-apis';

/** A single request should never hang a release check. */
const TIMEOUT_MS = 30_000;

/**
 * Perform one authorised GET against the OpenAPI.
 *
 * Errors are returned, never thrown: every caller turns them into a tool
 * result, and an exception here would surface as an opaque tool failure
 * instead of the reason the check could not run.
 *
 * @param {string} pathname - path below `/open-apis`.
 * @returns {Promise<{ok: boolean, data?: any, error?: string, hint?: string}>}
 */
async function get(pathname) {
  const auth = readCodemToken();
  if (!auth.ok) return { ok: false, error: auth.reason, hint: auth.hint };

  const url = `${API_BASE}${pathname}`;
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `请求妙搭接口失败：${message}`, hint: '检查网络或代理后重试。' };
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      error: `妙搭接口返回了非 JSON（HTTP ${response.status}）`,
      hint: '通常是被网关拦截；确认网络正常后重试。',
    };
  }

  const code = payload?.code;
  if (code !== 0) {
    const message = typeof payload?.msg === 'string' && payload.msg !== '' ? payload.msg : `HTTP ${response.status}`;
    // 99991663/99991664/99991668 are token failures: say what to do about it.
    if ([99991663, 99991664, 99991668].includes(code) || response.status === 401) {
      return {
        ok: false,
        error: `妙搭接口拒绝了 token：${message}`,
        hint: '打开 CodeM 让它续期（几秒即可），然后重试；不需要重新扫码。',
      };
    }
    return { ok: false, error: `妙搭接口报错（code=${code}）：${message}` };
  }

  return { ok: true, data: payload?.data };
}

/**
 * List an app's releases, newest first.
 * @param {string} appId - Miaoda app id.
 * @param {{pageSize?: number}} [options]
 * @returns {Promise<{ok: boolean, releases?: any[], error?: string, hint?: string}>}
 */
export async function listReleases(appId, options = {}) {
  const size = Number.isFinite(options.pageSize) && options.pageSize > 0 ? Math.min(options.pageSize, 100) : 10;
  const result = await get(`/spark/v1/apps/${encodeURIComponent(appId)}/releases?page_size=${size}`);
  if (!result.ok) return result;
  const releases = Array.isArray(result.data?.releases) ? result.data.releases : [];
  return { ok: true, releases };
}

/**
 * Get one release, including its `commit_id` and `online_url`.
 * @param {string} appId - Miaoda app id.
 * @param {string} releaseId - release id.
 * @returns {Promise<{ok: boolean, release?: any, error?: string, hint?: string}>}
 */
export async function getRelease(appId, releaseId) {
  const result = await get(
    `/spark/v1/apps/${encodeURIComponent(appId)}/releases/${encodeURIComponent(releaseId)}`,
  );
  if (!result.ok) return result;
  const release = result.data?.release;
  if (!release || typeof release !== 'object') {
    return { ok: false, error: '妙搭接口没有返回 release 内容' };
  }
  return { ok: true, release };
}
