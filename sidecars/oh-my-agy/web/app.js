(function () {
  "use strict";

  const SUPPORTED_LOCALES = ["en", "zh-CN"];
  const locales = {};

  const uiState = {
    etag: "",
    activeTab: "sessions",
    activeConvId: null,
    expandedSubagents: {},
    manifestTab: "plugin.json",
    updateInfo: null,
    updating: false,
    snapshot: {
      conversations: [],
      settings: {
        auxTheme: "follow",
        lang: "en",
        chimeEnabled: true,
        stripOrder: ["context", "quota5h", "quota7d", "speed", "model"],
        stripVisible: { context: true, quota5h: true, quota7d: true, speed: true, model: true },
        archiveThresholdDays: 7,
        pinProtect: true,
        budgetCap5hM: 25.0,
        budgetCap7dM: 120.0,
        contextMaxOverrideK: 0,
        hotUpdateEnabled: true
      },
      lastBackupSummary: "",
      hooksLog: [],
      quotaForecast: null,
      manifests: {}
    }
  };

  function sidecarFetch(path, opts) {
    const f = window.sidecar && typeof window.sidecar.fetch === "function"
      ? window.sidecar.fetch.bind(window.sidecar)
      : window.fetch.bind(window);
    return f(path, opts);
  }

  async function apiGet(path) {
    const res = await sidecarFetch(path, { method: "GET" });
    if (res && typeof res.json === "function") return res.json();
    return res;
  }

  async function apiPost(path, body) {
    const res = await sidecarFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    });
    if (res && typeof res.json === "function") return res.json();
    return res;
  }

  function t(key) {
    const lang = uiState.snapshot.settings.lang || "en";
    const dict = locales[lang] || locales.en || {};
    return dict[key] || (locales.en && locales.en[key]) || key;
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "className") node.className = v;
        else if (k === "textContent") node.textContent = v;
        else if (k === "value") node.value = String(v);
        else if (k === "checked") node.checked = Boolean(v);
        else if (k === "selected") node.selected = Boolean(v);
        else if (k === "dataset") {
          for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
        } else if (k.startsWith("on") && typeof v === "function") {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else {
          node.setAttribute(k, v === true ? "" : String(v));
        }
      }
    }
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) {
        for (const nested of child) {
          if (nested !== null && nested !== undefined && nested !== false) {
            node.appendChild(typeof nested === "string" || typeof nested === "number" ? document.createTextNode(String(nested)) : nested);
          }
        }
      } else if (typeof child === "string" || typeof child === "number") {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = String(Math.floor(s / 3600)).padStart(2, "0");
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
    const rem = String(s % 60).padStart(2, "0");
    return h + ":" + m + ":" + rem;
  }

  function formatMillions(tokens) {
    return ((Number(tokens) || 0) / 1000000).toFixed(1) + "M";
  }

  function formatCompactK(tokens) {
    const val = Number(tokens) || 0;
    if (val >= 1000000) return formatMillions(val);
    return (val / 1000).toFixed(1) + "k";
  }

  function showToast(msg, tone) {
    const stack = document.getElementById("toastStack");
    if (!stack) return;
    const item = el(
      "div",
      { className: "toast-item" },
      el("span", { className: tone === "bad" ? "toast-dot is-bad" : "toast-dot" }),
      el("span", { textContent: msg })
    );
    stack.appendChild(item);
    window.setTimeout(() => {
      if (item.parentNode) item.parentNode.removeChild(item);
    }, 3000);
  }

  function getActiveConv() {
    if (uiState.snapshot.activeConversation) return uiState.snapshot.activeConversation;
    const convs = uiState.snapshot.conversations || [];
    const targetId = uiState.activeConvId || uiState.snapshot.activeConvId;
    if (targetId) {
      const matched = convs.find((c) => c.id === targetId);
      if (matched) return matched;
    }
    return convs.find((c) => !c.isSubagent) || convs[0] || null;
  }

  function statusLabel(status) {
    if (status === "working") return t("statusWorking");
    if (status === "blocked") return t("statusBlocked");
    if (status === "done") return t("statusDone");
    return t("statusIdle");
  }

  function moduleLabel(mod) {
    if (mod === "context") return t("modContext");
    if (mod === "quota5h") return t("modQuota5h");
    if (mod === "quota7d") return t("modQuota7d");
    if (mod === "speed") return t("modSpeed");
    return t("modModel");
  }

  function renderHeader() {
    const s = uiState.snapshot.settings;
    const pane = document.getElementById("auxPane");
    pane.dataset.auxTheme = s.auxTheme || "follow";
    document.documentElement.lang = s.lang || "en";

    document.getElementById("auxEntrypointBadge").textContent = t("auxBadge");
    document.getElementById("compliancePillText").textContent = t("compliancePill");

    const themeSel = document.getElementById("auxThemeSelect");
    const themeMap = {
      follow: t("themeFollow"),
      obsidian: t("themeObsidian"),
      prism: t("themePrism"),
      paper: t("themePaper"),
      oled: t("themeOled")
    };
    themeSel.replaceChildren(
      ...Object.entries(themeMap).map(([val, label]) =>
        el("option", { value: val, textContent: label, selected: s.auxTheme === val })
      )
    );
    themeSel.value = s.auxTheme || "follow";

    const langBtn = document.getElementById("langToggleBtn");
    langBtn.textContent = s.lang === "zh-CN" ? "中文" : "EN";

    const chimeBtn = document.getElementById("chimeToggleBtn");
    chimeBtn.classList.toggle("is-active", Boolean(s.chimeEnabled));
    chimeBtn.textContent = t("chimeBtnLabel");
    chimeBtn.title = s.chimeEnabled ? t("chimeOnTitle") : t("chimeOffTitle");

    const stripBtn = document.getElementById("stripConfigBtn");
    stripBtn.textContent = t("stripBtnLabel");
    stripBtn.title = t("stripConfigTitle");
  }

  function renderTelemetryStrip() {
    const strip = document.getElementById("auxTelemetryStrip");
    const s = uiState.snapshot.settings;
    const conv = getActiveConv();
    const q = uiState.snapshot.quotaForecast;
    const pills = [];

    for (const mod of s.stripOrder) {
      if (!s.stripVisible[mod]) continue;
      if (mod === "context") {
        const pct = conv && conv.derived
          ? conv.derived.contextPct
          : (conv ? ((conv.contextUsed / Math.max(1, conv.contextMax)) * 100) : 0);
        const dotCls = pct >= 80 ? "strip-pill-dot is-bad" : pct >= 60 ? "strip-pill-dot is-warn" : "strip-pill-dot is-good";
        pills.push(
          el("div", { className: "strip-pill tabular", title: t("modContext") },
            el("span", { className: dotCls }),
            el("span", { textContent: "Ctx " + pct.toFixed(1) + "%" })
          )
        );
      } else if (mod === "quota5h") {
        const w5 = q && q.window5h;
        const txt = w5 ? "5h " + Math.round(w5.usedPct) + "% · " + w5.etaFormatted : "5h 0%";
        const dotCls = w5 && (w5.severity === "exhausted" || w5.severity === "critical")
          ? "strip-pill-dot is-bad"
          : w5 && w5.severity === "warn" ? "strip-pill-dot is-warn" : "strip-pill-dot is-info";
        pills.push(
          el("div", { className: "strip-pill tabular", title: t("modQuota5h") },
            el("span", { className: dotCls }),
            el("span", { textContent: txt })
          )
        );
      } else if (mod === "quota7d") {
        const w7 = q && q.window7d;
        const txt = w7 ? "7d " + Math.round(w7.usedPct) + "% · " + w7.etaFormatted : "7d 0%";
        const dotCls = w7 && (w7.severity === "exhausted" || w7.severity === "critical")
          ? "strip-pill-dot is-bad"
          : w7 && w7.severity === "warn" ? "strip-pill-dot is-warn" : "strip-pill-dot is-info";
        pills.push(
          el("div", { className: "strip-pill tabular", title: t("modQuota7d") },
            el("span", { className: dotCls }),
            el("span", { textContent: txt })
          )
        );
      } else if (mod === "speed") {
        const sec = conv ? conv.elapsedSec : 0;
        const tokSec = conv ? conv.tokPerSec : 0;
        pills.push(
          el("div", { className: "strip-pill tabular", title: t("modSpeed") },
            el("span", { className: conv && conv.status === "working" ? "strip-pill-dot is-good" : "strip-pill-dot" }),
            el("span", { id: "stripSpeedText", textContent: formatDuration(sec) + " · " + tokSec + " tok/s" })
          )
        );
      } else if (mod === "model") {
        pills.push(
          el("div", { className: "strip-pill", title: t("readOnlyHint") },
            el("span", { textContent: (conv && conv.modelName) ? conv.modelName : "--" })
          )
        );
      }
    }

    strip.replaceChildren(...pills);
  }

  function renderStripConfigPopover() {
    const s = uiState.snapshot.settings;
    document.getElementById("stripPopTitle").textContent = t("stripPopoverTitle");
    document.getElementById("stripResetBtn").textContent = t("resetDefault");

    const list = document.getElementById("stripPopList");
    list.replaceChildren(
      ...s.stripOrder.map((mod, idx) =>
        el("div", { className: "strip-pop-row" },
          el("label", { className: "strip-pop-left" },
            el("input", {
              type: "checkbox",
              checked: Boolean(s.stripVisible[mod]),
              onChange: async (e) => {
                const nextVisible = { ...s.stripVisible, [mod]: e.target.checked };
                await saveSettingsPatch({ stripVisible: nextVisible });
              }
            }),
            el("span", { textContent: moduleLabel(mod) })
          ),
          el("div", { className: "strip-pop-arrows" },
            el("button", {
              type: "button",
              className: "mini-step-btn",
              disabled: idx === 0,
              textContent: "▲",
              onClick: () => moveStripModule(idx, -1)
            }),
            el("button", {
              type: "button",
              className: "mini-step-btn",
              disabled: idx === s.stripOrder.length - 1,
              textContent: "▼",
              onClick: () => moveStripModule(idx, 1)
            })
          )
        )
      )
    );
  }

  async function saveSettingsPatch(patch) {
    const res = await apiPost("/api/settings", patch);
    if (res && res.settings) {
      uiState.snapshot.settings = res.settings;
    }
    await pullState(true);
  }

  async function moveStripModule(index, delta) {
    const order = uiState.snapshot.settings.stripOrder.slice();
    const next = index + delta;
    if (next < 0 || next >= order.length) return;
    const tmp = order[index];
    order[index] = order[next];
    order[next] = tmp;
    await saveSettingsPatch({ stripOrder: order });
  }

  function renderTabs() {
    const conv = getActiveConv();

    const tabs = [
      { id: "sessions", label: t("tabSessions"), count: null, alert: Boolean(conv && conv.status === "blocked") },
      { id: "subagents", label: t("tabSubagents"), count: conv ? (conv.subagents || []).length : 0, alert: false },
      { id: "telemetry", label: t("tabTelemetry"), count: null, alert: false },
      { id: "settings", label: t("tabSettings"), count: null, alert: false }
    ];

    document.getElementById("auxTabBar").replaceChildren(
      ...tabs.map((tab) =>
        el("button", {
          type: "button",
          className: "aux-tab-btn" + (uiState.activeTab === tab.id ? " is-active" : ""),
          role: "tab",
          "aria-selected": uiState.activeTab === tab.id ? "true" : "false",
          onClick: () => {
            uiState.activeTab = tab.id;
            renderTabs();
            renderBody();
          }
        },
        el("span", { textContent: tab.label }),
        tab.count !== null
          ? el("span", { className: "tab-count-badge" + (tab.alert ? " is-alert" : ""), textContent: String(tab.count) })
          : null
        )
      )
    );
  }

  function renderSessionsTab() {
    const conv = getActiveConv();
    if (!conv) {
      return [el("div", { className: "aux-card", textContent: t("emptyCurrentSession") })];
    }

    const derived = conv.derived || {};
    const totalTokens = derived.grandTotal !== undefined ? derived.grandTotal : (conv.totalTokens || 0);
    const ctxMax = Math.max(1, Number(conv.contextMax) || 200000);
    const ctxUsed = Math.max(0, Number(conv.contextUsed) || 0);
    const ctxPct = derived.contextPct !== undefined
      ? Number(derived.contextPct)
      : Math.min(100, (ctxUsed / ctxMax) * 100);
    const ctxFillCls = ctxPct >= 80 ? " is-bad" : ctxPct >= 60 ? " is-warn" : " is-good";

    const infoCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("div", { className: "session-title-row" },
          el("span", { className: "status-dot is-" + (conv.status || "idle") }),
          el("span", { className: "aux-card-title session-title", textContent: conv.title || t("currentSessionTitle") })
        ),
        el("span", { className: "status-pill is-" + (conv.status || "idle"), textContent: statusLabel(conv.status) })
      ),
      el("div", { className: "session-meta-grid" },
        [
          { label: t("sessionWorkspaceLabel"), value: conv.workspace || "--" },
          { label: t("sessionModelLabel"), value: conv.modelName || "--", mono: true },
          { label: t("sessionPhaseLabel"), value: conv.phase || "--" },
          { label: t("sessionIdLabel"), value: (conv.id || "").slice(0, 8) || "--", mono: true },
          { label: t("sessionSubagentsLabel"), value: String((conv.subagents || []).length) }
        ].map((row) =>
          el("div", { className: "session-kv-row" },
            el("span", { className: "session-kv-label", textContent: row.label }),
            el("span", { className: "session-kv-val" + (row.mono ? " mono" : ""), textContent: row.value })
          )
        )
      )
    );

    const metricsCard = el("div", { className: "aux-card" },
      el("div", { className: "subagent-stats" },
        el("div", { className: "subagent-stat-box" },
          el("div", { className: "subagent-stat-k", textContent: t("sessionElapsedLabel") }),
          el("div", {
            className: "subagent-stat-v tabular mono",
            dataset: { liveConvTimer: conv.id, status: conv.status },
            textContent: formatDuration(conv.elapsedSec)
          })
        ),
        el("div", { className: "subagent-stat-box" },
          el("div", { className: "subagent-stat-k", textContent: t("sessionTokensLabel") }),
          el("div", { className: "subagent-stat-v tabular", textContent: formatCompactK(totalTokens) })
        ),
        el("div", { className: "subagent-stat-box" },
          el("div", { className: "subagent-stat-k", textContent: t("sessionSpeedLabel") }),
          el("div", { className: "subagent-stat-v tabular", textContent: (conv.tokPerSec || 0) + " " + t("subagentTokRate") })
        )
      )
    );

    const contextCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("sessionContextLabel") }),
        el("span", {
          className: "tabular prov-badge",
          textContent: formatCompactK(ctxUsed) + " / " + formatCompactK(ctxMax) + " · " + ctxPct.toFixed(1) + "%"
        })
      ),
      el("div", { className: "bar-track" },
        el("div", { className: "bar-fill" + ctxFillCls, style: "width:" + ctxPct.toFixed(1) + "%" })
      )
    );

    return [infoCard, metricsCard, contextCard];
  }

  function renderSubagentsTab() {
    const conv = getActiveConv();
    const subs = conv && Array.isArray(conv.subagents) ? conv.subagents : [];
    const nodes = [
      el("div", { className: "aux-card" },
        el("div", { className: "aux-card-head", style: "margin-bottom:0" },
          el("span", { className: "aux-card-title", textContent: t("subagentsHeader") + " (" + subs.length + ")" }),
          el("span", { className: "prov-badge", textContent: t("subagentsProvenance") })
        )
      )
    ];

    if (subs.length === 0) {
      nodes.push(el("div", { className: "aux-card", textContent: t("emptySubagents") }));
      return nodes;
    }

    for (const sub of subs) {
      const expanded = Boolean(uiState.expandedSubagents[sub.id]);
      nodes.push(
        el("div", { className: "subagent-card" },
          el("div", { className: "subagent-head" },
            el("div", { className: "subagent-name-wrap" },
              el("span", { className: "subagent-name", textContent: sub.name }),
              el("span", { className: "subagent-role", textContent: "· " + sub.role })
            ),
            el("span", { className: "status-pill is-" + (sub.status || "idle"), textContent: statusLabel(sub.status) })
          ),
          el("div", { className: "session-meta-row", style: "margin-top:0" },
            el("span", { textContent: (sub.model || "--") + " · " + (sub.effort || "Default") }),
            sub.steps && sub.steps.length
              ? el("button", {
                  type: "button",
                  className: "aux-btn-sm",
                  textContent: expanded ? t("subagentHideStepsBtn") : t("subagentStepsBtn"),
                  onClick: () => {
                    uiState.expandedSubagents[sub.id] = !expanded;
                    renderBody();
                  }
                })
              : null
          ),
          el("div", { className: "subagent-stats" },
            el("div", { className: "subagent-stat-box" },
              el("div", { className: "subagent-stat-k", textContent: "HH:MM:SS" }),
              el("div", {
                className: "subagent-stat-v tabular mono",
                dataset: { liveSubTimer: sub.id, status: sub.status },
                textContent: formatDuration(sub.elapsedSec)
              })
            ),
            el("div", { className: "subagent-stat-box" },
              el("div", { className: "subagent-stat-k", textContent: "Tokens" }),
              el("div", { className: "subagent-stat-v tabular", textContent: formatCompactK(sub.tokens) })
            ),
            el("div", { className: "subagent-stat-box" },
              el("div", { className: "subagent-stat-k", textContent: t("subagentTokRate") }),
              el("div", { className: "subagent-stat-v tabular", textContent: (sub.tokPerSec || 0) + " " + t("subagentTokRate") })
            )
          ),
          el("div", { className: "subagent-overview", textContent: sub.overview || "" }),
          expanded && sub.steps ? el("div", { className: "steps-list" }, sub.steps.map((s) => el("div", { textContent: "• " + s }))) : null
        )
      );
    }

    return nodes;
  }

  function renderTelemetryTab() {
    const conv = getActiveConv() || {
      id: "empty",
      title: "--",
      modelName: "",
      totalTokens: 0,
      breakdown: { system: 0, history: 0, tools: 0, output: 0 },
      stages: { planning: 0, research: 0, coding: 0, verification: 0 },
      subagents: [],
      derived: { mainAgentTokens: 0, subTotalTokens: 0, grandTotal: 0, mainSharePct: 0, contextPct: 0, modelUsage: [] }
    };

    const bd = conv.breakdown || { system: 0, history: 0, tools: 0, output: 0 };
    const totalCtx = Math.max(1, bd.system + bd.history + bd.tools + bd.output);
    const seg = (val) => ((val / totalCtx) * 100).toFixed(1) + "%";

    const ctxCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("ctxCardTitle") }),
        el("span", { className: "prov-badge", textContent: t("ctxProvenance") })
      ),
      el("div", { className: "stacked-bar" },
        el("div", { className: "seg-system", style: "width:" + seg(bd.system) }),
        el("div", { className: "seg-history", style: "width:" + seg(bd.history) }),
        el("div", { className: "seg-tools", style: "width:" + seg(bd.tools) }),
        el("div", { className: "seg-output", style: "width:" + seg(bd.output) })
      ),
      el("div", { className: "legend-grid" },
        [
          { label: t("ctxSystem"), val: bd.system, cls: "seg-system" },
          { label: t("ctxHistory"), val: bd.history, cls: "seg-history" },
          { label: t("ctxTools"), val: bd.tools, cls: "seg-tools" },
          { label: t("ctxOutput"), val: bd.output, cls: "seg-output" }
        ].map((item) =>
          el("div", { className: "legend-item" },
            el("span", { className: "legend-left" },
              el("span", { className: "legend-swatch " + item.cls }),
              el("span", { textContent: item.label })
            ),
            el("span", { className: "tabular", textContent: formatCompactK(item.val) })
          )
        )
      )
    );

    const derived = conv.derived || { mainAgentTokens: conv.totalTokens, grandTotal: conv.totalTokens, mainSharePct: conv.totalTokens > 0 ? 100 : 0, modelUsage: [] };
    const totalShown = derived.grandTotal !== undefined ? derived.grandTotal : (conv.totalTokens || 0);
    const grandTotal = Math.max(1, totalShown);
    const subs = conv.subagents || [];

    const buildAgentRow = (opts) => {
      const shareStr = opts.sharePct + "%";
      const tag = opts.onClick ? "button" : "div";
      const attrs = opts.onClick ? { type: "button", className: "agent-usage-row", onClick: opts.onClick } : { className: "agent-usage-row" };
      return el(tag, attrs,
        el("div", { className: "agent-usage-top" },
          el("span", { className: "agent-usage-left" },
            el("span", { className: "agent-usage-name", textContent: opts.name }),
            el("span", { className: "agent-kind-badge" + (opts.isMain ? " is-main" : ""), textContent: opts.roleLabel })
          ),
          el("span", { className: "tabular", textContent: formatCompactK(opts.tokens) + " · " + shareStr })
        ),
        el("div", { className: "agent-usage-model", textContent: opts.modelLine }),
        el("div", { className: "bar-track" },
          el("div", { className: "bar-fill" + (opts.isMain ? "" : " is-good"), style: "width:" + shareStr })
        )
      );
    };

    const formatModelStatsLine = (modelsList, fallbackModel) => {
      if (Array.isArray(modelsList) && modelsList.length > 1) {
        return modelsList.map((m) => m.model + " (" + formatCompactK(m.tokens) + ")").join(" + ");
      }
      if (Array.isArray(modelsList) && modelsList.length === 1) {
        return modelsList[0].model || fallbackModel || "--";
      }
      return fallbackModel || "--";
    };

    const mainModels = derived.mainModels || (conv.modelStats
      ? Object.entries(conv.modelStats)
          .map(([model, st]) => ({ model, tokens: Number(st && st.tokens) || 0 }))
          .sort((a, b) => b.tokens - a.tokens)
      : []);

    const agentRows = [
      buildAgentRow({
        name: conv.title,
        roleLabel: t("mainAgentLabel"),
        isMain: true,
        modelLine: formatModelStatsLine(mainModels, conv.modelName),
        tokens: derived.mainAgentTokens,
        sharePct: derived.mainSharePct.toFixed(1)
      }),
      ...subs.map((sub) => {
        const subModels = sub.modelStats
          ? Object.entries(sub.modelStats)
              .map(([model, st]) => ({ model, tokens: Number(st && st.tokens) || 0 }))
              .sort((a, b) => b.tokens - a.tokens)
          : [];
        const subModelLine = (subModels.length > 1 ? formatModelStatsLine(subModels, sub.model) : (sub.model || "--")) + " · " + (sub.effort || "Default");
        return buildAgentRow({
          name: sub.name,
          roleLabel: t("subagentRoleBadge"),
          isMain: false,
          modelLine: subModelLine,
          tokens: sub.tokens,
          sharePct: (((Number(sub.tokens) || 0) / grandTotal) * 100).toFixed(1),
          onClick: () => {
            uiState.activeTab = "subagents";
            renderTabs();
            renderBody();
          }
        });
      })
    ];

    const agentUsageCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("agentUsageCardTitle") }),
        el("span", { className: "tabular prov-badge", textContent: t("agentUsageTotalPrefix") + " " + formatCompactK(totalShown) })
      ),
      el("div", { className: "agent-usage-list" }, agentRows),
      subs.length === 0
        ? el("div", { className: "subagent-overview", style: "margin-top:6px", textContent: t("emptySubagents") })
        : null
    );

    const modelList = derived.modelUsage || [];
    const fillClasses = ["", " is-good", " is-warn"];
    const modelUsageCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("modelUsageCardTitle") }),
        el("span", { className: "tabular prov-badge", textContent: modelList.length + " " + t("modelCountSuffix") })
      ),
      modelList.length === 0
        ? el("div", { className: "subagent-overview", textContent: t("emptyModelUsage") })
        : el("div", { className: "agent-usage-list" },
            modelList.map((entry, idx) => {
              const shareStr = entry.sharePct.toFixed(1) + "%";
              return el("div", { className: "agent-usage-row" },
                el("div", { className: "agent-usage-top" },
                  el("span", { className: "agent-usage-name mono", textContent: entry.model }),
                  el("span", { className: "tabular", textContent: formatCompactK(entry.tokens) + " · " + shareStr })
                ),
                el("div", {
                  className: "agent-usage-model tabular",
                  textContent: t("modelSpeedPrefix") + " " + entry.avgSpeed + " " + t("subagentTokRate") + " · " + t("modelSharePrefix") + " " + shareStr + " · " + entry.agentCount + " " + t("modelAgentsUnit")
                }),
                el("div", { className: "bar-track" },
                  el("div", { className: "bar-fill" + fillClasses[idx % fillClasses.length], style: "width:" + shareStr })
                )
              );
            })
          )
    );

    const st = derived.stages || conv.stages || { planning: 0, research: 0, coding: 0, verification: 0 };
    const maxStage = Math.max(1, st.planning, st.research, st.coding, st.verification);
    const stageCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("stagesCardTitle") }),
        el("span", { className: "tabular prov-badge", textContent: formatCompactK(totalShown) })
      ),
      [
        { label: t("stagePlanning"), val: st.planning, fill: "" },
        { label: t("stageResearch"), val: st.research, fill: "" },
        { label: t("stageCoding"), val: st.coding, fill: " is-good" },
        { label: t("stageVerification"), val: st.verification, fill: " is-warn" }
      ].map((row) =>
        el("div", { className: "bar-row" },
          el("div", { className: "bar-row-top" },
            el("span", { textContent: row.label }),
            el("span", { className: "tabular", textContent: formatCompactK(row.val) })
          ),
          el("div", { className: "bar-track" },
            el("div", { className: "bar-fill" + row.fill, style: "width:" + ((row.val / maxStage) * 100).toFixed(1) + "%" })
          )
        )
      )
    );

    const q = uiState.snapshot.quotaForecast || {};
    const buildQuotaBox = (title, w, defaultFill) => {
      const pct = w ? w.usedPct : 0;
      const fillCls = w && (w.severity === "exhausted" || w.severity === "critical")
        ? " is-bad"
        : w && w.severity === "warn" ? " is-warn" : defaultFill;
      const rateTxt = w ? formatCompactK(w.burnRatePerHour) + t("quotaPerHourUnit") : "--";
      const etaTxt = w ? (w.severity === "exhausted" ? t("quotaExhaustedLabel") : w.etaFormatted) : "--";
      return el("div", { className: "quota-subcard" },
        el("div", { className: "bar-row-top" },
          el("span", { textContent: title }),
          el("span", { className: "tabular", textContent: Math.round(pct) + "%" })
        ),
        el("div", { className: "bar-track" },
          el("div", { className: "bar-fill" + fillCls, style: "width:" + pct.toFixed(1) + "%" })
        ),
        el("div", {
          className: "subagent-stat-k tabular",
          textContent: t("quotaUsed") + ": " + formatCompactK(w ? w.usedTokens : 0) + " / " + formatCompactK(w ? w.capTokens : 0)
        }),
        el("div", { className: "subagent-stat-k tabular", textContent: t("quotaRemaining") + ": " + formatCompactK(w ? w.remainingTokens : 0) }),
        el("div", { className: "subagent-stat-k tabular", textContent: t("quotaBurnRate") + ": " + rateTxt }),
        el("div", {
          className: "subagent-stat-v tabular",
          style: "font-size:11px",
          textContent: t("quotaEtaPrefix") + ": " + etaTxt + (w && w.willExhaustBeforeReset ? " (" + t("quotaWarnExhaust") + ")" : "")
        })
      );
    };

    const quotaCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("quotaCardTitle") }),
        el("span", { className: "prov-badge", textContent: t("quotaProvenance") })
      ),
      el("div", { className: "quota-grid" },
        buildQuotaBox(t("quota5hTitle"), q.window5h, " is-good"),
        buildQuotaBox(t("quota7dTitle"), q.window7d, "")
      )
    );

    const hooks = uiState.snapshot.hooksLog || [];
    const hooksCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("hooksCardTitle") })
      ),
      hooks.length === 0
        ? el("div", { className: "subagent-overview", textContent: t("emptyHooks") })
        : el("div", { className: "hook-feed" },
            hooks.slice(0, 20).map((hk) => {
              const badgeCls = hk.event === "PreToolUse" ? "hook-type-badge is-block" : hk.event === "Stop" ? "hook-type-badge is-stop" : "hook-type-badge";
              return el("div", { className: "hook-row" },
                el("div", { className: "hook-row-top" },
                  el("span", { className: badgeCls, textContent: hk.event }),
                  el("span", { className: "tabular subagent-stat-k", textContent: (hk.conversationId || "").slice(0, 8) })
                ),
                el("div", { className: "mono", style: "font-size:10.5px;color:var(--aux-muted)", textContent: hk.toolName || hk.modelName || hk.terminationReason || "--" })
              );
            })
          )
    );

    return [ctxCard, agentUsageCard, modelUsageCard, stageCard, quotaCard, hooksCard];
  }

  function renderSettingsTab() {
    const s = uiState.snapshot.settings;

    const stripCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("setStripTitle") }),
        el("button", {
          type: "button",
          className: "aux-btn-sm",
          textContent: t("resetDefault"),
          onClick: async () => {
            await saveSettingsPatch({
              stripOrder: ["context", "quota5h", "quota7d", "speed", "model"],
              stripVisible: { context: true, quota5h: true, quota7d: true, speed: true, model: true }
            });
            showToast(t("toastStripReset"), "good");
          }
        })
      ),
      s.stripOrder.map((mod, idx) =>
        el("div", { className: "setting-row" },
          el("label", { className: "strip-pop-left" },
            el("input", {
              type: "checkbox",
              checked: Boolean(s.stripVisible[mod]),
              onChange: async (e) => {
                await saveSettingsPatch({ stripVisible: { ...s.stripVisible, [mod]: e.target.checked } });
              }
            }),
            el("span", { textContent: moduleLabel(mod) })
          ),
          el("div", { className: "strip-pop-arrows" },
            el("button", { type: "button", className: "mini-step-btn", disabled: idx === 0, textContent: "▲", onClick: () => moveStripModule(idx, -1) }),
            el("button", { type: "button", className: "mini-step-btn", disabled: idx === s.stripOrder.length - 1, textContent: "▼", onClick: () => moveStripModule(idx, 1) })
          )
        )
      )
    );

    const archiveCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("setArchiveTitle") })
      ),
      el("div", { className: "setting-row" },
        el("span", { textContent: t("setArchiveThreshold") }),
        el("select", {
          className: "aux-theme-select",
          onChange: (e) => saveSettingsPatch({ archiveThresholdDays: Number(e.target.value) })
        },
        [7, 14, 30].map((d) =>
          el("option", { value: d, textContent: d + " " + t("daysUnit"), selected: s.archiveThresholdDays === d })
        ))
      ),
      el("div", { className: "setting-row" },
        el("label", { className: "strip-pop-left" },
          el("input", {
            type: "checkbox",
            checked: Boolean(s.pinProtect),
            onChange: (e) => saveSettingsPatch({ pinProtect: e.target.checked })
          }),
          el("span", { textContent: t("setPinProtect") })
        )
      ),
      el("div", { style: "display:flex;gap:6px;margin-top:8px;flex-wrap:wrap" },
        el("button", {
          type: "button",
          className: "aux-btn-sm",
          textContent: t("setSweepBtn"),
          onClick: async () => {
            const res = await apiPost("/api/archive/sweep");
            showToast(t("toastArchiveSweep") + " (" + (res.archivedCount || 0) + ")", "good");
            await pullState(true);
          }
        }),
        el("button", {
          type: "button",
          className: "aux-btn-sm is-primary",
          textContent: t("setExportBackupBtn"),
          onClick: async () => {
            await apiPost("/api/archive/export");
            showToast(t("toastArchiveExported"), "good");
            await pullState(true);
          }
        })
      ),
      el("div", {
        className: "subagent-stat-k mono",
        style: "margin-top:6px",
        textContent: t("archiveBackupLast") + " " + (uiState.snapshot.lastBackupSummary || "--")
      })
    );

    const budgetCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("setBudgetTitle") })
      ),
      el("div", { className: "setting-row" },
        el("span", { textContent: t("setCap5hLabel") }),
        el("input", {
          type: "number",
          step: "0.5",
          min: "0.5",
          className: "num-input tabular",
          value: s.budgetCap5hM,
          onChange: (e) => {
            const v = parseFloat(e.target.value);
            if (!Number.isNaN(v) && v > 0) saveSettingsPatch({ budgetCap5hM: v });
          }
        })
      ),
      el("div", { className: "setting-row" },
        el("span", { textContent: t("setCap7dLabel") }),
        el("input", {
          type: "number",
          step: "1",
          min: "1",
          className: "num-input tabular",
          value: s.budgetCap7dM,
          onChange: (e) => {
            const v = parseFloat(e.target.value);
            if (!Number.isNaN(v) && v > 0) saveSettingsPatch({ budgetCap7dM: v });
          }
        })
      ),
      el("div", { className: "setting-row" },
        el("span", { textContent: t("setContextCapLabel") }),
        el("input", {
          type: "number",
          step: "10",
          min: "0",
          className: "num-input tabular",
          value: Number(s.contextMaxOverrideK) || 0,
          onChange: (e) => {
            const v = parseInt(e.target.value, 10);
            if (!Number.isNaN(v) && v >= 0) saveSettingsPatch({ contextMaxOverrideK: v });
          }
        })
      )
    );

    const upd = uiState.updateInfo;
    const hotUpdateEnabled = s.hotUpdateEnabled !== false;
    const manifests = uiState.snapshot.manifests || {};
    const currentVer = manifests["plugin.json"] ? manifests["plugin.json"].version : "--";

    const updateCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("setUpdateTitle") }),
        el("span", { className: "prov-badge mono", textContent: "v" + currentVer })
      ),
      el("div", { className: "setting-row", style: "margin-bottom:6px" },
        el("label", { className: "strip-pop-left" },
          el("input", {
            type: "checkbox",
            id: "hotUpdateToggleInput",
            checked: hotUpdateEnabled,
            onChange: async (e) => {
              const enabled = e.target.checked;
              if (!enabled) uiState.updateInfo = null;
              await saveSettingsPatch({ hotUpdateEnabled: enabled });
              showToast(t(enabled ? "toastUpdateEnabled" : "toastUpdateDisabled"), "good");
            }
          }),
          el("span", { textContent: t("setUpdateToggleLabel") })
        )
      ),
      !hotUpdateEnabled
        ? el("div", { className: "subagent-overview", style: "margin-bottom:6px", textContent: t("setUpdateDisabledHint") })
        : null,
      hotUpdateEnabled && upd && upd.installSource === "marketplace"
        ? el("div", { className: "subagent-overview", style: "margin-bottom:6px", textContent: t("setUpdateMarketplaceHint") })
        : null,
      hotUpdateEnabled && upd && upd.hasUpdate
        ? el("div", { className: "subagent-overview", style: "margin-bottom:6px", textContent: t("setUpdateReady") + ": v" + upd.latestVersion })
        : hotUpdateEnabled && upd && !upd.disabled
          ? el("div", { className: "subagent-overview", style: "margin-bottom:6px", textContent: t("setUpdateUpToDate") + " (v" + (upd.latestVersion || currentVer) + ")" })
          : null,
      el("div", { style: "display:flex;gap:6px;flex-wrap:wrap" },
        el("button", {
          type: "button",
          className: "aux-btn-sm",
          disabled: !hotUpdateEnabled || uiState.updating,
          textContent: t("setUpdateCheckBtn"),
          onClick: async () => {
            try {
              const info = await apiGet("/api/update/check");
              uiState.updateInfo = info;
              if (info && info.disabled) {
                showToast(t("toastUpdateDisabled"), "good");
              } else {
                showToast(info.hasUpdate ? t("setUpdateReady") + " v" + info.latestVersion : t("toastUpdateNoNew"), "good");
              }
              renderBody();
            } catch {
              showToast(t("toastUpdateFailed"), "bad");
            }
          }
        }),
        hotUpdateEnabled && upd && upd.hasUpdate && upd.installSource !== "marketplace"
          ? el("button", {
              type: "button",
              className: "aux-btn-sm is-primary",
              disabled: uiState.updating,
              textContent: t("setUpdateApplyBtn"),
              onClick: async () => {
                uiState.updating = true;
                showToast(t("setUpdateApplying"), "good");
                renderBody();
                try {
                  const res = await apiPost("/api/update/apply");
                  if (res && res.disabled) {
                    uiState.updating = false;
                    showToast(t("toastUpdateDisabled"), "good");
                    renderBody();
                    return;
                  }
                  window.setTimeout(() => window.location.reload(), 1500);
                } catch {
                  uiState.updating = false;
                  showToast(t("toastUpdateFailed"), "bad");
                  renderBody();
                }
              }
            })
          : null
      )
    );

    const activeManifestName = manifests[uiState.manifestTab] ? uiState.manifestTab : "plugin.json";
    const jsonText = JSON.stringify(manifests[activeManifestName] || {}, null, 2);
    const manifestCard = el("div", { className: "aux-card" },
      el("div", { className: "aux-card-head" },
        el("span", { className: "aux-card-title", textContent: t("setManifestTitle") }),
        el("button", {
          type: "button",
          className: "aux-btn-sm",
          textContent: t("copyManifestBtn"),
          onClick: () => {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(jsonText).catch(() => {});
            }
            showToast(t("toastManifestCopied"), "good");
          }
        })
      ),
      el("div", { className: "subagent-overview", style: "margin-bottom:8px", textContent: t("setManifestNote") }),
      el("div", { className: "filter-pills" },
        Object.keys(manifests).map((name) =>
          el("button", {
            type: "button",
            className: "filter-pill mono" + (activeManifestName === name ? " is-active" : ""),
            textContent: name,
            onClick: () => {
              uiState.manifestTab = name;
              renderBody();
            }
          })
        )
      ),
      el("pre", { className: "manifest-code", textContent: jsonText })
    );

    return [stripCard, archiveCard, budgetCard, updateCard, manifestCard];
  }

  function renderBody(opts) {
    const body = document.getElementById("auxBody");
    const activeElId = opts && opts.preserveFocusId;
    const prevSelStart = activeElId && document.activeElement && document.activeElement.id === activeElId ? document.activeElement.selectionStart : null;

    let nodes = [];
    if (uiState.activeTab === "sessions") nodes = renderSessionsTab();
    else if (uiState.activeTab === "subagents") nodes = renderSubagentsTab();
    else if (uiState.activeTab === "telemetry") nodes = renderTelemetryTab();
    else nodes = renderSettingsTab();

    body.replaceChildren(...nodes);

    if (activeElId) {
      const target = document.getElementById(activeElId);
      if (target) {
        target.focus();
        if (prevSelStart !== null && target.setSelectionRange) {
          target.setSelectionRange(prevSelStart, prevSelStart);
        }
      }
    }
  }

  function renderAll() {
    renderHeader();
    renderTelemetryStrip();
    renderStripConfigPopover();
    renderTabs();
    renderBody();
  }

  function tickWorkingTimers() {
    const convs = uiState.snapshot.conversations || [];
    const active = getActiveConv();
    let dirty = false;

    for (const c of convs) {
      if (c.status === "working") {
        c.elapsedSec = (c.elapsedSec || 0) + 1;
        dirty = true;
        const timerNode = document.querySelector('[data-live-conv-timer="' + c.id + '"]');
        if (timerNode) timerNode.textContent = formatDuration(c.elapsedSec);
        if (active && c.id === active.id) {
          const stripSpeed = document.getElementById("stripSpeedText");
          if (stripSpeed) stripSpeed.textContent = formatDuration(c.elapsedSec) + " · " + (c.tokPerSec || 0) + " tok/s";
        }
      }
      for (const sub of c.subagents || []) {
        if (sub.status === "working") {
          sub.elapsedSec = (sub.elapsedSec || 0) + 1;
          dirty = true;
          const subNode = document.querySelector('[data-live-sub-timer="' + sub.id + '"]');
          if (subNode) subNode.textContent = formatDuration(sub.elapsedSec);
        }
      }
    }
    return dirty;
  }

  async function pullState(force) {
    let data;
    try {
      const convId = uiState.activeConvId || (window.sidecar && window.sidecar.conversationId) || "";
      const params = new URLSearchParams();
      if (convId) params.set("conversationId", convId);
      if (!force && uiState.etag) params.set("etag", uiState.etag);
      data = await apiGet("/api/state?" + params.toString());
    } catch {
      // Keep last known good snapshot during transient sidecar restarts
      return;
    }
    if (!data || data.unchanged) return;
    uiState.etag = data.etag || "";
    uiState.snapshot = data;
    try {
      renderAll();
    } catch (err) {
      if (typeof console !== "undefined" && typeof console.error === "function") {
        console.error("[oh-my-agy] renderAll failed:", err);
      }
    }
  }

  function wireEvents() {
    document.getElementById("auxThemeSelect").addEventListener("change", async (e) => {
      await saveSettingsPatch({ auxTheme: e.target.value });
      showToast(t("toastThemeChanged"), "good");
    });

    document.getElementById("langToggleBtn").addEventListener("click", async () => {
      const cur = uiState.snapshot.settings.lang || "en";
      const idx = SUPPORTED_LOCALES.indexOf(cur);
      const next = SUPPORTED_LOCALES[(idx + 1) % SUPPORTED_LOCALES.length];
      await saveSettingsPatch({ lang: next });
    });

    document.getElementById("chimeToggleBtn").addEventListener("click", async () => {
      await saveSettingsPatch({ chimeEnabled: !uiState.snapshot.settings.chimeEnabled });
    });

    const pop = document.getElementById("stripConfigPopover");
    document.getElementById("stripConfigBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      pop.classList.toggle("is-hidden");
    });

    document.getElementById("stripResetBtn").addEventListener("click", async () => {
      await saveSettingsPatch({
        stripOrder: ["context", "quota5h", "quota7d", "speed", "model"],
        stripVisible: { context: true, quota5h: true, quota7d: true, speed: true, model: true }
      });
      showToast(t("toastStripReset"), "good");
    });

    document.addEventListener("click", (e) => {
      if (!pop.classList.contains("is-hidden")) {
        const btn = document.getElementById("stripConfigBtn");
        if (!pop.contains(e.target) && !btn.contains(e.target)) {
          pop.classList.add("is-hidden");
        }
      }
    });

    window.addEventListener("focus", () => pullState(false));
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) pullState(false);
    });
  }

  async function boot() {
    const [enDict, zhDict] = await Promise.all([
      apiGet("/locales/en.json").catch(() => ({})),
      apiGet("/locales/zh-CN.json").catch(() => ({}))
    ]);
    locales.en = enDict || {};
    locales["zh-CN"] = zhDict || {};

    wireEvents();
    await pullState(true);

    window.setInterval(tickWorkingTimers, 1000);
    window.setInterval(() => {
      const hasWorking = (uiState.snapshot.conversations || []).some((c) => c.status === "working");
      if (hasWorking) pullState(false);
    }, 2000);
    window.setInterval(() => pullState(false), 30000);
  }

  boot();
})();
