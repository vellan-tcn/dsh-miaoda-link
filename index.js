/**
 * dsh-miaoda-link — release guardrails on top of dsh-miaoda.
 *
 * Upstream `dsh-miaoda` owns the Miaoda pipeline: dev server, pull, publish,
 * workbench. This package adds the two checks its publish path lacks, and
 * nothing else:
 *
 *   1. a local build preflight, so a broken client fails in ten seconds
 *      instead of after a full cloud build;
 *   2. a `commit_id` comparison after the release finishes, so a green
 *      release built from the wrong tree is reported as the fake green it is.
 *
 * It deliberately does not re-implement publishing. `miaoda_release` resolves
 * the upstream `miaoda_publish` tool through `ctx.tools.get` and calls it, so
 * upstream fixes and behaviour changes keep applying: only the checks around
 * it are ours. That also means no duplicate tool name — a same-layer
 * duplicate registration is a hard error in the tool registry.
 */

import { preflight, locateProject, PreflightError } from './lib/preflight.js';
import { verifyRelease } from './lib/verify.js';

export const name = 'dsh-miaoda-link';

/** The uniform `{ok, text}` result every tool returns. */
const RESULT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: '是否成功' },
    text: { type: 'string', description: '面向人和模型的可读结果（Markdown）' },
  },
  required: ['ok', 'text'],
  additionalProperties: false,
});

/** @param {unknown} _args @param {any} value @returns {Array<{type: string, text: string}>} */
const renderResult = (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }];

/**
 * Normalise plugin config.
 * @param {Record<string, unknown>|undefined} raw - harness config.
 * @returns {{project?: string, larkCliEntry?: string, build: {enabled: boolean, commands: string[], timeoutMs: number}, verify: {enabled: boolean}}}
 */
export function resolveConfig(raw) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const build = config.build && typeof config.build === 'object' ? config.build : {};
  const verify = config.verify && typeof config.verify === 'object' ? config.verify : {};
  return {
    project: typeof config.project === 'string' && config.project.trim() !== '' ? config.project.trim() : undefined,
    larkCliEntry:
      typeof config.larkCliEntry === 'string' && config.larkCliEntry.trim() !== ''
        ? config.larkCliEntry.trim()
        : undefined,
    build: {
      enabled: build.enabled !== false,
      commands: Array.isArray(build.commands)
        ? build.commands.filter((line) => typeof line === 'string' && line.trim() !== '')
        : [],
      timeoutMs: Number.isFinite(build.timeoutMs) && build.timeoutMs > 0 ? Number(build.timeoutMs) : 600_000,
    },
    verify: {
      enabled: verify.enabled !== false,
    },
  };
}

/**
 * Format a preflight report as one block of text.
 * @param {{ok: boolean, lines: string[], summary: string}} report
 * @returns {string}
 */
function renderPreflight(report) {
  const head = report.ok ? `预检通过：${report.summary}` : `预检未通过：${report.summary}`;
  return [head, '', ...report.lines].join('\n');
}

/**
 * Call the upstream `miaoda_publish` tool.
 *
 * Resolved at call time, not at apply time: the loader may activate this
 * plugin before dsh-miaoda, and a stale reference would outlive a restart of
 * the upstream plugin.
 *
 * @param {any} ctx - cordis context.
 * @param {Record<string, unknown>} args - upstream arguments.
 * @param {any} exec - tool run context.
 * @returns {Promise<{ok: boolean, text: string}>}
 */
async function callUpstreamPublish(ctx, args, exec) {
  const tools = ctx.get('tools');
  const upstream = tools?.get?.('miaoda_publish');
  if (!upstream) {
    return {
      ok: false,
      text:
        '找不到上游 miaoda_publish 工具：dsh-miaoda 没有挂载或已停用。\n'
        + '→ 检查插件列表里的 miaoda 行；本插件依赖它完成 commit / push / release。',
    };
  }
  const value = await upstream.execute(args, exec);
  if (value && typeof value === 'object' && 'ok' in value && 'text' in value) {
    return /** @type {{ok: boolean, text: string}} */ (value);
  }
  return { ok: true, text: String(value) };
}

/**
 * Build the two tool definitions.
 * @param {ReturnType<typeof resolveConfig>} config - resolved config.
 * @param {{tools?: any}} [ctx] - the injecting context, used to reach upstream tools.
 * @returns {object[]}
 */
export function createTools(config, ctx) {
  return [
    {
      name: 'miaoda_release',
      description:
        '妙搭发布（带预检与防假绿）：先跑本地构建预检，再委托 dsh-miaoda 的 miaoda_publish 完成 commit / push / release，'
        + '最后核对 release 的 commit_id 与本地 HEAD 是否一致。任何一步失败立即停止并如实报告，不会假装成功。'
        + 'action=check 只做预检不发布（不提交、不推送），用于发布前自查。',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string', description: '项目根目录；省略则自动查找' },
          action: {
            type: 'string',
            description: 'publish=预检后发布并校验（默认）；check=只预检，不发布',
          },
          reason: { type: 'string', description: '发布理由（full_stack / frontend 必填，单行，说明这次改了什么）' },
          message: { type: 'string', description: 'git commit 信息；工作区干净时忽略' },
          commit: { type: 'boolean', description: '是否自动提交本地改动，默认 true' },
          push: { type: 'boolean', description: '是否自动 push 到 sprint/default，默认 true' },
          force: {
            type: 'boolean',
            description: '即使检测到密钥类文件（.env.local 等）或资源文件也照常提交，默认 false',
          },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: '只提交这些文件（仓库相对路径）；省略则提交全部改动',
          },
          skipBuild: { type: 'boolean', description: '跳过本地构建预检（更快，但有把编译错误发上云的风险）' },
          skipVerify: { type: 'boolean', description: '跳过发布后的 commit_id 校验（不建议）' },
        },
        additionalProperties: false,
      },
      output: { schema: RESULT_SCHEMA, render: renderResult },
      execute: async (rawArgs, exec) => {
        const args = rawArgs ?? {};
        /** @type {string[]} */
        const lines = [];
        let project;
        try {
          project = locateProject(args, config);
        } catch (error) {
          if (error instanceof PreflightError) {
            return { ok: false, text: `${error.message}${error.hint ? `\n→ ${error.hint}` : ''}` };
          }
          throw error;
        }

        const checkOnly = args.action === 'check';

        // --- 1/3 preflight ---
        const report = await preflight(project, {
          build: config.build,
          skipBuild: args.skipBuild === true,
        });
        lines.push(checkOnly ? '[1/1] 预检' : '[1/3] 预检');
        lines.push(renderPreflight(report));
        if (!report.ok) {
          lines.push('');
          lines.push('已停止：预检未通过，没有提交、没有推送、没有发布。');
          return { ok: false, text: lines.join('\n') };
        }
        if (checkOnly) {
          lines.push('');
          lines.push('预检通过。要真正发布，用 action=publish（或省略 action）。');
          return { ok: true, text: lines.join('\n') };
        }

        // --- 2/3 publish (delegated to upstream) ---
        lines.push('');
        lines.push('[2/3] 发布（委托 miaoda_publish）');
        const published = await callUpstreamPublish(
          ctx,
          {
            project: project.root,
            reason: args.reason,
            message: args.message,
            commit: args.commit,
            push: args.push,
            poll: true,
            force: args.force,
            files: args.files,
          },
          exec,
        );
        lines.push(published.text);
        if (!published.ok) {
          lines.push('');
          lines.push('已停止：发布未成功，没有执行 commit_id 校验。');
          return { ok: false, text: lines.join('\n') };
        }

        // --- 3/3 verify ---
        if (args.skipVerify === true || config.verify.enabled === false) {
          lines.push('');
          lines.push('[3/3] 校验已跳过');
          lines.push('  注意：没有核对 commit_id，无法确认线上就是这版代码。');
          return { ok: true, text: lines.join('\n') };
        }
        lines.push('');
        lines.push('[3/3] 防假绿校验');
        const verified = await verifyRelease(project, config, {});
        lines.push(...verified.lines);
        lines.push('');
        lines.push(verified.ok ? `发布完成：${verified.summary}` : `发布未通过校验：${verified.summary}`);
        return { ok: verified.ok, text: lines.join('\n') };
      },
    },
    {
      name: 'miaoda_verify',
      description:
        '核对妙搭发布是否真的带上了本地这版代码：取 release 的 commit_id 与本地 git HEAD 比对。'
        + '两者不一致即为假绿——发布显示成功，线上却还是旧版本。省略 releaseId 时核对最近一次发布。',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string', description: '项目根目录；省略则自动查找' },
          releaseId: { type: 'string', description: '要核对的 release id；省略则用最近一次发布' },
        },
        additionalProperties: false,
      },
      output: { schema: RESULT_SCHEMA, render: renderResult },
      execute: async (rawArgs) => {
        const args = rawArgs ?? {};
        let project;
        try {
          project = locateProject(args, config);
        } catch (error) {
          if (error instanceof PreflightError) {
            return { ok: false, text: `${error.message}${error.hint ? `\n→ ${error.hint}` : ''}` };
          }
          throw error;
        }
        const report = await verifyRelease(project, config, { releaseId: args.releaseId });
        const head = report.ok ? `校验通过：${report.summary}` : `校验未通过：${report.summary}`;
        return { ok: report.ok, text: [head, '', ...report.lines].join('\n') };
      },
    },
  ];
}

/**
 * Safe logging: use `ctx.logger` when present, else console.
 * @param {any} ctx - cordis context.
 * @param {'info'|'warn'|'error'} level - severity.
 * @param {string} message - text.
 */
function log(ctx, level, message) {
  const logger = ctx?.logger;
  const sink = logger ? Reflect.get(logger, level) : undefined;
  if (typeof sink === 'function') {
    sink.call(logger, message);
    return;
  }
  if (level === 'warn') console.warn(message);
  else if (level === 'info') console.log(message);
  else console.error(message);
}

/**
 * Cordis plugin entry.
 * @param {any} root - root context.
 * @param {Record<string, unknown>|undefined} rawConfig - plugin config.
 */
export function apply(root, rawConfig) {
  const config = resolveConfig(rawConfig);
  root.inject(['tools'], (ctx) => {
    const tools = createTools(config, ctx);
    for (const definition of tools) {
      try {
        ctx.tools.register(definition);
      } catch (error) {
        log(
          ctx,
          'error',
          `dsh-miaoda-link: 注册工具 ${definition.name} 失败: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    log(ctx, 'info', `dsh-miaoda-link: 已注册 ${tools.map((tool) => tool.name).join(', ')}`);
  });
}
