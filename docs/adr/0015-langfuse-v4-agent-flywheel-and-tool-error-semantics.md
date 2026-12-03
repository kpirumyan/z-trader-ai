---
id: "ADR-0015"
title: "Langfuse v4 Agent Flywheel and Tool Error Semantics"
status: "accepted"
date: "2026-12-01"
decision-makers:
  - "Product Owner"
  - "Architect Agent"
area: "AI & Observability"
applies_to:
  - ".agents/skills/langfuse"
  - ".agents/hooks"
  - ".agents/tracing"
  - ".agents/memory"
  - ".agents/rules"
  - "AGENTS.md"
enforced_by:
  - ".agents/skills/langfuse/SKILL.md"
  - ".agents/skills/adr/scripts/adr-cli.ts"
  - ".agents/tracing/TOOL_ERROR_SPEC.md"
supersedes: "ADR-0009"
superseded_by: null
---

# ADR-0015: Langfuse v4 Agent Flywheel and Tool Error Semantics

## Context and Problem Statement

Supersedes [ADR-0009](./0009-langfuse-v4-self-improving-agent-flywheel-and-evaluator-architecture.md) (which previously superseded [ADR-0008](./0008-langfuse-native-self-improving-agent-flywheel.md)). Z-Trader is developed under an Autonomous Zero-Code Development model where AI coding agents author, verify, and evolve the codebase against strict modular boundaries ([ADR-0001](./0001-modular-architecture.md), [ADR-0012](./0012-single-owner-boundaries-and-layered-guardrail-pipeline.md), historically [ADR-0002](./0002-boundary-enforcement-and-quarantine.md)) and executable ADRs ([ADR-0014](./0014-git-anchored-adr-immutability-and-ci-base-ref-enforcement.md), historically [ADR-0000](./0000-executable-adr-governance.md)). Because LLM coding agents do not retain state across sessions, engineering improvements only compound if execution trajectories, failure modes, and quality signals are systematically captured, evaluated, and distilled back into repository guardrails and context.

[ADR-0009](./0009-langfuse-v4-self-improving-agent-flywheel-and-evaluator-architecture.md) separated local trajectory ingestion in `.agents/tracing/` from platform scoring in Langfuse v4 Evaluators (`agent-turn-signals` and `user-message-type`), establishing raw Evaluation Context in `agent-turn` metadata (`errorCount`, `failedTools`, `gateSummary`, `terminationReason`, and multi-turn context). However, an empirical audit of all 23 declared Antigravity tools and 693 historical transcripts revealed critical silent-error gaps in how Antigravity logs failures to `transcript.jsonl` / `transcript_full.jsonl`:

1. **`run_command` silent failures in `status: "DONE"`**: Failed shell commands (non-zero exit codes such as missing `rg`, syntax errors, or failing checks) and pre-execution sandbox errors (`Command failed to run: ...`) are logged as `type: "GENERIC"`, `status: "DONE"`, with **no `error` field**. Because `.agents/tracing/parser/turn-builder.ts` only checked `status === "ERROR" || Boolean(error)`, both `tool_error_count` and `gateSummary` / `gate_outcome` silently missed failed commands and failed verification gates.
2. **Schema validation failures (`status: "INVALID"`)**: Invalid tool arguments and unknown tool names log `status: "INVALID"` rather than `status: "ERROR"`, relying only implicitly on the presence of `error`.
3. **Async background task failures in `SYSTEM_MESSAGE`**: Background `run_command` and `run_workflow` invocations leave their original `GENERIC` step permanently in `status: "RUNNING"` and deliver failures later as `SYSTEM_MESSAGE` steps (`status: "DONE"`, no `error`), which the parser emitted as `level: "DEFAULT"` without `statusMessage`.
4. **Out-of-order parallel `GENERIC` steps**: Fast `INVALID` or `ERROR` tool results can be appended to JSONL ahead of slower siblings from the same `PLANNER_RESPONSE`, causing positional pairing to misattribute errors across parallel tool calls.
5. **Ambiguous boundary between tool errors and gate check failures**: Once non-zero `run_command` exits are detected, conflating routine red-green verification failures (`vitest`, `eslint`, `tsc`, `knip`, `adr:check`) with tool invocation/infrastructure errors would pollute `tool_error_count` and duplicate `gate_outcome`.

How should Z-Trader evolve its Langfuse v4 observability, evaluation, and tool-error detection architecture so that `.agents/tracing/` captures all silent, schema, and async failures accurately, keeps `tool_error_count` strictly orthogonal to `gate_outcome`, avoids false positives on benign non-zero exits, and preserves all isolation, Git-authority, and remediation invariants?

## Decision Drivers

- **Clean Separation of Tracing vs. Scoring (Langfuse v4)**: Repository tracing code must record raw facts as structured Evaluation Context on `agent-turn` metadata, while Langfuse Evaluators (Code Evaluators and LLM-as-a-Judge) compute, version, and backfill Scores on the platform.
- **Single Platform Source of Truth**: Eliminate overlapping schemas and glue scripts between tracing, datasets, experiments, Code Evaluators, and LLM-as-a-Judge evaluators.
- **Strict Dev-Time vs. Runtime Isolation**: Dev-time coding agent telemetry must never mix with future runtime in-app AI assistant telemetry in Langfuse or leak dependencies into `src/`.
- **Zero-Latency Agent Execution**: Capturing multi-step agent trajectories, token usage, and subagent graphs must not slow down individual tool calls during active coding sessions.
- **Causal Traceability to Agent Context**: Every trace in Langfuse must record which version of repository rules, skills, and commits governed the agent at execution time.
- **Mechanical-First Remediation & Anti-Context-Bloat**: Insights from failed traces must prioritize deterministic enforcement over endlessly appending prose instructions to `AGENTS.md`.
- **Calibrated Judge Governance & Graduated Autonomy**: LLM-as-a-Judge evaluators must be empirically calibrated on labeled datasets before rule activation, supporting human-approved distillation initially and task-scoped autonomous self-improvement later.
- **Orthogonal Signal Semantics (`tool_error_count` vs. `gate_outcome`)**: Following Langfuse evaluation best practices, each metric must reflect a single actionable failure mode — tool/infrastructure errors must not be conflated with normal red-green verification gate failures, while every failed observation still carries `level: "ERROR"` and `statusMessage` for trace inspection and `gateSummary`.
- **Exact Error Attribution Without False Positives**: Silent `run_command`, schema `INVALID`, and async `SYSTEM_MESSAGE` failures must be detected deterministically and attributed to the exact tool call without masking real failures or falsely flagging benign outputs.

## Decision Outcome

Chosen option: **Langfuse v4 Self-Improving Agent Flywheel with Strict Tracing-vs-Scoring Separation, Orthogonal Tool-vs-Gate Error Semantics (Policy 1B), and Strict `run_command` False-Positive Exclusions (Policy 2A)**, because it retains every dev-time isolation, Promptfoo-retirement, Git-authority, 5-signal taxonomy, evaluation-pyramid, and remediation invariant while closing all empirically observed silent tool-error, async-task, and parallel-attribution gaps.

### 1. Project & Perimeter Isolation (Dev-Time vs. Future Runtime AI)

- **Dedicated Langfuse Projects**: Dev-time agent engineering uses a dedicated Langfuse project configured via `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, and `LANGFUSE_BASE_URL` in `.env.local`. Future in-app AI features inside `src/modules/` must use a separate Langfuse project (`LANGFUSE_APP_*`).
- **Filesystem Quarantine**: All dev-time flywheel scripts, hooks, and experiment runners reside strictly within `.agents/` and never inside `src/`.

### 2. Langfuse-Only Evaluation Stack (Retirement of Promptfoo)

- **Single Evaluation Engine**: Langfuse natively provides observability traces, annotation queues, versioned datasets (`Datasets`), SDK-driven experiment runs (`Experiments`), TypeScript Code Evaluators, and managed `LLM-as-a-Judge` evaluators. Promptfoo (`evals/`) remains retired from the stack to eliminate duplicate dataset definitions, dual UIs, and synchronization glue.

### 3. Authority Boundary Between Git and Langfuse Cloud

- **Git as Sole Authority for Coding Agent Context**: `AGENTS.md`, `.agents/rules/`, `.agents/skills/`, `.agents/memory/`, and `docs/adr/` are stored and edited exclusively in Git so they remain atomic with code branches and readable by Antigravity's local filesystem discovery.
- **Context Version Linking on Traces**: Every exported trace attaches a `version` / `release` identifier (Git commit SHA plus content hash of active `.agents/` customizations) and metadata listing invoked skills and touched `src/modules/*` slices.
- **Langfuse Cloud as Authority for Evaluators, Judges & Datasets**: Code Evaluator definitions, calibrated Judge prompts (via Langfuse Prompt Management), and Golden/Calibration Datasets (versioned via Langfuse Dataset Versions) live natively in Langfuse so live trace failures can be promoted directly into regression items and historical spans can be backfilled.

### 4. Incremental Trajectory Ingestion & Signal Evaluation

- **Tracing in `.agents/tracing/` (Evaluation Context in `metadata`) vs. Scoring in Langfuse Evaluators**:
  - **Repository Tracing Layer (`.agents/hooks/langfuse-stop.ts` & `.agents/tracing/`)**: Incrementally parses new steps from Antigravity's `transcript_full.jsonl` on the `Stop` hook (recursively linking subagent transcripts as `agent` observations) into structured Langfuse traces (`sessionId = conversationId`, root `agent-turn` observation, `generation` observations with token counts and `thinking`, and classified `tool` / `retriever` / `evaluator` / `guardrail` / `event` observations). The exporter **does not invoke the Langfuse Scores API**; instead, it writes all raw execution facts as **Evaluation Context** into `metadata` on the root `agent-turn` span:
    - `terminationReason` (from `Stop` hook `stdin`) and `interrupted` (`true` plus `level: "WARNING"` when `terminationReason === "USER_CANCELED"`),
    - `errorCount` and `failedTools: string[]` (**explicitly refined from ADR-0009 under Policy 1B below**: counts failed `tool` / `retriever` / `agent` observations, failed async background-task events for non-gate commands/workflows, and **gate invocation/runner failures** across the turn and nested subagents, while excluding normal check failures inside `evaluator`/`guardrail` gates),
    - `gateSummary: TurnGateSummary` (`totalRuns`, `firstTryPassed`, `finalPassed`, `retryCount`, `failedGates`) aggregated from child `evaluator` and `guardrail` observations based on `level === "ERROR"`,
    - `hasPreviousTurn`, `previousTurnInput`, and `previousTurnOutput` (for turns with `turnIndex > 1`, with `hasPreviousTurn` propagated as a string attribute via `propagateAttributes` for Langfuse rule filtering).
  - **Platform Scoring Layer (Langfuse Evaluators)**: All quality and behavioral signals are computed inside Langfuse from the root `agent-turn` observation and its `metadata`:
    - **Code Evaluator (`agent-turn-signals`, TypeScript)** running on `observation.name = "agent-turn"`.
    - **LLM-as-a-Judge (`user-message-type`)** running on `observation.name = "agent-turn"` filtered by `metadata.hasPreviousTurn = "true"` (created inactive and activated only after reaching `>= 85%` agreement on calibration dataset `judge-calibration/user-message-type`).
- **Approved Target Signal Set**:
  - `tool_error_occurred` (`BOOLEAN`): `true` / `false` (`errorCount > 0`), with `failedTools` summary in `comment` (Code Evaluator `agent-turn-signals`).
  - `tool_error_count` (`NUMERIC`): integer count of tool/runner failures in the turn including nested subagents under Policy 1B (Code Evaluator `agent-turn-signals`).
  - `gate_outcome` (`CATEGORICAL`): `passed_first_try` | `passed_after_retry` | `failed` derived from `metadata.gateSummary`; omitted (unlabeled) when `gateSummary.totalRuns === 0` (Code Evaluator `agent-turn-signals`).
  - `turn_interrupted` (`BOOLEAN`): `true` / `false` derived from `metadata.interrupted` or `terminationReason === "USER_CANCELED"`, with stop reason in `comment` (Code Evaluator `agent-turn-signals`).
  - `user_message_type` (`CATEGORICAL`): `steering` | `correction` | `repeated_instruction` | `positive_reaction` | `negative_reaction` with brief reasoning in `comment`, evaluated against `input` and `metadata.previousTurnInput` / `metadata.previousTurnOutput` (LLM-as-a-Judge `user-message-type`).

### 5. Tool Error Semantics, False-Positive Policy & Async/Parallel Attribution

Detailed per-tool matrices, regexes, and acceptance test fixtures live in [`.agents/tracing/TOOL_ERROR_SPEC.md`](../../.agents/tracing/TOOL_ERROR_SPEC.md). The governing architectural rules are:

- **Universal `GENERIC` Error Contract**:
  - Any `GENERIC` step with `status === "ERROR"`, `status === "INVALID"`, or a truthy `error` string is an error (`level: "ERROR"` with `statusMessage`).
  - `status === "RUNNING"` (background tasks) and missing paired `GENERIC` steps (e.g., unanswered `ask_question` UI prompts) are **never** errors.
  - Content-based error heuristics MUST NEVER be applied to `DONE` output of tools other than `run_command` (preventing false positives on `read_file`, `manage_task` status queries, `search_web`, `schedule`, and `call_mcp_tool`).
- **Silent `run_command` Error Detection (`status === "DONE"` without `error`)**:
  - Strip Antigravity's truncated-output preamble (`The tool's output was truncated due to being too long...`) and any inner `Created At:`/`Completed At:` headers before inspecting the status line.
  - Flag pre-execution/sandbox runner failures (`Command failed to run: ...`) unconditionally as errors.
  - Flag non-zero exit codes in both current (`Command exited with code <N>.`) and legacy (`The command exited with code <N>.`) formats, including negative exit codes (`N !== 0`), subject to Policy 2A exclusions. Exit code `0` is never flagged even when `stderr` text or output truncation is present.
- **Policy 1B — Orthogonal `tool_error_count` vs. `gate_outcome` Boundary**:
  - **Span severity**: Every failed observation — both standard tools (`tool`, `retriever`, `agent`) and verification gates (`evaluator`, `guardrail`, e.g., `pnpm test:unit`, `pnpm lint`, `pnpm typecheck`, `pnpm depcruise`, `pnpm knip`, `pnpm adr:check`, `pnpm check:fast`) — receives `level: "ERROR"` and a descriptive `statusMessage` so trace trees, Langfuse filters, and `gateSummary` → `gate_outcome` remain accurate.
  - **`errorCount` / `failedTools` inclusion**: Include failures of all `tool`, `retriever`, and `agent` observations, failed async background-task events for non-gate commands/workflows, and **gate invocation/runner failures** (`status: "ERROR"` / `"INVALID"`, `Command failed to run:`, PowerShell `CommandNotFoundException`, or PowerShell `ParserError` such as `&&` in Windows PowerShell 5.1).
  - **`errorCount` / `failedTools` exclusion**: Exclude normal check failures inside an `evaluator` or `guardrail` gate that executed cleanly and exited non-zero because tests, lint, typecheck, boundaries, unused-code, formatting, or ADR checks failed; these are represented exclusively in `gateSummary` → `gate_outcome`.
- **Policy 2A — Strict `run_command` False-Positive Exclusions at `exit code === 1`**:
  - Exclude from errors (`level: "DEFAULT"`) **only**:
    1. Search commands (`rg`, `grep`, `git grep`, `findstr`, `Select-String`) exiting with `code === 1` **and** strictly empty command output (`No output from the command.` or empty `Stdout:` + `Stderr:`). Non-empty error output (`CommandNotFoundException`, `fatal:`, `ParserError`) remains an error.
    2. Diff commands (`git diff --exit-code`, `git diff --no-index`, `diff`) exiting with `code === 1` with normal diff output and no error prefixes (`fatal:`, `error:`, `CommandNotFoundException`, `ParserError`).
  - Do **not** mask `curl.exe -s` (`code === 1`, empty output) or PowerShell probes using `-ErrorAction SilentlyContinue` (`Get-Command`, `Get-Process`, `Get-ChildItem`).
- **Async Background Task Failure Handling in `SYSTEM_MESSAGE`**:
  - `Task id "..." failed with result:` (e.g., async `run_workflow` syntax/runtime failures) MUST emit the `event` observation with `level: "ERROR"`, `statusMessage`, and increment `errorCount` / `failedTools`.
  - `Task id "..." finished with result:` MUST evaluate the command payload using the same `run_command` truncation, exit-code, Policy 2A, and Policy 1B rules (correlating `taskId` back to the originating command when available).
  - `Task id "..." was canceled with result:` MUST remain non-error (`level: "DEFAULT"`).
  - `.agents/tracing/observations.ts` MUST forward `statusMessage` for `type: "event"` observations alongside `level`.
- **Parallel `tool_calls` ↔ `GENERIC` Pairing by `step_index`**:
  - Match `PLANNER_RESPONSE.tool_calls[tcIdx]` to `GENERIC` steps using `step_index === planner.step_index + 1 + tcIdx` (with JSONL positional order used only as a fallback) so fast out-of-order `INVALID`/`ERROR` completions never shift sibling tool results.

### 6. Three-Tier Evaluation Pyramid

1. **Tier 1 — Online Session Radar (100% of Dev Sessions)**: Continuous passive tracing and platform-side evaluator scoring (`agent-turn-signals` and `user-message-type`) across all daily coding sessions.
2. **Tier 2 — Targeted Decision Datasets (Micro-Evals in Langfuse Datasets)**: Failing decision points extracted from Tier 1 traces (e.g., skill selection, ADR lookup, module boundary planning, judge calibration) are added to Langfuse Datasets and executed via the Langfuse Experiments SDK to validate rule, prompt, or skill edits in seconds.
3. **Tier 3 — End-to-End Sandbox Benchmarks**: Full task runs in isolated git worktrees gated by `pnpm check:fast`, reserved for comparing major model upgrades.

### 7. Remediation Hierarchy & Graduated Autonomy

- **Strict Remediation Order**: When triaging failure patterns in Langfuse, fixes must be applied at the highest deterministic layer possible:
  1. **Mechanical Gate** (`eslint`, `depcruise`, `knip`, `adr:check`, unit/E2E test)
  2. **Architectural Decision Record** (`docs/adr/`)
  3. **Modular Skill / Lifecycle Hook** (`.agents/skills/`, `.agents/hooks/`)
  4. **Contextual Rule / Memory** (`.agents/rules/`, `.agents/memory/`, `AGENTS.md`)
- **Context Hygiene**: Any newly added rule or skill modification must demonstrate measurable improvement on Tier 2 datasets or Tier 1 signal rates; stale or uninvoked rules are pruned during periodic reviews.
- **Graduated Autonomy Tiers**:
  - **Supervised Mode (Default / Initial Stage)**: Agents analyze Langfuse traces, curate candidate dataset items, calibrate evaluators, and propose diffs to `.agents/` or `docs/adr/`, requiring explicit human approval before activation.
  - **Task-Scoped Autonomous Mode (Future Stage)**: Enabled selectively per task type, permitting agents to autonomously append regression cases and update bounded `.agents/memory/` or skill refinements verified by passing Langfuse experiments, while keeping `docs/adr/`, mechanical gates, and root `AGENTS.md` human-gated.

## Confirmation and Enforcement

- **ADR Governance Gate (`pnpm adr:check`)**: Validates frontmatter schema, canonical section structure, bidirectional `ADR-0009` <-> `ADR-0015` superseding links, active path existence (including `.agents/tracing/TOOL_ERROR_SPEC.md`), and Git-anchored body immutability (**explicitly updated from ADR-0009's `docs/adr/.adr-lock.json` reference**, which was retired and replaced with Git-anchored immutability in [ADR-0014](./0014-git-anchored-adr-immutability-and-ci-base-ref-enforcement.md)).
- **Tracing Unit Suite (`pnpm test:unit` / `pnpm check:fast`)**: Verifies `.agents/tracing/` metadata enrichment (`terminationReason`, `failedTools`, `gateSummary`, `previousTurnInput`/`previousTurnOutput`, `hasPreviousTurn` propagation) without direct Scores API calls, as well as silent `run_command` error detection, `status: "INVALID"`, Policy 1B gate-vs-tool counting, Policy 2A false-positive exclusions, async `SYSTEM_MESSAGE` failure handling, `event` `statusMessage` emission, and `step_index`-based parallel pairing against [`.agents/tracing/TOOL_ERROR_SPEC.md`](../../.agents/tracing/TOOL_ERROR_SPEC.md).
- **Langfuse Self-Audit & Evaluator Verification (`.agents/skills/langfuse/SKILL.md`)**: Requires verifying exported traces, Code Evaluator backfill/online runs, and LLM-as-a-Judge calibration accuracy (`>= 85%`) via `langfuse-cli` and Langfuse Experiments SDK.

## Consequences

### Positive

- Decouples local transcript ingestion from scoring logic, allowing Score definitions, comments, and categorical mappings to evolve and backfill directly in Langfuse without modifying or re-running `.agents/hooks/langfuse-stop.ts`.
- Eliminates ambiguous or noisy ad-hoc score names (`gate_first_try_pass`, `gate_retry_count`, `user_correction`) in favor of a cohesive 5-signal taxonomy (`tool_error_occurred`, `tool_error_count`, `gate_outcome`, `turn_interrupted`, `user_message_type`) aligned with Langfuse v4 Evaluators.
- Captures accurate user cancellation signals via `Stop`-hook `terminationReason` (`USER_CANCELED`) and multi-turn conversational context (`previousTurnInput`/`previousTurnOutput`) on `agent-turn` spans.
- Preserves full dev-time vs. runtime isolation, Git authority over agent instructions, and mechanical-first remediation discipline.
- Eliminates silent error loss on `run_command` non-zero exits, sandbox launch failures, `INVALID` tool calls, and async `SYSTEM_MESSAGE` task failures, restoring accuracy of both `tool_error_count` and `gate_outcome`.
- Keeps `tool_error_count` and `gate_outcome` cleanly orthogonal under Policy 1B while avoiding false-positive noise on benign search/diff exit code `1` under Policy 2A and preventing cross-tool error misattribution on parallel calls.

### Negative

- Requires keeping the metadata schema in `.agents/tracing/` synchronized with the field names expected by Langfuse Code Evaluator `agent-turn-signals` and LLM-as-a-Judge `user-message-type` variable mappings.
- Relies on Langfuse Evaluator availability and a configured project LLM Connection for running `user-message-type` online scoring, mitigated by non-blocking fail-open behavior in the `Stop` hook and inactive-first judge calibration.
- Couples `.agents/tracing/` `run_command` and `SYSTEM_MESSAGE` error detection to Antigravity's log envelope strings (`Command exited with code`, `The command exited with code`, `Command failed to run:`, `Task id "..." failed/finished/was canceled with result:`), requiring updates if Antigravity changes those templates.
- Under Policy 1B, an `agent-turn` trace can contain a child `evaluator` or `guardrail` observation with `level: "ERROR"` while reporting `metadata.errorCount: 0` (the gate failure is tracked in `metadata.gateSummary` / `gate_outcome` instead of `failedTools`).
- Non-terminating PowerShell errors followed by a succeeding statement (`exit code 0`) and MCP servers returning soft failures with `isError: false` remain uncatchable by design to avoid heuristic false positives.

## Rejected Alternatives

- **Exporter-Side Score Emission in `.agents/tracing/` (Keeping [ADR-0008](./0008-langfuse-native-self-improving-agent-flywheel.md) §4)**: Rejected because computing and posting Scores inside the `Stop` hook couples scoring rules to repository deploys, prevents zero-code backfills in Langfuse UI, and forces duplicate client/auth handling outside the platform's native Evaluator engine.
- **Dedicated `model_switched` Score**: Rejected because IDE model switches frequently reflect quota management or intentional planning-to-coding transitions rather than quality failures; model changes remain recorded as `settings:model-change` events and `model` attributes on `generation` observations for grouping Scores.
- **Deferred `git blame` Commit Survival Tracking (`commit_survived_unreverted`)**: Rejected because correlating future Git commits back to historical `traceId` values adds high operational complexity for marginal gain over immediate `gate_outcome` and `user_message_type` signals.
- **Dual-Stack Langfuse + Promptfoo (`evals/`) & `PostToolUse` Streaming**: Rejected because running Promptfoo alongside Langfuse creates duplicate dataset schemas, dual UIs, and sync glue, while streaming telemetry synchronously on `PostToolUse` hooks adds execution latency to every tool call compared to incremental `Stop`-hook transcript ingestion.
- **Counting Normal Gate Check Failures Inside `errorCount` / `tool_error_count` (Alternative 1A)**: Rejected because mixing expected TDD/verification check failures (`vitest`, `eslint`, `tsc`, `knip`, `adr:check`) into `tool_error_count` conflates unrelated failure modes and duplicates what `gate_outcome` already measures.
- **Masking PowerShell `-ErrorAction SilentlyContinue` Probes or Blanketing Empty-Output `code 1` Exits (Alternative 2B)**: Rejected because blanket empty-output exclusions would mask real network/sandbox errors (such as `curl.exe -s` returning code `1` with no output), and excluding `-ErrorAction SilentlyContinue` probes (`Get-Command`, `Get-Process`, `Get-ChildItem`) can hide real `Access is denied` failures.
- **Generic Regex Error Scanning on `DONE` Output of Non-`run_command` Tools**: Rejected because empirical auditing of all 23 declared tools across 693 transcripts confirmed zero silent `DONE` errors outside `run_command`, while tools such as `read_file`, `manage_task` (`Action: "status"`), `search_web`, `schedule`, and `call_mcp_tool` legitimately emit `"ERROR"` or `"Error"` text inside successful `DONE` payloads.
