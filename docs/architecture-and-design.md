# oh-my-agy 架构与详细工程设计方案

> **版本基线**：V1.0（100% 官方插件 API · 零封号风险路线）  
> **设计参考原型**：[oh-my-agy-demo.html](../mock/oh-my-agy-demo.html)  
> **运行目标**：Google Antigravity Desktop 2.0（macOS 优先，全面兼容 Windows）

---

## 1. 设计目标与零封号风险合规红线

### 1.1 核心约束（不可妥协）

1. **零封号风险（最高优先级）**：完全遵守 Google Antigravity 官方插件与扩展规范（对齐 2026-12-01 修订版《Google Antigravity 附加服务条款》第 6 条），不篡改、不逆向、不绕过官方客户端边界，不产生额外账号或安全风控暴露面。
2. **纯 UI 与本地观测增强，零额外模型 Token 消耗**：插件自身不发起任何 LLM 推理请求；统计、监控、归档全部基于本地只读日志与公式计算。
3. **高性能与更流畅**：不拖慢 Antigravity Desktop 主进程；Sidecar 常驻空闲 CPU `< 0.2%`、内存 `< 45MB`；UI 空闲状态 0fps 无轮询重绘；零外部 `npm` 运行时依赖、零外网 CDN 依赖。
4. **强升级韧性**：完全不依赖宿主内部 Electron DOM/CSS 类名与 `app.asar` 文件结构，Antigravity 客户端正常升级后插件持续可用。
5. **跨平台（macOS 优先，兼容 Windows）**：所有路径、换行、原子落盘、文件替换与通知能力均对 macOS 与 Windows 做原生适配。
6. **低耦合分层微内核**：数据采集、领域聚合、平台能力（热更新/通知）、UI 展示四层隔离，方便低成本新增统计维度、新语种或适配未来官方新增的 UI 挂载点。

### 1.2 合规红线与官方边界清单

| 维度 | ❌ 严禁触碰（导致违约/不稳定/破坏） | ✅ 官方合规边界（100% 零风险） |
| :--- | :--- | :--- |
| **宿主进程与界面** | 开启 `--remote-debugging-port` 做 CDP 注入、修改 `app.asar` / `workbench.html`、强改宿主左栏/底栏/全局 CSS | 仅渲染在官方 **`SIDECAR_UI_ENTRYPOINT_AUX_PANE`** 右侧辅助面板、消息内 **`<agent-embed>`**、**`sidecar://`** 深链胶囊 |
| **认证与网络请求** | 提取 OAuth Token、抓取 `x-codeium-csrf-token`、轮询未公开云端配额 RPC 或内部状态变更 RPC（如 `JetboxWriteState`） | 不触碰认证层；仅在用户主动触发检查更新时访问白名单公开 GitHub Releases API |
| **配置与数据存储** | 手动改写 `~/.gemini/config/config.json`、搬移或写入主进程持锁内部会话目录 | 仅通过官方 `hooks.json` / `stdin` 路径对 `transcript.jsonl` 做**只读解析**；所有插件状态、归档标记、备份导出全部写入插件专属 **`$PLUGIN_DATA`** |
| **快捷操作入口** | 劫持主窗口全局快捷键或底部输入框控件 | 通过 `skills/<name>/SKILL.md` 注册官方 `/` 命令 + `PreInvocation` 本地截断，快捷键作用域严格限定在右侧 `AUX_PANE` 聚焦态 |

### 1.3 5 小时与 7 天额度统计口径说明

经实测官方 `agy --help` 与本地/线上插件文档，Antigravity 目前未对第三方插件暴露云端 `5h / 7d` 剩余百分比的公开只读 API。为严守“零封号风险”底线：
- **V1.0 唯一数据来源**：通过插件自建滚动窗口账本（只读 `transcript.jsonl` 增量 Token + 时间戳），按 `5h` 与 `7d` 窗口累计本地消耗，对照用户在 **设置** 中填入的参考上限计算本地比例与估算速率；界面明确标注「纯本地估算」。
- **未来平滑扩展位**：领域层通过抽象的 `QuotaSourceAdapter` 获取额度快照；若 Google 未来官方推出只读配额 CLI/SDK 接口，仅需新增一个 `OfficialQuotaAdapter` 实现即可无缝切换，不影响上层 UI。

---

## 2. 总体分层架构（5 层低耦合微内核）

```mermaid
flowchart TD
    Host["Antigravity Desktop 2.0 Host"]
    subgraph L0["Layer 0: Official Host Integration"]
        Manifest["plugin.json and sidecars/oh-my-agy/sidecar.json"]
        HooksCfg["hooks.json (6 Lifecycle Events)"]
        SkillsCfg["skills/oma*/SKILL.md (/ Slash Commands)"]
    end

    subgraph L1["Layer 1: Read-Only Collection and Bridge"]
        HookBin["hooks/observe.mjs (under 15ms append + PreInvocation)"]
        Tailer["TranscriptTailer (Byte-offset Watcher + Inode Guard)"]
        EventBus["In-Memory Typed EventBus"]
    end

    subgraph L2["Layer 2: Domain Core and Storage"]
        SessReg["SessionRegistry (Status, HH:MM:SS, Pin)"]
        SubTrack["SubagentTracker (Tree, Model, Effort, Speed)"]
        TelAgg["TelemetryAggregator (Context, Agent, Model, Stage, Budget)"]
        ArchSvc["ArchiveBackupService (Auto-Archive and Safe Export)"]
        Store["PluginStore ($PLUGIN_DATA Atomic JSON)"]
    end

    subgraph L3["Layer 3: Platform Services"]
        Updater["HotUpdater (GitHub Release + SHA-256 + Rollback)"]
        Notifier["NotificationService (Windows Toast)"]
    end

    subgraph L4["Layer 4: Official UI Surfaces"]
        AuxWeb["AUX_PANE Webview (Themes, i18n, Strip, 4 Tabs)"]
        ChatSurf["Chat Surfaces (/oma User Markdown, sidecar://, embed)"]
    end

    Host --> Manifest
    Host --> HooksCfg
    Host --> SkillsCfg
    HooksCfg --> HookBin
    HookBin --> EventBus
    Host -->|"Read-only transcript.jsonl"| Tailer
    Tailer --> EventBus

    EventBus --> SessReg
    EventBus --> SubTrack
    SessReg --> TelAgg
    SubTrack --> TelAgg
    SessReg --> ArchSvc
    SessReg <--> Store
    TelAgg <--> Store
    ArchSvc <--> Store

    EventBus --> Notifier
    Updater <--> Store
    Updater -->|"Exit 0 -> Host Auto-Restart"| Host

    TelAgg -->|"HTTP / SSE (sidecar_sdk)"| AuxWeb
    SessReg -->|"HTTP / SSE (sidecar_sdk)"| AuxWeb
    ArchSvc -->|"HTTP / SSE"| AuxWeb
    Updater -->|"HTTP / SSE"| AuxWeb
    Host -->|"macOS notification with conversation ID"| MacNotification["Notification Center"]
    MacNotification -->|"Open conversation on click"| Host
    HookBin -->|"PreInvocation injectSteps"| ChatSurf
    AuxWeb -->|"window.sidecar.agent.sendMessage"| Host
```

### 职责边界设计原则

1. **Hooks 只记不计算**：`hooks/observe.mjs` 作为短生命周期子进程被宿主同步调用，唯一职责是把精简事件追加写入 `$PLUGIN_DATA/events.ndjson`（以及处理 `/oma*` 本地截断），确保单次耗时 `< 15ms`，绝不阻塞宿主主循环。
2. **状态唯一真值在 Sidecar 进程**：只有常驻 Sidecar（`main.mjs`）持有并聚合全量内存态，通过原子写持久化到 `$PLUGIN_DATA/state.json`，并通过 SSE 单向推送给前端。
3. **无外部依赖零风险包体**：后端使用 Antigravity 内置 Node.js（ESM `.mjs` + 原生 `node:fs` / `node:crypto` / `node:http` / `node:path`）+ 宿主自带 `sidecar_sdk`；前端使用原生 Vanilla JS + 严格 DOM API（零 React/Tailwind CDN 下载，零编译期外部污染）。

---

## 3. 工程目录结构与低耦合扩展规范

### 3.1 仓库目录布局

> 注意遵循官方 `plugin/SKILL.md` 硬性约束：`plugin.json` 与 `hooks.json` 必须位于插件根目录，且 `plugin.json` 不得包含未知顶层字段。

```text
oh-my-agy/
├── plugin.json                     # 官方插件清单（仅使用标准字段）
├── hooks.json                      # 官方 6 阶段生命周期钩子声明
├── README.md
├── LICENSE
├── mock/
│   └── oh-my-agy-demo.html         # 仅用于本地开发与界面调试的离线 mock 原型
├── docs/
│   └── architecture-and-design.md  # 本架构与详细工程方案文档
├── skills/
│   ├── oma/SKILL.md                # 注册 /oma 命令
│   ├── oma-subagents/SKILL.md      # 注册 /oma-subagents 命令
│   ├── oma-archive/SKILL.md        # 注册 /oma-archive 命令
│   └── oma-report/SKILL.md         # 注册 /oma-report 卡片触发命令
├── hooks/
│   └── observe.mjs                 # 极速采集器 + PreInvocation 本地拦截
└── sidecars/
    └── oh-my-agy/
        ├── sidecar.json            # SIDECAR_UI_ENTRYPOINT_AUX_PANE 清单
        ├── main.mjs                # SidecarApp 入口与 HTTP/SSE 路由装配
        ├── core/
        │   ├── store.mjs           # $PLUGIN_DATA 原子存储与目录边界校验
        │   ├── event-bus.mjs       # 内部类型化发布订阅
        │   ├── transcript-tailer.mjs # 字节偏移增量解析（含子对话跟踪）
        │   ├── session-registry.mjs  # 会话状态、HH:MM:SS 计时与置顶
        │   ├── telemetry-aggregator.mjs # 上下文、主/子代理、多模型均速与本地额度
        │   ├── archive-service.mjs # 自动归档与只读备份导出
        │   ├── quota-forecaster.mjs # 5h / 7d 消耗速率与额度耗尽预估（Burn-Rate & ETA）
        │   └── quota-adapter.mjs   # QuotaSourceAdapter 抽象（本地估算默认实现）
        ├── platform/
        │   ├── updater.mjs         # GitHub Release 热更新 + SHA-256 + 回滚哨兵
        │   └── notifier.mjs        # Windows 通知与节流
        ├── web/
        │   ├── index.html          # AUX_PANE 主容器
        │   ├── app.css             # 5 套局部光学主题与单行指标条样式
        │   ├── app.js              # 4 页签 UI、ETag 增量同步与 0fps 精准计时器
        │   └── locales/
        │       ├── en.json         # 默认英文词典
        │       └── zh-CN.json      # 内置简体中文词典
        └── test/
            ├── tailer.test.mjs
            ├── quota-forecaster.test.mjs
            ├── aggregator.test.mjs
            ├── archive-and-hook.test.mjs
            ├── updater.test.mjs
            └── i18n-parity.test.mjs
└── scripts/
    └── package-release.mjs         # 生成 Release zip + SHA256SUMS + agy plugin validate
```

### 3.2 未来低成本扩展约定

| 扩展场景 | 只需改动的模块 | 无需触碰的模块 |
| :--- | :--- | :--- |
| 新增一门语言（如 `ja`） | 新增 `web/locales/ja.json` 并在 `SUPPORTED_LOCALES` 注册；单测自动校验全量键对称性 | 全部 Core 逻辑与组件代码 |
| 新增一种局部光学主题 | 在 `app.css` 增加 `.aux-pane[data-aux-theme="xxx"]` 变量组及 `<select>` 项 | 全部 Core 与渲染逻辑 |
| 接入官方未来配额接口 | 新增 `OfficialQuotaAdapter` 实现 `QuotaSourceAdapter` | `TelemetryAggregator` 以外全部模块 |
| 新增 `统计` 页卡片 | 在 `TelemetryAggregator` 输出新字段并在 `app.js` 新增纯 DOM 渲染函数 | Hooks、Tailer、会话状态机 |
| 新增聊天流 `/` 命令 | 新增 `skills/<cmd>/SKILL.md` 并在 `hooks/observe.mjs` 路由表注册 | Sidecar 进程与 UI 面板 |

---

## 4. 核心子系统详细设计

### 4.1 采集子系统：Hooks 极速事件流与 0-Token `/oma` 本地响应

#### 4.1.1 生命周期事件路由

`hooks.json` 注册全部 6 个官方事件，均由 `node ./hooks/observe.mjs`（超时 `5s`）处理，按 `hookEventName`（camelCase，遵循官方 protojson 契约）分流：

1. **`SessionStart` / `PostInvocation` / `PostToolUse` / `Stop`**：
   - 异步非阻塞构造精简记录 `{ ts, event, conversationId, modelName, stepIdx, toolName, error, terminationReason, fullyIdle, transcriptPath }`；
   - 以 `O_APPEND` 追加写入 `$PLUGIN_DATA/events/events.ndjson`（同时写入/刷新会话索引文件 `$PLUGIN_DATA/transcripts-index.json` 中的 `transcriptPath` 映射）；
   - 输出官方要求空对象 `{}`（`Stop` 输出 `{ "decision": "allow" }`，绝不阻断宿主）。
2. **`PreToolUse`**：
   - 将 `{ ts, event: "PreToolUse", conversationId, toolName: toolCall.name, stepIdx }` 追加写入日志（供右侧面板识别工具等待态），立即返回 `{ "decision": "allow" }`。
3. **`PreInvocation`**：
   - 首先记录 `modelName`、`invocationNum` 与 `transcriptPath`；
   - 检查 `lastUserInput` 是否命中插件注册的只读快捷命令（`/oma`、`/oma-subagents`、`/oma-archive`）：
     - **未命中**：输出 `{}` 放行。
     - **命中（0-Token 本地拦截）**：直接同步读取 `$PLUGIN_DATA/state.json` 快照（耗时 `< 5ms`），生成紧凑汇总 Markdown，通过官方契约返回：
       ```json
       {
         "injectSteps": [
           {
             "systemMessage": {
               "systemMessage": "",
               "metadata": {
                 "user_markdown": "<本地实时汇总 + [打开 Oh-My-Agy 面板](sidecar://oh-my-agy/auxpane?tab=telemetry)>"
               }
             }
           }
         ],
         "terminationBehavior": "terminate"
       }
       ```
     - **M1 真机兜底策略**：若真机实测 `PreInvocation` 配合 `terminationBehavior: "terminate"`（不带 `errorMessage`）触发非预期提示横幅，或宿主不允许在 `user_markdown` 渲染特定格式，则第一时间切换为纯被动式提示（不在 `PreInvocation` 中强行截断，引导用户点 `sidecar://` 在 `AUX_PANE` 零消耗查看）。

#### 4.1.2 `events.ndjson` 轮转与并发安全

- Sidecar 使用 `fs.watch` + 定期轻量补偿（有活跃任务时 `500ms`，无活跃任务暂停轮询）按字节偏移读取 `events.ndjson`。
- 当 `events.ndjson` 体积超过 `5MB` 且无正在进行的截断写入时，Sidecar 仅在其处理完当前偏移后轮转为 `events.1.ndjson`（保留最多 2 份历史段）并重置偏移。

---

### 4.2 增量解析与统计核心（主/子代理 + 多模型消耗 + 均速）

#### 4.2.1 `TranscriptTailer` 增量解析机制

为保证对 10MB+ 长会话同样毫秒级响应与极低内存占用：
- 对每个已发现的 `transcriptPath` 维护游标状态：`{ byteOffset, ino, partialLine, processedStepIds }`，持久化至 `$PLUGIN_DATA/tailer-cursors.json`。
- 文件变化时，检查 `fs.stat`：
  - 若 `stat.size < cursor.byteOffset` 或 `stat.ino !== cursor.ino`（文件被重置或替换），清零游标从头重扫并重置该会话的增量累加器；
  - 否则仅从 `cursor.byteOffset` 到 `stat.size` 读取新增字节切片，结合 `partialLine` 按 `\n` 切分，仅解析完整 JSON 行（行尾未闭合保留到下次）。
- **子代理发现**：当解析到 `invoke_subagent` 步骤（或扫描会话目录关联的子会话日志文件）时，由 `SubagentTracker` 自动注册并增量追踪子代理自身的 `model`、`effort`、起止时间戳、`tokens` 及最近工具步列表。

#### 4.2.2 精确聚合公式（对齐 Demo 实现）

1. **主代理与子代理拆分**：
   - `subTotalTokens = sum(conv.subagents[].tokens)`
   - `mainAgentTokens = max(0, conv.totalTokens - subTotalTokens)`
   - `grandTotal = max(1, mainAgentTokens + subTotalTokens)`
   - 仅当某些字段（如子代理系统提示词内部开销）未写入本地日志时，UI 上明确标记为「本地估算」。
2. **全模型汇总（Token 消耗、加权均速、占比）**：
   - 按模型名称聚合主代理 `(conv.modelName, mainAgentTokens, conv.tokPerSec)` 与全部子代理 `(sub.model, sub.tokens, sub.tokPerSec)`：
     - `modelTokens = sum(tokens_i)`
     - `avgSpeed = modelTokens > 0 ? Math.round(sum(tokens_i * speed_i) / modelTokens) : Math.round(sum(speed_i) / agentCount)`
     - `sharePct = (modelTokens / grandTotal) * 100`
   - 排序规则：按 `modelTokens` 降序排列。
3. **5h 与 7d 本地滚动预算账本**：
   - 按 `{ ts, modelGroup, tokens }` 分桶记入本地账本（5 分钟粒度桶，保留 7 天，体积 `< 50KB`）；
   - `used5h` = 过去 `5 * 3600s` 桶累加；`used7d` = 过去 `7 * 86400s` 桶累加。
4. **额度耗尽预估计算（`QuotaForecaster`：Burn-Rate & Exhaustion ETA）**：
   - **剩余额度**：`remaining = max(0, cap - used)`，占用比例 `usedPct = cap > 0 ? min(100, (used / cap) * 100) : 0`。
   - **瞬时与融合消耗速率**：
     - `5h` 窗口取最近 `60 分钟` 活跃回溯期估算瞬时小时消耗率：`burnRatePerHour = recent60mTokens / 1.0`（若样本跨度不足 1h 但超过 1 个桶，按实际观察窗口外推并设置最小活跃阈值 `MIN_ACTIVE_TOKENS_PER_HOUR` 防抖动）。
     - `7d` 窗口取最近 `24 小时` 与 `7 天` 均速融合估算：`burnRatePerHour = 0.65 * rate24h + 0.35 * rate7d`（按小时/按天双维度输出）。
   - **预计耗尽时间（ETA）与告警分级**：
     - 若 `remaining <= 0`：状态为 `exhausted`，`etaMs = 0`，提示「已触及本地预算上限」。
     - 若 `burnRatePerHour < MIN_ACTIVE_RATE`：状态为 `idle`，`etaMs = null`，不误报即将耗尽。
     - 否则：`etaMs = (remaining / burnRatePerHour) * 3600_000`，同步计算 `willExhaustBeforeReset = etaMs <= remainingWindowMs`（是否在窗口自然重置前先耗尽）。
     - 告警级别映射：`exhausted`（已耗尽）、`critical`（`etaMs <= 45m` 或 `usedPct >= 90%`）、`warn`（`willExhaustBeforeReset` 为真或 `usedPct >= 75%`）、`ok`（配速安全）。
     - 格式化显示：`< 1h` 显示 `XXm`、`1h–48h` 显示 `Xh YYm`、`>= 48h` 显示 `X.Xd`。

---

### 4.3 Sidecar HTTP 与真实 `sidecar_sdk` 接口契约

基于 Antigravity 内置 `sidecar_sdk`（`SidecarApp`、`Response`、`app.page()`、`app.api(path, handler, method)`、`app.config.conversationId`、`app.run()`）与前端 `sidecar.fetch` 在本地安全信道完成通信，并用轻量 `etag` 条件比对实现无变动零载荷开销：

| 方法与路径 | 用途 | 关键请求 / 响应体 |
| :--- | :--- | :--- |
| `GET /` | 返回 `AUX_PANE` 入口页 | `web/index.html`（支持热更新后立即读取新版静态页） |
| `GET /api/state` | 全量或 `etag` 增量状态快照 | 支持 `?etag=<hash>&conversationId=<id>`；未变化返回 `{ unchanged: true, etag }`，否则返回完整 `{ activeConvId, conversations, settings, quotaForecast, updateStatus, manifest }` |
| `POST /api/settings` | 更新局部配置 | `{ auxTheme, lang, chimeEnabled, stripOrder, stripVisible, archiveThresholdDays, pinProtect, budgetCap5hM, budgetCap7dM }` |
| `POST /api/sessions/pin` | 置顶/取消置顶会话 | `{ convId, pinned }`（仅持久化至 `$PLUGIN_DATA/state.json`） |
| `POST /api/archive/toggle` | 手动归档/恢复会话 | `{ convId, archived }` |
| `POST /api/archive/sweep` | 立即按闲置天数执行自动归档 | `{ thresholdDays, pinProtect }` -> 返回 `{ archivedCount }` |
| `POST /api/archive/export` | 导出只读离线备份包 | 生成 `$PLUGIN_DATA/archives/archive-backup-YYYY-MM-DD.json` 并返回路径与条数 |
| `GET /api/update/check` | 检查 GitHub 最新 Release | `{ installSource, currentVersion, latestVersion, hasUpdate, releaseNotes, assetUrl, sha256Url, manifestBreaking }` |
| `POST /api/update/apply` | 执行热更新下载、校验与替换 | 启动后台异步流程并通过 `/api/state` 上报进度；替换就绪后退出进程触发宿主重启 |

---

### 4.4 GitHub 一键热更新子系统详细设计

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as AUX_PANE 设置页
    participant Updater as Sidecar HotUpdater
    participant GH as GitHub Releases API
    participant Host as Antigravity 宿主监督器

    User->>UI: 点击 检查更新
    UI->>Updater: GET /api/update/check
    Updater->>Updater: 探测安装来源与当前版本
    Updater->>GH: GET /repos/maple-yf/oh-my-agy/releases/latest
    GH-->>Updater: tag_name, assets(zip, SHA256SUMS), body
    Updater-->>UI: 展示新版日志与是否涉及清单变更
    User->>UI: 点击 立即更新
    UI->>Updater: POST /api/update/apply
    Updater->>GH: 下载 release.zip 与 SHA256SUMS 至 $PLUGIN_DATA/updates/staging
    Updater->>Updater: 校验 SHA-256 + 路径穿越检查 + agy plugin validate
    Updater->>Updater: 备份当前 $PLUGIN_ROOT 至 $PLUGIN_DATA/updates/backup
    Updater->>Updater: 写入 pending-health.json 并原子替换 $PLUGIN_ROOT 文件
    Updater-->>UI: 推送 stage=restarting
    Updater->>Updater: process.exit(0)
    Host->>Updater: restart_policy="always" 秒级拉起新版 Sidecar
    Updater->>Updater: 启动健康自检通过 -> 删除 pending-health.json
    UI->>Updater: SSE 自动重连 -> location.reload()
    UI-->>User: 提示 已热更新至 vX.Y.Z
```

#### 关键安全与稳定性保障机制

1. **安装来源自适应**：
   - 启动检查 `$PLUGIN_ROOT` 所在路径与元数据：若识别为官方 Marketplace 托管目录（例如目录名为纯数字 catalog ID），不执行文件覆写，直接在界面引导用户点击 `[oh-my-agy](customization://<dir>)` 走官方商店更新通道，防止双向覆盖冲突。
2. **供应链与下载安全**：
   - 下载源严格硬编码白名单为 `https://api.github.com/repos/maple-yf/oh-my-agy/` 与 GitHub 官方发布 CDN（`github.com` / `objects.githubusercontent.com`）；
   - 解压前校验 Zip Entry 路径均严格位于 `$PLUGIN_DATA/updates/staging/<ver>/` 内（拦截 `../` 路径穿越）；
   - 强制对下载包做原生 `node:crypto` SHA-256 校验，并对解压目录调用 `agy plugin validate --strict` 校验合法性。
3. **跨平台替换与自愈回滚（macOS + Windows）**：
   - 运行代码全部为纯 JS + 静态资源（无锁死二进制 `.node`/`.exe`），可在退出前完成核心目录替换；在 Windows 上若遇偶发文件句柄占用，提前释放 `fs.watch` 句柄并采用短暂退避重试；
   - 写入 `$PLUGIN_DATA/updates/pending-health.json`（含 `fromVersion`、`toVersion`、`backupDir`、`attempts`）：新版启动完成初始化监听后立刻清除标记；若新版在 `10s` 内连续异常重启 2 次，入口引导脚本自动从 `backupDir` 还原 `$PLUGIN_ROOT` 并通知前端“更新失败，已安全回滚”。
4. **结构性变更提示**：
   - 更新比对 `manifestBreaking`：若新版本未改动 `plugin.json` / `sidecar.json` / `hooks.json` 顶层契约，全程**无需重启 Antigravity**；若包含顶层 Hook/Permission/Entrypoint 变更，热重启后清晰提示用户至 `customization://<dir>` 开关一次插件生效。

---

### 4.5 跨平台通知与提示音设计

- **macOS** 由 Antigravity Desktop 根据会话状态决定何时提醒。宿主把会话 ID 随通知发送，点击后由宿主定位会话，即使插件面板未打开也能跳转。插件保留状态采集，移除 AppleScript 发送路径，避免中文被错误解码和重复弹窗。通知文案、前台抑制及提示音由宿主控制。需同时开启应用内的 `Enable notifications for agent` 和 macOS 的 Antigravity 通知权限。
- **Windows** 由插件监听 `blocked` 和 `done` 状态变化，按会话节流 5 秒。PowerShell 通过环境变量读取标题和正文，转义后调用 `Windows.UI.Notifications`。

---

## 5. 性能预算、安全边界与测试策略

### 5.1 量化性能指标

| 指标 | 目标上限 | 实现手段 |
| :--- | :--- | :--- |
| 单次 Hook 脚本耗时 | `< 15ms` | 零外部包加载，仅读 `stdin` 后同步追加 1 行 JSON 至 `events.ndjson` |
| Sidecar 空闲 CPU | `< 0.2%` | 纯事件驱动 `fs.watch`，无活跃任务时零定时器触发 |
| Sidecar 常驻内存（RSS） | `< 45MB` | 增量字节切片读取，长历史仅保存摘要指标与游标，不常驻全量历史消息正文 |
| `AUX_PANE` 前端空闲渲染 | `0 fps` | 无 `working` 会话时停止 `1s` 计时器；运行中仅定点修改 `[data-live-*-timer]` 文本，零全量 DOM 重建 |
| 前端 DOM 与样式安全 | `0` 违规 | 零 `:has(` 选择器、零 `backdrop-filter`、零 `innerHTML`、零外部 HTTP 运行时资源、统一 `tabular-nums` |

### 5.2 单元测试与 CI 门禁

基于 Node 内置 `node --test`（零额外测试框架依赖）覆盖 5 类自动化测试：
1. `tailer.test.mjs`：大文件增量追加、半截断 JSON 行缓冲、日志截断重置（`size < offset`）、inode 变更重置。
2. `aggregator.test.mjs`：主/子代理拆分边界（含 `subTotal > totalTokens` 钳位保护）、同模型多代理 Token 加权平均速度、0-token 防 `NaN`、`5h/7d` 跨窗口过期淘汰。
3. `archive.test.mjs`：置顶会话保护、闲置天数扫描、备份导出 JSON 完整性、跨平台路径拼接。
4. `updater.test.mjs`：SHA-256 校验拦截、Zip 路径穿越拦截、Marketplace 降级提示、异常回滚恢复逻辑。
5. `i18n-parity.test.mjs`：自动校验 `en.json` 与 `zh-CN.json` 键名 100% 对称、前端静态红线检查（`0 :has(` / `0 innerHTML` / `0 backdrop-filter`）。

---

## 6. 分阶段实施路线图（M1 – M5）

| 阶段 | 核心交付物 | 验收标准（实机 + 单测） |
| :--- | :--- | :--- |
| **M1：契约冒烟验证与骨架搭建** | 最小可运行插件包（`plugin.json`、`sidecar.json`、`hooks.json`、`main.mjs`、`observe.mjs`） | 1. 成功加载进本地 Antigravity Desktop 2.0 并在右侧 `AUX_PANE` 打开；<br>2. 实机捕获真实 `transcript.jsonl` 样本并锁定真实字段映射；<br>3. 实机验证 `/oma` 在 `PreInvocation` 下 `terminate` 截断的真实渲染效果。 |
| **M2：采集引擎与领域统计核心** | `store.mjs`、`transcript-tailer.mjs`、`session-registry.mjs`、`telemetry-aggregator.mjs`、`archive-service.mjs` | `node --test` 覆盖增量读取、主/子代理与多模型均速计算、5h/7d 滚动统计与原子归档导出，全部绿灯通过。 |
| **M3：右侧 `AUX_PANE` 4 页签 UI** | 5 套光学主题、单行可定制状态条、4 大 Tab（`会话 / 子代理 / 统计 / 设置`）、双语 `en/zh-CN` | 右侧面板完美对接 SSE 增量状态，空闲 0fps，运行态仅局部刷新 `HH:MM:SS`；`i18n-parity.test.mjs` 通过。 |
| **M4：聊天流入口与跨平台通知** | `/oma`、`/oma-subagents`、`/oma-archive`、`/oma-report`（`<agent-embed>`）+ `sidecar://` 深链 + 通知提示音 | 对话框输入 `/` 可触发全部快捷命令（查询类 0 Token 消耗），点击 `sidecar://` 准确跳到对应 Tab；macOS 阻塞/完成通知正常触发。 |
| **M5：一键热更新与发布打包** | `updater.mjs`、`scripts/package-release.mjs`、Windows 兼容实测 | `agy plugin validate --strict` 零警告通过；从测试仓库模拟发布新版 Release 后点击更新按钮成功校验 SHA-256、替换源码并无感热重载，模拟破坏新版本后自动回滚成功。 |
