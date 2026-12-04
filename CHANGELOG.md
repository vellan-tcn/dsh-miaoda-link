# Changelog

## 0.1.0

首个版本。

- 新增 `miaoda_release`：本地构建预检 → 委托 `dsh-miaoda` 的 `miaoda_publish` 完成 commit / push / release → 核对 `release.commit_id` 与本地 `HEAD`。任何一步失败立即停止并如实报告。`action=check` 只预检不发布。
- 新增 `miaoda_verify`：单独核对某次发布是否带上了本地这版代码，不一致即为假绿。
- 预检内容：项目识别、分支必须是 `sprint/default`、不落后 `origin/main`、改动清单、本地构建。
- 构建命令按项目实际存在的 `vite` / `tsc` 自动探测，可用 `build.commands` 覆盖。
- `dsh-miaoda` 作为 `^0.3.17` 依赖随包安装，patch 同时插入上游 `miaoda` 与本插件 `miaoda-link` 两行——装一个包等于装两个。
- 安装必须用 `file:` 协议：`link:` 不安装被链接包自身的依赖，上游会缺失。
- `lark-cli` 定位支持 PATH 上的独立安装（如 `.codem\node\node-*`），不再只认 `APPDATA\npm`。
