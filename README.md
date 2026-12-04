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

## Authentication: it reuses CodeM's login

Reading a release needs a Feishu user token. This plugin calls the **Miaoda OpenAPI directly** with the token CodeM already holds (`~/.codem/config.json`, `auth.oauth.userAccessToken`), so there is no second device-code login.

That matters here: `lark-cli` keeps its own user token, and re-authorising it needs a device-code flow this account cannot complete. CodeM's token belongs to a different app but carries the same `spark:app:*` scopes and works against the Miaoda API, so nothing new has to be authorised.

The only requirement is a logged-in CodeM. Its token lasts two hours and the CodeM daemon refreshes it in place; if it ever lapses, opening CodeM fixes it without scanning anything.

`lark-cli` stays as a fallback transport for machines without CodeM.

## Install

One package, one install:

```
plugin_manager → install_bundle → file:D:/path/to/miaoda-link
```

or **Plugins → Add plugin** with the local directory.

The bundle's patch inserts two rows — upstream `miaoda` and `miaoda-link` — and `dsh-miaoda` is a real dependency, so the upstream's seven tools, its `miaoda` skill, the sidebar workbench and the local preview all come along. One install gives you the whole set.

> Use `file:` rather than `link:`: `link:` does not install a package's own dependencies into the profile, so `dsh-miaoda` would be missing and the loader would report `Cannot find package 'dsh-miaoda'`.

> If your profile already mounts `dsh-miaoda` on its own, disable that row first: two rows with the same `id` in one composition is a loader error.

`dsh-miaoda` is pinned to `^0.3.17`, so reinstalling picks up newer 0.3.x releases. This package imports nothing from upstream internals and resolves `miaoda_publish` at call time through `ctx.tools.get`, so upstream point releases cannot break the checks.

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
