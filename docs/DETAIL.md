# 妙搭发布校验（dsh-miaoda-link）

在 [dsh-miaoda](https://www.npmjs.com/package/dsh-miaoda) 之上补两道检查。妙搭的发布是「push 即发布」，代码在云端构建，所以下面两个错误原本都只能在云端暴露、或者根本暴露不出来：

| 问题 | 原本的后果 | 现在的行为 |
|---|---|---|
| 前端/后端编译不过 | 提交、推送、排队、云端构建几十秒后失败，再去翻 `error_logs` | 推送前本地跑一次构建，十秒内报错并给出编译器原话 |
| 发布成功但 `commit_id` 不是本地这版 | 显示 `finished`，线上跑的还是旧版本（假绿） | 发布后比对 `release.commit_id` 与本地 `HEAD`，不一致直接判失败 |

## 工具

| 工具 | 作用 |
|---|---|
| `miaoda_release` | 预检 → 委托 `miaoda_publish` 完成 commit / push / release → 核对 `commit_id`。任何一步失败立即停止。`action=check` 只预检不发布。 |
| `miaoda_verify` | 单独核对某次发布（省略 `releaseId` 则用最近一次）是否真的带上了本地这版代码。 |

发布本身**不重写**：`miaoda_release` 通过 `ctx.tools.get('miaoda_publish')` 调用上游工具，所以上游的改动、修复、新参数都会照常生效，本插件只负责它前后的检查。

## 预检查什么

| 检查 | 为什么 |
|---|---|
| 项目识别（`.spark/meta.json`） | 目录不是妙搭项目时，构建通过也没有意义 |
| 分支必须是 `sprint/default` | 平台只接受这个分支 |
| 不落后 `origin/main` | 落后会被平台以 `400002552` 拒绝，而且这个失败可能被发布流水线吞成绿色结果 |
| 改动清单 | 发布前看清到底要发什么 |
| 本地构建 | 见下 |

构建命令**按项目实际存在的工具自动探测**，不写死路径：

- 有 `node_modules/vite/bin/vite.js` → 跑 `vite build`
- 同时有 `node_modules/typescript/bin/tsc` 和 `tsconfig.node.json` → 跑 `tsc -p tsconfig.node.json`
- 两者都没有（`html` 应用、纯静态包）→ 跳过构建，不报错

想指定别的命令，在 `build.commands` 里写完整命令行，探测就整个让位。

## 配置

```yaml
- id: miaoda-link
  name: dsh-miaoda-link
  config:
    project: ''            # 默认项目目录；空 = 按 project 参数 / 当前目录 / 一层扫描自动查找
    larkCliEntry: ''       # lark-cli 的 Node 入口；空 = 自动探测
    build:
      enabled: true        # false = 完全不构建
      commands: []         # 空 = 自动探测；例如 ['node node_modules/vite/bin/vite.js build']
      timeoutMs: 600000    # 单个构建命令上限
    verify:
      enabled: true        # false = 发布后不自动核对 commit_id
```

全部有默认值，装完即可用。

## 授权：复用 CodeM 的登录，不用另外扫码

`miaoda_verify` 和 `miaoda_release` 的校验步骤需要读取妙搭的发布记录。它们**直接调用妙搭 OpenAPI**，用的是 CodeM 已经持有的用户 token（`~/.codem/config.json` 的 `auth.oauth.userAccessToken`）。

这样做的原因：`lark-cli` 自己那份用户 token 是独立存储的，一旦失效就要走设备码登录，而这个账号走不通（需要集团审批）。CodeM 的 token 属于另一个应用，但同样带 `spark:app:*` 权限，可以直接查妙搭的 release，因此完全不需要新的授权动作。

**你唯一要做的事**：CodeM 保持登录状态。token 有效期 2 小时，CodeM 在后台自动续期；万一过期了，打开一下 CodeM 即可，不需要扫码。

`lark-cli` 仍然作为回退通道保留：如果机器上没有 CodeM，会尝试用 `lark-cli` 查发布记录。

## 与 dsh-miaoda 的关系

本插件的 `cordis.patch.yml` 同时插入两行：上游 `miaoda` 和本插件 `miaoda-link`。所以**装一个包等于装两个**，dsh-miaoda 的 7 个工具、`miaoda` 技能、侧边栏工作台、本地预览都照常可用。

`dsh-miaoda` 作为依赖声明为 `^0.3.17`，重装或升级插件时会带上上游的新 0.3.x 版本。本插件不 import 上游的任何内部模块，只在运行时通过 `ctx.tools.get('miaoda_publish')` 取工具，所以上游的小版本变化不会弄坏这里的检查。

> 如果 profile 里已经单独挂了 `dsh-miaoda`，请停用那一行再装本插件——同一个 composition 里两行同 `id` 是加载器错误。

> 安装时用 `file:` 协议而不是 `link:`：`link:` 不会安装被链接包自身的依赖，`dsh-miaoda` 进不了 profile，加载器会报 `Cannot find package 'dsh-miaoda'`。

## 已知边界

- **侧边栏工作台的发布按钮不走工具层**，所以它不经过本插件的预检与校验。要覆盖那条路径需要改上游，本插件不改上游。
- `commit_id` 只在 release 真正完成（`finished`）后才有意义。发布停在 `pending`（等待人工审批）时，校验会如实报告"取不到 commit_id"，不会当作通过。
- 构建预检只是省时间，不能替代云端构建：云端构建是干净的 `npm run build`，本地 `node_modules` 可能已经漂移。

## 验证

```bash
npm test
```

测试覆盖：项目识别与歧义处理、构建命令探测、`{ok, text}` 结果契约、以及把 `lark-cli` 输出解析成 commit 比对结论的各条分支。不需要启动 DSH。
