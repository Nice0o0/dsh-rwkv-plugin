# Thinking Management & Agent Harness Notes (RWKV-7 G1N)

> 中文版：[thinking-and-harness-guide.md](thinking-and-harness-guide.md)

## Overview

When wiring a reasoning model into a Coding Agent, three practical engineering questions come up immediately: how to handle past thinking blocks (`<think>...</think>`) in the context, how to design the code editing tool, and what sampling settings to use.

We ran controlled evaluations on the base, untuned **RWKV-7 G1N 7.2B** model across 240 tool-use tasks covering code edits, debugging, terminal operations, data queries, and multi-turn workflows. Here are the takeaways that held up reliably across runs:

- **Thinking history management**: Neither clearing past thinking every step nor keeping everything unbounded works best. Keeping the start and end of each past thinking block (omitting the middle) within a total cap of **130–160 tokens**, while preserving the final thinking block across multi-turn folds, delivered **+24% to +28%** higher scores than clearing history and ran noticeably faster than keeping full thoughts.
- **Code editing & sampling**: Snippet-based tolerant replacement (with pre-write syntax checks and read-before-edit guards) clearly outperformed line-number editing and line hashes; moderate temperature (`0.35`) with gentle decaying repetition penalties (`0.996`) kept tool calls accurate without falling into repetition loops.

---

## 1. Thinking History: Three Key Observations

### 1.1 Comparing Past-Thinking Policies

All variants below were evaluated over 3 full passes (720 trials each) on the same model, task set, and environment:

| Past-thinking policy | Score vs. default empty | Wall time | Practical behavior |
|---|---:|---:|---|
| **Default: clear every step to `<think></think>`** | Baseline (`0%`) | `1.0×` | Saves context, but the model stops thinking after 2 steps; weak on multi-turn tasks |
| **Keep full thinking, no cap** | `+13%` | `1.85×` | Better accuracy, but thoughts grow longer and longer; nearly 2× slower |
| **Cap too tightly (~64 tokens total)** | `+11%` | `1.33×` | Cuts off key reasoning before code edits; increases forgotten reads and retries |
| **Keep start & end, omit middle (~130 tokens total) + keep across turns** | **`+28%`** | **`1.4×`** | All 8 task categories improved; ~25% faster than keeping full thinking |
| **Same, aligned to exact token boundaries (160 tokens total)** | **`+24%`** | `1.7×` | Zero crashes, strong multi-turn recovery, never splits multi-byte characters or emoji |

> Note: `64 / 130 / 160 tokens` refers to the **total cap per past thinking block** (not 160 tokens on each side). We keep roughly the first 60% and last 40% joined by ` ... `, so the combined length never exceeds the cap.

### 1.2 Where "Adaptive Thinking" Actually Comes From

When testing reasoning models in an agent loop, it is common to see the model sometimes skip thinking and sometimes write long reasoning—making it look as if the model is deciding on its own whether a step is hard enough to think about. Inspecting over 20,000 decision steps showed two very different mechanisms at work:

1. **Whether the model thinks at all is largely driven by imitating the preceding context**
   The model closely mirrors the pattern of earlier assistant turns in the prompt. Three concrete prompt examples make this clear:

   **Case A: Earlier thoughts were cleared → stops thinking after two steps**
   ```text
   User: Check the default value of timeout in app.py and change it to 30.

   Assistant: <think></think><tool_call>{"name":"read","arguments":{"file_path":"app.py"}}</tool_call>

   User: <tool_response>{"ok":true,"tool":"read","result":"DEFAULT_TIMEOUT = 10\n..."}</tool_response>

   User: Use the Tool results above to continue the current task.
   If the evidence is sufficient, answer now. Call another tool only for a specific missing fact.
   Never repeat a successful tool call. Do not repeat the Tool payload.

   Assistant: <think></think><tool_call>{"name":"edit","arguments":{"file_path":"app.py",...}}</tool_call>

   User: <tool_response>{"ok":true,"tool":"edit","result":"ok"}</tool_response>

   User: Use the Tool results above to continue the current task.
   If the evidence is sufficient, answer now. Call another tool only for a specific missing fact.
   Never repeat a successful tool call. Do not repeat the Tool payload.

   Assistant:
   ```
   > Once 1–2 empty `<think></think>` blocks (or omitted `<think>` tags) appear in history, the model locks into zero-thinking behavior on subsequent steps—even with the separate `User:` reminder right after every tool response.

   **Case B: Multi-turn folding clears the prior turn's final thinking → Turn 2 starts off-track**
   ```text
   User: Turn 1: Investigate and fix the port conflict in config.yaml.
   [Modified files in this turn: config.yaml]
   Assistant: <think></think>Unified the conflicting port to use the environment variable.

   User: Turn 2: Also add a unit test covering the port validation logic.

   Assistant:
   ```
   > Our multi-turn folding scheme (like some earlier context-limited harnesses that compress prior turns) originally collapsed Turn 1's tool calls into a short note and cleared the final assistant message's thinking block. Because Turn 2 then opened immediately after an empty `<think></think>`, the model skipped thinking on roughly **80%** of Turn 2 first steps, and that behavior carried forward into subsequent steps.

   **Case C: Keep trimmed real thinking in history + preserve across turns → thinks reliably without forced `<think>` prefill**
   ```text
   User: Turn 1: Investigate and fix the port conflict in config.yaml.
   [Modified files in this turn: config.yaml]
   Assistant: <think>Compare the default listen port against environment overrides ... Confirmed the conflict comes from a hardcoded fallback; switched to a shared constant and verified.</think>Unified the conflicting port to use the environment variable.

   User: Turn 2: Also add a unit test covering the port validation logic.

   Assistant: <think>Read the existing test file first to check imports and assertion style for port validation.</think><tool_call>{"name":"read","arguments":{"file_path":"tests/test_config.py"}}</tool_call>

   User: <tool_response>{"ok":true,"tool":"read","result":"def test_default_port():\n..."}</tool_response>

   User: Use the Tool results above to continue the current task.
   If the evidence is sufficient, answer now. Call another tool only for a specific missing fact.
   Never repeat a successful tool call. Do not repeat the Tool payload.

   Assistant: <think>Existing tests use pytest; I can add a boundary test for port conflicts directly.</think><tool_call>{"name":"edit","arguments":{"file_path":"tests/test_config.py",...}}</tool_call>
   ```
   > As long as history consistently contains real, moderately sized thinking blocks, ending the prompt with a bare `Assistant:` (without prefilling `<think>`) still produces real thinking on **99.7%–100%** of steps across 20,000+ decisions—and **99.6%–100%** on Turn 2 first steps.

2. **How long the model thinks really does adapt to action difficulty**
   Once history keeps the model in thinking mode, it naturally allocates different effort to different actions:
   - Simple lookup (`glob` / `read`): typically **20–30 tokens**;
   - Shell commands (`bash`): median around **40 tokens**;
   - Editing existing files (`edit`): expands to ~**60 tokens** (often 150+ tokens on complex edits);
   - Writing new files / final answers (`write` / `final`): expands to **80–90 tokens** (often 200+ tokens for long files—roughly **4–5×** simple file reads).

### 1.3 Why Leaving Past Thinking Uncapped Hurts

When full past thoughts are kept without any cap, a clear snowball effect appears: **whenever one step thinks too long, the next step imitates it and writes long thoughts too**, inflating both context length and latency across the rest of the turn.

Capping each past thinking block to **130–160 tokens** sits right in the sweet spot: it breaks the runaway length loop without cutting away the reasoning needed before complex edits.

---

## 2. Engineering Practices for Thinking Management

### 2.1 Keep the First 60% + Last 40% Within 144–160 Tokens

A concrete before/after example (starting from 350 tokens with a 160-token cap):

```text
Before (350 tokens):
<think>First check the route registry and env-var precedence. config.py line 42 reads PORT, while server.py line 18 sets a default... (200+ tokens of intermediate checking and backtracking) ...Confirmed the fallback overrides config. Changing server.py to read config.PORT fixes it.</think>

After (<= 160 tokens total: ~60% head + ellipsis + ~40% tail):
<think>First check the route registry and env-var precedence. config.py line 42 reads PORT, while server.py line 18 sets a default ... Confirmed the fallback overrides config. Changing server.py to read config.PORT fixes it.</think>
```

Three implementation details matter:
- **Keep start and end, omit the middle**: The start states the goal and initial plan; the end states the final decision. The middle is mostly deliberation and backtracking, so omitting it loses the least useful signal.
- **Align to exact token boundaries instead of raw character slicing**: Raw string slicing can split multi-byte UTF-8 characters (CJK, rare glyphs, emoji), introducing garbage tokens or even crashing some tokenizers on `decode()`. Binary-searching on Unicode code points and snapping to real token boundaries guarantees the output stays strictly within the token budget and is idempotent if truncated again.
- **Prefix-cache trade-off**:
  - Deterministic truncation (each past thinking block is trimmed once and never modified on later steps) **only invalidates the cache of the single most recent call**; all earlier prefix history remains intact.
  - On a well-designed inference backend that caches previous states/prefixes, only that short trimmed tail needs to be recomputed. Paying a tiny one-step recompute to keep thinking length under control is well worth it.

### 2.2 Preserve Prior-Turn Thinking Across Folds (Including Forced Closeouts)

Beyond normal final answers, we hit one subtle edge case that hurt multi-turn scores:

- When the model hits the step limit or gets blocked by a duplicate-call guard, the harness injects a forced closeout instruction ("stop calling tools and give your final answer now"). Models often obey by emitting an empty `<think></think>` followed directly by the answer.
- Leaving that empty block in history caused Turn 2 first-step empty-think rates to rebound from 0% to ~10%, noticeably dragging down multi-turn scores.
- **Fix**: Only when a step ends via **forced closeout** and emits no new thinking, fall back to preserving the reasoning already produced in earlier attempts of that same step. Keep **normal voluntary zero-think answers** and **tool calls** strictly isolated so reasoning from rejected attempts never leaks into history. With this fix in place, Turn 2 empty-think dropped back to **0%** and multi-turn scores jumped **+19%**.

### 2.3 Drop Forced `<think>` Prefill After `Assistant:`

Once past thinking is preserved, ending prompts with bare `Assistant:` matches the score of forced `Assistant: <think` prefill, with fewer over-length cutoffs and unclosed thinking blocks—and it stays compatible with future models trained to skip thinking on trivial steps. Two small UI/harness details keep it clean:
- Buffer the first few streamed characters to detect whether the output opens with `<think>`, routing to the reasoning pane if so and directly to main text otherwise.
- If a single step retries internally due to formatting errors or guards, only stream the first attempt live and settle the final persisted reasoning/text authoritatively from the winning attempt so rejected drafts never leak into history.

---

## 3. Proven Harness Practices: Code Editing & Sampling

### 3.1 Code Editing: Use Tolerant Snippet Replacement, Not Line Numbers or Line Hashes

Testing three common code-editing approaches on RWKV-7 7.2B gave clear results:

- **Avoid line hashes (e.g., `12:a3|` prefixes)**: On base RWKV-7 7.2B weights, recall of random 2-digit hex line hashes was **0%**, and injecting them severely disrupted line-number tracking in the recurrent state (±5-line accuracy dropped from >95% to <2%) while adding hundreds of noisy tokens per file read.
- **Line-number editing trails snippet replacement**: Even with semantic first-line anchor realignment and a 200-line read cap, line-number editing still scored **over 15% lower** than tolerant snippet replacement across the 240-task suite. The model tracks code semantics far more reliably than line counts.
- **Recommended: tolerant snippet replacement (`tolerant`)**
  Keep the standard `old_string -> new_string` interface, and layer graduated fallbacks and safety checks only when exact matching fails:
  1. **Clean up minor mismatches**: Strip accidentally copied `N: ` line-number prefixes from `read` output, tolerate leading/trailing whitespace differences, and re-indent matched blocks to preserve the file's original tabs/spaces.
  2. **Require both start and end anchors**: Allow minor omitted blank lines or inner whitespace differences, but lock both ends of the snippet so sliding windows cannot corrupt the wrong region in long files. If multiple locations match, refuse to guess and return all candidate line numbers.
  3. **Pre-write syntax check**: Run a lightweight syntax check (Python, JS/TS, Go, Shell, JSON, etc.) before writing to disk and reject edits that introduce new syntax errors.
  4. **Read-before-edit guard**: Block edits to files that have not been read—or whose read content has since been folded out of the active context—requiring a fresh read first.
  5. **Repeated unmatched-edit guard (opt-in experimental flag)**: To interrupt loops where a model re-reads an unchanged file and submits the exact same failing `old_string` again (changing only `new_string`), the plugin includes a default-off flag that hashes the file content and failing snippet per session and re-asks for a shorter, unique span (still under experimental validation).

### 3.2 Recommended Sampling Settings

Across greedy decoding, zero-penalty runs, higher temperatures, and penalty sweeps on RWKV-7 7.2B, the most reliable preset is:

| Parameter | Recommended | Why |
|---|---:|---|
| `temperature` | **`0.35`** | Keeps tool JSON and code edits accurate while retaining enough flexibility to avoid getting stuck |
| `top_p` | **`0.85`** | Trims low-probability noise alongside low temperature |
| `top_k` | **`65536`** | Effectively uncapped; let `top_p` shape the tail |
| `presence_penalty` | **`0.5`** | Discourages repetitive phrasing in long thoughts and tool loops |
| `frequency_penalty` | **`0.2`** | Mildly curbs looping without breaking legitimate repeated code tokens/identifiers |
| `penalty_decay` | **`0.996`** | Gradually decays penalties on older tokens so long coding sessions stay coherent |

The main pitfall is straightforward: **do not use greedy decoding (`temperature = 0`) or set repetition penalties to zero on RWKV-7**. Both caused repetition loops to jump **3–4×** and noticeably reduced scores.

We also ran a dedicated 4-arm comparison on top of the recommended thinking-management harness (`160-token` head/tail truncation + cross-turn retention + bare `Assistant:` opening), holding the repetition penalties fixed (`presence = 0.5, frequency = 0.2, decay = 0.996`), to contrast **low-temperature / high-`top_p`** against the classic RWKV **`T = 1.0` / low-`top_p`** recipe (240 tasks × 3 runs each, zero errors):

| Sampling Pair (same penalties) | Unmatched-Edit Guard | Relative Score vs. Default | Wall Time | Observed Behavioral Profile |
|---|---|---:|---:|---|
| **`T = 0.35, top_p = 0.85`** (recommended default) | Off | Baseline (`0%`) | **Fastest (`1.00×`)** | Best overall balance: highest edit execution success rate among pure-sampling runs (`58.1%`), with moderate preamble noise and duplicate blocks |
| **`T = 0.35, top_p = 0.95`** (low-T / high-`top_p`) | Off | Tied (`+1.0%`, n.s.) | `1.12×` | Fewest duplicate blocks and slightly more clean final answers, but the wider `0.95` tail increases pre-tool preamble chatter by ~1/3 |
| **`T = 1.00, top_p = 0.40`** (`T = 1` / low-`top_p`) | Off | Tied (`+0.8%`, n.s.) | `1.09×` | High-confidence steps act nearly greedy, giving the **cleanest wire protocol** (lowest preamble chatter and length cutoffs), but flatter high-entropy steps cause slightly more duplicate blocks, read-before-edit violations, and lower edit execution success (`54.3%`) |
| **`T = 0.35, top_p = 0.85`** + edit guard | On | Slightly higher (`+3.7%`, n.s.) | `1.06×` | Lifts edit execution success to `60.4%` and trims read-before-edit misses by ~20% (kept opt-in) |

Two practical takeaways:
- **Low-T sharpening (`0.35 / 0.85–0.95`) and `T = 1.0` tight nucleus truncation (`1.0 / 0.4`) score identically overall**: paired per-task comparisons are essentially a 1:1 tie. Defaulting to `T = 0.35, top_p = 0.85` gives the fastest runtime and cleanest edit reliability, while teams already standardized on `T = 1.0, top_p = 0.4` can use it safely as long as repetition penalties stay enabled.
- **What actually hurts is high temperature combined with a wide `top_p`**: settings like `T = 0.6, top_p = 0.85` expose the low-probability tail, spiking pre-tool chatter and lowering scores, whereas tightening `top_p` to `0.4` keeps formatting clean even at `T = 1.0`.

### 3.3 Post-Tool `User:` Reminder & Model-Specific Notes

Notice in Cases A and C above that every `<tool_response>` is followed by a separate `User: Use the Tool results above...` message. Separating raw tool output from the action reminder (answer if evidence is sufficient, never repeat a successful call, do not echo the tool payload) is a v1 harness pattern we deliberately kept: on **G1N 7.2B**, removing it, restricting it to failures only, or even merging it into the `<tool_response>` message consistently lowered scores.

Similarly, trimming system-prompt rules (especially safety clauses) or rewriting JSON tool schemas into function signatures lowered G1N's scores. Because these details depend heavily on a model's training format and each team's harness design, treat them as model-specific observations and verify with a small ablation on your own base model.

---

## 4. Two Alignment Takeaways for Model Training

1. **Keep new inference switches opt-in on existing checkpoints; align both sides for the next model**: Past-thinking truncation, multi-turn thinking retention, bare `Assistant:` openings, and edit guards should stay opt-in for already-trained models. When promoting them to the default protocol for a new training run, **enable the exact same format in both trajectory synthesis/training data and the inference harness** so training and inference stay aligned.
2. **To teach true "skip thinking on simple steps, think deeply on hard steps"**: Prompting alone rarely overrides a model's tendency to imitate the formatting of previous steps. A more realistic path is to **deliberately mix zero-thinking lookup steps and reasoning-heavy edit/debug steps inside the same multi-turn training trajectories**, teaching the model to condition thinking on step difficulty rather than on the previous turn's `<think>` tag.
