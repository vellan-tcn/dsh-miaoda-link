# Changelog

## 0.2.0

- 发布记录改走**妙搭 OpenAPI 直连**，复用 CodeM 已登录的用户 token（`~/.codem/config.json`），不再需要 `lark-cli` 的设备码授权。`lark-cli` 保留为回退通道。
- 新增 `lib/auth.js`：读取 CodeM token，解出 JWT 的 `exp` 判断是否过期，过期时给出「打开 CodeM 续期」而不是让人重新扫码。
- 新增 `lib/openapi.js`：`+release-list` / `+release-get` 的直连实现，token 失效与网关错误分别给出可操作的提示。
- 校验优先用 OpenAPI；只有环境性缺失（没装 CodeM、没有 token 文件）才回退 `lark-cli`，token 过期不会被静默换通道。

## 0.1.0

首个版本。

- 新增 `miaoda_release`：本地构建预检 → 委托 `dsh-miaoda` 的 `miaoda_publish` 完成 commit / push / release → 核对 `release.commit_id` 与本地 `HEAD`。任何一步失败立即停止并如实报告。`action=check` 只预检不发布。
- 新增 `miaoda_verify`：单独核对某次发布是否带上了本地这版代码，不一致即为假绿。
- 预检内容：项目识别、分支必须是 `sprint/default`、不落后 `origin/main`、改动清单、本地构建。
- 构建命令按项目实际存在的 `vite` / `tsc` 自动探测，可用 `build.commands` 覆盖。
- `dsh-miaoda` 作为 `^0.3.17` 依赖随包安装，patch 同时插入上游 `miaoda` 与本插件 `miaoda-link` 两行——装一个包等于装两个。
- 安装必须用 `file:` 协议：`link:` 不安装被链接包自身的依赖，上游会缺失。
- `lark-cli` 定位支持 PATH 上的独立安装（如 `.codem\node\node-*`），不再只认 `APPDATA\npm`。
