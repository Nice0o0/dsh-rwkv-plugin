window.__ModuleLoader__.load({ id: "dsh-rwkv-plugin", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var index_exports = {};
__export(index_exports, {
  NAMESPACE: () => NAMESPACE,
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);

// src/client/traces-api.ts
var TRACE_ROUTE = "/api/rwkv/traces";
var TRACE_EXPORT_ROUTE = "/api/rwkv/trace-export";
function formatTokens(tokens) {
  if (tokens >= 1e3) return `${(tokens / 1e3).toFixed(1)}k`;
  return String(tokens);
}
function ctxTier(tokens) {
  if (tokens <= 12e3) return "green";
  if (tokens <= 18e3) return "blue";
  if (tokens <= 22500) return "yellow";
  return "red";
}
function foldKindLabel(kind) {
  switch (kind) {
    case "prior-turn":
      return "\u8DE8\u8F6E\u4E0A\u4E0B\u6587\u538B\u7F29";
    case "stage-archive":
      return "\u9636\u6BB5\u5F52\u6863\u6298\u53E0";
    case "worklist":
      return "\u5DE5\u5355\u68C0\u67E5\u70B9\u6298\u53E0";
    case "relay":
      return "\u4EA4\u63A5\u5361\u538B\u7F29";
    default:
      return "\u4E0A\u4E0B\u6587\u6298\u53E0";
  }
}
function foldDetailText(fold) {
  const range = `${formatTokens(fold.beforeTokens)} \u2192 ${formatTokens(fold.afterTokens)}`;
  if (fold.foldedTools > 0) {
    return `${range}\uFF0C\u5DF2\u6298\u53E0 ${fold.foldedTools} \u6761\u5DE5\u5177\u8C03\u7528`;
  }
  return range;
}
async function getJSON(url, signal) {
  const response = await fetch(url, { credentials: "same-origin", ...signal ? { signal } : {} });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      message = (await response.json()).error ?? message;
    } catch {
    }
    throw new Error(message);
  }
  return await response.json();
}
function fetchSessions(signal) {
  return getJSON(TRACE_ROUTE, signal);
}
function fetchSession(session, signal) {
  return getJSON(`${TRACE_ROUTE}/${encodeURIComponent(session)}`, signal);
}
function fetchRecord(session, index) {
  return getJSON(`${TRACE_ROUTE}/${encodeURIComponent(session)}?index=${index}`);
}
async function deleteSession(session) {
  const response = await fetch(`${TRACE_ROUTE}/${encodeURIComponent(session)}`, { method: "DELETE", credentials: "same-origin" });
  if (!response.ok) throw new Error(`\u5220\u9664\u5931\u8D25\uFF1AHTTP ${response.status}`);
}
async function downloadExport(sessions) {
  const query = sessions.length > 0 ? `?sessions=${sessions.map(encodeURIComponent).join(",")}` : "";
  const response = await fetch(`${TRACE_EXPORT_ROUTE}${query}`, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`\u5BFC\u51FA\u5931\u8D25\uFF1AHTTP ${response.status}`);
  const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "rwkv-traces.jsonl";
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1e4);
}
var OUTCOME_LABEL = {
  "run": "\u6267\u884C\u8C03\u7528",
  "final": "\u4F5C\u7B54",
  "re-ask": "\u683C\u5F0F\u91CD\u95EE",
  "duplicate-retry": "\u91CD\u590D\u8C03\u7528\uFF0C\u518D\u7ED9\u4E00\u6B21",
  "closeout": "\u5F3A\u5236\u6536\u5C3E",
  "rejected unknown-tool": "\u672A\u77E5\u5DE5\u5177",
  "rejected blocked": "\u8C03\u7528\u88AB\u62E6\u622A\uFF08\u8FDE\u7EED\u5931\u8D25\u6216\u8FDE\u7EED\u66F4\u65B0\u5DE5\u5355\uFF09",
  "empty-exit": "no_tool \u6CA1\u5199\u56DE\u7B54",
  "raw": "\u539F\u6837\u8F93\u51FA\uFF08\u672A\u4FEE\uFF09"
};
var REPAIR_LABEL = {
  json_repaired: "\u53BB\u6389\u591A\u4F59\u7684 }",
  array_unwrapped: "\u62C6\u5F00\u5355\u5143\u7D20\u6570\u7EC4",
  function_wrapper: "\u62C6 OpenAI \u5916\u58F3",
  name_alias: "name \u5B57\u6BB5\u5199\u9519",
  arguments_alias: "arguments \u5B57\u6BB5\u5199\u9519",
  arguments_lifted: "\u53C2\u6570\u5199\u5728\u9876\u5C42",
  path_argument: "\u53EA\u5199\u4E86\u8DEF\u5F84",
  stringified_arguments: "arguments \u662F\u5B57\u7B26\u4E32",
  tool_renamed: "\u5DE5\u5177\u540D\u6539\u5199",
  preamble_stripped: "\u53BB\u6389\u8C03\u7528\u524D\u7684\u8BDD",
  envelope_recovered: "\u5916\u9762\u591A\u5957\u4E00\u5C42",
  legacy_xml_call: "\u81EA\u95ED\u5408\u6807\u7B7E\u8C03\u7528",
  tool_name_alias: "\u5DE5\u5177\u540D\u522B\u540D",
  argument_alias: "\u53C2\u6570\u540D\u522B\u540D",
  scalar_coerced: "\u6570\u503C/\u5E03\u5C14\u8F6C\u6362",
  unknown_arguments_dropped: "\u5220\u6389\u591A\u4F59\u53C2\u6570",
  pattern_array: "pattern \u662F\u6570\u7EC4",
  glob_default_pattern: "glob \u8865 pattern",
  offset_below_one: "offset \u6539\u6210 1",
  limit_below_one: "\u53BB\u6389 limit",
  path_repaired: "\u8DEF\u5F84\u4FEE\u590D",
  bash_description_filled: "bash \u8865 description",
  answer_stage_tool: "\u6536\u5C3E\u9636\u6BB5\u7684\u8C03\u7528",
  id_lifted_to_top: "id \u5199\u5728\u9876\u5C42"
};
var isGeneration = (record) => record.stage === "decision" || record.stage === "answer";
var isRoute = (record) => record.stage === "route";
var isCard = (record) => record.stage === "card";
function touched(record) {
  if (isCard(record)) return record.relay?.fallback === true || record.outcome === "card-empty" || record.outcome === "card-failed";
  if (!isGeneration(record) || record.outcome === void 0) return false;
  return !((record.outcome === "run" || record.outcome === "final") && (record.repairs ?? []).length === 0);
}
var percent = (part, whole) => whole === 0 ? "\u2013" : `${(100 * part / whole).toFixed(1)}%`;

// src/client/FoldNode.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var CONTEXT_FOLD_RECORD = "plugin:rwkv-llm/context-fold";
var CONTEXT_FOLD_NODE_KEY = "rwkv-fold";
var rwkvFoldDefinition = {
  kind: CONTEXT_FOLD_NODE_KEY,
  target: "chat",
  match: (event) => {
    if (event?.type !== CONTEXT_FOLD_RECORD) return null;
    return { id: `rwkv-fold-${event.seq}`, role: "start" };
  },
  start: (_context, match) => {
    const raw = match.event.data ?? {};
    return {
      seq: match.event.seq,
      ...match.event.time === void 0 ? {} : { time: match.event.time },
      kind: typeof raw.kind === "string" ? raw.kind : "in-place",
      beforeTokens: typeof raw.beforeTokens === "number" ? raw.beforeTokens : 0,
      afterTokens: typeof raw.afterTokens === "number" ? raw.afterTokens : 0,
      foldedTools: typeof raw.foldedTools === "number" ? raw.foldedTools : 0
    };
  },
  update: (context) => context.state,
  buildViewNode: (context) => {
    if (context.state === void 0) return null;
    return {
      key: context.key,
      kind: CONTEXT_FOLD_NODE_KEY,
      id: context.id,
      target: "chat",
      anchorSeq: context.state.seq,
      location: context.start?.location ?? { kind: "unresolved" },
      visibility: "visible",
      data: context.state
    };
  }
};
function RwkvFoldNodeView(props) {
  const data = props.node?.data;
  if (data === void 0) return null;
  const label = foldKindLabel(data.kind);
  const range = `${formatTokens(data.beforeTokens)} \u2192 ${formatTokens(data.afterTokens)}`;
  const detail = data.foldedTools > 0 ? `${range}\uFF0C\u5DF2\u6298\u53E0 ${data.foldedTools} \u6761\u5DE5\u5177\u8C03\u7528` : range;
  const title = `RWKV ${label}\uFF1A${data.beforeTokens.toLocaleString()} \u2192 ${data.afterTokens.toLocaleString()} RWKV token`;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "rwkv-chat-fold", title, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("svg", { className: "rwkv-chat-fold-icon", width: "14", height: "14", viewBox: "0 0 14 14", fill: "none", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M4.5 2.5L7 5L9.5 2.5M4.5 11.5L7 9L9.5 11.5M2.5 7H11.5", stroke: "currentColor", strokeWidth: "1.25", strokeLinecap: "round", strokeLinejoin: "round" }) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "rwkv-chat-fold-label", children: label }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "rwkv-chat-fold-sep", "aria-hidden": "true", children: "\xB7" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "rwkv-chat-fold-detail", children: detail })
  ] });
}

// src/client/RwkvSettings.tsx
var import_react8 = require("react");

// src/core/defaults.ts
var AGENT_FAST_SAMPLING = {
  temperature: 0.35,
  topK: 65536,
  topP: 0.85,
  presencePenalty: 0.5,
  frequencyPenalty: 0.2,
  penaltyDecay: 0.996
};
var DEFAULT_MAX_STEPS = 30;
var DEFAULT_MAX_CONSECUTIVE_FAILURES = 2;
var DEFAULT_PROTOCOL_RETRIES = 2;
var DEFAULT_DECISION_MAX_TOKENS = 8192;
var DEFAULT_ANSWER_MAX_TOKENS = 8192;

// src/core/thinking.ts
var DEFAULT_THINKING = "full";
var DEFAULT_HISTORY_EMPTY_THINK = true;
var DEFAULT_KEEP_COMPLETED_TURN_REASONING = false;
var DEFAULT_HISTORY_THINK_MAX_TOKENS = 0;
var THINKING_SPEC = {
  full: {
    emitsReasoning: true,
    withheldPrefix: "<think",
    prefillNeedsThinkTag: true,
    allowsThinkInReminder: true,
    streamMode: "open-think"
  },
  auto: {
    emitsReasoning: true,
    withheldPrefix: "",
    prefillNeedsThinkTag: false,
    allowsThinkInReminder: true,
    streamMode: "adaptive-think"
  },
  empty: {
    emitsReasoning: false,
    withheldPrefix: "<think></think",
    prefillNeedsThinkTag: true,
    allowsThinkInReminder: true,
    streamMode: "closed-withheld"
  },
  off: {
    emitsReasoning: false,
    withheldPrefix: "",
    prefillNeedsThinkTag: false,
    allowsThinkInReminder: false,
    streamMode: "plain-text"
  }
};

// src/client/DeveloperPanel.tsx
var import_react2 = require("react");

// src/client/Segment.tsx
var import_jsx_runtime2 = require("react/jsx-runtime");
function Segment(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "rwkv-segment", role: "group", children: props.options.map(([value, label]) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", "aria-pressed": props.value === value, disabled: props.disabled, onClick: () => props.onChange(value), children: label }, value)) });
}

// src/client/TraceFrames.tsx
var import_react = require("react");
var import_jsx_runtime3 = require("react/jsx-runtime");
var SHORT_VALUE = 16;
var MAX_CHANGES = 3;
function valueText(value) {
  return typeof value === "string" ? JSON.stringify(value) : JSON.stringify(value) ?? String(value);
}
function changeText(change) {
  switch (change.kind) {
    case "removed":
      return `\u2212${change.key}`;
    case "added":
      return `+${change.key}`;
    case "renamed":
      return `${change.from}\u2192${change.key}`;
    case "changed": {
      const before = valueText(change.before);
      const after = valueText(change.after);
      return before.length + after.length > SHORT_VALUE * 2 ? `${change.key} \u5DF2\u6539` : `${change.key} ${before}\u2192${after}`;
    }
  }
}
function changeTitle(change) {
  switch (change.kind) {
    case "removed":
      return `\u5220\u6389 ${change.key}=${valueText(change.before)}`;
    case "added":
      return `\u8865\u4E0A ${change.key}=${valueText(change.after)}`;
    case "renamed":
      return `\u53C2\u6570\u540D ${change.from} \u6539\u6210 ${change.key}`;
    case "changed":
      return `${change.key}\uFF1A${valueText(change.before)} \u2192 ${valueText(change.after)}`;
  }
}
function HandedLine(props) {
  const { record, mount } = props;
  const changes = record.changes ?? [];
  const decision = (record.decision ?? "").replace(/^tool /, "");
  const mountLabel = mount !== void 0 ? mount.cardId || mount.adapterId || mount.stateId || "\u88F8\u57FA\u6A21" : typeof record.mount === "string" && record.mount !== "" ? record.mount : void 0;
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-step", title: "\u4EA4\u7ED9 DSH", children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("svg", { className: "rl-step-arrow", width: "12", height: "12", viewBox: "0 0 12 12", fill: "none", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("path", { d: "M2.5 2V6.5C2.5 7.05228 2.94772 7.5 3.5 7.5H9.5M9.5 7.5L7.25 5.25M9.5 7.5L7.25 9.75", stroke: "currentColor", strokeWidth: "1.25", strokeLinecap: "round", strokeLinejoin: "round" }) }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("code", { children: decision }),
    mountLabel ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-chip rl-chip-muted", title: mount?.reason ?? `\u6302\u8F7D ${mountLabel}`, children: [
      "\u6302\u8F7D ",
      mountLabel
    ] }) : null,
    changes.slice(0, MAX_CHANGES).map((change, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-change", title: changeTitle(change), children: changeText(change) }, index)),
    record.changes === void 0 ? (record.repairs ?? []).map((repair) => (
      // Records written before the changes field: name the repairs instead.
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-change", title: repair, children: REPAIR_LABEL[repair] ?? repair }, repair)
    )) : null,
    changes.length > MAX_CHANGES ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-change", title: changes.slice(MAX_CHANGES).map(changeTitle).join("\n"), children: [
      "+",
      changes.length - MAX_CHANGES
    ] }) : null,
    record.attempts && record.attempts > 1 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-step-note", children: [
      "\u751F\u6210 ",
      record.attempts,
      " \u6B21"
    ] }) : null
  ] });
}
var OUTCOME_TAG = {
  "card": "\u5199\u5361",
  "card-empty": "\u7A7A\u5361",
  "card-failed": "\u5361\u5931\u8D25",
  "run": "\u8C03\u7528",
  "final": "\u4F5C\u7B54",
  "re-ask": "\u91CD\u95EE",
  "duplicate-retry": "\u91CD\u590D",
  "closeout": "\u6536\u5C3E",
  "rejected unknown-tool": "\u62D2\u7EDD",
  "rejected blocked": "\u62D2\u7EDD",
  "empty-exit": "\u7A7A\u7B54",
  "raw": "\u539F\u6837"
};
function toneOf(record) {
  if (record.outcome === void 0) return "neutral";
  if (record.outcome === "raw" || record.outcome.startsWith("rejected")) return "error";
  return touched(record) ? "touched" : "clean";
}
function afterThink(output) {
  const text = output.trimStart();
  if (!text.startsWith("<think")) return text;
  const end = text.indexOf("</think>");
  return end < 0 ? "" : text.slice(end + "</think>".length).trim();
}
function thinkOf(output) {
  const text = output.trimStart();
  if (!text.startsWith("<think")) return "";
  const end = text.indexOf("</think>");
  return text.slice(text.indexOf(">") + 1, end < 0 ? void 0 : end).trim();
}
function CutNote(props) {
  const relay = props.record.relay;
  const wl = props.record.worklist;
  const fold = props.worklistFold;
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
    relay !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-cut", title: `\u7B2C ${relay.from}\u2013${relay.to - 1} \u6761\u5386\u53F2\uFF08\u7528\u6237\u7B2C ${relay.turn} \u8F6E\uFF0C\u5171 ${relay.to - relay.from} \u6761\uFF09\u88AB\u8FD9\u5F20\u5361\u66FF\u6362\uFF1B\u6B64\u524D\u7684\u8C03\u7528\u4E0E\u7ED3\u679C\u4E0D\u518D\u9010\u6761\u53EF\u89C1`, children: [
      "\u2702 \u538B\u7F29 ",
      relay.to - relay.from,
      " \u6761\u5386\u53F2 \xB7 \u7B2C ",
      relay.turn,
      " \u8F6E"
    ] }) : null,
    fold !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
      "span",
      {
        className: "rl-cut",
        title: `\u4E0A\u4E00\u6B65\u5199\u5165\u5DE5\u5355 note \u540E\uFF0C\u672C\u6B65\u6298\u53E0\u4E86\u65E9\u671F\u63A2\u7D22\u8F93\u51FA\uFF08\u63D0\u793A\u8BCD ${fold.fromTokens !== void 0 ? `${fold.fromTokens} \u2192 ` : ""}${fold.toTokens} token\uFF09`,
        children: [
          "\u2702 \u672C\u6B65\u6298\u53E0 \xB7 ",
          fold.fromTokens !== void 0 ? `${fold.fromTokens}\u2192${fold.toTokens}` : fold.toTokens,
          " tok"
        ]
      }
    ) : null,
    wl !== void 0 && wl.nudged ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-chip rl-chip-warn", title: `\u5F53\u524D\u63D0\u793A\u8BCD ${wl.promptTokens} token \u8D85\u8FC7\u5DE5\u5355\u9884\u7B97 ${wl.budgetTokens} token\uFF0C\u5DF2\u8FFD\u52A0\u4E0D\u64A4\u56DE\u9884\u7B97\u63D0\u9192`, children: "\u9884\u7B97\u63D0\u9192" }) : null
  ] });
}
function Preview(props) {
  if (props.record.stage === "card") {
    const card = props.record.relay?.card ?? afterThink(props.record.output ?? "");
    const fallback = props.record.relay?.fallback === true || props.record.outcome === "card-empty";
    return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-text", children: [
      fallback ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-chip rl-chip-warn", children: "\u81EA\u52A8\u6458\u8981" }) : null,
      card.replace(/\s+/g, " ").slice(0, 220) || "\uFF08\u7A7A\u5361\uFF09"
    ] });
  }
  const output = props.record.output ?? "";
  const action = afterThink(output);
  const call = /<tool_calls?>\s*([\s\S]*)/.exec(action);
  if (call !== null) {
    let name = "";
    let payload = call[1].replace(/<\/tool_calls?>\s*$/, "").trim();
    try {
      const parsed = JSON.parse(payload);
      const inner = parsed.function ?? parsed;
      if (typeof inner.name === "string") {
        name = inner.name;
        payload = JSON.stringify(inner.arguments ?? {});
      }
    } catch {
    }
    return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-text", children: [
      name ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-call-name", children: name }) : null,
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-call-payload", children: payload })
    ] });
  }
  const text = action || thinkOf(output);
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: `rl-text${action ? "" : " rl-dim"}`, children: text.replace(/\s+/g, " ") || "\uFF08\u7A7A\u8F93\u51FA\uFF09" });
}
function time(at) {
  if (at === void 0) return "";
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : `${date.toLocaleDateString()} ${date.toLocaleTimeString()}`;
}
function KeyValue(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-kv-key", children: props.label }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-kv-value", children: props.children })
  ] });
}
function Inspector(props) {
  const { row, step, mount } = props;
  const { record } = row;
  const [tab, setTab] = (0, import_react.useState)("overview");
  const [prompt, setPrompt] = (0, import_react.useState)();
  const [error, setError] = (0, import_react.useState)("");
  (0, import_react.useEffect)(() => {
    setPrompt(void 0);
    setError("");
  }, [row.index]);
  (0, import_react.useEffect)(() => {
    if (tab !== "prompt" || prompt !== void 0) return;
    let stopped = false;
    fetchRecord(props.session, row.index).then((body) => {
      if (!stopped) setPrompt(body.record.prompt ?? "");
    }).catch((cause) => {
      if (!stopped) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => {
      stopped = true;
    };
  }, [tab, prompt, props.session, row.index]);
  const tone = toneOf(record);
  const repairs = record.repairs ?? [];
  const think = thinkOf(record.output ?? "");
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("aside", { className: "rl-inspector", "aria-label": "\u751F\u6210\u8BE6\u60C5", children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "rl-inspector-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: `rl-tag rl-tone-${tone}`, children: record.stage === "route" ? "\u8DEF\u7531" : OUTCOME_TAG[record.outcome ?? ""] ?? "\u751F\u6210" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-inspector-title", children: [
        "\u8BF7\u6C42 ",
        row.request,
        " \xB7 \u7B2C ",
        row.generation,
        " \u6B21\u751F\u6210",
        record.stage === "route" ? " \xB7 \u80FD\u529B\u8DEF\u7531" : record.stage === "answer" ? " \xB7 \u6536\u5C3E\u9636\u6BB5" : record.stage === "card" ? " \xB7 \u5199\u4EA4\u63A5\u5361" : ""
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("button", { type: "button", className: "rl-icon", "aria-label": "\u5173\u95ED", onClick: props.onClose, children: "\xD7" })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "rl-tabs", role: "tablist", children: [["overview", "\u6982\u8FF0"], ["output", "\u539F\u59CB\u8F93\u51FA"], ["prompt", "\u63D0\u793A\u8BCD"]].map(([id, label]) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("button", { type: "button", role: "tab", "aria-selected": tab === id, onClick: () => setTab(id), children: label }, id)) }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "rl-inspector-body", children: tab === "overview" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "rl-kv", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(KeyValue, { label: "\u63D2\u4EF6\u5904\u7406", children: record.outcome === void 0 ? `${record.action ?? "\u2014"}\uFF08\u65E7\u8BB0\u5F55\uFF0C\u6CA1\u6709\u5224\u5B9A\uFF09` : OUTCOME_LABEL[record.outcome] ?? record.outcome }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(KeyValue, { label: "\u7528\u5230\u7684\u4FEE\u590D", children: repairs.length === 0 ? "\u65E0" : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-chips", children: repairs.map((repair) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-chip", title: repair, children: REPAIR_LABEL[repair] ?? repair }, repair)) }) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(KeyValue, { label: "\u89E3\u6790\u4E3A", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("code", { children: record.action ?? "\u2014" }) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(KeyValue, { label: "\u505C\u6B62\u539F\u56E0", children: [
          record.finish === "length" ? "\u5199\u6EE1 token \u4E0A\u9650" : record.finish ?? "\u2014",
          record.stop ? `\uFF08${record.stop}\uFF09` : ""
        ] }),
        step ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(KeyValue, { label: "\u4EA4\u7ED9 DSH", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("code", { children: step.decision }),
          step.attempts && step.attempts > 1 ? ` \xB7 \u8FD9\u6B21\u8BF7\u6C42\u751F\u6210\u4E86 ${step.attempts} \u6B21` : ""
        ] }) : null,
        step?.changes && step.changes.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(KeyValue, { label: "\u63D2\u4EF6\u6539\u7684\u53C2\u6570", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-change-list", children: step.changes.map((change, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: changeTitle(change) }, index)) }) }) : null,
        step && (step.outputRepairs === false || step.guards === false) ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(KeyValue, { label: "\u5F00\u5173", children: [
          step.outputRepairs === false ? "\u4FEE\u6B63\u6A21\u578B\u8F93\u51FA\uFF1A\u5173 " : "",
          step.guards === false ? "\u63D2\u4EF6\u4FEE\u590D\uFF1A\u5173" : ""
        ] }) : null,
        record.worklist ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(KeyValue, { label: "\u4E0A\u4E0B\u6587\u9884\u7B97", children: [
          "\u63D0\u793A\u8BCD ",
          record.worklist.promptTokens.toLocaleString(),
          " / ",
          record.worklist.budgetTokens.toLocaleString(),
          " token",
          row.worklistFold !== void 0 ? ` \xB7 \u672C\u6B65\u521A\u6267\u884C\u6298\u53E0\uFF08${row.worklistFold.fromTokens !== void 0 ? `${row.worklistFold.fromTokens} \u2192 ` : ""}${row.worklistFold.toTokens} token\uFF0C\u68C0\u67E5\u70B9 #${record.worklist.checkpointAt}\uFF09` : record.worklist.checkpointAt !== void 0 ? ` \xB7 \u6CBF\u7528\u5DF2\u6298\u53E0\u7A97\u53E3\uFF08\u68C0\u67E5\u70B9 #${record.worklist.checkpointAt}\uFF09` : "",
          record.worklist.nudged ? " \xB7 \u672C\u6B65\u89E6\u53D1\u4E0D\u64A4\u56DE\u9884\u7B97\u63D0\u9192" : ""
        ] }) : record.promptTokens !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(KeyValue, { label: "\u4E0A\u4E0B\u6587\u957F\u5EA6", children: [
          record.promptTokens.toLocaleString(),
          " RWKV token"
        ] }) : null,
        record.fold ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(KeyValue, { label: "\u672C\u6B65\u6298\u53E0", children: [
          foldKindLabel(record.fold.kind),
          "\uFF1A",
          foldDetailText(record.fold)
        ] }) : null,
        mount ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(KeyValue, { label: "\u52A8\u6001\u6302\u8F7D", children: [
          mount.cardId || "\u88F8\u57FA\u6A21",
          mount.stateId ? ` \xB7 state:${mount.stateId}` : "",
          mount.adapterId ? ` \xB7 adapter:${mount.adapterId}${mount.adapterScale === void 0 ? "" : `@${mount.adapterScale}`}` : "",
          `\uFF08${mount.trigger}\uFF09`,
          mount.reason ? ` \u2014 ${mount.reason}` : ""
        ] }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(KeyValue, { label: "\u6A21\u578B", children: record.model ?? "\u2014" }),
        record.purpose ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(KeyValue, { label: "\u7528\u9014", children: record.purpose }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(KeyValue, { label: "\u65F6\u95F4", children: time(record.at) })
      ] }),
      think ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "rl-section-title", children: "\u601D\u8003" }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "rl-prose", children: think })
      ] }) : null,
      record.stage === "card" && record.relay !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "rl-section-title", children: "\u8FD9\u4E00\u6B65\u5207\u6389\u4E86\u4EC0\u4E48" }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "rl-kv", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(KeyValue, { label: "\u8986\u76D6\u8303\u56F4", children: [
            "\u7B2C ",
            record.relay.from,
            "\u2013",
            record.relay.to - 1,
            " \u6761\u5386\u53F2\uFF08\u5171 ",
            record.relay.to - record.relay.from,
            " \u6761\uFF09"
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(KeyValue, { label: "\u6240\u5C5E\u8F6E\u6B21", children: [
            "\u7528\u6237\u7B2C ",
            record.relay.turn,
            " \u8F6E"
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(KeyValue, { label: "\u5361\u7247\u6765\u6E90", children: record.relay.fallback ? "\u81EA\u52A8\u6458\u8981\uFF08\u6A21\u578B\u6CA1\u5199\u51FA\u53EF\u7528\u7684\u5361\uFF09" : "\u6A21\u578B\u81EA\u5DF1\u5199\u7684" })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "rl-section-title", children: "\u5199\u8FDB\u4E0A\u4E0B\u6587\u7684\u5361\u7247" }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("pre", { className: "rl-pre", children: record.relay.card || "\uFF08\u7A7A\u5361\uFF09" }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "rwkv-hint", children: "\u8FD9\u5F20\u5361\u4F1A\u66FF\u6362\u4E0A\u9762\u90A3\u4E9B\u5386\u53F2\uFF1B\u6B64\u540E\u7684\u8BF7\u6C42\u53EA\u80FD\u770B\u5230\u5361\u7247\uFF0C\u770B\u4E0D\u5230\u88AB\u538B\u7F29\u7684\u8C03\u7528\u4E0E\u7ED3\u679C\u539F\u6587\u3002" })
      ] }) : null,
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "rl-section-title", children: "\u6A21\u578B\u5199\u7684\u52A8\u4F5C" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("pre", { className: "rl-pre", children: afterThink(record.output ?? "") || "\uFF08\u65E0\uFF09" }),
      step?.args && record.outcome === "run" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "rl-section-title", children: "DSH \u6536\u5230\u7684\u53C2\u6570" }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("pre", { className: "rl-pre", children: JSON.stringify(step.args, null, 2) })
      ] }) : null
    ] }) : tab === "output" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("pre", { className: "rl-pre rl-pre-full", children: record.output ?? "" }) : error ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "rwkv-error", children: error }) : prompt === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "rwkv-hint", children: "\u52A0\u8F7D\u4E2D\u2026" }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("pre", { className: "rl-pre rl-pre-full", children: prompt }) })
  ] });
}
function CtxBadge(props) {
  if (props.tokens === void 0) return null;
  const tier = ctxTier(props.tokens);
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: `rl-ctx rl-ctx-${tier}`, title: `\u63D0\u793A\u8BCD ${props.tokens.toLocaleString()} RWKV token`, children: formatTokens(props.tokens) });
}
function foldForRow(row) {
  if (row.record.fold !== void 0) return row.record.fold;
  if (row.worklistFold !== void 0) {
    return {
      kind: "worklist",
      beforeTokens: row.worklistFold.fromTokens ?? row.worklistFold.toTokens,
      afterTokens: row.worklistFold.toTokens,
      foldedTools: 0
    };
  }
  return void 0;
}
function TraceFrames(props) {
  const [selected, setSelected] = (0, import_react.useState)();
  const rows = [];
  const steps = /* @__PURE__ */ new Map();
  const mounts = /* @__PURE__ */ new Map();
  let request = 1;
  let generation = 0;
  let lastCheckpointAt;
  let lastPromptTokens;
  props.records.forEach((record, index) => {
    if (!props.showSide && record.purpose !== void 0) return;
    if (record.stage === "mount" && typeof record.mount === "object" && record.mount !== null) {
      mounts.set(request, record.mount);
      return;
    }
    if (record.stage === "step") {
      steps.set(request, record);
      rows.push({ index, record, request, generation, first: false });
      request++;
      generation = 0;
      return;
    }
    if (!isGeneration(record) && !isCard(record) && !isRoute(record)) return;
    generation++;
    let worklistFold;
    if (record.purpose === void 0 && generation === 1 && record.worklist !== void 0) {
      const cp = record.worklist.checkpointAt;
      if (cp !== void 0 && cp !== lastCheckpointAt) {
        worklistFold = {
          ...lastPromptTokens !== void 0 ? { fromTokens: lastPromptTokens } : {},
          toTokens: record.worklist.promptTokens
        };
      }
      lastCheckpointAt = cp;
      lastPromptTokens = record.worklist.promptTokens;
    }
    rows.push({ index, record, request, generation, first: generation === 1, worklistFold });
  });
  const visible = props.onlyTouched ? rows.filter((row) => row.record.stage !== "step" && touched(row.record)) : rows;
  const current = rows.find((row) => row.index === selected);
  if (visible.length === 0) {
    return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "rl-empty", children: props.onlyTouched ? "\u8FD9\u4E2A\u4F1A\u8BDD\u91CC\u6CA1\u6709\u7528\u5230\u515C\u5E95\u7684\u751F\u6210\u3002" : "\u8FD9\u4E2A\u4F1A\u8BDD\u8FD8\u6CA1\u6709 RWKV \u8BB0\u5F55\u3002" });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "rl-ledger", children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "rl-scroll", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("table", { className: "rl-table", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("colgroup", { children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("col", { className: "rl-event-col" }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("col", {}),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("col", { className: "rl-ctx-col" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("tbody", { children: visible.flatMap((row) => {
        if (row.record.stage === "step") {
          return [/* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("tr", { className: "rl-step-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { className: "rl-event", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-rail" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { className: "rl-content", colSpan: 2, children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(HandedLine, { record: row.record, mount: mounts.get(row.request) }) })
          ] }, row.index)];
        }
        const tone = toneOf(row.record);
        const repairs = row.record.repairs ?? [];
        const ctxTokens = row.record.promptTokens ?? row.record.worklist?.promptTokens;
        const fold = !props.onlyTouched ? foldForRow(row) : void 0;
        const out = [];
        if (fold !== void 0) {
          out.push(
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("tr", { className: "rl-fold-row", "data-turn-start": row.first, children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("td", { className: "rl-event", children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-rail rl-rail-fold" }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-tag rl-tone-fold", children: "\u6298\u53E0" })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { className: "rl-content", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-content-inner rl-fold-text", children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("svg", { className: "rl-fold-icon", width: "12", height: "12", viewBox: "0 0 14 14", fill: "none", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("path", { d: "M4.5 2.5L7 5L9.5 2.5M4.5 11.5L7 9L9.5 11.5M2.5 7H11.5", stroke: "currentColor", strokeWidth: "1.3", strokeLinecap: "round", strokeLinejoin: "round" }) }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-fold-badge", children: foldKindLabel(fold.kind) }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-dim", children: "\xB7" }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-fold-range", children: [
                  formatTokens(fold.beforeTokens),
                  " \u2192 ",
                  formatTokens(fold.afterTokens)
                ] }),
                fold.foldedTools > 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-dim", children: [
                  "\xB7 \u5DF2\u6298\u53E0 ",
                  fold.foldedTools,
                  " \u6761\u5DE5\u5177\u8C03\u7528"
                ] }) : null
              ] }) }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { className: "rl-ctx-cell" })
            ] }, `fold-${row.index}`)
          );
        }
        out.push(
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
            "tr",
            {
              tabIndex: 0,
              "data-selected": row.index === selected,
              "data-turn-start": row.first && fold === void 0 && !props.onlyTouched,
              onClick: () => setSelected((current2) => current2 === row.index ? void 0 : row.index),
              onKeyDown: (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setSelected(row.index);
                }
              },
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("td", { className: "rl-event", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: `rl-rail rl-rail-${tone}` }),
                  row.first || props.onlyTouched ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-turn-label", children: [
                    "\u8BF7\u6C42 ",
                    row.request
                  ] }) : null,
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: `rl-tag rl-tone-${tone}`, title: row.record.outcome === void 0 ? "\u65E7\u8BB0\u5F55" : OUTCOME_LABEL[row.record.outcome] ?? row.record.outcome, children: row.record.stage === "route" ? "\u8DEF\u7531" : row.record.outcome === void 0 ? "\u751F\u6210" : OUTCOME_TAG[row.record.outcome] ?? row.record.outcome })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { className: "rl-content", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "rl-content-inner", children: [
                  row.record.stage === "route" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-chip rl-chip-muted", children: "\u80FD\u529B\u8DEF\u7531" }) : null,
                  row.record.stage === "answer" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-chip rl-chip-muted", children: "\u6536\u5C3E\u9636\u6BB5" }) : null,
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(CutNote, { record: row.record, worklistFold: row.record.fold === void 0 ? row.worklistFold : void 0 }),
                  row.record.finish === "length" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-chip rl-chip-warn", children: "\u5199\u6EE1\u4E0A\u9650" }) : null,
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Preview, { record: row.record }),
                  repairs.map((repair) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "rl-chip rl-chip-warn", title: repair, children: REPAIR_LABEL[repair] ?? repair }, repair))
                ] }) }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { className: "rl-ctx-cell", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(CtxBadge, { tokens: ctxTokens }) })
              ]
            },
            row.index
          )
        );
        return out;
      }) })
    ] }) }),
    current ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Inspector, { session: props.session, row: current, step: steps.get(current.request), mount: mounts.get(current.request), onClose: () => setSelected(void 0) }) : null
  ] });
}

// src/client/DeveloperPanel.tsx
var import_jsx_runtime4 = require("react/jsx-runtime");
var DEVELOPER_DEFAULTS = {
  recordTraces: true,
  traceDir: "",
  outputRepairs: true,
  guards: true,
  compressRequest: false,
  editMode: "tolerant",
  historyMode: "auto-fold",
  worklistMinFoldTokens: 8e3,
  worklistBudgetTokens: 22500,
  worklistEpochTargetTokens: 15e3,
  worklistKeepRecentPairs: 3
};
function Toggle(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("label", { className: "rwkv-check rwkv-toggle", children: [
    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("input", { type: "checkbox", checked: props.checked, disabled: props.disabled, onChange: (event) => props.onChange(event.target.checked) }),
    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { children: [
      props.label,
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-hint rwkv-toggle-hint", children: props.hint })
    ] })
  ] });
}
function Counts(props) {
  const entries = Object.entries(props.counts).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return null;
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-counts", children: [
    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-block-title", children: props.title }),
    entries.map(([key, count]) => /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rwkv-count", title: key, children: [
      props.labels[key] ?? key,
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("b", { children: count }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-hint", children: percent(count, props.total) })
    ] }, key))
  ] });
}
function StatsCard(props) {
  const counted = props.stats.filter((stats) => stats.generations > 0 || stats.steps > 0);
  if (counted.length === 0) return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: "\u8FD8\u6CA1\u6709\u8BB0\u5F55\u3002" });
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(import_jsx_runtime4.Fragment, { children: counted.map((stats) => /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-stats", children: [
    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-stats-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-name", children: stats.model }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rwkv-stat", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("b", { children: percent(stats.clean, stats.generations) }),
        " \u751F\u6210\u539F\u6837\u53EF\u7528\uFF08",
        stats.clean,
        "/",
        stats.generations,
        "\uFF09"
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rwkv-stat", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("b", { children: percent(stats.cleanSteps, stats.steps) }),
        " \u8BF7\u6C42\u4E00\u6B21\u5B9A\u4E0B\u4E14\u65E0\u4FEE\u590D\uFF08",
        stats.cleanSteps,
        "/",
        stats.steps,
        "\uFF09"
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(Counts, { title: "\u63D2\u4EF6\u600E\u4E48\u5904\u7406\u7684", counts: stats.outcomes, total: stats.generations, labels: OUTCOME_LABEL }),
    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(Counts, { title: "\u7528\u5230\u7684\u4FEE\u590D\uFF08\u6309\u751F\u6210\u8BA1\uFF09", counts: stats.repairs, total: stats.generations, labels: REPAIR_LABEL })
  ] }, stats.model)) });
}
function SessionRow(props) {
  const { item } = props;
  const [open, setOpen] = (0, import_react2.useState)(false);
  const [confirming, setConfirming] = (0, import_react2.useState)(false);
  const [deleting, setDeleting] = (0, import_react2.useState)(false);
  const remove = async () => {
    setDeleting(true);
    setError("");
    try {
      await deleteSession(item.session);
      props.onDeleted();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setDeleting(false);
      setConfirming(false);
    }
  };
  const [records, setRecords] = (0, import_react2.useState)();
  const [onlyTouched, setOnlyTouched] = (0, import_react2.useState)(true);
  const [error, setError] = (0, import_react2.useState)("");
  (0, import_react2.useEffect)(() => {
    if (!open || records !== void 0) return;
    const abort = new AbortController();
    fetchSession(item.session, abort.signal).then((body) => setRecords(body.records)).catch((cause) => {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => abort.abort();
  }, [open, records, item.session]);
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("li", { className: "rwkv-session", children: [
    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-session-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("input", { type: "checkbox", checked: props.selected, onChange: (event) => props.onSelect(event.target.checked), "aria-label": "\u9009\u4E2D\u8FD9\u4E2A\u4F1A\u8BDD" }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("button", { type: "button", className: "rwkv-session-title", onClick: () => setOpen((value) => !value), "aria-expanded": open, children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-session-task", children: item.task || item.session }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rwkv-session-meta", children: [
          new Date(item.modified).toLocaleString(),
          " \xB7 ",
          item.models.join(", "),
          " \xB7 ",
          item.steps,
          " \u6B21\u8BF7\u6C42 \xB7 ",
          item.generations,
          " \u6B21\u751F\u6210",
          item.touchedGenerations > 0 ? ` \xB7 ${item.touchedGenerations} \u6B21\u7528\u5230\u515C\u5E95` : "",
          item.persisted ? "" : " \xB7 \u4EC5\u5728\u5185\u5B58"
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-actions", children: confirming ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_jsx_runtime4.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "rwkv-link", disabled: deleting, onClick: () => setConfirming(false), children: "\u53D6\u6D88" }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small rwkv-danger", disabled: deleting, onClick: () => {
          void remove();
        }, children: "\u786E\u8BA4\u5220\u9664" })
      ] }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "rwkv-link", title: "\u53EA\u5220 RWKV \u8F68\u8FF9\uFF0C\u4E0D\u52A8 DSH \u7684\u4F1A\u8BDD\u8BB0\u5F55", onClick: () => setConfirming(true), children: "\u5220\u9664" }) })
    ] }),
    !open && error ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-error", children: error }) : null,
    open ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-session-body", children: [
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("label", { className: "rwkv-check", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("input", { type: "checkbox", checked: onlyTouched, onChange: (event) => setOnlyTouched(event.target.checked) }),
        "\u53EA\u770B\u7528\u5230\u515C\u5E95\u7684\u751F\u6210"
      ] }),
      error ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-error", children: error }) : records === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: "\u52A0\u8F7D\u4E2D\u2026" }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(TraceFrames, { session: item.session, records, onlyTouched, showSide: false })
    ] }) : null
  ] });
}
function Traces(props) {
  const [data, setData] = (0, import_react2.useState)();
  const [error, setError] = (0, import_react2.useState)("");
  const [selected, setSelected] = (0, import_react2.useState)(/* @__PURE__ */ new Set());
  const [busy, setBusy] = (0, import_react2.useState)(false);
  const [reload, setReload] = (0, import_react2.useState)(0);
  const [listOpen, setListOpen] = (0, import_react2.useState)(false);
  (0, import_react2.useEffect)(() => {
    const abort = new AbortController();
    setError("");
    fetchSessions(abort.signal).then((body) => setData(body)).catch((cause) => {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => abort.abort();
  }, [reload, props.recording]);
  const exportSessions = async (sessions) => {
    setBusy(true);
    setError("");
    try {
      await downloadExport(sessions);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    setBusy(false);
  };
  const select = (session, value) => setSelected((current) => {
    const next = new Set(current);
    if (value) next.add(session);
    else next.delete(session);
    return next;
  });
  if (error && data === void 0) return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-error", children: error });
  if (data === void 0) return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: "\u52A0\u8F7D\u4E2D\u2026" });
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_jsx_runtime4.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-block", children: [
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-block-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-block-title", children: "\u515C\u5E95\u7EDF\u8BA1" }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "rwkv-link", onClick: () => setReload((value) => value + 1), children: "\u5237\u65B0" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(StatsCard, { stats: data.stats })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-block", children: [
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-block-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
          "span",
          {
            className: "rwkv-block-title rwkv-session-toggle",
            title: data.dir,
            onClick: () => {
              if (data.sessions.length > 0) setListOpen((value) => !value);
            },
            children: [
              "\u5DF2\u8BB0\u5F55\u7684\u4F1A\u8BDD \xB7 ",
              data.sessions.length,
              " \u4E2A"
            ]
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rwkv-actions", children: [
          listOpen || selected.size > 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small", disabled: busy || selected.size === 0, onClick: () => {
            void exportSessions([...selected]);
          }, children: [
            "\u5BFC\u51FA\u6240\u9009\uFF08",
            selected.size,
            "\uFF09"
          ] }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small", disabled: busy || data.sessions.length === 0, onClick: () => {
            void exportSessions([]);
          }, children: "\u5BFC\u51FA\u5168\u90E8" }),
          data.sessions.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            "button",
            {
              type: "button",
              className: "rwkv-btn rwkv-secondary rwkv-small",
              "aria-expanded": listOpen,
              onClick: () => setListOpen((value) => !value),
              children: listOpen ? "\u6536\u8D77" : "\u5C55\u5F00"
            }
          ) : null
        ] })
      ] }),
      error ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-error", children: error }) : null,
      data.sessions.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: "\u8FD8\u6CA1\u6709\u8F68\u8FF9\u3002" }) : listOpen ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_jsx_runtime4.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("p", { className: "rwkv-hint", children: [
          "\u4FDD\u5B58\u5728 ",
          data.dir,
          "\uFF08\u5220\u9664\u4EC5\u5220\u8F68\u8FF9\uFF0C\u4E0D\u5F71\u54CD DSH \u4F1A\u8BDD\uFF09\u3002"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("ul", { className: "rwkv-sessions", children: data.sessions.map((item) => /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          SessionRow,
          {
            item,
            selected: selected.has(item.session),
            onSelect: (value) => select(item.session, value),
            onDeleted: () => {
              select(item.session, false);
              setReload((value) => value + 1);
            }
          },
          item.session
        )) })
      ] }) : null
    ] })
  ] });
}
function DirInput(props) {
  const [text, setText] = (0, import_react2.useState)(props.value);
  (0, import_react2.useEffect)(() => setText(props.value), [props.value]);
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rwkv-dir", children: [
    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
      "input",
      {
        className: "rwkv-input",
        value: text,
        disabled: props.disabled,
        spellCheck: false,
        autoComplete: "off",
        placeholder: "\u7559\u7A7A\uFF1A\u5B58\u5728\u4F1A\u8BDD\u76EE\u5F55\u91CC",
        onChange: (event) => setText(event.target.value),
        onKeyDown: (event) => {
          if (event.key === "Enter") props.onSave(text.trim());
        }
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small", disabled: props.disabled || text.trim() === props.value, onClick: () => props.onSave(text.trim()), children: "\u4FDD\u5B58" })
  ] });
}
function NumberField(props) {
  const [text, setText] = (0, import_react2.useState)(String(props.value));
  (0, import_react2.useEffect)(() => setText(String(props.value)), [props.value]);
  const minVal = props.min ?? 1;
  const commit = () => {
    const parsed = Number(text);
    if (text.trim() === "" || !Number.isInteger(parsed) || parsed < minVal) {
      setText(String(props.value));
      return;
    }
    if (parsed !== props.value) props.onSave(parsed);
  };
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
    "input",
    {
      className: "rwkv-input",
      inputMode: "numeric",
      value: text,
      disabled: props.disabled,
      placeholder: props.placeholder,
      onChange: (event) => setText(event.target.value),
      onBlur: commit,
      onKeyDown: (event) => {
        if (event.key === "Enter") commit();
      }
    }
  );
}
var EDIT_MODE_HINT = {
  tolerant: "\u81EA\u52A8\u5BF9\u9F50\u7F29\u8FDB\u7A7A\u884C\u5E76\u505A\u8BED\u6CD5\u68C0\u67E5\u3002",
  "line-edit": "\u8BED\u4E49\u9996\u884C\u951A\u70B9\uFF08start_text\uFF09\u4E09\u7EA7\u81EA\u6108 + \u539F\u5B50\u6279\u91CF edits[] + \u2264200 \u884C read \u4E0A\u9650\uFF0C\u9690\u85CF\u6807\u51C6 edit\u3002",
  literal: "\u539F\u6837\u7CBE\u786E\u5339\u914D\uFF0C\u4E0D\u505A\u5BB9\u9519\u4E0E\u68C0\u67E5\u3002"
};
var HISTORY_MODE_HINT = {
  "auto-fold": "\u8D85\u6C34\u4F4D\u81EA\u52A8\u538B\u7F29\u65E9\u671F\u6B65\u9AA4\u8F93\u51FA\uFF0C\u4E0D\u6302 todo \u5DE5\u5177\u3002",
  full: "\u4FDD\u7559\u5168\u90E8\u5386\u53F2\u539F\u6587\uFF0C\u4E0D\u505A\u538B\u7F29\u3002",
  worklist: "\u542F\u7528 todo \u5DE5\u5177\u7531\u6A21\u578B\u8BB0\u5DE5\u5355\uFF0C\u8D85\u9650\u540E\u6298\u53E0\u65E7\u6B65\u9AA4\u3002"
};
function DeveloperCard(props) {
  const { settings, disabled, write } = props;
  const [open, setOpen] = (0, import_react2.useState)(false);
  const [busy, setBusy] = (0, import_react2.useState)(false);
  const set = async (field, value) => {
    setBusy(true);
    await write(field, value);
    setBusy(false);
  };
  const off = disabled || busy;
  const historyMode = settings.historyMode === "worklist" ? "worklist" : settings.historyMode === "full" ? "full" : "auto-fold";
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-card", children: [
    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
      "button",
      {
        type: "button",
        className: "rwkv-head rwkv-developer-head",
        "aria-expanded": open,
        onClick: () => setOpen((value) => !value),
        children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rwkv-identity", children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-chevron", "aria-hidden": "true" }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-name", children: "\u5F00\u53D1\u8005" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rwkv-meta", children: [
            settings.recordTraces ? "\u8F68\u8FF9\u968F\u4F1A\u8BDD\u4FDD\u5B58" : "\u8F68\u8FF9\u53EA\u5728\u5185\u5B58",
            settings.outputRepairs ? "" : " \xB7 \u4FEE\u6B63\u5DF2\u5173",
            settings.guards ? "" : " \xB7 \u4FEE\u590D\u5DF2\u5173",
            settings.editMode === "tolerant" ? " \xB7 \u5BB9\u9519 edit" : settings.editMode === "literal" ? " \xB7 \u7CBE\u786E edit" : " \xB7 \u951A\u70B9\u884C\u53F7 edit_lines",
            historyMode === "auto-fold" ? ` \xB7 \u81EA\u52A8\u6298\u53E0\uFF08${settings.worklistEpochTargetTokens} \u2190 ${settings.worklistBudgetTokens}\uFF09` : historyMode === "worklist" ? ` \xB7 \u5DE5\u5355\u6A21\u5F0F\uFF08${settings.worklistMinFoldTokens} / ${settings.worklistBudgetTokens}\uFF09` : " \xB7 \u5B8C\u6574\u5BF9\u8BDD"
          ] })
        ]
      }
    ),
    open ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-developer-body", children: [
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-field", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-label", children: "\u6587\u4EF6\u7F16\u8F91\u6A21\u5F0F" }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          Segment,
          {
            value: settings.editMode,
            disabled: off,
            options: [["tolerant", "\u5BB9\u9519 edit\uFF08\u9ED8\u8BA4\uFF09"], ["line-edit", "\u951A\u70B9\u884C\u53F7 edit_lines"], ["literal", "\u7CBE\u786E edit"]],
            onChange: (value) => {
              void set("editMode", value);
            }
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: EDIT_MODE_HINT[settings.editMode] ?? EDIT_MODE_HINT.tolerant })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-field", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-label", children: "\u4E0A\u4E0B\u6587\u7BA1\u7406\u6A21\u5F0F" }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          Segment,
          {
            value: historyMode,
            disabled: off,
            options: [["auto-fold", "\u81EA\u52A8\u6298\u53E0\uFF08\u9ED8\u8BA4\uFF09"], ["full", "\u5B8C\u6574\u5BF9\u8BDD"], ["worklist", "\u5DE5\u5355\u6A21\u5F0F\uFF08\u5B9E\u9A8C\uFF09"]],
            onChange: (value) => {
              void set("historyMode", value);
            }
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: HISTORY_MODE_HINT[historyMode] })
      ] }),
      historyMode === "auto-fold" || historyMode === "worklist" ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rwkv-grid3", children: [
        historyMode === "auto-fold" ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("label", { className: "rwkv-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-label", children: "\u56DE\u843D\u6C34\u4F4D (token)" }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            NumberField,
            {
              value: settings.worklistEpochTargetTokens,
              min: 0,
              disabled: off,
              placeholder: "15000",
              onSave: (value) => {
                void set("worklistEpochTargetTokens", value);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: "\u6279\u91CF\u539F\u5730\u906E\u853D\u540E\u7684\u76EE\u6807\u6C34\u4F4D" })
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("label", { className: "rwkv-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-label", children: "\u5F00\u59CB\u6298\u53E0 (token)" }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            NumberField,
            {
              value: settings.worklistMinFoldTokens,
              min: 0,
              disabled: off,
              placeholder: "8000",
              onSave: (value) => {
                void set("worklistMinFoldTokens", value);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: "\u8D85\u6B64\u503C\u624D\u5141\u8BB8\u6298\u53E0" })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("label", { className: "rwkv-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-label", children: "\u5355\u8F6E\u4E0A\u9650 (token)" }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            NumberField,
            {
              value: settings.worklistBudgetTokens,
              disabled: off,
              placeholder: "22500",
              onSave: (value) => {
                void set("worklistBudgetTokens", value);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: historyMode === "auto-fold" ? "\u8D85\u6B64\u503C\u89E6\u53D1\u6279\u91CF\u539F\u5730\u906E\u853D" : "\u8D85\u6B64\u503C\u8FFD\u52A0\u9884\u7B97\u63D0\u9192" })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("label", { className: "rwkv-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-label", children: "\u4FDD\u7559\u6700\u8FD1\u6B65\u6570" }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            NumberField,
            {
              value: settings.worklistKeepRecentPairs,
              min: 0,
              disabled: off,
              placeholder: "3",
              onSave: (value) => {
                void set("worklistKeepRecentPairs", value);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "rwkv-hint", children: "\u6298\u53E0\u65F6\u4FDD\u7559\u6700\u8FD1\u539F\u6587\u6B65\u6570" })
        ] })
      ] }) : null,
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
        Toggle,
        {
          label: "\u539F\u59CB\u8FD0\u884C\u8F68\u8FF9\u843D\u76D8",
          checked: settings.recordTraces,
          disabled: off,
          onChange: (value) => {
            void set("recordTraces", value);
          },
          hint: "\u968F\u4F1A\u8BDD\u4FDD\u5B58\u5728\u672C\u5730\uFF0C\u5173\u95ED\u540E\u4EC5\u7559\u5185\u5B58\u3002"
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("label", { className: "rwkv-field", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rwkv-label", children: "\u81EA\u5B9A\u4E49\u76EE\u5F55" }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(DirInput, { value: settings.traceDir, disabled: off, onSave: (value) => {
          void set("traceDir", value);
        } })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
        Toggle,
        {
          label: "\u4FEE\u6B63\u6A21\u578B\u8F93\u51FA",
          checked: settings.outputRepairs,
          disabled: off,
          onChange: (value) => {
            void set("outputRepairs", value);
          },
          hint: "\u81EA\u52A8\u4FEE\u683C\u5F0F\u3001\u5DE5\u5177\u540D\u4E0E\u53C2\u6570\u3002"
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
        Toggle,
        {
          label: "\u63D2\u4EF6\u4FEE\u590D",
          checked: settings.guards,
          disabled: off,
          onChange: (value) => {
            void set("guards", value);
          },
          hint: "\u683C\u5F0F\u91CD\u95EE\u3001\u9632\u91CD\u590D\u8C03\u7528\u4E0E\u5F3A\u5236\u6536\u5C3E\u3002"
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
        Toggle,
        {
          label: "\u957F\u8BF7\u6C42 Gzip \u538B\u7F29",
          checked: settings.compressRequest,
          disabled: off,
          onChange: (value) => {
            void set("compressRequest", value);
          },
          hint: "\u8BF7\u6C42\u4F53 \u2265 4 KB \u65F6\u542F\u7528 gzip\uFF08level 1\uFF09\u538B\u7F29\uFF0C\u9700\u7F51\u5173\u6216\u540E\u7AEF\u652F\u6301\u89E3\u538B\u3002"
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(Traces, { recording: settings.recordTraces })
    ] }) : null
  ] });
}

// src/client/fields.tsx
var import_react3 = require("react");
var import_jsx_runtime5 = require("react/jsx-runtime");
var same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function ChevronIcon(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
    "svg",
    {
      className: props.open ? "rwkv-menu-chevron rwkv-menu-chevron-open" : "rwkv-menu-chevron",
      width: "12",
      height: "12",
      viewBox: "0 0 12 12",
      fill: "none",
      "aria-hidden": "true",
      children: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("path", { d: "M3 4.5L6 7.5L9 4.5", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round" })
    }
  );
}
function CheckIcon() {
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("svg", { className: "rwkv-menu-check", width: "14", height: "14", viewBox: "0 0 14 14", fill: "none", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("path", { d: "M3 7.25L5.75 10L11 4.5", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round" }) });
}
function useDismiss(open, ref, onClose) {
  (0, import_react3.useEffect)(() => {
    if (!open) return;
    const onPointerDown = (event) => {
      if (ref.current && !ref.current.contains(event.target)) onClose();
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, ref, onClose]);
}
function Field(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("label", { className: props.wide ? "rwkv-field rwkv-wide" : "rwkv-field", children: [
    /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "rwkv-label", children: props.label }),
    props.children,
    props.hint ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "rwkv-hint", children: props.hint }) : null
  ] });
}
function TextInput(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
    "input",
    {
      className: "rwkv-input",
      type: props.type ?? "text",
      value: props.value ?? "",
      placeholder: props.placeholder,
      list: props.list,
      disabled: props.disabled,
      spellCheck: false,
      autoComplete: "off",
      onChange: (event) => props.onChange(event.target.value)
    }
  );
}
function NumberInput(props) {
  const [text, setText] = (0, import_react3.useState)(props.value === void 0 ? "" : String(props.value));
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
    "input",
    {
      className: "rwkv-input",
      inputMode: "decimal",
      value: text,
      placeholder: props.placeholder,
      disabled: props.disabled,
      onChange: (event) => {
        const next = event.target.value;
        setText(next);
        const parsed = Number(next);
        if (next.trim() === "") props.onChange(void 0);
        else if (Number.isFinite(parsed)) props.onChange(parsed);
      }
    }
  );
}
function ComboInput(props) {
  const [open, setOpen] = (0, import_react3.useState)(false);
  const [active, setActive] = (0, import_react3.useState)(-1);
  const rootRef = (0, import_react3.useRef)(null);
  const listId = (0, import_react3.useId)();
  useDismiss(open, rootRef, () => setOpen(false));
  const value = props.value ?? "";
  const trimmed = value.trim();
  const exactMatch = props.options.includes(trimmed);
  const filtered = trimmed === "" || exactMatch ? props.options : props.options.filter((item) => item.toLowerCase().includes(trimmed.toLowerCase()));
  const visibleOptions = filtered.length > 0 ? filtered : props.options;
  const hasOptions = props.options.length > 0 && !props.disabled;
  const showMenu = open && hasOptions;
  const choose = (item) => {
    props.onChange(item);
    setOpen(false);
    setActive(-1);
  };
  const onKeyDown = (event) => {
    if (!hasOptions) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        const currentIndex = visibleOptions.indexOf(trimmed);
        setActive(currentIndex >= 0 ? currentIndex : 0);
      } else {
        setActive((index) => (index + 1) % visibleOptions.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setActive(visibleOptions.length - 1);
      } else {
        setActive((index) => index <= 0 ? visibleOptions.length - 1 : index - 1);
      }
    } else if (event.key === "Enter" && open && active >= 0 && active < visibleOptions.length) {
      event.preventDefault();
      choose(visibleOptions[active]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  };
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { ref: rootRef, className: "rwkv-combo", children: [
    /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
      "input",
      {
        className: hasOptions ? "rwkv-input rwkv-combo-input" : "rwkv-input",
        type: "text",
        role: "combobox",
        "aria-expanded": showMenu,
        "aria-controls": showMenu ? listId : void 0,
        "aria-autocomplete": "list",
        value,
        placeholder: props.placeholder,
        disabled: props.disabled,
        spellCheck: false,
        autoComplete: "off",
        onFocus: () => {
          if (hasOptions) setOpen(true);
        },
        onClick: () => {
          if (hasOptions) setOpen(true);
        },
        onChange: (event) => {
          props.onChange(event.target.value);
          if (hasOptions) setOpen(true);
          setActive(-1);
        },
        onKeyDown
      }
    ),
    hasOptions ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
      "button",
      {
        type: "button",
        className: "rwkv-combo-toggle",
        tabIndex: -1,
        "aria-label": "\u5C55\u5F00\u6A21\u578B\u5217\u8868",
        onMouseDown: (event) => event.preventDefault(),
        onClick: () => setOpen((current) => !current),
        children: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(ChevronIcon, { open: showMenu })
      }
    ) : null,
    showMenu ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
      "div",
      {
        id: listId,
        role: "listbox",
        className: props.align === "end" ? "rwkv-menu rwkv-menu-end" : "rwkv-menu",
        children: visibleOptions.map((option, index) => {
          const selected = option === trimmed;
          return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
            "button",
            {
              type: "button",
              role: "option",
              "aria-selected": selected,
              "data-active": active === index ? "true" : void 0,
              className: "rwkv-menu-item",
              title: option,
              onMouseDown: (event) => event.preventDefault(),
              onMouseEnter: () => setActive(index),
              onClick: () => choose(option),
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "rwkv-menu-label", children: option }),
                selected ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(CheckIcon, {}) : null
              ]
            },
            option
          );
        })
      }
    ) : null
  ] });
}
function SelectInput(props) {
  const [open, setOpen] = (0, import_react3.useState)(false);
  const [active, setActive] = (0, import_react3.useState)(-1);
  const rootRef = (0, import_react3.useRef)(null);
  const listId = (0, import_react3.useId)();
  useDismiss(open, rootRef, () => setOpen(false));
  const selectedIndex = props.options.findIndex(([value]) => value === props.value);
  const currentLabel = selectedIndex >= 0 ? props.options[selectedIndex][1] : "";
  const showMenu = open && !props.disabled;
  const choose = (value) => {
    props.onChange(value);
    setOpen(false);
    setActive(-1);
  };
  const onKeyDown = (event) => {
    if (props.disabled) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setActive(selectedIndex >= 0 ? selectedIndex : 0);
      } else {
        setActive((index) => (index + 1) % props.options.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setActive(selectedIndex >= 0 ? selectedIndex : props.options.length - 1);
      } else {
        setActive((index) => index <= 0 ? props.options.length - 1 : index - 1);
      }
    } else if ((event.key === "Enter" || event.key === " ") && open && active >= 0 && active < props.options.length) {
      event.preventDefault();
      choose(props.options[active][0]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  };
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { ref: rootRef, className: "rwkv-combo", children: [
    /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
      "button",
      {
        type: "button",
        role: "combobox",
        "aria-expanded": showMenu,
        "aria-controls": showMenu ? listId : void 0,
        className: "rwkv-input rwkv-select-trigger",
        disabled: props.disabled,
        onClick: () => {
          setOpen((current) => !current);
          setActive(selectedIndex >= 0 ? selectedIndex : 0);
        },
        onKeyDown,
        children: [
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "rwkv-select-value", children: currentLabel }),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(ChevronIcon, { open: showMenu })
        ]
      }
    ),
    showMenu ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { id: listId, role: "listbox", className: "rwkv-menu", children: props.options.map(([value, label], index) => {
      const selected = value === props.value;
      return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
        "button",
        {
          type: "button",
          role: "option",
          "aria-selected": selected,
          "data-active": active === index ? "true" : void 0,
          className: "rwkv-menu-item",
          onMouseDown: (event) => event.preventDefault(),
          onMouseEnter: () => setActive(index),
          onClick: () => choose(value),
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "rwkv-menu-label", children: label }),
            selected ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(CheckIcon, {}) : null
          ]
        },
        value
      );
    }) }) : null
  ] });
}
function Check(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("label", { className: "rwkv-check", children: [
    /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("input", { type: "checkbox", checked: props.checked, disabled: props.disabled, onChange: (event) => props.onChange(event.target.checked) }),
    props.label
  ] });
}
function HeadersInput(props) {
  const [text, setText] = (0, import_react3.useState)(() => props.value && Object.keys(props.value).length > 0 ? JSON.stringify(props.value, null, 2) : "");
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
    "textarea",
    {
      className: "rwkv-input",
      value: text,
      disabled: props.disabled,
      spellCheck: false,
      placeholder: '{"CF-Access-Client-Id": "\u2026", "CF-Access-Client-Secret": "\u2026"}',
      onChange: (event) => {
        setText(event.target.value);
        if (event.target.value.trim() === "") return props.onChange(void 0);
        try {
          const parsed = JSON.parse(event.target.value);
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("\u9700\u8981\u4E00\u4E2A JSON \u5BF9\u8C61");
          props.onChange(Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)])));
        } catch (cause) {
          props.onChange(void 0, `\u8BF7\u6C42\u5934\u4E0D\u662F\u6709\u6548\u7684 JSON\uFF1A${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
    }
  );
}
function EditorActions(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "rwkv-editor-actions", children: [
    props.error ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "rwkv-error", children: props.error }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary", disabled: props.busy, onClick: props.onCancel, children: "\u53D6\u6D88" }),
    /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { type: "button", className: "rwkv-btn rwkv-primary", disabled: props.busy || !props.canSave, onClick: props.onSave, children: props.busy ? "\u4FDD\u5B58\u4E2D\u2026" : "\u4FDD\u5B58" })
  ] });
}

// src/client/ModelCard.tsx
var import_react6 = require("react");

// src/client/AdapterPicker.tsx
var import_react4 = require("react");

// src/client/url.ts
function isHttpUrl(value) {
  try {
    const url = new URL(value.trim());
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
  } catch {
    return false;
  }
}
function normalizeBaseURL(value) {
  const trimmed = value.trim();
  if (trimmed === "" || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

// src/client/AdapterPicker.tsx
var import_jsx_runtime6 = require("react/jsx-runtime");
var ROUTE = "/api/rwkv/adapters";
var MAX_UPLOAD_BYTES = 512 << 20;
function connectionHeader(connection) {
  const bytes = new TextEncoder().encode(JSON.stringify({
    baseURL: connection.baseURL.trim(),
    ...connection.apiKey ? { apiKey: connection.apiKey } : {},
    ...connection.headers ? { headers: connection.headers } : {}
  }));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function failureOf(response) {
  try {
    const body = await response.json();
    return body.error || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}
function methodLabel(method) {
  const value = method.trim().toLowerCase();
  if (value === "miss") return "MiSS";
  if (value === "nora") return "NoRA";
  return value.toUpperCase();
}
function suggestID(path) {
  const parts = path.trim().split(/[\\/]+/).filter(Boolean);
  const stem = (parts.at(-1) || "").replace(/\.pth$/i, "");
  if (stem === "adapter-final" || stem === "training") {
    const parent = parts.at(-2) || "";
    if (/^checkpoint-\d+$/.test(parent) && parts.length >= 3) return `${parts.at(-3)}-${parent}`;
    return parent || stem;
  }
  return stem;
}
function AdapterPicker(props) {
  const { connection } = props;
  const ready = isHttpUrl(connection.baseURL);
  const key = JSON.stringify(connection);
  const [adapters, setAdapters] = (0, import_react4.useState)();
  const [loading, setLoading] = (0, import_react4.useState)(false);
  const [error, setError] = (0, import_react4.useState)("");
  const [pending, setPending] = (0, import_react4.useState)();
  const [customInput, setCustomInput] = (0, import_react4.useState)(false);
  const [customId, setCustomId] = (0, import_react4.useState)("");
  const [progress, setProgress] = (0, import_react4.useState)();
  const [deleting, setDeleting] = (0, import_react4.useState)();
  const fileInput = (0, import_react4.useRef)(null);
  const request = (0, import_react4.useRef)(0);
  const refresh = async () => {
    if (!ready) return;
    const current2 = ++request.current;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(ROUTE, { headers: { "x-rwkv-connection": connectionHeader(connection) }, credentials: "same-origin" });
      if (!response.ok) throw new Error(await failureOf(response));
      const body = await response.json();
      if (current2 === request.current) setAdapters(body.adapters);
    } catch (cause) {
      if (current2 === request.current) {
        setAdapters(void 0);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (current2 === request.current) setLoading(false);
    }
  };
  (0, import_react4.useEffect)(() => {
    setAdapters(void 0);
    if (!ready) return;
    const timer = setTimeout(() => {
      void refresh();
    }, 400);
    return () => clearTimeout(timer);
  }, [key, ready]);
  const upload = (file, id) => {
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(`\u6587\u4EF6 ${(file.size / 1048576).toFixed(0)} MB\uFF0C\u8D85\u8FC7 ${MAX_UPLOAD_BYTES >> 20} MB \u4E0A\u9650\uFF1B\u8BF7\u4E0A\u4F20 adapter-final.pth\uFF0C\u4E0D\u8981\u4F20\u5B8C\u6574\u8BAD\u7EC3 checkpoint`);
      return;
    }
    setError("");
    setProgress(0);
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${ROUTE}/${encodeURIComponent(id)}?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("x-rwkv-connection", connectionHeader(connection));
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) setProgress(Math.round(event.loaded * 100 / event.total));
    };
    xhr.onload = () => {
      setProgress(void 0);
      if (xhr.status >= 200 && xhr.status < 300) {
        setPending(void 0);
        props.onChange(id);
        void refresh();
      } else {
        let message = `HTTP ${xhr.status}`;
        try {
          message = JSON.parse(xhr.responseText).error || message;
        } catch {
        }
        setError(message);
      }
    };
    xhr.onerror = () => {
      setProgress(void 0);
      setError("\u4E0A\u4F20\u4E2D\u65AD\uFF1A\u8FDE\u63A5\u88AB\u65AD\u5F00");
    };
    xhr.send(file);
  };
  const remove = async (id) => {
    setDeleting(void 0);
    setError("");
    try {
      const response = await fetch(`${ROUTE}/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "x-rwkv-connection": connectionHeader(connection) },
        credentials: "same-origin"
      });
      if (!response.ok) throw new Error(await failureOf(response));
      if (props.value === id) props.onChange(void 0);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const current = props.value?.trim() || "";
  const busy = props.disabled || loading || progress !== void 0;
  const missing = adapters !== void 0 && current !== "" && !adapters.some((adapter) => adapter.id === current);
  return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "rwkv-field", children: [
    /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "rwkv-block-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "rwkv-label", children: "Adapter" }),
      /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("span", { className: "rwkv-actions", children: [
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "rwkv-link", disabled: busy || !ready, onClick: () => {
          void refresh();
        }, children: loading ? "\u67E5\u8BE2\u4E2D\u2026" : "\u5237\u65B0" }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "rwkv-link", disabled: props.disabled, onClick: () => setCustomInput(!customInput), children: customInput ? "\u53D6\u6D88\u8F93\u5165" : "\u624B\u586B ID" }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small", disabled: busy || !ready, onClick: () => fileInput.current?.click(), children: "\u4E0A\u4F20" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
        "input",
        {
          ref: fileInput,
          type: "file",
          accept: ".pth",
          hidden: true,
          onChange: (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) setPending({ file, id: suggestID(file.name) });
          }
        }
      )
    ] }),
    customInput ? /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "rwkv-upload-row", style: { marginBottom: 8 }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
        "input",
        {
          className: "rwkv-input",
          value: customId,
          spellCheck: false,
          placeholder: "\u8F93\u5165\u5DF2\u6709\u7684 adapter ID",
          disabled: props.disabled,
          onChange: (event) => setCustomId(event.target.value)
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
        "button",
        {
          type: "button",
          className: "rwkv-btn rwkv-primary rwkv-small",
          disabled: !customId.trim(),
          onClick: () => {
            props.onChange(customId.trim() || void 0);
            setCustomInput(false);
            setCustomId("");
          },
          children: "\u4F7F\u7528"
        }
      )
    ] }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "rwkv-list", children: [
      /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("button", { type: "button", className: "rwkv-option", "aria-pressed": current === "", disabled: props.disabled, onClick: () => props.onChange(void 0), children: [
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "rwkv-option-name", children: "\u4E0D\u7528 adapter" }),
        current === "" ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "rwkv-option-state", children: "\u4F7F\u7528\u4E2D" }) : null
      ] }),
      (adapters ?? []).map((adapter) => /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "rwkv-option", "aria-pressed": current === adapter.id, children: [
        /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("button", { type: "button", className: "rwkv-option-main", disabled: props.disabled, onClick: () => props.onChange(adapter.id), children: [
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "rwkv-option-name", children: adapter.id }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "rwkv-option-meta", children: [methodLabel(adapter.method), adapter.rank ? `rank ${adapter.rank}` : "", adapter.version.slice(0, 8)].filter(Boolean).join(" \xB7 ") }),
          current === adapter.id ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "rwkv-option-state", children: "\u4F7F\u7528\u4E2D" }) : null
        ] }),
        deleting === adapter.id ? /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("span", { className: "rwkv-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "rwkv-link", onClick: () => setDeleting(void 0), children: "\u53D6\u6D88" }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small rwkv-danger", onClick: () => {
            void remove(adapter.id);
          }, children: "\u4ECE\u670D\u52A1\u5668\u5220\u9664" })
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "rwkv-link", disabled: busy, onClick: () => setDeleting(adapter.id), children: "\u5220\u9664" })
      ] }, adapter.id)),
      missing ? /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "rwkv-option", "aria-pressed": true, children: [
        /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("span", { className: "rwkv-option-main", children: [
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "rwkv-option-name", children: current }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "rwkv-error", children: "\u672A\u5728\u670D\u52A1\u5668\u5217\u8868\u4E2D\uFF08\u5C06\u76F4\u63A5\u6309\u6B64 ID \u8BF7\u6C42\uFF09" }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "rwkv-option-state", children: "\u4F7F\u7528\u4E2D" })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "rwkv-link", disabled: props.disabled, onClick: () => props.onChange(void 0), children: "\u6E05\u9664" })
      ] }) : null
    ] }),
    pending ? /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "rwkv-upload", children: [
      /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("span", { className: "rwkv-option-meta", title: pending.file.name, children: [
        pending.file.name,
        " \xB7 ",
        (pending.file.size / 1048576).toFixed(1),
        " MB"
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "rwkv-upload-row", children: [
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("input", { className: "rwkv-input", value: pending.id, spellCheck: false, placeholder: "adapter id", disabled: progress !== void 0, onChange: (event) => setPending({ ...pending, id: event.target.value }) }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "rwkv-btn rwkv-primary rwkv-small", disabled: !pending.id.trim() || progress !== void 0, onClick: () => upload(pending.file, pending.id.trim()), children: progress === void 0 ? "\u4E0A\u4F20" : `${progress}%` }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "rwkv-link", disabled: progress !== void 0, onClick: () => setPending(void 0), children: "\u53D6\u6D88" })
      ] })
    ] }) : null,
    error ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("p", { className: "rwkv-error", children: error }) : null
  ] });
}

// src/client/StatePicker.tsx
var import_react5 = require("react");
var import_jsx_runtime7 = require("react/jsx-runtime");
var MODEL_ROUTE = "/api/rwkv/models";
var STATE_ROUTE = "/api/rwkv/states";
function connectionHeader2(connection) {
  const bytes = new TextEncoder().encode(JSON.stringify({
    baseURL: connection.baseURL.trim(),
    ...connection.apiKey ? { apiKey: connection.apiKey } : {},
    ...connection.headers ? { headers: connection.headers } : {}
  }));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function failureOf2(response) {
  try {
    const body = await response.json();
    return body.error || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}
function useServerModels(connection) {
  const ready = isHttpUrl(connection.baseURL);
  const key = JSON.stringify(connection);
  const [models, setModels] = (0, import_react5.useState)();
  const [loading, setLoading] = (0, import_react5.useState)(false);
  const [error, setError] = (0, import_react5.useState)("");
  (0, import_react5.useEffect)(() => {
    setModels(void 0);
    setError("");
    if (!ready) return;
    let live = true;
    const timer = setTimeout(() => {
      setLoading(true);
      void (async () => {
        try {
          const response = await fetch(MODEL_ROUTE, { headers: { "x-rwkv-connection": connectionHeader2(connection) }, credentials: "same-origin" });
          if (!response.ok) throw new Error(await failureOf2(response));
          const body = await response.json();
          if (live) setModels(body.models);
        } catch (cause) {
          if (live) setError(cause instanceof Error ? cause.message : String(cause));
        } finally {
          if (live) setLoading(false);
        }
      })();
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, ready]);
  return { models, loading, error };
}
function stateMeta(state) {
  return [
    state.original_filename,
    state.size_bytes === void 0 ? "" : `${(state.size_bytes / 1048576).toFixed(1)} MB`,
    state.layers ? `${state.layers} \u5C42` : "",
    state.uploaded_at ? state.uploaded_at.slice(0, 16).replace("T", " ") : ""
  ].filter(Boolean).join(" \xB7 ");
}
function StatePicker(props) {
  const { connection } = props;
  const ready = isHttpUrl(connection.baseURL);
  const key = JSON.stringify(connection);
  const [states, setStates] = (0, import_react5.useState)();
  const [loading, setLoading] = (0, import_react5.useState)(false);
  const [error, setError] = (0, import_react5.useState)("");
  const [progress, setProgress] = (0, import_react5.useState)();
  const [deleting, setDeleting] = (0, import_react5.useState)();
  const fileInput = (0, import_react5.useRef)(null);
  const request = (0, import_react5.useRef)(0);
  const refresh = async () => {
    if (!ready) return;
    const current2 = ++request.current;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(STATE_ROUTE, { headers: { "x-rwkv-connection": connectionHeader2(connection) }, credentials: "same-origin" });
      if (!response.ok) throw new Error(await failureOf2(response));
      const body = await response.json();
      if (current2 === request.current) setStates(body.states);
    } catch (cause) {
      if (current2 === request.current) {
        setStates(void 0);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (current2 === request.current) setLoading(false);
    }
  };
  (0, import_react5.useEffect)(() => {
    setStates(void 0);
    if (!ready) return;
    const timer = setTimeout(() => {
      void refresh();
    }, 400);
    return () => clearTimeout(timer);
  }, [key, ready]);
  const upload = (file) => {
    setError("");
    setProgress(0);
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${STATE_ROUTE}?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("x-rwkv-connection", connectionHeader2(connection));
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) setProgress(Math.round(event.loaded * 100 / event.total));
    };
    xhr.onload = () => {
      setProgress(void 0);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const body = JSON.parse(xhr.responseText);
          props.onChange(body.state.state_id);
        } catch {
        }
        void refresh();
      } else {
        let message = `HTTP ${xhr.status}`;
        try {
          message = JSON.parse(xhr.responseText).error || message;
        } catch {
        }
        setError(message);
      }
    };
    xhr.onerror = () => {
      setProgress(void 0);
      setError("\u4E0A\u4F20\u4E2D\u65AD\uFF1A\u8FDE\u63A5\u88AB\u65AD\u5F00");
    };
    xhr.send(file);
  };
  const remove = async (id) => {
    setDeleting(void 0);
    setError("");
    try {
      const response = await fetch(`${STATE_ROUTE}/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "x-rwkv-connection": connectionHeader2(connection) },
        credentials: "same-origin"
      });
      if (!response.ok) throw new Error(await failureOf2(response));
      if (props.value === id) props.onChange(void 0);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const current = props.value?.trim() || "";
  const busy = props.disabled || loading || progress !== void 0;
  const missing = states !== void 0 && current !== "" && !states.some((state) => state.state_id === current);
  return /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "rwkv-field", children: [
    /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "rwkv-block-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "rwkv-label", children: "State" }),
      /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("span", { className: "rwkv-actions", children: [
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("button", { type: "button", className: "rwkv-link", disabled: busy || !ready, onClick: () => {
          void refresh();
        }, children: loading ? "\u5237\u65B0\u4E2D\u2026" : "\u5237\u65B0" }),
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small", disabled: busy || !ready, onClick: () => fileInput.current?.click(), children: progress === void 0 ? "\u4E0A\u4F20" : `${progress}%` })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
        "input",
        {
          ref: fileInput,
          type: "file",
          accept: ".pth",
          hidden: true,
          onChange: (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) upload(file);
          }
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "rwkv-list", children: [
      /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("button", { type: "button", className: "rwkv-option", "aria-pressed": current === "", disabled: props.disabled, onClick: () => props.onChange(void 0), children: [
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "rwkv-option-name", children: "\u4E0D\u7528 state" }),
        current === "" ? /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "rwkv-option-state", children: "\u4F7F\u7528\u4E2D" }) : null
      ] }),
      (states ?? []).map((state) => /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "rwkv-option", "aria-pressed": current === state.state_id, children: [
        /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("button", { type: "button", className: "rwkv-option-main", disabled: props.disabled, onClick: () => props.onChange(state.state_id), children: [
          /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "rwkv-option-name", title: state.state_id, children: state.state_id }),
          /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "rwkv-option-meta", children: stateMeta(state) }),
          current === state.state_id ? /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "rwkv-option-state", children: "\u4F7F\u7528\u4E2D" }) : null
        ] }),
        deleting === state.state_id ? /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("span", { className: "rwkv-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("button", { type: "button", className: "rwkv-link", onClick: () => setDeleting(void 0), children: "\u53D6\u6D88" }),
          /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small rwkv-danger", onClick: () => {
            void remove(state.state_id);
          }, children: "\u4ECE\u670D\u52A1\u5668\u5220\u9664" })
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("button", { type: "button", className: "rwkv-link", disabled: busy, onClick: () => setDeleting(state.state_id), children: "\u5220\u9664" })
      ] }, state.state_id)),
      missing ? /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: "rwkv-option", "aria-pressed": true, children: /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("span", { className: "rwkv-option-main", children: [
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "rwkv-option-name", children: current }),
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "rwkv-error", children: "\u4E0D\u5728\u670D\u52A1\u5668\u4E0A\uFF08\u670D\u52A1\u91CD\u542F\u4F1A\u6E05\u6389\u4E0A\u4F20\u7684 state\uFF0C\u9700\u8981\u91CD\u65B0\u4E0A\u4F20\uFF09" })
      ] }) }) : null
    ] }),
    error ? /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("p", { className: "rwkv-error", children: error }) : null
  ] });
}

// src/client/thinking-labels.ts
var THINKING_MODE_OPTIONS = [
  ["full", "\u5F00\u542F\uFF08full\uFF09"],
  ["auto", "\u81EA\u9002\u5E94\uFF08auto\uFF09"],
  ["empty", "\u5047\u601D\u8003\uFF080 \u601D\u8003\uFF09"],
  ["off", "\u5173\u95ED"]
];
var HISTORY_THINK_OPTIONS = [
  ["empty", "\u5386\u53F2\u7A7A\u601D\u8003\uFF08\u8001\u5FAE\u8C03\u63A8\u8350\uFF09"],
  ["full", "\u5B8C\u6574\u601D\u8003\uFF08\u88F8\u6A21/\u65B0\u914D\u65B9\uFF09"]
];
function formatRunThinkingSummary(thinking, historyEmptyThink) {
  switch (thinking) {
    case "off":
      return "\u601D\u8003\u5173";
    case "empty":
      return "\u5047\u601D\u8003\uFF080 \u601D\u8003\uFF09";
    case "auto":
      return historyEmptyThink ? "\u81EA\u9002\u5E94\uFF08\u5386\u53F2\u7A7A\u601D\u8003\uFF09" : "\u81EA\u9002\u5E94\uFF08\u5B8C\u6574\u601D\u8003\uFF09";
    case "full":
      return historyEmptyThink ? "\u601D\u8003\u5F00\uFF08\u5386\u53F2\u7A7A\u601D\u8003\uFF09" : "\u601D\u8003\u5F00\uFF08\u5B8C\u6574\u601D\u8003\uFF09";
  }
}
function formatModelThinkingBadge(thinking, historyEmptyThink, globalHistoryEmptyThink) {
  if (thinking === "off") return " \xB7 \u601D\u8003\u5173";
  if (thinking === "empty") return " \xB7 \u5047\u601D\u8003\uFF080 \u601D\u8003\uFF09";
  const effectiveEmpty = historyEmptyThink ?? globalHistoryEmptyThink;
  if (thinking === "auto") {
    if (effectiveEmpty === true) return " \xB7 \u81EA\u9002\u5E94\uFF08\u5386\u53F2\u7A7A\u601D\u8003\uFF09";
    if (effectiveEmpty === false) return " \xB7 \u81EA\u9002\u5E94\uFF08\u5B8C\u6574\u601D\u8003\uFF09";
    return " \xB7 \u81EA\u9002\u5E94\u601D\u8003";
  }
  if (thinking === "full") {
    if (historyEmptyThink === true) return " \xB7 \u601D\u8003\u5F00\uFF08\u5386\u53F2\u7A7A\u601D\u8003\uFF09";
    if (historyEmptyThink === false) return " \xB7 \u601D\u8003\u5F00\uFF08\u5B8C\u6574\u601D\u8003\uFF09";
    return " \xB7 \u601D\u8003\u5F00";
  }
  if (historyEmptyThink === true) return " \xB7 \u5386\u53F2\u7A7A\u601D\u8003";
  if (historyEmptyThink === false) return " \xB7 \u5B8C\u6574\u601D\u8003";
  return "";
}
function thinkingUsesHistoryToggle(thinking) {
  return thinking === void 0 ? true : THINKING_SPEC[thinking].emitsReasoning;
}

// src/client/ModelCard.tsx
var import_jsx_runtime8 = require("react/jsx-runtime");
var BLANK_MODEL = { id: "", backend: "lightning", baseURL: "", model: "", contextWindow: 32768 };
var BACKEND_LABEL = { lightning: "rwkv_lightning", irwkv: "iRWKV" };
function cleanModel(model) {
  const result = {};
  for (const [key, value] of Object.entries(model)) {
    if (value === "" || value === void 0) continue;
    if (key === "adapter") {
      const id = value.id;
      if (typeof id === "string" && id !== "" && !model.adapterId) result.adapterId = id;
      continue;
    }
    if (key === "headers" && Object.keys(value).length === 0) continue;
    result[key] = value;
  }
  return result;
}
function modelFailure(model, others) {
  if (!model.id.trim()) return "\u8BF7\u586B\u5199\u6A21\u578B ID";
  if (!/^[A-Za-z0-9][\w.-]*$/.test(model.id.trim())) return "\u6A21\u578B ID \u53EA\u80FD\u5305\u542B\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u70B9\u3001\u4E0B\u5212\u7EBF\u548C\u8FDE\u5B57\u7B26";
  if (others.some((other) => other.id === model.id.trim())) return `\u5DF2\u6709\u4E00\u4E2A\u6A21\u578B\u53EB ${model.id}`;
  if (!isHttpUrl(normalizeBaseURL(model.baseURL))) return "\u670D\u52A1\u5730\u5740\u9700\u8981\u662F IP:\u7AEF\u53E3 \u6216 http(s) \u5730\u5740";
  if (!model.model.trim()) return "\u8BF7\u586B\u5199\u4E0A\u6E38\u6A21\u578B ID";
  return void 0;
}
function ModelEditor(props) {
  const [draft, setDraft] = (0, import_react6.useState)(props.initial);
  const [idLinked, setIdLinked] = (0, import_react6.useState)(props.initial.id === "" || props.initial.id === props.initial.model);
  const [nameLinked, setNameLinked] = (0, import_react6.useState)(!props.initial.name || props.initial.name === props.initial.model);
  const [modelLinked, setModelLinked] = (0, import_react6.useState)(props.initial.model === "");
  const [touched2, setTouched] = (0, import_react6.useState)(false);
  const [headersError, setHeadersError] = (0, import_react6.useState)();
  const [busy, setBusy] = (0, import_react6.useState)(false);
  const [failure, setFailure] = (0, import_react6.useState)();
  const set = (key, value) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setTouched(true);
    setFailure(void 0);
  };
  const setUpstream = (value, byHand = true) => {
    if (byHand) setModelLinked(value.trim() === "");
    setDraft((current) => ({
      ...current,
      model: value,
      ...idLinked ? { id: value.trim() } : {},
      ...nameLinked ? { name: value.trim() } : {}
    }));
    setTouched(true);
    setFailure(void 0);
  };
  const lightning = draft.backend === "lightning";
  const connection = { baseURL: normalizeBaseURL(draft.baseURL), apiKey: draft.apiKey, headers: draft.headers };
  const server = useServerModels(connection);
  (0, import_react6.useEffect)(() => {
    const first = server.models?.[0];
    if (modelLinked && first !== void 0 && first !== draft.model) setUpstream(first, false);
  }, [server.models, modelLinked]);
  const modelHint = server.loading ? "\u6B63\u5728\u5411\u670D\u52A1\u5668\u67E5\u8BE2\u6A21\u578B\u2026" : server.error ? `\u6CA1\u80FD\u53D6\u5230\u6A21\u578B\u5217\u8868\uFF1A${server.error}` : server.models === void 0 ? "\u586B\u597D\u670D\u52A1\u5730\u5740\u540E\u4F1A\u81EA\u52A8\u4ECE\u670D\u52A1\u5668\u8BFB\u53D6" : server.models.length === 0 ? "\u670D\u52A1\u5668\u6CA1\u6709\u5217\u51FA\u6A21\u578B" : server.models.includes(draft.model.trim()) ? void 0 : `\u670D\u52A1\u5668\u4E0A\u7684\u6A21\u578B\uFF1A${server.models.join("\u3001")}`;
  const disabled = props.disabled || busy;
  const invalid = modelFailure(draft, props.others) ?? headersError;
  const save = async () => {
    setBusy(true);
    const ok = await props.onSave(cleanModel({ ...draft, id: draft.id.trim(), baseURL: normalizeBaseURL(draft.baseURL), model: draft.model.trim() }));
    setBusy(false);
    if (!ok) setFailure("Host \u6CA1\u6709\u63A5\u53D7\u8FD9\u4EFD\u914D\u7F6E\uFF08\u6821\u9A8C\u5931\u8D25\uFF0C\u6216\u914D\u7F6E\u5DF2\u5728\u522B\u5904\u4FEE\u6539\uFF09\uFF0C\u8349\u7A3F\u5DF2\u4FDD\u7559");
  };
  return /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "rwkv-editor", children: [
    /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "rwkv-editor-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "rwkv-editor-title", children: draft.name || draft.id || "\u65B0\u6A21\u578B" }),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("span", { className: "rwkv-editor-sub", children: [
        "rwkv/",
        draft.id || "\u2026"
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Field, { label: "\u540E\u7AEF", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
      Segment,
      {
        value: draft.backend,
        disabled,
        options: [["lightning", "rwkv_lightning CUDA"], ["irwkv", "iRWKV\uFF08vLLM\uFF09"]],
        onChange: (value) => set("backend", value)
      }
    ) }),
    /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "rwkv-grid", children: [
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Field, { label: "\u670D\u52A1\u5730\u5740", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(TextInput, { value: draft.baseURL, disabled, placeholder: "100.64.0.8:8060", onChange: (value) => set("baseURL", value) }) }),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Field, { label: "\u4E0A\u6E38\u6A21\u578B ID", hint: modelHint, children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(ComboInput, { value: draft.model, options: server.models ?? [], disabled, placeholder: "\u81EA\u52A8\u4ECE\u670D\u52A1\u5668\u8BFB\u53D6", align: "end", onChange: (value) => setUpstream(value) }) }),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Field, { label: "\u6A21\u578B ID", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(TextInput, { value: draft.id, disabled, placeholder: "\u9ED8\u8BA4\u540C\u4E0A\u6E38\u6A21\u578B ID", onChange: (value) => {
        setIdLinked(value.trim() === "");
        set("id", value);
      } }) }),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Field, { label: "\u663E\u793A\u540D", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(TextInput, { value: draft.name, disabled, placeholder: "\u9ED8\u8BA4\u540C\u4E0A\u6E38\u6A21\u578B ID", onChange: (value) => {
        setNameLinked(value.trim() === "");
        set("name", value);
      } }) })
    ] }),
    lightning ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)(import_jsx_runtime8.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
        StatePicker,
        {
          connection,
          value: draft.stateId,
          disabled,
          onChange: (id) => set("stateId", id)
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
        AdapterPicker,
        {
          connection,
          value: draft.adapterId ?? draft.adapter?.id,
          disabled,
          onChange: (id) => {
            set("adapterId", id);
            set("adapter", void 0);
          }
        }
      )
    ] }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("details", { className: "rwkv-details", children: [
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("summary", { className: "rwkv-summary", children: "\u81EA\u5B9A\u4E49\u8BBE\u7F6E" }),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("div", { className: "rwkv-details-body", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "rwkv-grid", children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Field, { label: lightning ? "\u5BC6\u7801" : "API \u5BC6\u94A5", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(TextInput, { type: "password", value: draft.apiKey, disabled, placeholder: "\u7559\u7A7A\u8868\u793A\u4E0D\u9700\u8981", onChange: (value) => set("apiKey", value) }) }),
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Field, { label: "\u4E0A\u4E0B\u6587\u7A97\u53E3", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(NumberInput, { value: draft.contextWindow, disabled, placeholder: "32768", onChange: (value) => set("contextWindow", value) }) }),
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Field, { label: "\u601D\u8003", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
          SelectInput,
          {
            value: draft.thinking ?? "",
            disabled,
            options: [["", "\u8DDF\u968F\u8FD0\u884C\u53C2\u6570"], ...THINKING_MODE_OPTIONS],
            onChange: (value) => set("thinking", value || void 0)
          }
        ) }),
        thinkingUsesHistoryToggle(draft.thinking) ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
          Field,
          {
            label: "\u5386\u53F2\u6B65\u9AA4\u601D\u8003",
            hint: draft.thinking === "auto" && (draft.historyEmptyThink ?? props.globalHistoryEmptyThink) === true ? "\u5F53\u524D\u4F1A\u7EE7\u627F\u5168\u5C40\u300C\u5386\u53F2\u7A7A\u601D\u8003\u300D\uFF0C\u6613\u9501\u6B7B 0 \u601D\u8003\uFF1B\u81EA\u9002\u5E94\u6A21\u5F0F\u5EFA\u8BAE\u6539\u4E3A\u300C\u5B8C\u6574\u601D\u8003\u300D\u3002" : void 0,
            children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
              SelectInput,
              {
                value: draft.historyEmptyThink === void 0 ? "" : draft.historyEmptyThink ? "on" : "off",
                disabled,
                options: [["", "\u8DDF\u968F\u8FD0\u884C\u53C2\u6570"], ["on", "\u5386\u53F2\u7A7A\u601D\u8003\uFF08\u8001\u5FAE\u8C03\u63A8\u8350\uFF09"], ["off", "\u5B8C\u6574\u601D\u8003"]],
                onChange: (value) => set("historyEmptyThink", value === "" ? void 0 : value === "on")
              }
            )
          }
        ) : null,
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Field, { label: "\u989D\u5916\u8BF7\u6C42\u5934\uFF08JSON\uFF09", wide: true, children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(HeadersInput, { value: draft.headers, disabled, onChange: (value, error) => {
          setHeadersError(error);
          if (!error) set("headers", value);
        } }) })
      ] }) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
      EditorActions,
      {
        error: failure ?? (touched2 ? invalid : void 0),
        busy,
        canSave: !disabled && invalid === void 0,
        onCancel: props.onCancel,
        onSave: () => {
          void save();
        }
      }
    )
  ] });
}
function ModelCard(props) {
  const { model } = props;
  const [confirming, setConfirming] = (0, import_react6.useState)(false);
  const stateId = model.backend === "lightning" ? model.stateId : void 0;
  const adapterId = model.backend === "lightning" ? model.adapterId ?? model.adapter?.id : void 0;
  return /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("li", { className: "rwkv-card", children: [
    /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "rwkv-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("span", { className: "rwkv-identity", children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "rwkv-name", children: model.name || model.id }),
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "rwkv-tag", children: BACKEND_LABEL[model.backend] }),
        stateId ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "rwkv-dot", title: `state ${stateId}` }) : null,
        adapterId ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "rwkv-dot", title: `adapter ${adapterId}` }) : null
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("span", { className: "rwkv-meta", children: [
        model.model,
        stateId ? ` \xB7 state ${stateId}` : "",
        adapterId ? ` \xB7 adapter ${adapterId}` : "",
        formatModelThinkingBadge(model.thinking, model.historyEmptyThink, props.globalHistoryEmptyThink)
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "rwkv-actions", children: props.editing ? null : confirming ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)(import_jsx_runtime8.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { type: "button", className: "rwkv-link", onClick: () => setConfirming(false), children: "\u53D6\u6D88" }),
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small rwkv-danger", disabled: props.disabled, onClick: () => {
          void props.onRemove();
        }, children: "\u786E\u8BA4\u5220\u9664" })
      ] }) : /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)(import_jsx_runtime8.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { type: "button", className: "rwkv-link", disabled: props.disabled, onClick: () => setConfirming(true), children: "\u5220\u9664" }),
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small", disabled: props.disabled, onClick: props.onEdit, children: "\u7F16\u8F91" })
      ] }) })
    ] }),
    props.editing ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(ModelEditor, { initial: model, others: props.others, globalHistoryEmptyThink: props.globalHistoryEmptyThink, disabled: props.disabled, onCancel: props.onClose, onSave: props.onSave }) : null
  ] });
}

// src/client/MountingPanel.tsx
var import_react7 = require("react");

// src/core/directives.ts
var DIRECTIVE_HELP = [
  { syntax: "@mount:<\u80FD\u529B id>", meaning: "\u8FD9\u6B21\u6D88\u606F\u6302\u8F7D\u6307\u5B9A\u80FD\u529B\u5361\uFF0C\u8DF3\u8FC7\u8DEF\u7531\u5224\u65AD" },
  { syntax: "@state:<state id>", meaning: "\u76F4\u63A5\u6302\u8F7D\u8FD9\u4E2A\u521D\u59CB state\uFF1B\u5199\u6210 @state: \u8868\u793A\u6E05\u7A7A" },
  { syntax: "@adapter:<adapter id>", meaning: "\u76F4\u63A5\u6302\u8F7D\u8FD9\u4E2A adapter\uFF1B\u5199\u6210 @adapter: \u8868\u793A\u6E05\u7A7A" },
  { syntax: "@scale:<\u6570\u5B57>", meaning: "\u8986\u76D6 adapter \u7684\u6709\u6548\u7F29\u653E" },
  { syntax: "@unmount", meaning: "\u8FD9\u6B21\u6D88\u606F\u4EC0\u4E48\u90FD\u4E0D\u6302\uFF0C\u8D70\u88F8\u57FA\u6A21" }
];

// src/client/MountingPanel.tsx
var import_jsx_runtime9 = require("react/jsx-runtime");
var MOUNTING_DEFAULTS = {
  catalogPath: "",
  routeEveryMessage: false,
  routeOnTopicShift: true,
  topicShiftThreshold: 0.05,
  refreshEveryMessages: 0,
  routerStateId: "",
  routerAdapterId: ""
};
var MOUNTING_FIELDS = Object.keys(MOUNTING_DEFAULTS);
var CATALOG_ROUTE = "/api/rwkv/catalog";
function mountingSummary(settings) {
  const path = settings.catalogPath.trim();
  if (path === "") return "\u672A\u542F\u7528\uFF08\u9ED8\u8BA4\u5173\u95ED\uFF0C\u5BF9\u539F\u8DEF\u5F84\u96F6\u5F71\u54CD\uFF09";
  const parts = [path.split(/[/\\]/).pop() || path];
  if (settings.routeEveryMessage) parts.push("\u6BCF\u6761\u6D88\u606F\u91CD\u8DEF\u7531");
  else if (settings.routeOnTopicShift) parts.push("\u8BDD\u9898\u5207\u6362\u91CD\u8DEF\u7531");
  else parts.push("\u9996\u6761\u8DEF\u7531\u540E\u6CBF\u7528");
  if (settings.refreshEveryMessages > 0) parts.push(`\u6BCF ${settings.refreshEveryMessages} \u6761\u5237\u65B0`);
  return parts.join(" \xB7 ");
}
function MountingEditor(props) {
  const [draft, setDraft] = (0, import_react7.useState)(props.initial);
  const [resetKey, setResetKey] = (0, import_react7.useState)(0);
  const [busy, setBusy] = (0, import_react7.useState)(false);
  const [failure, setFailure] = (0, import_react7.useState)();
  const [summary, setSummary] = (0, import_react7.useState)();
  const [catalogError, setCatalogError] = (0, import_react7.useState)();
  const [loadingCatalog, setLoadingCatalog] = (0, import_react7.useState)(false);
  const loadCatalog = (0, import_react7.useCallback)(async (signal) => {
    setLoadingCatalog(true);
    setCatalogError(void 0);
    try {
      const response = await fetch(CATALOG_ROUTE, { credentials: "same-origin", ...signal ? { signal } : {} });
      const body = await response.json();
      if (signal?.aborted) return;
      if (!response.ok) {
        setCatalogError(body.error ?? `HTTP ${response.status}`);
        setSummary(void 0);
      } else {
        setSummary(body);
      }
    } catch (cause) {
      if (signal?.aborted) return;
      setCatalogError(cause instanceof Error ? cause.message : String(cause));
      setSummary(void 0);
    } finally {
      if (!signal?.aborted) setLoadingCatalog(false);
    }
  }, []);
  const savedCatalogPath = props.initial.catalogPath;
  (0, import_react7.useEffect)(() => {
    const abort = new AbortController();
    void loadCatalog(abort.signal);
    return () => abort.abort();
  }, [savedCatalogPath, loadCatalog]);
  const update = (patch) => {
    setDraft((current) => ({ ...current, ...patch }));
    setFailure(void 0);
  };
  const disabled = props.disabled || busy;
  const isDefault = MOUNTING_FIELDS.every((field) => same(draft[field], MOUNTING_DEFAULTS[field]));
  const readyCount = summary?.cards.filter((card) => card.ready).length ?? 0;
  const totalCount = summary?.cards.length ?? 0;
  const save = async () => {
    setBusy(true);
    try {
      const ok = await props.onSave({
        ...draft,
        catalogPath: draft.catalogPath.trim(),
        routerStateId: draft.routerStateId.trim(),
        routerAdapterId: draft.routerAdapterId.trim()
      });
      if (!ok) setFailure("Host \u6CA1\u6709\u63A5\u53D7\u8FD9\u4EFD\u914D\u7F6E\uFF0C\u8349\u7A3F\u5DF2\u4FDD\u7559");
    } finally {
      setBusy(false);
    }
  };
  return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-editor", children: [
    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-block-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "rwkv-label", children: "\u80FD\u529B\u5361\u7247\u76EE\u5F55\uFF08\u4EC5 rwkv_lightning / RWKV-Infer4CUDA \u751F\u6548\uFF09" }),
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
        "button",
        {
          type: "button",
          className: "rwkv-link",
          disabled: disabled || isDefault,
          onClick: () => {
            update(MOUNTING_DEFAULTS);
            setResetKey((key) => key + 1);
          },
          children: "\u6062\u590D\u9ED8\u8BA4"
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
      Field,
      {
        label: "catalogPath\uFF08\u80FD\u529B\u5361\u7247 JSON \u8DEF\u5F84\uFF09",
        wide: true,
        hint: "\u7559\u7A7A = \u5B8C\u5168\u5173\u95ED\u52A8\u6001\u6302\u8F7D\uFF08\u9ED8\u8BA4\uFF0C\u5BF9\u539F\u8DEF\u5F84\u96F6\u5F71\u54CD\uFF0C\u4E5F\u4E0D\u62E6\u622A @ \u524D\u7F00\uFF09\uFF1B\u586B\u7EDD\u5BF9\u8DEF\u5F84\u540E\u542F\u7528\u6309\u8BF7\u6C42\u8DEF\u7531\u4E0E\u6D88\u606F\u5F00\u5934 @ \u6307\u4EE4\u3002",
        children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
          TextInput,
          {
            value: draft.catalogPath,
            disabled,
            placeholder: "/path/to/capabilities.json\uFF08\u7559\u7A7A\u5173\u95ED\uFF09",
            onChange: (value) => update({ catalogPath: value })
          }
        )
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-block", children: [
      /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-block-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "rwkv-hint", children: catalogError !== void 0 ? `\u65E0\u6CD5\u8BFB\u53D6\u80FD\u529B\u72B6\u6001\uFF1A${catalogError}` : summary === void 0 ? loadingCatalog ? "\u6B63\u5728\u68C0\u67E5\u670D\u52A1\u7AEF\u5E93\u5B58\u2026" : "\u5C1A\u672A\u68C0\u67E5" : summary.path === "" ? `\u672A\u914D\u7F6E\u76EE\u5F55\uFF08\u670D\u52A1\u7AEF\u5F53\u524D\u6709 ${summary.adapterIds?.length ?? 0} \u4E2A adapter\u3001${summary.stateIds?.length ?? 0} \u4E2A state\uFF09` : `\u5DF2\u4FDD\u5B58\u76EE\u5F55\uFF1A\u53EF\u6302\u8F7D ${readyCount} / ${totalCount} \u4E2A\u80FD\u529B${summary.error ? `\uFF08${summary.error}\uFF09` : ""}` }),
        /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
          "button",
          {
            type: "button",
            className: "rwkv-btn rwkv-secondary rwkv-small",
            disabled: loadingCatalog,
            onClick: () => {
              void loadCatalog();
            },
            children: loadingCatalog ? "\u5237\u65B0\u4E2D\u2026" : "\u5237\u65B0\u72B6\u6001"
          }
        )
      ] }),
      summary !== void 0 && summary.cards.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "rwkv-counts", children: summary.cards.map((card) => /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("span", { className: "rwkv-count", title: card.reason ?? "\u5C31\u7EEA", children: [
        card.name,
        "\uFF08",
        card.id,
        "\uFF09",
        /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("b", { children: card.ready ? "\u5C31\u7EEA" : "\u4E0D\u53EF\u7528" }),
        card.reason ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "rwkv-hint", children: card.reason }) : null
      ] }, card.id)) }) : null
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-checks", children: [
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
        Check,
        {
          label: "\u6BCF\u6761\u7528\u6237\u6D88\u606F\u90FD\u91CD\u65B0\u8DEF\u7531\uFF08routeEveryMessage\uFF09",
          checked: draft.routeEveryMessage,
          disabled,
          onChange: (value) => update({ routeEveryMessage: value })
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
        Check,
        {
          label: "\u68C0\u6D4B\u5230\u8BDD\u9898\u5207\u6362\u65F6\u81EA\u52A8\u91CD\u65B0\u8DEF\u7531\uFF08routeOnTopicShift\uFF09",
          checked: draft.routeOnTopicShift,
          disabled,
          onChange: (value) => update({ routeOnTopicShift: value })
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-grid", children: [
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(Field, { label: "\u8BDD\u9898\u5207\u6362\u76F8\u4F3C\u5EA6\u9608\u503C", hint: "\u4F4E\u4E8E\u6B64\u503C\uFF080\u20131\uFF0C\u9ED8\u8BA4 0.05\uFF09\u89C6\u4E3A\u65B0\u8BDD\u9898\u5E76\u91CD\u8DEF\u7531", children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
        NumberInput,
        {
          value: draft.topicShiftThreshold,
          disabled,
          onChange: (value) => update({ topicShiftThreshold: value ?? MOUNTING_DEFAULTS.topicShiftThreshold })
        },
        `threshold-${resetKey}`
      ) }),
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(Field, { label: "\u6BCF N \u6761\u6D88\u606F\u5F3A\u5236\u5237\u65B0\u8DEF\u7531", hint: "0 = \u5173\u95ED\u5B9A\u671F\u91CD\u8DEF\u7531", children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
        NumberInput,
        {
          value: draft.refreshEveryMessages,
          disabled,
          onChange: (value) => update({ refreshEveryMessages: Math.max(0, Math.round(value ?? 0)) })
        },
        `refresh-${resetKey}`
      ) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-grid", children: [
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(Field, { label: "\u8DEF\u7531\u9636\u6BB5\u6302\u8F7D State\uFF08\u53EF\u9009\uFF09", hint: "\u7559\u7A7A = \u7528\u88F8\u57FA\u6A21\u505A\u8DEF\u7531\u5224\u65AD", children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
        ComboInput,
        {
          value: draft.routerStateId,
          options: summary?.stateIds ?? [],
          disabled,
          placeholder: "\u7559\u7A7A\uFF08\u88F8\u57FA\u6A21\uFF09",
          onChange: (value) => update({ routerStateId: value })
        }
      ) }),
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(Field, { label: "\u8DEF\u7531\u9636\u6BB5\u6302\u8F7D Adapter\uFF08\u53EF\u9009\uFF09", hint: "\u7559\u7A7A = \u7528\u88F8\u57FA\u6A21\u505A\u8DEF\u7531\u5224\u65AD", children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
        ComboInput,
        {
          value: draft.routerAdapterId,
          options: summary?.adapterIds ?? [],
          disabled,
          placeholder: "\u7559\u7A7A\uFF08\u88F8\u57FA\u6A21\uFF09",
          onChange: (value) => update({ routerAdapterId: value })
        }
      ) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-block", children: [
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "rwkv-block-title", children: "\u6D88\u606F\u5F00\u5934\u4E00\u6B21\u6027\u6307\u4EE4\uFF08\u542F\u7528\u76EE\u5F55\u540E\u53EF\u7528\uFF0C\u8DF3\u8FC7\u8DEF\u7531\uFF0C\u4EC5\u5BF9\u5F53\u6761\u6D88\u606F\u751F\u6548\uFF09" }),
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("p", { className: "rwkv-hint", children: DIRECTIVE_HELP.map((item) => `${item.syntax}\uFF08${item.meaning}\uFF09`).join(" \xB7 ") })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(EditorActions, { error: failure, busy, canSave: !disabled, onCancel: props.onCancel, onSave: () => {
      void save();
    } })
  ] });
}
function MountingCard(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-card", children: [
    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rwkv-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "rwkv-identity", children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "rwkv-name", children: "\u80FD\u529B\u5361\u7247\u4E0E\u6309\u8BF7\u6C42\u8DEF\u7531" }) }),
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "rwkv-meta", children: mountingSummary(props.settings) }),
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "rwkv-actions", children: props.editing ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small", disabled: props.disabled, onClick: props.onEdit, children: "\u7F16\u8F91" }) })
    ] }),
    props.editing ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
      MountingEditor,
      {
        initial: props.settings,
        disabled: props.disabled,
        onCancel: props.onCancel,
        onSave: props.onSave
      }
    ) : null
  ] });
}

// src/client/RwkvSettings.tsx
var import_jsx_runtime10 = require("react/jsx-runtime");
var RUN_DEFAULTS = {
  thinking: DEFAULT_THINKING,
  historyEmptyThink: DEFAULT_HISTORY_EMPTY_THINK,
  keepCompletedTurnReasoning: DEFAULT_KEEP_COMPLETED_TURN_REASONING,
  historyThinkMaxTokens: DEFAULT_HISTORY_THINK_MAX_TOKENS,
  maxSteps: DEFAULT_MAX_STEPS,
  maxConsecutiveFailures: DEFAULT_MAX_CONSECUTIVE_FAILURES,
  protocolRetries: DEFAULT_PROTOCOL_RETRIES,
  decisionMaxTokens: DEFAULT_DECISION_MAX_TOKENS,
  answerMaxTokens: DEFAULT_ANSWER_MAX_TOKENS,
  sampling: AGENT_FAST_SAMPLING,
  taskContract: "",
  loopGuard: true,
  currentDate: true
};
var RUN_FIELDS = Object.keys(RUN_DEFAULTS);
var MOUNTING_FIELDS2 = Object.keys(MOUNTING_DEFAULTS);
function normalize(value) {
  const config = { ...RUN_DEFAULTS, ...MOUNTING_DEFAULTS, ...DEVELOPER_DEFAULTS, models: [], ...typeof value === "object" && value !== null ? value : {} };
  return { ...config, sampling: { ...AGENT_FAST_SAMPLING, ...config.sampling }, models: (config.models ?? []).map((model) => ({ ...model })) };
}
function runSummary(run) {
  const sampling = same(run.sampling, AGENT_FAST_SAMPLING) ? "\u63A8\u8350\u91C7\u6837" : `T ${run.sampling.temperature} \xB7 top_p ${run.sampling.topP}`;
  return `${formatRunThinkingSummary(run.thinking, run.historyEmptyThink)} \xB7 \u6BCF\u8F6E ${run.maxSteps} \u6B65 \xB7 ${sampling}`;
}
var isRunDefault = (run) => RUN_FIELDS.every((field) => same(run[field], RUN_DEFAULTS[field]));
function RunEditor(props) {
  const [draft, setDraft] = (0, import_react8.useState)(props.initial);
  const [resetKey, setResetKey] = (0, import_react8.useState)(0);
  const [samplingKey, setSamplingKey] = (0, import_react8.useState)(0);
  const [busy, setBusy] = (0, import_react8.useState)(false);
  const [failure, setFailure] = (0, import_react8.useState)();
  const disabled = props.disabled || busy;
  const update = (patch) => {
    setDraft((current) => ({ ...current, ...patch }));
    setFailure(void 0);
  };
  const num = (key) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(NumberInput, { value: draft[key], disabled, onChange: (value) => update({ [key]: value ?? RUN_DEFAULTS[key] }) }, `${key}-${resetKey}`);
  const sampling = (key) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(NumberInput, { value: draft.sampling[key], disabled, onChange: (value) => update({ sampling: { ...draft.sampling, [key]: value ?? AGENT_FAST_SAMPLING[key] } }) }, `${key}-${resetKey}-${samplingKey}`);
  const save = async () => {
    setBusy(true);
    const ok = await props.onSave(draft);
    setBusy(false);
    if (!ok) setFailure("Host \u6CA1\u6709\u63A5\u53D7\u8FD9\u4EFD\u914D\u7F6E\uFF0C\u8349\u7A3F\u5DF2\u4FDD\u7559");
  };
  const emitsReasoning = THINKING_SPEC[draft.thinking].emitsReasoning;
  return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-editor", children: [
    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-field", children: [
      /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-block-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "rwkv-label", children: "\u601D\u8003\u6A21\u5F0F" }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "button",
          {
            type: "button",
            className: "rwkv-link",
            disabled: disabled || isRunDefault(draft),
            onClick: () => {
              update(RUN_DEFAULTS);
              setResetKey((key) => key + 1);
            },
            children: "\u6062\u590D\u9ED8\u8BA4\u53C2\u6570"
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
        Segment,
        {
          value: draft.thinking,
          disabled,
          options: THINKING_MODE_OPTIONS,
          onChange: (value) => update(
            value === "auto" ? { thinking: "auto", historyEmptyThink: false } : value === "empty" ? { thinking: "empty", historyEmptyThink: true } : { thinking: value }
          )
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "rwkv-hint", children: "\u8001\u5FAE\u8C03\u6743\u91CD\u8BF7\u4FDD\u6301\u300C\u5F00\u542F\uFF08full\uFF09+ \u5386\u53F2\u7A7A\u601D\u8003\u300D\uFF1B\u88F8\u6A21\u6216\u65B0\u914D\u65B9\u53EF\u9009\u300C\u5F00\u542F\uFF08full\uFF09\u300D\u6216\u300C\u81EA\u9002\u5E94\uFF08auto\uFF09\u300D\u914D\u5408\u300C\u5B8C\u6574\u601D\u8003\u300D\u3002" })
    ] }),
    emitsReasoning ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "\u5386\u53F2\u6B65\u9AA4\u601D\u8003", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
        Segment,
        {
          value: draft.historyEmptyThink ? "empty" : "full",
          disabled,
          options: HISTORY_THINK_OPTIONS,
          onChange: (value) => update({ historyEmptyThink: value === "empty" })
        }
      ) }),
      draft.thinking === "auto" && draft.historyEmptyThink ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "rwkv-hint", children: "\u63D0\u793A\uFF1A\u81EA\u9002\u5E94\u6A21\u5F0F\u914D\u5408\u300C\u5386\u53F2\u7A7A\u601D\u8003\u300D\u4F1A\u5411\u5386\u53F2\u5199\u5165\u7A7A\u601D\u8003\u6807\u7B7E\uFF0C\u6613\u89E6\u53D1 RWKV 0 \u601D\u8003\u9501\u5B9A\uFF1B\u901A\u5E38\u5EFA\u8BAE\u5207\u6362\u4E3A\u300C\u5B8C\u6574\u601D\u8003\u300D\u3002" }) : null,
      !draft.historyEmptyThink ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-grid", children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "\u5386\u53F2\u601D\u8003\u622A\u65AD\u4E0A\u9650 (token)", hint: "0 = \u4E0D\u622A\u65AD\uFF1B\u5EFA\u8BAE 144\u2013160\uFF08\u6309 RWKV token \u8FB9\u754C 60/40 \u5934\u5C3E\u622A\u65AD\uFF0C\u4FDD\u524D\u7F00\u7F13\u5B58\uFF09", children: num("historyThinkMaxTokens") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "rwkv-checks", style: { alignSelf: "end" }, children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          Check,
          {
            label: "\u8DE8\u8F6E\u4FDD\u7559\u4E0A\u4E00\u8F6E\u7EC8\u7B54\u601D\u8003\uFF08\u9632 Turn 2+ \u7A7A\u601D\u8003\u4F20\u67D3\uFF09",
            checked: draft.keepCompletedTurnReasoning,
            disabled,
            onChange: (value) => update({ keepCompletedTurnReasoning: value })
          }
        ) })
      ] }) : null
    ] }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-grid3", children: [
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "\u6BCF\u8F6E\u6700\u591A\u5DE5\u5177\u6B65\u6570", children: num("maxSteps") }),
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "\u540C\u4E00\u5DE5\u5177\u8FDE\u7EED\u5931\u8D25\u4E0A\u9650", children: num("maxConsecutiveFailures") }),
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "\u683C\u5F0F\u9519\u8BEF\u91CD\u95EE\u6B21\u6570", children: num("protocolRetries") })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-grid", children: [
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "\u5355\u6B65\u6700\u591A\u8F93\u51FA (token)", hint: "\u6BCF\u6B21\u601D\u8003\u3001\u8C03\u5DE5\u5177\u6216\u6B63\u5E38\u56DE\u7B54\u7684\u4E0A\u9650", children: num("decisionMaxTokens") }),
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "\u5F3A\u884C\u6536\u5C3E\u6700\u591A\u8F93\u51FA (token)", hint: "\u6253\u6EE1\u6B65\u6570\u6216\u88AB\u62E6\u622A\u540E\u5F3A\u5236\u603B\u7ED3\u7684\u4E0A\u9650", children: num("answerMaxTokens") })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-checks", children: [
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Check, { label: "\u590D\u8BFB\u65F6\u622A\u65AD\u751F\u6210", checked: draft.loopGuard, disabled, onChange: (value) => update({ loopGuard: value }) }),
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Check, { label: "\u7CFB\u7EDF\u63D0\u793A\u8BCD\u672B\u5C3E\u5199\u5F53\u524D\u65E5\u671F\u548C\u65F6\u533A", checked: draft.currentDate, disabled, onChange: (value) => update({ currentDate: value }) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "\u4EFB\u52A1\u4E13\u7528\u8865\u5145\u89C4\u5219\uFF08Task-specific contract\uFF09", wide: true, hint: "\u9644\u52A0\u5728\u7CFB\u7EDF\u63D0\u793A\u8BCD\u672B\u5C3E\u3002\u8BAD\u7EC3\u6570\u636E\u548C\u8BC4\u6D4B\u90FD\u4E0D\u5E26\u8FD9\u6BB5\uFF0C\u586B\u4E86\u5C31\u548C\u8BAD\u7EC3\u5206\u5E03\u4E0D\u4E00\u81F4\uFF0C\u53EA\u7528\u4E8E\u4E34\u65F6\u8BD5\u9A8C\uFF1B\u6B63\u5F0F\u8BC4\u6D4B\u8BF7\u7559\u7A7A", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
      "textarea",
      {
        className: "rwkv-input",
        value: draft.taskContract ?? "",
        disabled,
        placeholder: "\u7559\u7A7A = \u4E0D\u9644\u52A0\uFF08\u9ED8\u8BA4\uFF09",
        style: { minHeight: 64 },
        onChange: (event) => update({ taskContract: event.target.value })
      }
    ) }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-block", children: [
      /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-block-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "rwkv-block-title", children: "\u91C7\u6837" }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "button",
          {
            type: "button",
            className: "rwkv-link",
            disabled: disabled || same(draft.sampling, AGENT_FAST_SAMPLING),
            onClick: () => {
              update({ sampling: AGENT_FAST_SAMPLING });
              setSamplingKey((key) => key + 1);
            },
            children: "\u6062\u590D\u63A8\u8350\u53C2\u6570"
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-grid3", children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "temperature", children: sampling("temperature") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "top_p", children: sampling("topP") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "top_k", children: sampling("topK") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "presence penalty", children: sampling("presencePenalty") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "frequency penalty", children: sampling("frequencyPenalty") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Field, { label: "penalty decay", children: sampling("penaltyDecay") })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(EditorActions, { error: failure, busy, canSave: !disabled, onCancel: props.onCancel, onSave: () => {
      void save();
    } })
  ] });
}
function RwkvSettings(props) {
  const { form } = props;
  const [writeError, setWriteError] = (0, import_react8.useState)("");
  const write = async (field, value) => {
    setWriteError("");
    const settled = await Promise.race([
      form.set(field, value),
      new Promise((resolve) => setTimeout(() => resolve("timeout"), 8e3))
    ]);
    if (settled === true) return true;
    const reason = await props.explain?.(field, value);
    if (settled === "timeout" && !reason) return true;
    setWriteError(`\u4FDD\u5B58\u5931\u8D25${reason ? `\uFF1A${reason}` : ""}`);
    return false;
  };
  const subscribe = (0, import_react8.useCallback)((listener) => form.subscribe(listener), [form]);
  const getSnapshot = (0, import_react8.useCallback)(() => form.getSnapshot(), [form]);
  const snapshot = (0, import_react8.useSyncExternalStore)(subscribe, getSnapshot, getSnapshot);
  const [editing, setEditing] = (0, import_react8.useState)();
  if (snapshot.status === "loading") return /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "rwkv-section", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "rwkv-intro", children: "\u52A0\u8F7D\u4E2D\u2026" }) });
  if (snapshot.status === "unavailable") return /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "rwkv-section", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "rwkv-intro", children: "rwkv-llm \u63D2\u4EF6\u5F53\u524D\u6CA1\u6709\u52A0\u8F7D\uFF0C\u6682\u65F6\u65E0\u6CD5\u914D\u7F6E\u3002" }) });
  const config = normalize(snapshot.value);
  const disabled = !snapshot.writable;
  const saveModels = async (models) => {
    const ok = await write("models", models.map(cleanModel));
    if (ok) setEditing(void 0);
    return ok;
  };
  const saveRun = async (run) => {
    for (const field of RUN_FIELDS) {
      if (same(run[field], config[field])) continue;
      if (!await write(field, run[field])) return false;
    }
    setEditing(void 0);
    return true;
  };
  const saveMounting = async (mounting) => {
    for (const field of MOUNTING_FIELDS2) {
      if (same(mounting[field], config[field])) continue;
      if (!await write(field, mounting[field])) return false;
    }
    setEditing(void 0);
    return true;
  };
  return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-section", children: [
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h2", { className: "rwkv-title", children: "RWKV Agent" }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "rwkv-intro", children: "\u901A\u8FC7\u7EED\u5199\u63A5\u53E3\u63A5\u5165\u7684 RWKV-7 G1 \u6A21\u578B\u3002\u6BCF\u4E2A\u6A21\u578B\u90FD\u4F1A\u51FA\u73B0\u5728\u6A21\u578B\u9009\u62E9\u7684\u300CRWKV\u300D\u4E0B\uFF0C\u4E5F\u53EF\u4EE5\u4F5C\u4E3A\u5B50 Agent \u5DE5\u5177 rwkv_agent \u7684\u6267\u884C\u6A21\u578B\u3002" }),
    disabled ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "rwkv-hint", children: "\u672C\u90E8\u7F72\u7684\u8BBE\u7F6E\u662F\u53EA\u8BFB\u7684\u3002" }) : null,
    writeError ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "rwkv-error", children: writeError }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("ul", { className: "rwkv-rows", children: [
      config.models.map((model, index) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
        ModelCard,
        {
          model,
          globalHistoryEmptyThink: config.historyEmptyThink,
          editing: editing === index,
          others: config.models.filter((_, at) => at !== index),
          disabled: disabled || editing !== void 0 && editing !== index,
          onEdit: () => setEditing(index),
          onClose: () => setEditing(void 0),
          onSave: (next) => saveModels(config.models.map((item, at) => at === index ? next : item)),
          onRemove: () => saveModels(config.models.filter((_, at) => at !== index))
        },
        `${model.id}-${index}`
      )),
      editing === "new" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("li", { className: "rwkv-card", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
        ModelEditor,
        {
          initial: BLANK_MODEL,
          others: config.models,
          globalHistoryEmptyThink: config.historyEmptyThink,
          disabled,
          onCancel: () => setEditing(void 0),
          onSave: (model) => saveModels([...config.models, model])
        }
      ) }) : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("li", { children: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("button", { type: "button", className: "rwkv-add", disabled: disabled || editing !== void 0, onClick: () => setEditing("new"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { "aria-hidden": "true", className: "rwkv-plus", children: "+" }),
        "\u6DFB\u52A0\u6A21\u578B"
      ] }) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { className: "rwkv-subtitle", children: "\u8FD0\u884C\u53C2\u6570" }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-card", children: [
      /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "rwkv-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "rwkv-identity", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "rwkv-name", children: "Agent \u5FAA\u73AF\u4E0E\u91C7\u6837" }) }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "rwkv-meta", children: runSummary(config) }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "rwkv-actions", children: editing === "run" ? null : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("button", { type: "button", className: "rwkv-btn rwkv-secondary rwkv-small", disabled: disabled || editing !== void 0, onClick: () => setEditing("run"), children: "\u7F16\u8F91" }) })
      ] }),
      editing === "run" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(RunEditor, { initial: config, disabled, onCancel: () => setEditing(void 0), onSave: saveRun }) : null
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { className: "rwkv-subtitle", children: "\u52A8\u6001\u80FD\u529B\u6302\u8F7D" }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
      MountingCard,
      {
        settings: config,
        editing: editing === "mount",
        disabled: disabled || editing !== void 0 && editing !== "mount",
        onEdit: () => setEditing("mount"),
        onCancel: () => setEditing(void 0),
        onSave: saveMounting
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { className: "rwkv-subtitle", children: "\u5F00\u53D1\u8005\u4E0E\u8F68\u8FF9" }),
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(DeveloperCard, { settings: config, disabled, write })
  ] });
}

// src/client/TraceView.tsx
var import_react9 = require("react");
var import_jsx_runtime11 = require("react/jsx-runtime");
var POLL_MS = 2500;
function RwkvTraceView(props) {
  const [records, setRecords] = (0, import_react9.useState)();
  const [recording, setRecording] = (0, import_react9.useState)(false);
  const [error, setError] = (0, import_react9.useState)("");
  const [onlyTouched, setOnlyTouched] = (0, import_react9.useState)(false);
  const [showSide, setShowSide] = (0, import_react9.useState)(false);
  (0, import_react9.useEffect)(() => {
    setRecords(void 0);
    let stopped = false;
    let timer;
    let first = true;
    const load = async () => {
      if (first || document.visibilityState === "visible") {
        first = false;
        try {
          const body = await fetchSession(props.session);
          if (stopped) return;
          setRecording(body.recording);
          setRecords((current) => current !== void 0 && current.length === body.records.length ? current : body.records);
          setError("");
        } catch (cause) {
          if (!stopped) setError(cause instanceof Error ? cause.message : String(cause));
        }
      }
      if (!stopped) timer = setTimeout(() => {
        void load();
      }, POLL_MS);
    };
    void load();
    return () => {
      stopped = true;
      if (timer !== void 0) clearTimeout(timer);
    };
  }, [props.session]);
  const generations = (records ?? []).filter((record) => isGeneration(record) && record.purpose === void 0);
  const cards = (records ?? []).filter((record) => isCard(record) && record.purpose === void 0);
  const fallbackCards = cards.filter((record) => record.relay?.fallback === true).length;
  const judged = generations.filter((record) => record.outcome !== void 0);
  const hit = judged.filter(touched).length;
  return /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("div", { className: "rl-root", children: [
    /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("div", { className: "rl-toolbar", children: [
      /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("div", { className: "rl-toggles", children: [
        /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("button", { type: "button", className: "rl-toggle", "aria-pressed": onlyTouched, onClick: () => setOnlyTouched((value) => !value), children: "\u53EA\u770B\u515C\u5E95" }),
        /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("button", { type: "button", className: "rl-toggle", "aria-pressed": showSide, onClick: () => setShowSide((value) => !value), children: "\u9644\u5E26\u8BF7\u6C42" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("span", { className: "rl-summary", children: [
        generations.length,
        " \u6B21\u751F\u6210 \xB7 ",
        hit,
        " \u6B21\u7528\u5230\u515C\u5E95",
        judged.length > 0 ? ` \xB7 \u539F\u6837\u53EF\u7528 ${percent(judged.length - hit, judged.length)}` : "",
        cards.length > 0 ? ` \xB7 \u63A5\u529B\u5361 ${cards.length} \u5F20${fallbackCards > 0 ? `\uFF08\u81EA\u52A8\u6458\u8981 ${fallbackCards}\uFF09` : ""}` : ""
      ] })
    ] }),
    error ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("p", { className: "rl-notice rwkv-error", children: error }) : null,
    records !== void 0 && records.length > 0 && !recording ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("p", { className: "rl-notice", children: "\u8F68\u8FF9\u53EA\u5728\u5185\u5B58\u91CC\uFF0CDSH \u91CD\u542F\u540E\u6E05\u7A7A\u3002\u8981\u843D\u76D8\uFF0C\u53BB\u8BBE\u7F6E \u2192 RWKV Agent \u2192 \u5F00\u53D1\u8005\u6253\u5F00\u300C\u539F\u59CB\u8FD0\u884C\u8F68\u8FF9\u843D\u76D8\u300D\u3002" }) : null,
    records === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("p", { className: "rl-empty", children: "\u52A0\u8F7D\u4E2D\u2026" }) : records.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("p", { className: "rl-empty", children: "\u8FD9\u4E2A\u4F1A\u8BDD\u6CA1\u6709 RWKV \u8BB0\u5F55\uFF1A\u5B83\u6CA1\u7528 RWKV \u6A21\u578B\uFF0C\u6216\u8005\u8F68\u8FF9\u6CA1\u6709\u4FDD\u5B58\u5230\u78C1\u76D8\u3001\u5DF2\u88AB\u5220\u9664\u3002" }) : /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(TraceFrames, { session: props.session, records, onlyTouched, showSide })
  ] });
}

// src/client/WirePanel.tsx
var import_react10 = require("react");
var import_jsx_runtime12 = require("react/jsx-runtime");
var WIRE_TAB_ID = "rwkv-wire";
var LONG_BLOCK_CHARS = 480;
var LONG_BLOCK_LINES = 6;
function tokenizeBody(text, role, options) {
  const spans = [];
  let i = 0;
  let usedPastThink = false;
  const push = (kind, slice, title) => {
    if (slice === "") return;
    const prev = spans[spans.length - 1];
    if (prev !== void 0 && prev.kind === kind && prev.title === title) {
      spans[spans.length - 1] = { kind, text: prev.text + slice, ...title === void 0 ? {} : { title } };
    } else {
      spans.push({ kind, text: slice, ...title === void 0 ? {} : { title } });
    }
  };
  const prefixMatch = /^(System:|User:|Assistant:|Tool:)/.exec(text);
  if (prefixMatch !== null) {
    push("label", prefixMatch[0]);
    i = prefixMatch[0].length;
  }
  if (role === "system") {
    push("plain", text.slice(i));
    return spans;
  }
  const TAG_RE = /<think>|<tool_call>|<tool_response>/g;
  while (i < text.length) {
    TAG_RE.lastIndex = i;
    const match = TAG_RE.exec(text);
    if (match === null) {
      const rest = text.slice(i);
      const openThinkIdx = rest.indexOf("<think");
      if (openThinkIdx >= 0 && openThinkIdx === rest.length - "<think".length) {
        push("plain", rest.slice(0, openThinkIdx));
        push("think", rest.slice(openThinkIdx));
      } else {
        push("plain", rest);
      }
      break;
    }
    if (match.index > i) {
      push("plain", text.slice(i, match.index));
    }
    const openTag = match[0];
    const closeTag = openTag === "<think>" ? "</think>" : openTag === "<tool_call>" ? "</tool_call>" : "</tool_response>";
    const closeIdx = text.indexOf(closeTag, match.index + openTag.length);
    const endIdx = closeIdx >= 0 ? closeIdx + closeTag.length : text.length;
    const chunk = text.slice(match.index, endIdx);
    if (openTag === "<think>") {
      const inner = closeIdx >= 0 ? text.slice(match.index + openTag.length, closeIdx).trim() : "streaming";
      if (inner === "" && options.fillPastThink && !usedPastThink && options.pastThink) {
        usedPastThink = true;
        push("think-past", `<think>${options.pastThink}</think>`, "\u5386\u53F2\u601D\u8003\uFF08\u672A\u56DE\u4F20\u7ED9\u6A21\u578B\uFF0C\u4EC5\u5168\u91CF\u5386\u53F2\u5C55\u793A\uFF09");
      } else if (inner === "") {
        push("think-empty", chunk);
      } else if (options.isPastAssistant) {
        push("think-past", chunk, "\u5386\u53F2\u601D\u8003\uFF08\u6A21\u578B\u5B9E\u65F6\u89C6\u56FE\u4E2D\u7F6E\u7A7A\uFF09");
      } else {
        push("think", chunk);
      }
    } else if (openTag === "<tool_call>") {
      push("tool-call", chunk);
    } else {
      const isFolded = chunk.includes("[Old ");
      const isError = /"ok"\s*:\s*false/.test(chunk);
      push(isFolded ? "folded" : isError ? "tool-error" : "tool-result", chunk);
    }
    i = endIdx;
  }
  return spans;
}
function parseWireBlocks(raw, mode, pastThinks) {
  if (raw === "") return [];
  const splitRe = /(?=\n\n(?:System:|User:|Assistant:|Tool:))/g;
  const parts = raw.split(splitRe);
  const assistantCount = parts.filter((part) => part.replace(/^\n+/, "").startsWith("Assistant:")).length;
  const historyAssistants = Math.max(0, assistantCount - 1);
  const pastOffset = pastThinks && pastThinks.length > historyAssistants ? pastThinks.length - historyAssistants : 0;
  let assistantSeen = 0;
  return parts.map((part) => {
    const trimmed = part.replace(/^\n+/, "");
    const role = trimmed.startsWith("System:") ? "system" : trimmed.startsWith("User:") ? "user" : trimmed.startsWith("Assistant:") ? "assistant" : trimmed.startsWith("Tool:") ? "tool" : "other";
    let isPastAssistant = false;
    let pastThink;
    if (role === "assistant") {
      isPastAssistant = assistantSeen < historyAssistants;
      if (isPastAssistant && mode === "full" && pastThinks !== void 0) {
        pastThink = pastThinks[pastOffset + assistantSeen];
      }
      assistantSeen++;
    }
    const spans = tokenizeBody(trimmed, role, {
      isPastAssistant,
      ...pastThink === void 0 ? {} : { pastThink },
      fillPastThink: mode === "full"
    });
    const hasFolded = spans.some((s) => s.kind === "folded");
    const hasError = spans.some((s) => s.kind === "tool-error");
    const hasResult = spans.some((s) => s.kind === "tool-result");
    const cardKind = role === "system" ? "system" : hasFolded ? "folded" : hasError ? "error" : hasResult || role === "tool" ? "tool" : role;
    return {
      role,
      cardKind,
      raw: trimmed,
      spans
    };
  });
}
function prettyJsonObject(rawJson) {
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const multilineKey = typeof parsed.result === "string" && parsed.result.includes("\n") ? "result" : typeof parsed.error === "string" && parsed.error.includes("\n") ? "error" : void 0;
      if (multilineKey !== void 0) {
        const textVal = parsed[multilineKey];
        const rest = Object.fromEntries(Object.entries(parsed).filter(([k]) => k !== multilineKey));
        const head = JSON.stringify(rest, null, 2);
        const indented = textVal.split("\n").map((line) => `    ${line}`).join("\n");
        return head === "{}" ? `{
  "${multilineKey}": """
${indented}
  """
}` : `${head.slice(0, -1).trimEnd()},
  "${multilineKey}": """
${indented}
  """
}`;
      }
    }
    return JSON.stringify(parsed, null, 2);
  } catch {
    return rawJson;
  }
}
function prettySystemText(text) {
  return text.replace(/<tool_call>(\{[^\n]*\})<\/tool_call>/g, (full, json) => {
    const formatted = prettyJsonObject(json);
    return formatted === json ? full : `<tool_call>
${formatted}
</tool_call>`;
  }).replace(/(^|\n)([ \t]*)(\{"name":[^\n]+\})(?=\n|$)/g, (full, lead, indent, json) => {
    const formatted = prettyJsonObject(json);
    if (formatted === json) return full;
    const indented = formatted.split("\n").map((line) => `${indent}${line}`).join("\n");
    return `${lead}${indented}`;
  });
}
function prettySpanText(span, role) {
  if (role === "system" && span.kind === "plain") return prettySystemText(span.text);
  if (span.kind !== "tool-call" && span.kind !== "tool-result" && span.kind !== "tool-error" && span.kind !== "folded") return span.text;
  const tag = span.kind === "tool-call" ? "tool_call" : "tool_response";
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  if (!span.text.startsWith(open) || !span.text.endsWith(close)) return span.text;
  const inner = span.text.slice(open.length, span.text.length - close.length).trim();
  const formatted = prettyJsonObject(inner);
  return formatted === inner ? span.text : `${open}
${formatted}
${close}`;
}
function isLongBlock(raw) {
  if (raw.length > LONG_BLOCK_CHARS) return true;
  let lines = 1;
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) === 10 && ++lines > LONG_BLOCK_LINES) return true;
  }
  return false;
}
function TokChevron(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(
    "svg",
    {
      className: props.open ? "rw-tok-chevron rw-tok-chevron-open" : "rw-tok-chevron",
      width: "10",
      height: "10",
      viewBox: "0 0 12 12",
      fill: "none",
      "aria-hidden": "true",
      children: /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("path", { d: "M3 4.5L6 7.5L9 4.5", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round" })
    }
  );
}
function CardTokBadge(props) {
  if (props.tokens === void 0 && !props.collapsible) return null;
  const text = props.tokens !== void 0 ? `${formatTokens(props.tokens)} tok` : props.expanded ? "\u6536\u8D77" : "\u5C55\u5F00";
  const title = props.collapsible ? `${props.tokens !== void 0 ? `${props.tokens.toLocaleString()} RWKV token \xB7 ` : ""}${props.expanded ? "\u70B9\u51FB\u6536\u8D77" : "\u70B9\u51FB\u5C55\u5F00\u5168\u90E8"}` : `${props.tokens?.toLocaleString()} RWKV token`;
  if (!props.collapsible) {
    return /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: props.floating ? "rw-card-tok rw-card-tok-float" : "rw-card-tok", title, children: text });
  }
  const cls = props.floating ? props.expanded ? "rw-card-tok rw-card-tok-btn rw-card-tok-sticky" : "rw-card-tok rw-card-tok-btn rw-card-tok-float" : "rw-card-tok rw-card-tok-btn";
  return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(
    "button",
    {
      type: "button",
      className: cls,
      "aria-expanded": props.expanded,
      title,
      onClick: (event) => {
        event.stopPropagation();
        props.onToggle?.();
      },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { children: text }),
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(TokChevron, { open: props.expanded })
      ]
    }
  );
}
var RWKV_LOGO_PIXELS = [
  [133.4, 310.04],
  [192.28, 310.04],
  [251.16, 310.04],
  [310.04, 310.04],
  [133.4, 368.92],
  [368.92, 368.92],
  [486.68, 368.92],
  [133.4, 427.8],
  [368.92, 427.8],
  [545.56, 427.8],
  [133.4, 486.68],
  [192.28, 486.68],
  [251.16, 486.68],
  [310.04, 486.68],
  [604.44, 486.68],
  [133.4, 545.56],
  [251.16, 545.56],
  [545.56, 545.56],
  [133.4, 604.44],
  [310.04, 604.44],
  [486.68, 604.44],
  [133.4, 663.32],
  [368.92, 663.32],
  [722.2, 663.32],
  [781.08, 663.32],
  [839.96, 663.32]
];
function RwkvWireIcon() {
  return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("svg", { width: "22", height: "22", viewBox: "0 0 1024 1024", fill: "none", "aria-hidden": "true", children: [
    /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("rect", { x: "40.96", y: "40.96", width: "942.08", height: "942.08", rx: "188.42", fill: "#18181B" }),
    /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("g", { fill: "#FFFFFF", children: RWKV_LOGO_PIXELS.map(([x, y], index) => /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("rect", { x, y, width: "54", height: "54", rx: "11" }, index)) })
  ] });
}
function RwkvWirePanel(props) {
  const session = props.session ?? props.sessionId ?? "";
  const [snapshot, setSnapshot] = (0, import_react10.useState)();
  const [connected, setConnected] = (0, import_react10.useState)(false);
  const [mode, setMode] = (0, import_react10.useState)("model");
  const [prettyAll, setPrettyAll] = (0, import_react10.useState)(false);
  const [expandAll, setExpandAll] = (0, import_react10.useState)(false);
  const [autoScroll, setAutoScroll] = (0, import_react10.useState)(true);
  const [copied, setCopied] = (0, import_react10.useState)(false);
  const [expanded, setExpanded] = (0, import_react10.useState)({});
  const scrollRef = (0, import_react10.useRef)(null);
  (0, import_react10.useEffect)(() => {
    setSnapshot(void 0);
    setExpandAll(false);
    setExpanded({});
    if (!session) return;
    const url = `/api/rwkv/live/${encodeURIComponent(session)}`;
    const source = new EventSource(url);
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.addEventListener("snapshot", (event) => {
      try {
        const next = JSON.parse(event.data);
        setSnapshot(next);
      } catch {
      }
    });
    source.addEventListener("delta", (event) => {
      try {
        const payload = JSON.parse(event.data);
        setSnapshot((current) => current === void 0 ? current : { ...current, streaming: true, output: current.output + payload.text });
      } catch {
      }
    });
    source.addEventListener("done", (event) => {
      try {
        const payload = JSON.parse(event.data);
        setSnapshot((current) => current === void 0 ? current : {
          ...current,
          streaming: false,
          output: payload.output,
          outputTokens: payload.outputTokens,
          updatedAt: payload.updatedAt
        });
      } catch {
      }
    });
    return () => {
      source.close();
      setConnected(false);
    };
  }, [session]);
  const activePrompt = snapshot ? mode === "full" && snapshot.fullPrompt ? snapshot.fullPrompt : snapshot.prompt : "";
  const activeBlockTokens = snapshot ? mode === "full" && snapshot.fullBlockTokens ? snapshot.fullBlockTokens : snapshot.blockTokens : void 0;
  const fullWire = snapshot ? `${activePrompt}${snapshot.output}` : "";
  const blocks = (0, import_react10.useMemo)(() => parseWireBlocks(fullWire, mode, snapshot?.pastThinks), [fullWire, mode, snapshot?.pastThinks]);
  (0, import_react10.useEffect)(() => {
    if (!autoScroll) return;
    const el = scrollRef.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [fullWire, autoScroll]);
  const onScroll = () => {
    const el = scrollRef.current;
    if (el === null) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
    if (!nearBottom && autoScroll) setAutoScroll(false);
    else if (nearBottom && !autoScroll) setAutoScroll(true);
  };
  const copyRaw = () => {
    if (!fullWire) return;
    void navigator.clipboard?.writeText(fullWire).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  const toggleCard = (key) => {
    if (window.getSelection()?.toString()) return;
    setExpanded((cur) => ({ ...cur, [key]: !(cur[key] ?? expandAll) }));
  };
  const toggleExpandAll = () => {
    setExpandAll((v) => !v);
    setExpanded({});
  };
  const tokens = snapshot?.promptTokens ?? 0;
  const tier = ctxTier(tokens);
  return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { className: "rw-root", children: [
    /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { className: "rw-toolbar", children: [
      tokens > 0 ? /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(
        "span",
        {
          className: `rl-ctx rl-ctx-${tier} rw-ctx-pill`,
          title: `${snapshot?.streaming ? "\u5B9E\u65F6\u751F\u6210\u4E2D" : "\u5DF2\u540C\u6B65"} \xB7 \u6A21\u578B\u5B9E\u65F6\u4E0A\u4E0B\u6587 ${tokens.toLocaleString()} RWKV token`,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: snapshot?.streaming ? "rw-dot rw-dot-live" : connected ? "rw-dot rw-dot-idle" : "rw-dot" }),
            /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { children: formatTokens(tokens) })
          ]
        }
      ) : /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("span", { className: "rw-status", children: [
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: connected ? "rw-dot rw-dot-idle" : "rw-dot" }),
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { children: "\u7B49\u5F85\u8BF7\u6C42" })
      ] }),
      snapshot?.fold ? /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(
        "span",
        {
          className: "rl-cut",
          title: `${foldKindLabel(snapshot.fold.kind)}\uFF1A${snapshot.fold.beforeTokens.toLocaleString()} \u2192 ${snapshot.fold.afterTokens.toLocaleString()} tok`,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("svg", { width: "11", height: "11", viewBox: "0 0 14 14", fill: "none", "aria-hidden": "true", style: { marginRight: 3, verticalAlign: "-1.5px" }, children: /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("path", { d: "M4.5 2.5L7 5L9.5 2.5M4.5 11.5L7 9L9.5 11.5M2.5 7H11.5", stroke: "currentColor", strokeWidth: "1.35", strokeLinecap: "round", strokeLinejoin: "round" }) }),
            formatTokens(snapshot.fold.beforeTokens),
            "\u2192",
            formatTokens(snapshot.fold.afterTokens)
          ]
        }
      ) : null,
      /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { className: "rw-controls", children: [
        /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("span", { className: "rw-mode-seg", role: "group", "aria-label": "\u4E0A\u4E0B\u6587\u89C6\u56FE\u6A21\u5F0F", children: [
          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("button", { type: "button", className: "rw-mode-btn", "aria-pressed": mode === "model", onClick: () => setMode("model"), title: "\u4E25\u683C\u663E\u793A\u5F53\u524D\u6A21\u578B\u5B9E\u9645\u770B\u5F97\u89C1\u7684\u5185\u5BB9\uFF08\u542B\u7A7A\u601D\u8003\u4E0E\u6298\u53E0\u5360\u4F4D\uFF09", children: "\u6A21\u578B\u5B9E\u65F6" }),
          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("button", { type: "button", className: "rw-mode-btn", "aria-pressed": mode === "full", onClick: () => setMode("full"), title: "\u5B8C\u6574\u56DE\u6EAF\u89C6\u89D2\uFF1A\u663E\u793A\u5168\u90E8\u5386\u53F2\u601D\u8003\u4E0E\u88AB\u6298\u53E0\u7684\u5DE5\u5177\u7ED3\u679C", children: "\u5168\u91CF\u5386\u53F2" })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(
          "button",
          {
            type: "button",
            className: "rl-toggle",
            "aria-pressed": expandAll,
            title: expandAll ? "\u6536\u8D77\u5168\u90E8\u957F\u5361\u7247\u4E0E System" : "\u5C55\u5F00\u5168\u90E8\u957F\u5361\u7247\u4E0E System",
            onClick: toggleExpandAll,
            children: expandAll ? "\u6536\u8D77" : "\u5168\u5C55"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(
          "button",
          {
            type: "button",
            className: "rl-toggle",
            "aria-pressed": prettyAll,
            title: "\u5168\u5C40\u7F8E\u5316 System \u5DE5\u5177\u6A21\u677F\u4E0E\u5DE5\u5177\u8C03\u7528/\u7ED3\u679C JSON\uFF08\u9ED8\u8BA4\u663E\u793A\u539F\u59CB\u7D27\u51D1\u6587\u672C\uFF09",
            onClick: () => setPrettyAll((v) => !v),
            children: "\u7F8E\u5316"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("button", { type: "button", className: "rl-toggle", "aria-pressed": autoScroll, onClick: () => setAutoScroll((v) => !v), children: "\u8DDF\u5E95" }),
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("button", { type: "button", className: "rl-toggle", disabled: !fullWire, onClick: copyRaw, children: copied ? "\u5DF2\u590D\u5236" : "\u590D\u5236" })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { className: "rw-legend", children: [
      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "rw-swatch rw-swatch-user", children: "User" }),
      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "rw-swatch rw-swatch-assistant", children: "Assistant" }),
      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "rw-swatch rw-swatch-think", children: "Think" }),
      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "rw-swatch rw-swatch-call", children: "Tool Call" }),
      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "rw-swatch rw-swatch-result", children: "Tool Result" }),
      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "rw-swatch rw-swatch-error", children: "Error" }),
      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "rw-swatch rw-swatch-folded", children: "Folded" })
    ] }),
    !snapshot ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { className: "rw-empty", children: /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("p", { className: "rl-empty", children: "\u53D1\u4E00\u6761 RWKV \u6D88\u606F\u540E\uFF0C\u8FD9\u91CC\u4F1A\u5B9E\u65F6\u9010\u5B57\u5C55\u793A\u53D1\u7ED9\u6A21\u578B\u7684\u539F\u59CB\u5B57\u7B26\u7EA7\u4E0A\u4E0B\u6587\u3002" }) }) : /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { ref: scrollRef, className: "rw-scroll", onScroll, children: /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { className: "rw-blocks", children: blocks.map((block, blockIdx) => {
      const key = `${mode}-${blockIdx}`;
      const isLast = blockIdx === blocks.length - 1;
      const isLiveTail = isLast && snapshot.streaming;
      const baseBlockTok = activeBlockTokens?.[blockIdx];
      const cardTokens = baseBlockTok === void 0 ? void 0 : isLast ? baseBlockTok + snapshot.outputTokens : baseBlockTok;
      if (block.role === "system") {
        const open = expanded[key] ?? expandAll;
        if (!open) {
          const firstLine = block.raw.split("\n")[0]?.slice(0, 72) ?? "System:";
          return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(
            "div",
            {
              className: "rw-card rw-card-system rw-system-collapsed",
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "rw-span-label", children: "System:" }),
                /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("span", { className: "rw-system-preview", children: [
                  firstLine.replace(/^System:\s*/, ""),
                  "\u2026"
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(CardTokBadge, { tokens: cardTokens, collapsible: true, expanded: false, onToggle: () => toggleCard(key) })
              ]
            },
            key
          );
        }
        return /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { className: "rw-card rw-card-system", children: /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { className: "rw-card-content", children: /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { className: "rw-card-body", children: [
          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(CardTokBadge, { tokens: cardTokens, collapsible: true, expanded: true, floating: true, onToggle: () => toggleCard(key) }),
          block.spans.map((span, spanIdx) => /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: `rw-span rw-span-${span.kind}`, title: span.title, children: prettyAll ? prettySpanText(span, block.role) : span.text }, spanIdx))
        ] }) }) }, key);
      }
      const renderedSpans = prettyAll ? block.spans.map((span) => ({ ...span, text: prettySpanText(span, block.role) })) : block.spans;
      const renderedText = prettyAll ? renderedSpans.map((s) => s.text).join("") : block.raw;
      const collapsible = !isLiveTail && isLongBlock(renderedText);
      const isCollapsed = collapsible && !(expanded[key] ?? expandAll);
      return /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { className: `rw-card rw-card-${block.cardKind}`, children: /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { className: "rw-card-content", children: /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { className: isCollapsed ? "rw-card-body rw-card-hardcut" : "rw-card-body", children: [
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(
          CardTokBadge,
          {
            tokens: cardTokens,
            collapsible,
            expanded: !isCollapsed,
            floating: true,
            onToggle: () => toggleCard(key)
          }
        ),
        renderedSpans.map((span, spanIdx) => /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: `rw-span rw-span-${span.kind}`, title: span.title, children: span.text }, spanIdx)),
        isLiveTail ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "rw-cursor", "aria-hidden": "true", children: "\u258D" }) : null
      ] }) }) }, key);
    }) }) })
  ] });
}

// src/client/styles.ts
var CSS = `
.rwkv-section{display:flex;flex-direction:column;gap:12px;max-width:720px;color:var(--dsw-alias-label-primary)}
.rwkv-title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.rwkv-intro{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-tertiary)}
.rwkv-subtitle{margin:20px 0 0;font-size:14px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary)}
.rwkv-rows{list-style:none;margin:12px 0 0;padding:0;display:flex;flex-direction:column;gap:8px}
.rwkv-checks{display:flex;gap:20px;flex-wrap:wrap}
.rwkv-block-head{display:flex;align-items:center;justify-content:space-between}
.rwkv-plus{font-size:18px;line-height:1}
textarea.rwkv-prose{font-family:inherit;font-size:14px;line-height:22px}
.rwkv-card{border:.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill);border-radius:var(--dsw-radius-xl);padding:12px 14px;display:flex;flex-direction:column;gap:12px}
.rwkv-head{display:flex;align-items:center;gap:10px;min-height:28px}
.rwkv-identity{display:inline-flex;align-items:center;gap:6px;flex:none;max-width:60%}
.rwkv-name{font-size:14px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rwkv-tag{flex:none;padding:1px 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.rwkv-dot{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-success-primary)}
.rwkv-meta{flex:1 1 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.rwkv-actions{display:inline-flex;align-items:center;gap:4px;margin-left:auto;flex:none}
.rwkv-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);font:inherit;font-size:14px;line-height:22px;cursor:pointer}
.rwkv-btn:disabled{opacity:.4;cursor:default}
.rwkv-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.rwkv-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.rwkv-secondary{border:.5px solid var(--dsw-alias-border-l3);background:transparent;color:var(--dsw-alias-label-primary)}
.rwkv-secondary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid)}
.rwkv-small{height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px}
.rwkv-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.rwkv-link{box-sizing:border-box;display:inline-flex;align-items:center;height:28px;padding:0 10px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.rwkv-link:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.rwkv-editor{border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform);padding:14px 16px;display:flex;flex-direction:column;gap:14px}
.rwkv-editor-head{display:flex;align-items:baseline;gap:8px}
.rwkv-editor-title{font-size:14px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary)}
.rwkv-editor-sub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.rwkv-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 14px}
.rwkv-grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px 14px}
.rwkv-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.rwkv-wide{grid-column:1/-1}
.rwkv-label{display:inline-flex;align-items:center;gap:10px;font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.rwkv-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.rwkv-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.rwkv-saved{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-success-primary)}
.rwkv-input{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);font:inherit;font-size:14px;line-height:22px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.rwkv-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary)}
.rwkv-input::placeholder{color:var(--dsw-alias-label-dimmed)}
.rwkv-input:disabled{opacity:.6;cursor:default}
textarea.rwkv-input{height:auto;min-height:64px;padding:6px 10px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:18px}
.rwkv-combo{position:relative;width:100%}
.rwkv-combo-input{padding-right:30px}
.rwkv-combo-toggle{position:absolute;top:0;right:0;bottom:0;width:30px;display:inline-flex;align-items:center;justify-content:center;padding:0;border:none;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;border-radius:0 var(--dsw-radius-md) var(--dsw-radius-md) 0}
.rwkv-combo-toggle:hover{color:var(--dsw-alias-label-primary)}
.rwkv-select-trigger{display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;text-align:left}
.rwkv-select-value{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rwkv-menu-chevron{flex:none;color:var(--dsw-alias-label-secondary);transition:transform 140ms ease}
.rwkv-menu-chevron-open{transform:rotate(180deg)}
.rwkv-menu{position:absolute;top:calc(100% + 4px);left:0;z-index:100;box-sizing:border-box;min-width:100%;width:max-content;max-width:min(440px,calc(100vw - 32px));max-height:240px;overflow-y:auto;padding:4px;display:flex;flex-direction:column;gap:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-layer-1));backdrop-filter:var(--dsw-menu-backdrop-filter,none);box-shadow:var(--dsw-elevation-prominent,0 8px 24px rgba(0,0,0,.12));--dsw-elevation-stroke-color:var(--dsw-alias-border-l1)}
.rwkv-menu-end{left:auto;right:0}
.rwkv-menu-item{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:6px 8px;border:none;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.rwkv-menu-item:hover,.rwkv-menu-item[data-active=true]{background:var(--dsw-alias-interactive-bg-hover)}
.rwkv-menu-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rwkv-menu-check{flex:none;width:14px;height:14px;color:var(--dsw-alias-label-primary)}
.rwkv-check{display:inline-flex;align-items:center;gap:8px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);cursor:pointer}
.rwkv-check input{width:14px;height:14px;margin:0;accent-color:var(--dsw-alias-button-primary-fill)}
.rwkv-details{border-top:.5px solid var(--dsw-alias-border-l2);padding-top:10px}
.rwkv-summary{display:flex;align-items:center;gap:6px;width:fit-content;padding:2px 4px;margin-left:-4px;border-radius:var(--dsw-radius-sm);cursor:pointer;font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary);list-style:none}
.rwkv-summary::-webkit-details-marker{display:none}
.rwkv-summary::before{content:'';width:5px;height:5px;border-right:1.5px solid currentcolor;border-bottom:1.5px solid currentcolor;transform:rotate(-45deg) translate(-1px,-1px);transition:transform 120ms ease}
.rwkv-details[open]>.rwkv-summary::before{transform:rotate(45deg) translate(-1px,-1px)}
.rwkv-summary:hover{color:var(--dsw-alias-label-primary)}
.rwkv-details-body{display:flex;flex-direction:column;gap:12px;padding-top:12px}
.rwkv-block{display:flex;flex-direction:column;gap:12px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l2)}
.rwkv-block-title{font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.rwkv-editor-actions{display:flex;justify-content:flex-end;align-items:center;gap:8px}
.rwkv-editor-actions .rwkv-error,.rwkv-editor-actions .rwkv-saved{margin-right:auto}
.rwkv-add{box-sizing:border-box;width:100%;display:flex;align-items:center;justify-content:center;gap:6px;height:56px;border:1px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xl);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:14px;cursor:pointer}
.rwkv-add:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.rwkv-add:disabled{opacity:.4;cursor:default}
.rwkv-segment{display:inline-flex;flex-wrap:wrap;padding:2px;gap:2px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l4);width:fit-content}
.rwkv-segment button{height:26px;padding:0 10px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
.rwkv-segment button[aria-pressed=true]{background:var(--dsw-alias-settings-card-fill);color:var(--dsw-alias-label-primary);box-shadow:0 0 0 .5px var(--dsw-alias-border-l3)}
.rwkv-list{display:flex;flex-direction:column;gap:4px}
.rwkv-option{box-sizing:border-box;display:flex;align-items:center;gap:8px;min-height:36px;padding:0 6px 0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;text-align:left}
button.rwkv-option{cursor:pointer;padding-right:10px}
.rwkv-option[aria-pressed=true]{border-color:var(--dsw-alias-state-business-primary)}
.rwkv-option-main{display:flex;align-items:center;gap:8px;flex:1;min-width:0;height:34px;padding:0;border:none;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.rwkv-option-main:disabled,button.rwkv-option:disabled{cursor:default}
.rwkv-option-name{font-size:14px;line-height:22px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rwkv-option-meta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.rwkv-option-state{margin-left:auto;flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-state-business-primary)}
.rwkv-upload{display:flex;flex-direction:column;gap:6px;padding-top:4px}
.rwkv-upload-row{display:flex;align-items:center;gap:8px}
@container (max-width:560px){.rwkv-grid,.rwkv-grid3{grid-template-columns:minmax(0,1fr)}}
.rwkv-developer-head{width:100%;padding:0;border:none;background:transparent;font:inherit;color:inherit;text-align:left;cursor:pointer}
.rwkv-chevron{flex:none;width:5px;height:5px;margin:0 2px;border-right:1.5px solid var(--dsw-alias-label-secondary);border-bottom:1.5px solid var(--dsw-alias-label-secondary);transform:rotate(-45deg) translate(-1px,-1px);transition:transform 120ms ease}
.rwkv-developer-head[aria-expanded=true] .rwkv-chevron{transform:rotate(45deg) translate(-1px,-1px)}
.rwkv-developer-body{display:flex;flex-direction:column;gap:12px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l2)}
.rwkv-toggle{align-items:flex-start}
.rwkv-toggle input{margin-top:4px}
.rwkv-toggle-hint{display:block}
.rwkv-dir{display:flex;gap:8px;align-items:center}
.rwkv-dir .rwkv-btn{flex:none;white-space:nowrap}
.rwkv-session-meta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.rwkv-block-head .rwkv-actions .rwkv-btn{white-space:nowrap}
.rwkv-actions{display:inline-flex;gap:6px;align-items:center}
.rwkv-stats{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform)}
.rwkv-stats-head{display:flex;flex-wrap:wrap;gap:6px 16px;align-items:baseline}
.rwkv-stat{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.rwkv-stat b{font-size:16px;margin-right:4px;color:var(--dsw-alias-label-primary)}
.rwkv-counts{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.rwkv-count{display:inline-flex;gap:4px;align-items:baseline;padding:1px 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px}
.rwkv-session-toggle{cursor:pointer}
.rwkv-sessions{list-style:none;margin:0;padding:0 2px 0 0;display:flex;flex-direction:column;gap:6px;max-height:440px;overflow-y:auto}
.rwkv-session{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);padding:6px 10px}
.rwkv-session-head{display:flex;gap:8px;align-items:center}
.rwkv-session-title{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0;border:none;background:transparent;padding:0;text-align:left;font:inherit;color:inherit;cursor:pointer}
.rwkv-session-task{font-size:13px;line-height:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rwkv-session-body{display:flex;flex-direction:column;gap:8px;padding:8px 0 4px}
.rwkv-session-body .rl-ledger{height:340px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}
/* RWKV trace ledger, after DSH's Trajectory view (ui-trajectory TrajectoryTable / Toolbar). */
.rl-root{isolation:isolate;display:flex;flex-direction:column;height:100%;min-height:0;width:100%;box-sizing:border-box;overflow:hidden;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}
.rl-toolbar{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;box-sizing:border-box;min-height:32px;padding:4px 6px;border-bottom:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rl-toggles{display:flex;flex-wrap:wrap;align-items:center;gap:2px}
.rl-toggle{display:inline-flex;align-items:center;height:20px;padding:0 7px;gap:4px;border:0;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-tertiary);background:transparent;cursor:pointer;font:var(--dsw-font-xxs-12)}
.rl-toggle:hover,.rl-toggle[aria-pressed=true]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.rl-summary{margin-left:auto;padding-right:4px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rl-notice{flex:none;margin:0;padding:6px 12px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);border-bottom:.5px solid var(--dsw-alias-border-l1)}
.rl-ledger{position:relative;flex:1;min-height:0;overflow:hidden;display:flex}
.rl-root .rl-ledger{--rl-bottom:calc(var(--dsh-composer-height,152px) + 16px)}
.rl-scroll{flex:1;min-width:0;overflow-y:auto;overflow-x:hidden;padding-bottom:var(--rl-bottom,0px)}
.rl-table{width:100%;table-layout:fixed;border-spacing:0;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12)}
.rl-event-col{width:96px}
.rl-ctx-col{width:64px}
.rl-ctx-cell{text-align:right;padding-left:4px!important;padding-right:10px!important}
.rl-ctx{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:42px;height:19px;padding:0 6px;border-radius:999px;font:600 10px/16px var(--ds-font-family-code,ui-monospace,monospace);white-space:nowrap}
.rl-ctx-green{color:var(--dsw-alias-state-success-primary,#15803d);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 14%,var(--dsw-alias-bg-layer-1))}
.rl-ctx-blue{color:var(--dsw-alias-state-business-primary,#1d4ed8);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 14%,var(--dsw-alias-bg-layer-1))}
.rl-ctx-yellow{color:var(--dsw-alias-state-warn-label,#b45309);background:var(--dsw-alias-state-warn-tertiary,color-mix(in srgb,#f59e0b 18%,var(--dsw-alias-bg-layer-1)))}
.rl-ctx-red{color:var(--dsw-alias-state-error-primary,#dc2626);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 14%,var(--dsw-alias-bg-layer-1))}
.rl-fold-row td{height:26px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 5%,var(--dsw-alias-bg-layer-1));border-bottom:.5px dashed var(--dsw-alias-border-l2)}
.rl-rail-fold{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 55%,var(--dsw-alias-bg-layer-1))}
.rl-tone-fold{color:var(--dsw-alias-state-business-primary,#1d4ed8);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#3b82f6) 14%,var(--dsw-alias-bg-layer-1))}
.rl-fold-text{font-size:12px;line-height:18px}
.rl-fold-icon{flex:none;color:var(--dsw-alias-state-business-primary,#1d4ed8)}
.rl-fold-badge{font-weight:500;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.rl-fold-range{font:500 11px/16px var(--ds-font-family-code,ui-monospace,monospace);color:var(--dsw-alias-label-primary);white-space:nowrap}
.rwkv-chat-fold{display:flex;align-items:center;gap:6px;margin:4px 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);user-select:none}
.rwkv-chat-fold-icon{flex:none;color:var(--dsw-alias-label-tertiary)}
.rwkv-chat-fold-label{flex:none;color:var(--dsw-alias-label-tertiary)}
.rwkv-chat-fold-sep{flex:none;color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-tertiary))}
.rwkv-chat-fold-detail{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary)}
.rl-table td{box-sizing:border-box;height:30px;padding:0 8px;overflow:hidden;border-bottom:.5px solid var(--dsw-alias-border-l1);white-space:nowrap;text-overflow:ellipsis}
.rl-table tr{outline:none;transition:background-color 120ms}
.rl-table tr:not(.rl-step-row){cursor:pointer}
.rl-table tr:not(.rl-step-row):hover{background:var(--dsw-alias-interactive-bg-hover)}
.rl-table tr[data-selected=true]{background:var(--dsw-alias-interactive-bg-active)}
.rl-table tr:focus-visible{box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary)}
.rl-table tr[data-turn-start=true]:not(:first-child) td{border-top:1.5px solid var(--dsw-alias-border-l1)}
.rl-event{position:relative;overflow:visible!important;padding-left:36px!important;padding-right:4px!important;text-align:right}
.rl-rail{position:absolute;left:0;top:-1px;bottom:-1px;width:2px;background:color-mix(in srgb,var(--dsw-static-blue-500,#3b82f6) 22%,var(--dsw-alias-bg-layer-1))}
.rl-rail-touched{background:color-mix(in srgb,var(--dsw-alias-state-warn-label,#d9822b) 45%,var(--dsw-alias-bg-layer-1))}
.rl-rail-error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,var(--dsw-alias-bg-layer-1))}
.rl-turn-label{position:absolute;top:0;left:0;padding:1px 5px;border-radius:0 0 2px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-module-platform);font:8px/10px var(--ds-font-family-code,ui-monospace,monospace);white-space:nowrap}
.rl-tag{display:inline-flex;align-items:center;box-sizing:border-box;height:19px;padding:0 5px;border-radius:var(--dsw-radius-xs);font-size:10px;line-height:16px;font-weight:650;letter-spacing:.035em;white-space:nowrap}
.rl-tone-clean{color:color-mix(in srgb,var(--dsw-alias-brand-primary-new-colorprimary-new-color) 60%,var(--dsw-alias-state-error-secondary));background:color-mix(in srgb,color-mix(in srgb,var(--dsw-alias-brand-primary-new-colorprimary-new-color) 55%,var(--dsw-alias-state-error-secondary)) 15%,var(--dsw-alias-bg-layer-1))}
.rl-tone-touched{color:var(--dsw-alias-state-warn-label);background:var(--dsw-alias-state-warn-tertiary)}
.rl-tone-error{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,var(--dsw-alias-bg-layer-1))}
.rl-tone-neutral{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-module-platform)}
.rl-content{padding-left:4px!important}
.rl-content-inner{display:flex;align-items:center;gap:6px;min-width:0}
.rl-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rl-dim{color:var(--dsw-alias-label-tertiary)}
.rl-call-name{color:var(--dsw-alias-label-primary);font:400 12px/18px Menlo,Consolas,'Liberation Mono','PingFang SC',monospace}
.rl-call-payload{margin-left:7px;color:var(--dsw-alias-label-secondary);font:400 12px/18px var(--ds-font-family-code,ui-monospace,monospace)}
.rl-chips{display:inline-flex;flex-wrap:wrap;gap:4px}
.rl-chip{flex:none;padding:0 5px;border-radius:var(--dsw-radius-xs);font-size:10px;line-height:16px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-module-platform);white-space:nowrap}
.rl-chip-warn{color:var(--dsw-alias-state-warn-label);background:var(--dsw-alias-state-warn-tertiary)}
.rl-cut{flex:none;padding:0 5px;border-radius:var(--dsw-radius-xs);font-size:10px;line-height:16px;color:var(--dsw-alias-brand-primary-new-colorprimary-new-color);background:color-mix(in srgb,var(--dsw-alias-brand-primary-new-colorprimary-new-color) 10%,var(--dsw-alias-bg-module-platform))}
.rl-chip-muted{color:var(--dsw-alias-label-tertiary)}
.rl-step-row td{height:22px;border-bottom:.5px dashed var(--dsw-alias-border-l1)}
.rl-step{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;color:var(--dsw-alias-label-tertiary);font-size:11px}
.rl-step-arrow{flex:none;color:var(--dsw-alias-label-tertiary)}
.rl-change{flex:none;padding:0 4px;border-radius:var(--dsw-radius-xs);font:10px/15px var(--ds-font-family-code,ui-monospace,monospace);color:var(--dsw-alias-state-warn-label);background:var(--dsw-alias-state-warn-tertiary);cursor:default}
.rl-step-note{flex:none}
.rl-change-list{display:flex;flex-direction:column;gap:2px;font:11px/16px var(--ds-font-family-code,ui-monospace,monospace)}
.rl-step code,.rl-kv code{font:11px/16px var(--ds-font-family-code,ui-monospace,monospace);color:var(--dsw-alias-label-secondary)}
.rl-empty{margin:0;padding:16px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.rl-inspector{position:absolute;top:0;right:0;bottom:0;z-index:5;width:min(560px,72%);display:flex;flex-direction:column;box-sizing:border-box;padding-bottom:var(--rl-bottom,0px);border-left:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1));box-shadow:var(--dsw-elevation-panel,-8px 0 24px rgba(0,0,0,.06))}
.rl-inspector-head{flex:none;display:flex;align-items:center;gap:10px;padding:10px 12px 8px 16px}
.rl-inspector-title{flex:1;min-width:0;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rl-icon{width:24px;height:24px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font-size:18px;line-height:1;cursor:pointer}
.rl-icon:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.rl-tabs{flex:none;display:flex;gap:16px;padding:0 16px;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.rl-tabs button{height:32px;padding:0;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xs-13);cursor:pointer}
.rl-tabs button[aria-selected=true]{color:var(--dsw-alias-state-business-primary);border-bottom-color:var(--dsw-alias-state-business-primary)}
.rl-inspector-body{flex:1;min-height:0;overflow:auto;padding:12px 16px;display:flex;flex-direction:column;gap:10px}
.rl-kv{display:grid;grid-template-columns:96px minmax(0,1fr);gap:6px 12px;font:var(--dsw-font-xs-13)}
.rl-kv-key{color:var(--dsw-alias-label-tertiary)}
.rl-kv-value{min-width:0;overflow-wrap:anywhere}
.rl-section-title{font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-secondary);font-weight:500}
.rl-prose{font:var(--dsw-font-xs-13);line-height:20px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap}
.rl-pre{margin:0;padding:8px 10px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);font:12px/18px var(--ds-font-family-code,ui-monospace,monospace);white-space:pre-wrap;word-break:break-word}
.rl-pre-full{flex:1}
/* Right-sidebar live character-level RWKV wire viewer. */
.rw-root{--rw-bg-page:#FFFFFF;--rw-text-primary:#18181B;--rw-text-muted:#71717A;--rw-user-bg:#F4F7FB;--rw-user-border:#D8E3F2;--rw-user-footer:#E8EFF9;--rw-user-accent:#2563EB;--rw-assistant-bg:#FAFAFC;--rw-assistant-border:#E4E4E9;--rw-assistant-footer:#F0F0F5;--rw-assistant-accent:#6D28D9;--rw-think-bg:#FFFBEB;--rw-think-border:#F5DFB0;--rw-think-footer:#FEF3C7;--rw-think-accent:#B45309;--rw-call-bg:#F0FAFC;--rw-call-border:#BEE7F0;--rw-call-footer:#E0F4F8;--rw-call-accent:#0E7490;--rw-resp-bg:#F2FBF6;--rw-resp-border:#C3E8D5;--rw-resp-footer:#E3F5EC;--rw-resp-accent:#047857;--rw-err-bg:#FFF5F5;--rw-err-border:#F8CACA;--rw-err-footer:#FDE8E8;--rw-err-accent:#BE123C;display:flex;flex-direction:column;height:100%;min-height:0;width:100%;box-sizing:border-box;background:var(--rw-bg-page);color:var(--rw-text-primary)}
.rw-toolbar{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;padding:6px 10px;border-bottom:.5px solid var(--dsw-alias-border-l2);background:var(--rw-bg-page)}
.rw-status{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--rw-text-muted)}
.rw-ctx-pill{gap:5px;padding:0 7px}
.rw-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-label-dimmed,#9ca3af)}
.rw-dot-idle{background:currentColor}
.rw-dot-live{background:currentColor;box-shadow:0 0 0 3px color-mix(in srgb,currentColor 25%,transparent);animation:rw-pulse 1.2s ease-in-out infinite}
@keyframes rw-pulse{0%,100%{opacity:1}50%{opacity:.45}}
.rw-controls{display:inline-flex;align-items:center;gap:4px;margin-left:auto;flex-wrap:wrap}
.rw-mode-seg{display:inline-flex;align-items:center;padding:1px;gap:1px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--rw-assistant-footer)}
.rw-mode-btn{height:18px;padding:0 6px;border:0;border-radius:calc(var(--dsw-radius-sm) - 1px);background:transparent;color:var(--rw-text-muted);font:var(--dsw-font-xxs-12);font-size:11px;cursor:pointer;white-space:nowrap}
.rw-mode-btn:hover{color:var(--rw-text-primary)}
.rw-mode-btn[aria-pressed=true]{background:var(--rw-bg-page);color:var(--rw-text-primary);box-shadow:0 1px 2px rgba(0,0,0,.06)}
.rw-legend{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;padding:5px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--rw-bg-page)}
.rw-swatch{display:inline-flex;align-items:center;gap:5px;font:500 11px/16px var(--ds-font-family-code,ui-monospace,monospace);color:var(--rw-text-muted)}
.rw-swatch::before{content:'';width:6px;height:6px;border-radius:50%;flex:none;background:var(--rw-dot-color,var(--rw-text-muted))}
.rw-swatch-user{--rw-dot-color:var(--rw-user-accent)}
.rw-swatch-assistant{--rw-dot-color:var(--rw-assistant-accent)}
.rw-swatch-think{--rw-dot-color:var(--rw-think-accent)}
.rw-swatch-call{--rw-dot-color:var(--rw-call-accent)}
.rw-swatch-result{--rw-dot-color:var(--rw-resp-accent)}
.rw-swatch-error{--rw-dot-color:var(--rw-err-accent)}
.rw-swatch-folded{--rw-dot-color:var(--rw-text-muted)}
.rw-empty{flex:1;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--rw-bg-page)}
.rw-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;scrollbar-gutter:stable;padding:10px 12px 24px;background:var(--rw-bg-page)}
.rw-blocks{display:flex;flex-direction:column;gap:10px;font:12px/1.6 var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);color:var(--rw-text-primary)}
.rw-card{position:relative;box-sizing:border-box;width:100%;overflow:clip;border-radius:var(--dsw-radius-md);border:1px solid var(--rw-assistant-border);background:var(--rw-assistant-bg);transition:border-color 120ms ease}
.rw-card-content{padding:9px 11px}
.rw-card-system{--rw-card-footer:var(--rw-assistant-footer);--rw-card-border:var(--rw-assistant-border);--rw-card-accent:var(--rw-text-muted);background:var(--rw-assistant-bg);border-color:var(--rw-assistant-border)}
.rw-system-collapsed{display:flex;align-items:center;gap:6px;padding:9px 11px;color:var(--rw-text-muted)}
.rw-system-preview{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.rw-card-user{--rw-card-footer:var(--rw-user-footer);--rw-card-border:var(--rw-user-border);--rw-card-accent:var(--rw-user-accent);background:var(--rw-user-bg);border-color:var(--rw-user-border)}
.rw-card-assistant{--rw-card-footer:var(--rw-assistant-footer);--rw-card-border:var(--rw-assistant-border);--rw-card-accent:var(--rw-assistant-accent);background:var(--rw-assistant-bg);border-color:var(--rw-assistant-border)}
.rw-card-tool{--rw-card-footer:var(--rw-resp-footer);--rw-card-border:var(--rw-resp-border);--rw-card-accent:var(--rw-resp-accent);background:var(--rw-resp-bg);border-color:var(--rw-resp-border)}
.rw-card-error{--rw-card-footer:var(--rw-err-footer);--rw-card-border:var(--rw-err-border);--rw-card-accent:var(--rw-err-accent);background:var(--rw-err-bg);border-color:var(--rw-err-border)}
.rw-card-folded{--rw-card-footer:var(--rw-assistant-footer);--rw-card-border:var(--rw-assistant-border);--rw-card-accent:var(--rw-text-muted);background:var(--rw-assistant-bg);border:1px dashed var(--rw-assistant-border)}
.rw-card-other{--rw-card-footer:var(--rw-assistant-footer);--rw-card-border:var(--rw-assistant-border);--rw-card-accent:var(--rw-text-muted);background:var(--rw-assistant-bg)}
.rw-card-body{white-space:pre-wrap;word-break:break-word}
.rw-card-tok{flex:none;display:inline-flex;align-items:center;gap:3px;padding:2px 6px;border:none;border-radius:var(--dsw-radius-xs);background:var(--rw-card-footer,var(--rw-assistant-footer));color:var(--rw-card-accent,var(--rw-text-muted));font:500 10px/14px var(--ds-font-family-code,ui-monospace,monospace);white-space:nowrap;user-select:none}
.rw-card-tok-btn{cursor:pointer;background:color-mix(in srgb,var(--rw-card-footer,var(--rw-assistant-footer)) 78%,transparent);border:.5px solid color-mix(in srgb,var(--rw-card-border,var(--rw-assistant-border)) 85%,transparent);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);transition:background-color 120ms ease,border-color 120ms ease}
.rw-card-tok-btn:hover{background:var(--rw-card-footer,var(--rw-assistant-footer));border-color:color-mix(in srgb,var(--rw-card-accent,var(--rw-text-muted)) 40%,var(--rw-card-border,var(--rw-assistant-border)))}
.rw-card-tok-float{float:right;margin:0 0 4px 10px}
.rw-card-tok-sticky{position:sticky;top:8px;z-index:2;float:right;margin:0 0 4px 10px;box-shadow:0 1px 4px rgba(0,0,0,.06)}
.rw-tok-chevron{flex:none;transition:transform 140ms ease}
.rw-tok-chevron-open{transform:rotate(180deg)}
.rw-card-hardcut{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:5;overflow:hidden;color:var(--rw-text-muted)}
.rw-span-plain{color:var(--rw-text-primary)}
.rw-span-label{font-weight:700;color:var(--rw-card-accent,var(--rw-text-primary));margin-right:4px}
.rw-span-think{background:var(--rw-think-bg);padding:1px 4px;margin-right:4px;border-radius:4px;box-shadow:inset 0 0 0 .5px var(--rw-think-border);box-decoration-break:clone;-webkit-box-decoration-break:clone}
.rw-span-think-past{background:var(--rw-think-bg);color:var(--rw-text-muted);opacity:.72;padding:1px 4px;margin-right:4px;border-radius:4px;box-decoration-break:clone;-webkit-box-decoration-break:clone}
.rw-span-think-empty{background:var(--rw-assistant-footer);color:var(--rw-text-muted);padding:1px 4px;margin-right:4px;border-radius:4px}
.rw-span-tool-call{background:var(--rw-call-bg);border-radius:3px;box-shadow:inset 0 0 0 .5px var(--rw-call-border);box-decoration-break:clone;-webkit-box-decoration-break:clone}
.rw-span-tool-result{background:transparent}
.rw-span-tool-error{background:transparent;color:var(--rw-err-accent)}
.rw-span-folded{color:var(--rw-text-muted)}
.rw-cursor{display:inline-block;margin-left:1px;color:var(--rw-user-accent);animation:rw-blink .9s step-end infinite}
@keyframes rw-blink{0%,100%{opacity:1}50%{opacity:0}}
`;
function mountStyles() {
  if (typeof document === "undefined") return () => {
  };
  const id = "dsh-rwkv-plugin-styles";
  document.getElementById(id)?.remove();
  const tag = document.createElement("style");
  tag.id = id;
  tag.dataset.plugin = "dsh-rwkv-plugin";
  tag.textContent = CSS;
  document.head.appendChild(tag);
  return () => tag.remove();
}

// src/client/index.tsx
var NAMESPACE = "rwkv-llm";
var inject = ["slots", "configForms", "remote", "remote.settings"];
function apply(ctx) {
  const services = ctx;
  const explainFor = (form) => async (field, value) => {
    const mutate = services.remote?.settings?.mutate;
    if (mutate === void 0) return "";
    try {
      const result = await mutate.call(services.remote.settings, NAMESPACE, [{ op: "set", path: [field], value }], form.getSnapshot().revision);
      return result.ok ? "" : result.error?.message ?? result.error?.code ?? "";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  ctx.effect(() => mountStyles(), "rwkv-llm: settings styles");
  ctx.effect(() => services.configForms.whileServed([NAMESPACE], () => {
    const form = services.configForms.get(NAMESPACE);
    const explain = explainFor(form);
    return services.slots.inject("settings.section", () => services.slots.register({
      name: "settings.section",
      id: "rwkv",
      order: 15,
      label: () => "RWKV Agent",
      inject: () => ({ form, explain })
    }, RwkvSettings));
  }), "rwkv-llm: settings section");
  ctx.effect(() => services.configForms.whileServed([NAMESPACE], () => services.slots.inject("conversation.view", () => services.slots.register({
    name: "conversation.view",
    id: "rwkv-trace",
    order: 45,
    label: () => "RWKV",
    inject: (sessionId) => ({ session: String(sessionId) })
  }, RwkvTraceView))), "rwkv-llm: trace view");
  const injectFn = ctx.inject;
  injectFn?.call(ctx, ["uiConversation"], (subCtx) => {
    const uiConv = subCtx.uiConversation;
    const dispose = uiConv?.events?.register?.(rwkvFoldDefinition);
    if (typeof dispose === "function") subCtx.effect(() => dispose, "rwkv-llm: chat fold definition");
    subCtx.effect(() => services.slots.inject("conversation.chat.node", () => services.slots.register({
      name: "conversation.chat.node",
      key: CONTEXT_FOLD_NODE_KEY
    }, RwkvFoldNodeView)), "rwkv-llm: chat fold node");
  });
  injectFn?.call(ctx, ["sidebarRightTabs"], (subCtx) => {
    const tabs = subCtx.sidebarRightTabs;
    const dispose = tabs?.register?.({
      id: WIRE_TAB_ID,
      kind: WIRE_TAB_ID,
      title: () => "RWKV \u5B9E\u65F6\u4E0A\u4E0B\u6587",
      guide: [{
        id: WIRE_TAB_ID,
        order: 45,
        title: () => "RWKV \u5B9E\u65F6\u4E0A\u4E0B\u6587",
        description: () => "\u67E5\u770B\u6A21\u578B\u539F\u59CB\u4E0A\u4E0B\u6587",
        icon: RwkvWireIcon
      }]
    });
    if (typeof dispose === "function") subCtx.effect(() => dispose, "rwkv-llm: wire tab type");
    subCtx.effect(() => services.slots.inject("sidebar.right.pane.tab", () => services.slots.register({
      name: "sidebar.right.pane.tab",
      key: WIRE_TAB_ID,
      inject: (sessionId) => ({ session: String(sessionId) })
    }, RwkvWirePanel)), "rwkv-llm: wire tab body");
  });
}
return module.exports; } });
//# sourceMappingURL=client.js.map
