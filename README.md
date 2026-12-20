<div align="center">
  <img src="assets/logo.svg" alt="oh-my-agy logo" width="84" height="84" />
  <h1>oh-my-agy</h1>
  <p>
    <strong>100% 官方插件 API · 零封号风险 · 极致流畅的 Antigravity Desktop 2.0 增强面板</strong>
  </p>
  <p>
    Zero-Ban-Risk Official <code>AUX_PANE</code> Sidecar for Google Antigravity Desktop 2.0 — Live Telemetry, Subagent Visualizer, 5h/7d Local Quota & Exhaustion ETA, and Safe Archive
  </p>
</div>

---

**oh-my-agy** 是一款严格遵循 Google Antigravity Desktop 2.0 官方插件体系打造的**轻量级辅助监控与效率增强插件**。它在完全不修改客户端程序、不劫持宿主界面、不触碰账号鉴权与云端私密接口的前提下，为你带来高颜值的右侧辅助面板（`AUX_PANE`）、子代理运行可视化、模型速度与占比拆解、5 小时 / 7 天本地额度耗尽预估以及安全归档能力。

---

## 一、零封号风险：100% 遵守 Google 官方插件规范

> **安全是一切增强能力的前提。** `oh-my-agy` 所有能力均运行在官方公开支持的插件沙箱与声明式扩展接口之内（对齐 2026-12-01 修订版《Google Antigravity 附加服务条款》第 6 条）。

| 风险维度 | ❌ 高危/违规做法（本插件坚决杜绝） | ✅ `oh-my-agy` 官方合规实现（零封号风险） |
| :--- | :--- | :--- |
| **客户端与进程** | 开启 `--remote-debugging-port` 调试端口注入、解包篡改 `app.asar` / `workbench.html` | **零注入、零解包**，宿主版本正常升级后插件持续可用 |
| **UI 挂载方式** | 注入全局 CSS/JS 强改宿主左侧会话栏、底部输入框或覆盖内置组件 | 仅在官方声明的 **`SIDECAR_UI_ENTRYPOINT_AUX_PANE`** 与消息流 **`sidecar://`** / `user_markdown` 中渲染 |
| **账号与网络通信** | 窃取 OAuth Token / `x-codeium-csrf-token`、轮询未公开云端配额接口或内部状态 RPC | **零认证触碰、零云端私调**；仅在手动点击「检查更新」时访问白名单 GitHub Releases API |
| **数据与配置读写** | 手动改写 `~/.gemini/config/config.json`、挪动或写入主进程持锁会话目录 | 对宿主 `transcript.jsonl` **只读解析**；全部状态、统计与备份导出均严格隔离在专属 **`$PLUGIN_DATA`** |
| **额外 Token 消耗** | 用后台模型总结日志或轮询会话状态 | **插件自身零 LLM 请求**；`/oma`、`/oma-subagents`、`/oma-archive` 由本地 `PreInvocation` 以 **0 Token** 即时拦截并输出结果 |

<details>
<summary>已通过官方严苛校验清单（plugin.json · hooks.json · sidecar.json）</summary>

- `plugin.json`：仅声明标准字段与官方推荐斜杠命令（`/oma`、`/oma-subagents`、`/oma-report`）。
- `hooks.json`：仅订阅官方标准 6 阶段生命周期事件（`SessionStart`、`PreInvocation`、`PreToolUse`、`PostToolUse`、`PostInvocation`、`Stop`）。
- `sidecars/oh-my-agy/sidecar.json`：挂载 `SIDECAR_UI_ENTRYPOINT_AUX_PANE`，明确 `allows_user_interactions: false` 权限边界。
- 构建发布脚本 `scripts/package-release.mjs` 默认执行 `agy plugin validate --strict --json`，校验结果 **0 Error / 0 Warning**。

</details>

---

## 二、极致性能与流畅体验

增强面板绝不拖慢 Antigravity Desktop 本身的响应速度。`oh-my-agy` 从底层采集到前端渲染均按极低开销约束设计：

| 优化层级 | 工程实现与性能保障 |
| :--- | :--- |
| **超短路径事件采集** | `hooks/observe.mjs` 仅将轻量事件追加写入 `$PLUGIN_DATA/events/events.ndjson`（上限自动熔断 `5MB`），单次设计耗时 **`< 15ms`**，不阻塞宿主主循环 |
| **字节偏移量增量读取** | `TranscriptTailer` 通过文件字节偏移（`byteOffset` + `64KB` 分块 + inode 轮转保护）增量解析 `transcript.jsonl`，大体积历史会话永不重复全量扫描 |
| **空闲零消耗策略** | 目标指标 **空闲 CPU `< 0.2%` · 内存 RSS `< 45MB` · 静止态 `0fps`**；Sidecar 在无运行中任务时跳过冗余拉取，接口支持 `SHA-256` `etag` 差异短路 |
| **零重型前端与零外部依赖** | 服务端基于纯原生 Node.js ESM；前端采用原生 DOM API 与 CSS 变量构建，**零第三方 `npm` 运行时依赖、零外链 CDN** |
| **渲染热路径避坑** | 前端严格禁用全页重排 selector（`:has()`）、禁用 `innerHTML` 拼接与大面积高斯模糊（`backdrop-filter`），运行时长数字采用 `tabular-nums` 局部文本节点更新 |

---

## 三、界面渲染效果预览

### 1. 完整工作区交互布局预览

> 说明：下图来自离线交互原型（[mock/oh-my-agy-demo.html](mock/oh-my-agy-demo.html)）的 Chromium 实机高清渲染，直观展示「宿主原版左侧会话列表与底部输入框 + 中间聊天流卡片 / `sidecar://` 深链胶囊 + 右侧官方 `AUX_PANE` 面板」的整体协作关系。

<p align="center">
  <img src="docs/screenshots/workspace-overview.png" alt="oh-my-agy 完整工作区交互布局预览" width="100%" />
</p>

### 2. 正式插件右侧 `AUX_PANE` 实机渲染（Sessions / Subagents / Telemetry）

> 说明：以下三张截图直接由正式插件前端代码（`sidecars/oh-my-agy/web/`）接入真实 `TelemetryAggregator` 与 `QuotaForecaster` 计算结果，在 Chromium `@2x` 高分屏下渲染得到（主题：`棱镜午夜` · 语言：`简体中文`）。

<table>
  <tr>
    <td width="33.3%" align="center" valign="top">
      <strong>① 会话管理与置顶保护</strong><br />
      <sub>多状态筛选 · 阻塞秒跳 · 运行计时 `HH:MM:SS` · 自动归档抽屉</sub>
    </td>
    <td width="33.3%" align="center" valign="top">
      <strong>② 子代理实时监控</strong><br />
      <sub>模型与推理强度 · 运行时长 · Token 用量与速度 · 步骤展开</sub>
    </td>
    <td width="33.3%" align="center" valign="top">
      <strong>③ 用量统计与额度耗尽预估</strong><br />
      <sub>上下文构成 · 主/子代理与各模型占比速度 · 5h/7d 本地消耗与 ETA</sub>
    </td>
  </tr>
  <tr>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/screenshots/aux-pane-sessions.png" alt="会话页签实机渲染效果" width="100%" />
    </td>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/screenshots/aux-pane-subagents.png" alt="子代理页签实机渲染效果" width="100%" />
    </td>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/screenshots/aux-pane-telemetry.png" alt="统计页签实机渲染效果" width="100%" />
    </td>
  </tr>
</table>

---

## 四、核心功能亮点

### 1. 四页签极简信息架构（多主题 + 中英双语）
- 面板精简为 **会话（Sessions）/ 子代理（Subagents）/ 统计（Telemetry）/ 设置（Settings）** 四大页签，信息密度高且无冗余层级。
- 内置 **5 套仅作用于 `AUX_PANE` 内部的光学主题**：跟随宿主（`Follow Host`）、黑曜暗夜（`Obsidian`）、棱镜午夜（`Prism Midnight`）、纸墨浅色（`Paper Ink`）、OLED 纯黑（`OLED Dark`），彻底不污染宿主样式。
- 默认英语界面，内置完整 **简体中文（`zh-CN`）** 一键切换，词典采用独立 JSON 拆分，后续可低成本扩展其他语种。

### 2. 单行可定制状态条
- 面板顶部内置单行状态条，浓缩展示 **上下文占比、5 小时额度与耗尽预估、7 天额度与耗尽预估、运行计时与输出速度（`tok/s`）、当前模型**。
- 支持通过右上角 `Strip` 弹出面板或「设置」页自由勾选模块**显隐与前后顺序**，并持久化保存到 `$PLUGIN_DATA`。

### 3. 子代理可视化追踪
- 自动识别会话中派生的各个子代理，展示**名称、职责角色、运行状态、绑定模型、推理强度（Effort）**。
- 实时统计每个子代理的 **`HH:MM:SS` 运行时长、Token 消耗、`tok/s` 生成速度** 以及精简执行摘要，并支持按需展开执行步骤。

### 4. 全维度用量统计与 5h / 7d 额度耗尽预估
- **上下文窗口构成拆解**：可视化拆分系统与规则、对话历史、工具结果、模型输出四部分占比。
- **主代理与子代理用量分布**：精确展示当前会话中**主代理与每个子代理各自使用的模型、Token 消耗及总占比**，支持一键跳转至子代理详情。
- **所有模型用量、速度与占比统计**：汇总当前会话涉及的所有模型，计算**加权平均速度（`tok/s`）**、代理数量与 Token 占比。
- **分阶段 Token 统计**：自动归纳规划（Planning）、调研（Research）、编码（Coding）、验证（Verification）四阶段消耗。
- **5 小时 & 7 天本地额度预估与耗尽 ETA（零云端私调）**：基于插件自建 5 分钟本地滑动分桶账本，结合近 1 小时与加权 24 小时 / 7 天燃烧速率，在「纯本地估算」边界内实时计算 **剩余额度、当前消耗速率与预计耗尽时间（ETA）**，并在重置前存在耗尽风险时自动警示。

### 5. `/` 本地 0-Token 快捷命令与深链联动
- 内置官方推荐命令：**`/oma`**（会话与额度摘要）、**`/oma-subagents`**（子代理列表）、**`/oma-archive`**（归档状态摘要），由 `PreInvocation` 本地拦截直接输出富文本 Markdown 与 **`sidecar://oh-my-agy/oh-my-agy/`** 唤醒胶囊，**全程 0 LLM Token**；另提供 **`/oma-report`** 按需触发深度总结。

### 6. 会话安全归档与置顶（Pin）保护
- **超期自动归档**：闲置超过设定天数（默认 7 天，可调 7 / 14 / 30 天）的会话自动收纳至底部可折叠抽屉，保持活跃列表清爽。
- **置顶（Pin）绝对免疫**：使用原生图钉图标置顶的关键会话永远跳过自动归档规则。
- **只读备份导出**：一键导出 JSON 备份快照到 `$PLUGIN_DATA/archives`，绝不移动或删改 Antigravity 宿主原始会话文件。

### 7. 跨平台桌面通知与 GitHub 一键热更新
- **macOS 会话通知**由 Antigravity Desktop 发送。后台任务完成或需要审批时，点击系统通知即可打开对应会话。正在前台查看该会话时，Antigravity 会省略提醒。请在 Antigravity 的 **Settings → Notifications** 开启 **Enable notifications for agent**，并在 macOS **系统设置 → 通知 → Antigravity** 允许通知。升级后，通知中心里已有的“脚本编辑器”通知仍按旧方式打开，可以清除。
- **Windows 会话通知**由插件通过 PowerShell Toast 发送，同一会话的两次提醒至少间隔 5 秒。
- **GitHub 一键热更新（含独立开关）**：在「设置」页提供独立的 **「开启 GitHub 热更新」** 开关，关闭时立即拦截所有远端版本检查与下载请求；开启后可检查 GitHub 最新 Release，针对 GitHub / 本地安装版支持白名单 HTTPS 下载、**`SHA256SUMS` 完整性校验**、**`agy plugin validate --strict` 入库校验**与原子解压替换，配合双次启动健康哨兵实现**异常自动回滚**（官方商店安装版自动引导通过官方商店升级）。

---

## 五、快速安装与使用

### 安装方式

**方式一：通过官方 CLI 从 GitHub 安装（推荐）**

```bash
agy plugin install https://github.com/maple-yf/oh-my-agy
```

**方式二：本地源码安装**

```bash
git clone https://github.com/maple-yf/oh-my-agy.git
cd oh-my-agy
agy plugin install .
```

安装完成后重启或重新加载 Antigravity Desktop 2.0，在右侧面板列表打开 **`Oh-My-Agy`**，或在对话输入框直接键入 `/oma` 即可唤醒。

### 常用斜杠命令

| 命令 | 执行方式 | 说明 |
| :--- | :--- | :--- |
| `/oma` | `PreInvocation` 本地截断（**0 Token**） | 在消息流展示当前模型、Token 占比与 5h/7d 本地额度预估及 `sidecar://` 唤醒胶囊 |
| `/oma-subagents` | `PreInvocation` 本地截断（**0 Token**） | 列出当前会话子代理状态、Token 与生成速度 |
| `/oma-archive` | `PreInvocation` 本地截断（**0 Token**） | 汇报活跃/置顶/归档会话数与最近只读备份状态 |
| `/oma-report` | Skill 指令 | 按需汇总当前会话完整结构化状态报告 |

---

## 六、开发、测试与发布构建

本项目无外部构建工具依赖（原生 Node.js >= 20）：

```bash
# 运行全部 18 项单元测试（涵盖分桶预测、统计聚合、增量读取、通知、热更新等）
node --test sidecars/oh-my-agy/test/*.test.mjs

# 执行官方严格规范校验并生成带 SHA256SUMS 的发布压缩包
node scripts/package-release.mjs
```

更多分层微内核设计、合规边界与数据流细节，请参阅：
- 工程架构设计文档：[docs/architecture-and-design.md](docs/architecture-and-design.md)
- 完整交互原型文件：[mock/oh-my-agy-demo.html](mock/oh-my-agy-demo.html)

---

## License

MIT License
