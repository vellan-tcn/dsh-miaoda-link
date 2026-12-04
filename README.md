# dsh-miaoda-link

Release guardrails for [Miaoda](https://www.feishu.cn/product/miaoda) apps inside DeepSeek Harness, on top of [dsh-miaoda](https://www.npmjs.com/package/dsh-miaoda).

Miaoda publishes by `git push`: the cloud builds your code. Two failures that used to surface only in the cloud, or not at all, are now caught locally:

- **Broken build** — a Vite or `tsc` failure used to cost a commit, a push, a queue and a failed cloud build before anyone saw the compiler error. It now fails locally in seconds, with the compiler's own words.
- **Fake green** — a release that reports `finished` but carries a different `commit_id` than your `HEAD` means production still runs the previous build. That is now a hard failure, not a success.

## Tools

| Tool | What it does |
| --- | --- |
| `miaoda_release` | Preflight → delegate to upstream `miaoda_publish` (commit / push / release) → compare `release.commit_id` with local `HEAD`. Stops at the first failure. `action=check` runs the preflight only. |
| `miaoda_verify` | Check one release (the latest by default) against local `HEAD`. |

Publishing is **not reimplemented**: `miaoda_release` resolves the upstream `miaoda_publish` tool through `ctx.tools.get` and calls it, so upstream fixes and behaviour keep applying. Only the checks around it belong to this package.

## Preflight checks

| Check | Why it matters |
| --- | --- |
| `.spark/meta.json` present | Building a directory that is not a Miaoda app proves nothing |
| Branch is `sprint/default` | The platform only accepts that branch |
| Not behind `origin/main` | A stale base is rejected with `400002552`, a failure the release pipeline can swallow into a green result |
| Change list | See what is actually going out |
| Local build | Detected from the project's own `node_modules`, never hard-coded |

Build detection: `node_modules/vite/bin/vite.js` → `vite build`; `node_modules/typescript/bin/tsc` plus `tsconfig.node.json` → `tsc -p tsconfig.node.json`; neither (an `html` app) → no build, not an error. Override with `build.commands`.

## Install

Two steps, because the upstream is a peer dependency:

1. Install `dsh-miaoda` (npm package `dsh-miaoda`) and confirm its row activates — its seven tools (`miaoda_status`, `miaoda_publish`, …) should be available.
2. Install this bundle:

```
plugin_manager → install_bundle → file:D:/path/to/miaoda-link
```

or **Plugins → Add plugin** with the local directory. Use `file:` rather than `link:`: `link:` does not install a package's own dependencies into the profile.

The bundle's patch inserts one row (`miaoda-link`); it never touches the upstream row. Keeping them separate means either can be upgraded without the other, and a broken upstream install cannot take these checks down with it.

> `dsh-miaoda` is declared as a peer at `>=0.3.17`. A newer 0.3.x works: this package imports nothing from upstream internals and resolves `miaoda_publish` at call time through `ctx.tools.get`.

## Configuration

```yaml
- id: miaoda-link
  name: dsh-miaoda-link
  config:
    project: ''            # default project dir; empty = arg / cwd / one-level scan
    larkCliEntry: ''       # lark-cli Node entry; empty = auto-detect
    build:
      enabled: true
      commands: []         # empty = auto-detect
      timeoutMs: 600000
    verify:
      enabled: true        # false = skip the post-release commit_id check
```

Every field has a default; it works as installed.

## Known limits

- The sidebar workbench publishes through a host route, not a tool, so it bypasses these checks. Covering it would mean changing upstream, which this package does not do.
- `commit_id` only exists once a release reaches `finished`. A release waiting for human approval reports "no commit_id" rather than passing.
- The local build saves time; it does not replace the cloud build, which runs from a clean install.

## Development

```bash
npm test
```

Tests cover project discovery and ambiguity, build-command detection, the `{ok, text}` result contract, and each branch of the release-to-commit comparison. No harness needed.

## License

MIT
