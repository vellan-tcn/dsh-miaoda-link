/**
 * Local build preflight for a Miaoda project.
 *
 * Miaoda builds in the cloud: `git push` is the publish. A broken build
 * therefore costs a full cloud round-trip (queue + build + a failed release
 * you have to read logs for) before anyone learns the client does not
 * compile. Running the same two local commands first turns that into a
 * ten-second local failure with the real error on screen.
 *
 * Nothing here is Miaoda-specific beyond locating the project: the two
 * commands are the ones the platform template runs, detected from the
 * project's own `node_modules` rather than hard-coded paths.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** How many trailing output lines to keep for the failure report. */
const TAIL_LINES = 15;

/**
 * Environment for spawning `process.execPath` with a script argument.
 *
 * Inside the Electron host `process.execPath` is the app binary: without
 * `ELECTRON_RUN_AS_NODE` the child boots another GUI instance. The flag is
 * inert for a plain node binary. Returns the full environment so a direct
 * spawn does not drop PATH / APPDATA / proxy settings.
 * @param {Record<string, string>} [extra]
 * @returns {NodeJS.ProcessEnv}
 */
export function nodeEnv(extra) {
  return { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...extra };
}

/**
 * Run one command to completion, capturing stdout and stderr together.
 *
 * Output is kept whole so a failure can quote the compiler's own words, but
 * only the tail is reported: a Vite failure is the last few lines, and the
 * first hundred are build progress noise that would drown the tool result.
 *
 * @param {string} command - executable path or PATH name.
 * @param {string[]} args - arguments.
 * @param {{cwd?: string, timeoutMs?: number, env?: Record<string,string>, signal?: AbortSignal}} [options]
 * @returns {Promise<{ok: boolean, code: number|null, output: string, tail: string, timedOut: boolean, error?: string}>}
 */
export function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    /** @type {string[]} */
    const lines = [];
    let timedOut = false;
    let settled = false;

    /** @param {string} chunk */
    const absorb = (chunk) => {
      const text = String(chunk);
      for (const line of text.split(/\r\n|\n|\r/)) {
        if (line.trim() !== '') lines.push(line);
      }
    };

    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: nodeEnv(options.env),
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        ok: false,
        code: null,
        output: '',
        tail: '',
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs ?? 600_000);

    /** @param {number|null} code @param {string} [error] */
    const settle = (code, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener?.('abort', onAbort);
      resolve({
        ok: code === 0 && !timedOut && error === undefined,
        code,
        output: lines.join('\n'),
        tail: lines.slice(-TAIL_LINES).join('\n'),
        timedOut,
        error,
      });
    };

    const onAbort = () => child.kill('SIGKILL');
    options.signal?.addEventListener?.('abort', onAbort, { once: true });

    child.stdout?.on('data', absorb);
    child.stderr?.on('data', absorb);
    child.on('error', (error) => settle(null, error instanceof Error ? error.message : String(error)));
    child.on('close', (code) => settle(code ?? null));
  });
}

/**
 * Read the app id out of a Miaoda project, or `undefined` when the directory
 * is not one.
 *
 * `.spark/meta.json` is written by `lark-cli apps +init` and is the only
 * reliable marker: a plain React app has a `package.json` too, and treating
 * one as a Miaoda project would build the wrong thing and report success.
 *
 * @param {string} dir - candidate project root.
 * @returns {{appId: string, appType?: string}|undefined}
 */
export function readProjectMeta(dir) {
  const file = path.join(dir, '.spark', 'meta.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  let meta;
  try {
    meta = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!meta || typeof meta !== 'object') return undefined;
  const appId = meta.app_id ?? meta.appId ?? meta.appID;
  if (typeof appId !== 'string' || appId.trim() === '') return undefined;
  const appType = meta.app_type ?? meta.appType;
  return {
    appId: appId.trim(),
    appType: typeof appType === 'string' ? appType : undefined,
  };
}

/**
 * Resolve the project a call applies to.
 *
 * Order: explicit `project` argument, then the configured default, then the
 * current directory, then a one-level scan of the current directory (a
 * session workspace usually holds exactly one app). More than one candidate
 * is an error rather than a guess: publishing the wrong app is not something
 * a tool may decide on its own.
 *
 * @param {{project?: string}} args - tool arguments.
 * @param {{project?: string}} config - plugin config.
 * @returns {{root: string, appId: string, appType?: string}}
 * @throws {PreflightError} when no project, or more than one, is found.
 */
export function locateProject(args, config) {
  const explicit = typeof args?.project === 'string' && args.project.trim() !== '' ? args.project : undefined;
  const configured = typeof config?.project === 'string' && config.project.trim() !== '' ? config.project : undefined;
  const base = path.resolve(explicit ?? configured ?? process.cwd());

  const direct = readProjectMeta(base);
  if (direct) return { root: base, ...direct };

  const found = scanProjects(base);
  if (found.length === 1) {
    const meta = readProjectMeta(found[0]);
    if (meta) return { root: found[0], ...meta };
  }
  if (found.length > 1) {
    throw new PreflightError(
      `${base} 下有多个妙搭项目，无法确定发布哪一个：${found.map((dir) => path.basename(dir)).join('、')}`,
      '用 project 参数指明项目目录，例如 {"project": "C:\\\\path\\\\to\\\\app"}',
    );
  }
  throw new PreflightError(
    `${base} 不是妙搭项目（缺少 .spark/meta.json）`,
    '传入 project 指向项目根目录；或用 miaoda_pull mode=init 先把应用拉到本地',
  );
}

/**
 * One-level scan for Miaoda projects under a directory.
 * @param {string} base - directory to scan.
 * @returns {string[]} absolute project roots.
 */
export function scanProjects(base) {
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const dir = path.join(base, entry.name);
    if (readProjectMeta(dir)) out.push(dir);
  }
  return out;
}

/** A user-facing preflight failure: reported, never thrown as a crash. */
export class PreflightError extends Error {
  /**
   * @param {string} message - what failed.
   * @param {string} [hint] - what to do instead.
   */
  constructor(message, hint) {
    super(message);
    this.name = 'PreflightError';
    this.hint = hint;
  }
}

/**
 * Run git and return trimmed stdout.
 * @param {string[]} args - git arguments.
 * @param {{cwd: string, timeoutMs?: number, signal?: AbortSignal}} options
 * @returns {Promise<{ok: boolean, stdout: string, error?: string}>}
 */
async function git(args, options) {
  const result = await runCommand('git', args, {
    cwd: options.cwd,
    timeoutMs: options.timeoutMs ?? 120_000,
    signal: options.signal,
  });
  if (!result.ok) {
    return { ok: false, stdout: result.output.trim(), error: result.error ?? result.tail ?? `exit ${result.code}` };
  }
  return { ok: true, stdout: result.output.trim() };
}

/**
 * Branch, dirty files and divergence from the publish branch.
 *
 * The `origin/main` distance matters because a stale base makes the platform
 * reject the push with `400002552`, which the release pipeline can then
 * swallow into a green result that published nothing.
 *
 * @param {string} root - project root.
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<{ok: boolean, branch?: string, head?: string, dirtyFiles?: string[], behindMain?: number, error?: string}>}
 */
export async function gitState(root, options = {}) {
  const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, signal: options.signal });
  if (!branch.ok) return { ok: false, error: branch.error ?? 'git rev-parse 失败' };

  const head = await git(['rev-parse', 'HEAD'], { cwd: root, signal: options.signal });
  if (!head.ok) return { ok: false, error: head.error ?? 'git rev-parse HEAD 失败' };

  const status = await git(['status', '--porcelain'], { cwd: root, signal: options.signal });
  const dirtyFiles = status.ok
    ? status.stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '')
    : [];

  // No origin/main is not an error: a brand-new app has no main yet, and the
  // divergence check simply has nothing to compare against.
  let behindMain = 0;
  const hasMain = await git(['rev-parse', '--verify', 'origin/main'], { cwd: root, signal: options.signal });
  if (hasMain.ok) {
    const counts = await git(['rev-list', '--left-right', '--count', 'HEAD...origin/main'], {
      cwd: root,
      signal: options.signal,
    });
    if (counts.ok) {
      const parts = counts.stdout.split(/\s+/);
      const behind = Number.parseInt(parts[1] ?? '0', 10);
      if (Number.isFinite(behind)) behindMain = behind;
    }
  }

  return {
    ok: true,
    branch: branch.stdout,
    head: head.stdout,
    dirtyFiles,
    behindMain,
  };
}

/**
 * Work out which local build commands this project needs.
 *
 * Detection is by presence of the tool in the project's own `node_modules`,
 * so a project that has neither (an `html` app, a plain static bundle) runs
 * no build instead of failing on a missing binary. An explicit `commands`
 * list always wins, for projects that build some other way.
 *
 * @param {string} root - project root.
 * @param {string[]} [override] - configured commands, `{cwd}`-free.
 * @returns {Array<{label: string, command: string, args: string[]}>}
 */
export function detectBuildCommands(root, override) {
  if (Array.isArray(override) && override.length > 0) {
    return override
      .filter((line) => typeof line === 'string' && line.trim() !== '')
      .map((line) => {
        const parts = line.trim().split(/\s+/);
        return { label: line.trim(), command: parts[0], args: parts.slice(1) };
      });
  }

  const commands = [];
  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  if (fs.existsSync(vite)) {
    commands.push({
      label: 'client build (vite)',
      command: process.execPath,
      args: [vite, 'build'],
    });
  }
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const tsconfig = path.join(root, 'tsconfig.node.json');
  if (fs.existsSync(tsc) && fs.existsSync(tsconfig)) {
    commands.push({
      label: 'server build (tsc)',
      command: process.execPath,
      args: [tsc, '-p', 'tsconfig.node.json'],
    });
  }
  return commands;
}

/**
 * Run the preflight and produce a report.
 *
 * Checks run in cheapest-first order and stop at the first hard failure:
 * there is no point compiling a project that is on the wrong branch, and no
 * point telling someone to fix the build when the commit itself is wrong.
 *
 * @param {{root: string, appId: string, appType?: string}} project - resolved project.
 * @param {{build?: {enabled?: boolean, commands?: string[], timeoutMs?: number}, skipGit?: boolean, skipBuild?: boolean}} [options]
 * @returns {Promise<{ok: boolean, lines: string[], summary: string}>}
 */
export async function preflight(project, options = {}) {
  /** @type {string[]} */
  const lines = [];
  const pass = (text) => lines.push(`  OK   ${text}`);
  const warn = (text) => lines.push(`  WARN ${text}`);
  const fail = (text) => lines.push(`  FAIL ${text}`);

  lines.push(`预检 ${project.appId}`);
  lines.push(`  目录 ${project.root}`);
  if (project.appType) lines.push(`  类型 ${project.appType}`);

  // --- git ---
  if (options.skipGit === true) {
    warn('git 检查已跳过（skipGit）');
  } else {
    const state = await gitState(project.root);
    if (!state.ok) {
      fail(`git 状态异常：${state.error}`);
      return { ok: false, lines, summary: 'git 状态异常' };
    }
    if (state.branch !== 'sprint/default') {
      fail(`当前分支 ${state.branch}，不是发布分支 sprint/default`);
      lines.push('  → 妙搭只接受 sprint/default：git checkout sprint/default 后重试');
      return { ok: false, lines, summary: `分支不对：${state.branch}` };
    }
    pass(`分支 ${state.branch}`);

    if (state.behindMain && state.behindMain > 0) {
      fail(`落后 origin/main ${state.behindMain} 个提交`);
      lines.push('  → 会被平台以 400002552 拒绝，并可能被发布流水线吞成假绿');
      lines.push('  → git reset --soft origin/main 后重新提交');
      return { ok: false, lines, summary: `落后主分支 ${state.behindMain} 个提交` };
    }
    pass(`HEAD ${(state.head ?? '').slice(0, 7)}，未落后 origin/main`);

    const dirty = state.dirtyFiles ?? [];
    if (dirty.length === 0) {
      pass('工作区干净，无待提交改动');
    } else {
      lines.push(`  待提交 ${dirty.length} 个文件：`);
      for (const line of dirty.slice(0, 20)) lines.push(`    ${line}`);
      if (dirty.length > 20) lines.push(`    …还有 ${dirty.length - 20} 个`);
    }
  }

  // --- build ---
  const buildEnabled = options.skipBuild === true ? false : options.build?.enabled !== false;
  if (!buildEnabled) {
    warn(options.skipBuild === true ? '构建预检已跳过（skipBuild）' : '构建预检已关闭（build.enabled=false）');
    return { ok: true, lines, summary: '预检通过（未构建）' };
  }

  const commands = detectBuildCommands(project.root, options.build?.commands);
  if (commands.length === 0) {
    warn('未检测到本地构建（无 vite / tsconfig.node.json），跳过');
    return { ok: true, lines, summary: '预检通过（无本地构建）' };
  }

  const timeoutMs = options.build?.timeoutMs ?? 600_000;
  for (const step of commands) {
    const started = Date.now();
    const result = await runCommand(step.command, step.args, { cwd: project.root, timeoutMs });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (result.timedOut) {
      fail(`${step.label} 超时（${seconds}s，上限 ${(timeoutMs / 1000).toFixed(0)}s）`);
      return { ok: false, lines, summary: `${step.label} 超时` };
    }
    if (!result.ok) {
      fail(`${step.label} 失败（${seconds}s）`);
      if (result.tail) {
        lines.push('  ---- 输出末尾 ----');
        for (const line of result.tail.split('\n')) lines.push(`  ${line}`);
      }
      return { ok: false, lines, summary: `${step.label} 失败` };
    }
    pass(`${step.label} 通过（${seconds}s）`);
  }

  return { ok: true, lines, summary: '预检通过' };
}
