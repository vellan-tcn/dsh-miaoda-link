/**
 * Post-release verification: did the release actually carry this commit?
 *
 * `+release-create` is not a promise that your code went out. The documented
 * pipeline re-reads `commit_id` from the finished release, and that is the
 * only field tying a green release to a specific tree. Without the check, a
 * release built from a stale base — the `400002552` case, or a push that
 * silently landed nothing — reports `finished` and looks like success while
 * production still runs the previous build. That is the fake green this file
 * exists to catch.
 */

import fs from 'node:fs';
import path from 'node:path';

import { runCommand } from './preflight.js';
import { getRelease, listReleases } from './openapi.js';

/** Where `npm i -g` puts the CLI's Node entry on this platform. */
const LARK_ENTRY_CANDIDATES = (appData) => [
  path.join(appData, 'npm', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js'),
  path.join(appData, 'npm', 'node_modules', 'lark-cli', 'scripts', 'run.js'),
];

/**
 * Resolve a `lark-cli` found on PATH to its Node entry script.
 *
 * `lark-cli` is not always installed by `npm i -g`: on this machine it lives
 * in a standalone Node distribution (`.codem\node\node-*`), which the APPDATA
 * probes never see. The shim next to the executable names its entry, so read
 * the shim rather than guessing a directory layout.
 *
 * @returns {string|undefined} absolute entry script path.
 */
function entryFromPath() {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => dir !== '');
  // Also cover the two common non-PATH global roots, in case PATH is trimmed
  // by the host process that spawned the plugin.
  if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));

  for (const dir of dirs) {
    for (const shimName of ['lark-cli.cmd', 'lark-cli.ps1', 'lark-cli']) {
      const shim = path.join(dir, shimName);
      let source;
      try {
        if (!fs.existsSync(shim)) continue;
        source = fs.readFileSync(shim, 'utf8');
      } catch {
        continue;
      }
      // A .cmd shim references its script as "%dp0%\..."; a shell script uses
      // a plain relative path; a .ps1 uses "$PSScriptRoot\...".
      const match =
        /"%dp0%\\?([^"%]+\.(?:js|cjs|mjs))"/.exec(source)
        ?? /\$PSScriptRoot\\?([^"'\s]+\.(?:js|cjs|mjs))/.exec(source)
        ?? /(?:node|exec)[^\n]*?([\w./@-]+\.(?:js|cjs|mjs))/.exec(source);
      if (match) {
        const entry = path.resolve(dir, match[1]);
        if (fs.existsSync(entry)) return entry;
      }
      // A shim may instead point at a sibling `node_modules` entry.
      const sibling = path.join(dir, 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js');
      if (fs.existsSync(sibling)) return sibling;
    }
  }
  return undefined;
}

/**
 * Find a real `node` binary.
 *
 * Inside the Electron host `process.execPath` is the app binary, which is not
 * usable as a plain Node launcher for the CLI's entry script. Probe the usual
 * install locations first, and only fall back to `process.execPath` when it
 * already looks like node.
 *
 * @returns {string|undefined}
 */
export function findNodeBinary() {
  const candidates = [];
  if (process.platform === 'win32') {
    if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, 'nodejs', 'node.exe'));
    if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe'));
    if (process.env.NVM_SYMLINK) candidates.push(path.join(process.env.NVM_SYMLINK, 'node.exe'));
  } else {
    candidates.push('/usr/local/bin/node', '/usr/bin/node', '/opt/homebrew/bin/node');
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* unreadable candidate: try the next one */
    }
  }
  const base = path.basename(process.execPath).toLowerCase();
  return base === 'node.exe' || base === 'node' ? process.execPath : undefined;
}

/**
 * Resolve how to launch `lark-cli`.
 *
 * Spawning `node <entry>` directly beats going through `lark-cli.cmd`: on
 * Windows the shim round-trip is where console windows flash, and under the
 * Electron host it can relaunch the GUI instead of a script.
 *
 * @param {string|undefined} explicit - configured entry path.
 * @returns {{node: string, entry: string}|undefined}
 */
export function resolveLarkCli(explicit) {
  const candidates = [];
  if (typeof explicit === 'string' && explicit.trim() !== '') candidates.push(explicit.trim());
  const appData = process.env.APPDATA;
  if (appData) candidates.push(...LARK_ENTRY_CANDIDATES(appData));
  const fromPath = entryFromPath();
  if (fromPath !== undefined) candidates.push(fromPath);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const node = findNodeBinary();
        if (node) return { node, entry: candidate };
      }
    } catch {
      /* unreadable candidate: try the next one */
    }
  }
  return undefined;
}

/**
 * Pull the first value found for any of `keys`, walking nested objects.
 * @param {unknown} value - decoded JSON.
 * @param {string[]} keys - candidate field names, most specific first.
 * @param {number} [depth] - remaining recursion budget.
 * @returns {unknown}
 */
export function findScalar(value, keys, depth = 4) {
  if (depth < 0 || value === null || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findScalar(item, keys, depth - 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  for (const key of keys) {
    const hit = record[key];
    if (hit !== undefined && hit !== null && typeof hit !== 'object') return hit;
  }
  for (const nested of Object.values(record)) {
    const found = findScalar(nested, keys, depth - 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Decode the JSON envelope `lark-cli` prints.
 * @param {string} text - stdout.
 * @returns {unknown}
 */
function extractJson(text) {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through to the brace scan */
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/**
 * Run one `lark-cli apps ...` command.
 * @param {{node: string, entry: string}} cli - launcher.
 * @param {string[]} argv - arguments after the entry script.
 * @param {{cwd?: string, timeoutMs?: number}} [options]
 * @returns {Promise<{ok: boolean, data: unknown, text: string, error?: string}>}
 */
export async function runLark(cli, argv, options = {}) {
  const result = await runCommand(cli.node, [cli.entry, ...argv], {
    cwd: options.cwd,
    timeoutMs: options.timeoutMs ?? 120_000,
  });
  const data = extractJson(result.output);
  const text = result.output.trim();

  if (result.timedOut) return { ok: false, data, text, error: `lark-cli 超时（${options.timeoutMs ?? 120_000}ms）` };
  if (result.error) return { ok: false, data, text, error: result.error };

  if (data !== undefined && data !== null && typeof data === 'object' && !Array.isArray(data)) {
    const envelope = /** @type {Record<string, unknown>} */ (data);
    if (envelope.ok === false) {
      const error = envelope.error;
      const message =
        error && typeof error === 'object' && typeof (/** @type {any} */ (error).message) === 'string'
          ? /** @type {any} */ (error).message
          : 'lark-cli 返回 ok=false';
      return { ok: false, data, text, error: message };
    }
  }
  if (result.code !== 0) {
    return { ok: false, data, text, error: text.slice(0, 800) || `lark-cli 退出码 ${result.code}` };
  }
  return { ok: true, data, text };
}

/**
 * Read local `HEAD` for a project.
 * @param {string} root - project root.
 * @returns {Promise<string|undefined>}
 */
export async function localHead(root) {
  const result = await runCommand('git', ['rev-parse', 'HEAD'], { cwd: root, timeoutMs: 60_000 });
  return result.ok ? result.output.trim() : undefined;
}

/**
 * Find the newest release id for an app.
 *
 * Only used when the caller did not pass one. It is a convenience for
 * "verify what I just published", not a substitute for tracking the id: the
 * publish path always has the real one, and re-reading "latest" is exactly
 * the fallback that produces false positives.
 *
 * @param {{node: string, entry: string}} cli - launcher.
 * @param {string} appId - app id.
 * @returns {Promise<{ok: boolean, releaseId?: string, error?: string}>}
 */
export async function latestReleaseId(cli, appId) {
  const listed = await runLark(cli, ['apps', '+release-list', '--app-id', appId, '--as', 'user'], {
    timeoutMs: 120_000,
  });
  if (!listed.ok) return { ok: false, error: listed.error };
  const releaseId = findScalar(listed.data, ['release_id', 'releaseId']);
  if (typeof releaseId !== 'string' || releaseId === '') {
    return { ok: false, error: 'release-list 没有返回 release_id' };
  }
  return { ok: true, releaseId };
}

/**
 * Compare a release's `commit_id` with the local `HEAD`.
 *
 * `match: undefined` means the release finished but the response carried no
 * `commit_id`. That is not a pass and not a mismatch: it is unverifiable, and
 * reporting it as success would be the same silent fake green this check is
 * meant to remove.
 *
 * @param {{root: string, appId: string}} project - resolved project.
 * @param {{larkCliEntry?: string}} config - plugin config.
 * @param {{releaseId?: string}} [args] - optional explicit release id.
 * @returns {Promise<{ok: boolean, match?: boolean, releaseId?: string, releaseCommit?: string, head?: string, lines: string[], summary: string}>}
 */
export async function verifyRelease(project, config, args = {}) {
  /** @type {string[]} */
  const lines = [];

  const head = await localHead(project.root);
  if (!head) {
    return { ok: false, lines: ['  FAIL 读不到本地 HEAD（不是 git 仓库？）'], summary: '读不到本地 HEAD' };
  }

  let releaseId = typeof args.releaseId === 'string' && args.releaseId.trim() !== '' ? args.releaseId.trim() : undefined;
  let release;

  // Preferred path: the OpenAPI with CodeM's token. It needs no device-code
  // login, which this account cannot complete, and it returns `commit_id` in
  // the same call that resolves "the latest release".
  const viaApi = await readReleaseViaApi(project.appId, releaseId);
  if (viaApi.ok) {
    release = viaApi.release;
    releaseId = viaApi.releaseId;
    if (viaApi.resolvedLatest) lines.push(`  未指定 releaseId，改用最近一次发布 ${releaseId}`);
  } else if (viaApi.retryWithCli) {
    // Only fall back when the API path is unavailable for an environmental
    // reason. A token that is merely stale is reported, not silently retried
    // through another tool: the user needs to know CodeM has to refresh.
    lines.push(`  改用 lark-cli（${viaApi.reason}）`);
    const cli = resolveLarkCli(config?.larkCliEntry);
    if (!cli) {
      return {
        ok: false,
        head,
        lines: [...lines, '  FAIL 未找到 lark-cli，OpenAPI 也不可用'],
        summary: '取不到发布记录',
      };
    }
    const viaCli = await readReleaseViaCli(cli, project.appId, releaseId);
    if (!viaCli.ok) {
      return {
        ok: false,
        head,
        lines: [...lines, `  FAIL 查询 release 失败：${viaCli.error ?? '未知原因'}`],
        summary: '查询 release 失败',
      };
    }
    release = viaCli.release;
    releaseId = viaCli.releaseId;
    if (viaCli.resolvedLatest) lines.push(`  未指定 releaseId，改用最近一次发布 ${releaseId}`);
  } else {
    return {
      ok: false,
      head,
      lines: [...lines, `  FAIL ${viaApi.reason}`, ...(viaApi.hint ? [`  → ${viaApi.hint}`] : [])],
      summary: viaApi.reason,
    };
  }

  const status = release?.status;
  const releaseCommit = release?.commit_id ?? release?.commitId;
  const onlineUrl = release?.online_url ?? release?.onlineUrl;

  lines.push(`  release ${releaseId}`);
  if (typeof status === 'string') lines.push(`  状态 ${status}`);

  if (typeof status === 'string' && /^(failed|error|cancelled)$/i.test(status)) {
    return {
      ok: false,
      match: false,
      releaseId,
      releaseCommit: typeof releaseCommit === 'string' ? releaseCommit : undefined,
      head,
      lines: [...lines, `  FAIL 发布状态是 ${status}，未成功`],
      summary: `发布状态 ${status}`,
    };
  }

  if (typeof releaseCommit !== 'string' || releaseCommit === '') {
    return {
      ok: false,
      releaseId,
      head,
      lines: [...lines, '  FAIL release 没有 commit_id 字段，无法核对'],
      summary: 'release 无 commit_id，无法核对',
    };
  }

  if (releaseCommit !== head) {
    return {
      ok: false,
      match: false,
      releaseId,
      releaseCommit,
      head,
      lines: [
        ...lines,
        `  FAIL 假绿：release commit=${releaseCommit.slice(0, 7)}，本地 HEAD=${head.slice(0, 7)}`,
        '  → 这次发布不是本地这版代码，线上仍是旧版本',
      ],
      summary: `假绿：release ${releaseCommit.slice(0, 7)} ≠ HEAD ${head.slice(0, 7)}`,
    };
  }

  lines.push(`  OK   commit_id 与本地 HEAD 一致（${head.slice(0, 7)}）`);
  if (typeof onlineUrl === 'string') lines.push(`  线上地址 ${onlineUrl}`);
  return { ok: true, match: true, releaseId, releaseCommit, head, lines, summary: `校验通过（${head.slice(0, 7)}）` };
}

/**
 * Read a release through the OpenAPI.
 *
 * `retryWithCli` is only set for environmental gaps (no CodeM install, no
 * token file). A token that exists but has lapsed is reported as a failure:
 * silently switching transports would hide the one thing the user must do.
 *
 * @param {string} appId - app id.
 * @param {string|undefined} releaseId - explicit release, or undefined for the newest.
 * @returns {Promise<{ok: true, release: any, releaseId: string, resolvedLatest?: boolean} | {ok: false, reason: string, hint?: string, retryWithCli?: boolean}>}
 */
async function readReleaseViaApi(appId, releaseId) {
  if (releaseId !== undefined) {
    const got = await getRelease(appId, releaseId);
    if (got.ok) return { ok: true, release: got.release, releaseId };
    return { ok: false, reason: got.error ?? '查询 release 失败', hint: got.hint };
  }

  const listed = await listReleases(appId, { pageSize: 10 });
  if (!listed.ok) {
    const environmental = /CodeM/.test(listed.error ?? '') && /读不到|没有用户 token/.test(listed.error ?? '');
    return {
      ok: false,
      reason: listed.error ?? '取不到最近一次发布',
      hint: listed.hint,
      retryWithCli: environmental,
    };
  }
  const newest = listed.releases?.[0];
  if (!newest || typeof newest.release_id !== 'string') {
    return { ok: false, reason: '该应用还没有任何发布记录' };
  }
  // The list carries only the summary; fetch the detail for `commit_id`.
  const got = await getRelease(appId, newest.release_id);
  if (got.ok) return { ok: true, release: got.release, releaseId: newest.release_id, resolvedLatest: true };
  return { ok: true, release: newest, releaseId: newest.release_id, resolvedLatest: true };
}

/**
 * Read a release through `lark-cli` (fallback transport).
 * @param {{node: string, entry: string}} cli - launcher.
 * @param {string} appId - app id.
 * @param {string|undefined} releaseId - explicit release, or undefined for the newest.
 * @returns {Promise<{ok: true, release: any, releaseId: string, resolvedLatest?: boolean} | {ok: false, error?: string}>}
 */
async function readReleaseViaCli(cli, appId, releaseId) {
  let id = releaseId;
  let resolvedLatest = false;
  if (id === undefined) {
    const latest = await latestReleaseId(cli, appId);
    if (!latest.ok) return { ok: false, error: latest.error };
    id = latest.releaseId;
    resolvedLatest = true;
  }
  const fetched = await runLark(
    cli,
    ['apps', '+release-get', '--app-id', appId, '--release-id', id, '--as', 'user'],
    { timeoutMs: 120_000 },
  );
  if (!fetched.ok) return { ok: false, error: fetched.error };
  return {
    ok: true,
    release: {
      status: findScalar(fetched.data, ['status']),
      commit_id: findScalar(fetched.data, ['commit_id', 'commitId']),
      online_url: findScalar(fetched.data, ['online_url', 'onlineUrl']),
    },
    releaseId: id,
    resolvedLatest,
  };
}
