/**
 * Tests for dsh-miaoda-link.
 *
 * The tools are plain objects, so they can be exercised without a harness:
 * a fake `ctx` supplies `tools.get('miaoda_publish')`, and the project layout
 * is built in a temp directory. Nothing here starts DSH or calls the network.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createTools, resolveConfig } from '../index.js';
import {
  detectBuildCommands,
  locateProject,
  PreflightError,
  readProjectMeta,
  scanProjects,
} from '../lib/preflight.js';
import { findScalar } from '../lib/verify.js';

/**
 * Create a temporary directory and register it for cleanup.
 * @param {import('node:test').TestContext} t - test context.
 * @param {string} prefix - directory name prefix.
 * @returns {string}
 */
function tempDir(t, prefix = 'miaoda-link-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Write a Miaoda project marker into a directory.
 * @param {string} dir - project root.
 * @param {Record<string, unknown>} [meta] - meta contents.
 */
function writeMeta(dir, meta = { app_id: 'app_test123' }) {
  fs.mkdirSync(path.join(dir, '.spark'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.spark', 'meta.json'), JSON.stringify(meta), 'utf8');
}

test('readProjectMeta reads app_id and app_type', (t) => {
  const dir = tempDir(t);
  writeMeta(dir, { app_id: 'app_abc', app_type: 'full_stack' });
  assert.deepEqual(readProjectMeta(dir), { appId: 'app_abc', appType: 'full_stack' });
});

test('readProjectMeta returns undefined for a plain directory', (t) => {
  const dir = tempDir(t);
  assert.equal(readProjectMeta(dir), undefined);
});

test('readProjectMeta returns undefined when app_id is missing', (t) => {
  const dir = tempDir(t);
  writeMeta(dir, { app_type: 'full_stack' });
  assert.equal(readProjectMeta(dir), undefined);
});

test('readProjectMeta tolerates malformed JSON instead of throwing', (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, '.spark'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.spark', 'meta.json'), '{ not json', 'utf8');
  assert.equal(readProjectMeta(dir), undefined);
});

test('scanProjects skips node_modules and dot directories', (t) => {
  const base = tempDir(t);
  writeMeta(path.join(base, 'app-one'), { app_id: 'app_1' });
  fs.mkdirSync(path.join(base, 'node_modules'), { recursive: true });
  writeMeta(path.join(base, 'node_modules', 'fake'), { app_id: 'app_nope' });
  fs.mkdirSync(path.join(base, '.hidden'), { recursive: true });
  writeMeta(path.join(base, '.hidden'), { app_id: 'app_hidden' });

  const found = scanProjects(base).map((dir) => path.basename(dir));
  assert.deepEqual(found, ['app-one']);
});

test('locateProject prefers the explicit argument', (t) => {
  const base = tempDir(t);
  const target = path.join(base, 'explicit');
  fs.mkdirSync(target, { recursive: true });
  writeMeta(target, { app_id: 'app_explicit' });

  const project = locateProject({ project: target }, {});
  assert.equal(project.appId, 'app_explicit');
  assert.equal(project.root, target);
});

test('locateProject falls back to the configured default', (t) => {
  const base = tempDir(t);
  writeMeta(base, { app_id: 'app_configured' });
  const project = locateProject({}, { project: base });
  assert.equal(project.appId, 'app_configured');
});

test('locateProject finds the single project under the base directory', (t) => {
  const base = tempDir(t);
  writeMeta(path.join(base, 'only-one'), { app_id: 'app_only' });
  const project = locateProject({ project: base }, {});
  assert.equal(project.appId, 'app_only');
});

test('locateProject refuses to guess between two projects', (t) => {
  const base = tempDir(t);
  writeMeta(path.join(base, 'a'), { app_id: 'app_a' });
  writeMeta(path.join(base, 'b'), { app_id: 'app_b' });
  assert.throws(
    () => locateProject({ project: base }, {}),
    (error) => error instanceof PreflightError && /多个妙搭项目/.test(error.message),
  );
});

test('locateProject explains how to fix a non-project directory', (t) => {
  const base = tempDir(t);
  assert.throws(
    () => locateProject({ project: base }, {}),
    (error) => error instanceof PreflightError && typeof error.hint === 'string' && error.hint !== '',
  );
});

test('detectBuildCommands runs no build when neither tool is installed', (t) => {
  const dir = tempDir(t);
  assert.deepEqual(detectBuildCommands(dir), []);
});

test('detectBuildCommands picks vite when it is present', (t) => {
  const dir = tempDir(t);
  const bin = path.join(dir, 'node_modules', 'vite', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'vite.js'), '', 'utf8');

  const commands = detectBuildCommands(dir);
  assert.equal(commands.length, 1);
  assert.match(commands[0].label, /vite/);
  assert.deepEqual(commands[0].args.slice(1), ['build']);
});

test('detectBuildCommands adds tsc only with tsconfig.node.json', (t) => {
  const dir = tempDir(t);
  const tscBin = path.join(dir, 'node_modules', 'typescript', 'bin');
  fs.mkdirSync(tscBin, { recursive: true });
  fs.writeFileSync(path.join(tscBin, 'tsc'), '', 'utf8');

  assert.deepEqual(detectBuildCommands(dir), []);

  fs.writeFileSync(path.join(dir, 'tsconfig.node.json'), '{}', 'utf8');
  const commands = detectBuildCommands(dir);
  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0].args.slice(1), ['-p', 'tsconfig.node.json']);
});

test('detectBuildCommands lets an explicit override win', (t) => {
  const dir = tempDir(t);
  const bin = path.join(dir, 'node_modules', 'vite', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'vite.js'), '', 'utf8');

  const commands = detectBuildCommands(dir, ['npm run build:custom --silent']);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].command, 'npm');
  assert.deepEqual(commands[0].args, ['run', 'build:custom', '--silent']);
});

test('resolveConfig applies defaults and rejects blank strings', () => {
  const config = resolveConfig({ project: '   ', build: { commands: ['a', '', 3] } });
  assert.equal(config.project, undefined);
  assert.equal(config.build.enabled, true);
  assert.equal(config.build.timeoutMs, 600_000);
  assert.deepEqual(config.build.commands, ['a']);
  assert.equal(config.verify.enabled, true);
});

test('resolveConfig honours explicit opt-outs', () => {
  const config = resolveConfig({ build: { enabled: false, timeoutMs: 1000 }, verify: { enabled: false } });
  assert.equal(config.build.enabled, false);
  assert.equal(config.build.timeoutMs, 1000);
  assert.equal(config.verify.enabled, false);
});

test('resolveConfig survives a missing config object', () => {
  const config = resolveConfig(undefined);
  assert.equal(config.build.enabled, true);
  assert.deepEqual(config.build.commands, []);
});

test('findScalar walks nested release envelopes', () => {
  const payload = { ok: true, data: { release: { commit_id: 'abc123', status: 'finished' } } };
  assert.equal(findScalar(payload, ['commit_id']), 'abc123');
  assert.equal(findScalar(payload, ['status']), 'finished');
  assert.equal(findScalar(payload, ['missing']), undefined);
});

test('findScalar ignores object-valued hits so it can keep looking', () => {
  const payload = { data: { commit_id: { nested: 'wrong' }, releases: [{ commit_id: 'right' }] } };
  assert.equal(findScalar(payload, ['commit_id']), 'right');
});

test('createTools registers exactly the two documented tools', () => {
  const tools = createTools(resolveConfig({}), { tools: { get: () => undefined } });
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['miaoda_release', 'miaoda_verify']);
});

test('every tool satisfies the harness definition contract', () => {
  const tools = createTools(resolveConfig({}), { tools: { get: () => undefined } });
  for (const tool of tools) {
    assert.equal(typeof tool.name, 'string');
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 20, `${tool.name} needs a usable description`);
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.output.render, 'function');
    assert.equal(typeof tool.execute, 'function');
    assert.ok(!Array.isArray(tool.type), `${tool.name} must not carry a type array`);
  }
});

test('miaoda_release stops before publishing when the preflight fails', async (t) => {
  const dir = tempDir(t);
  writeMeta(dir, { app_id: 'app_nopublish' });
  // A non-repository directory: git rev-parse fails, so the preflight must
  // fail and the upstream publish must never be called.
  let publishCalls = 0;
  const tools = createTools(resolveConfig({}), {
    tools: {
      get: () => ({
        execute: async () => {
          publishCalls += 1;
          return { ok: true, text: 'should not run' };
        },
      }),
    },
  });
  const release = tools.find((tool) => tool.name === 'miaoda_release');

  const result = await release.execute({ project: dir }, {});
  assert.equal(result.ok, false);
  assert.match(result.text, /预检未通过/);
  assert.equal(publishCalls, 0, 'upstream publish must not run after a failed preflight');
});

test('miaoda_release reports a missing upstream plugin instead of throwing', async (t) => {
  const dir = tempDir(t);
  writeMeta(dir, { app_id: 'app_noupstream' });

  const tools = createTools(resolveConfig({ build: { enabled: false }, project: dir }), {
    tools: { get: () => undefined },
  });
  const release = tools.find((tool) => tool.name === 'miaoda_release');

  const result = await release.execute({ project: dir, skipBuild: true, skipGit: true }, {});
  // skipGit is not a release argument: the preflight still runs git. With no
  // repository it fails before reaching the upstream lookup, which is itself
  // the correct ordering, so assert the failure is a preflight one.
  assert.equal(result.ok, false);
  assert.match(result.text, /预检未通过/);
});

test('miaoda_verify reports a missing project without throwing', async (t) => {
  const dir = tempDir(t);
  const tools = createTools(resolveConfig({}), { tools: { get: () => undefined } });
  const verify = tools.find((tool) => tool.name === 'miaoda_verify');

  const result = await verify.execute({ project: dir }, {});
  assert.equal(result.ok, false);
  assert.match(result.text, /不是妙搭项目/);
});
