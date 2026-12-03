import { extractGenericTimingAndBody } from "./timing-extractor.ts";

import type { RawTranscriptStep } from "../types.ts";

const MAX_STATUS_MESSAGE_LENGTH = 200;

const TRUNCATED_OUTPUT_PREAMBLE_REGEX =
  /^The tool's output was truncated due to being too long\.[\s\S]*?Here is a preview with the middle of the output truncated:\r?\n/;

const COMMAND_FAILED_TO_RUN_REGEX = /^Command failed to run:\s*(.+)/;
const COMMAND_EXIT_CODE_REGEX = /^(?:The )?[Cc]ommand exited with code (-?\d+)\./;

const TRAILING_TASK_LOG_LINE_REGEX =
  /\r?\n+(?:Log|Task logs are available at):\s*file:\/\/\/[^\r\n]+\s*$/i;
const NO_OUTPUT_SENTINEL_REGEX = /^No output from the command\.?$/i;

const SYSTEM_TASK_ENVELOPE_REGEX =
  /^(?:\[Message\][^\r\n]*\bcontent=)?Task id "([^"]+)" (was canceled|failed|finished) with result:(?:\r?\n([\s\S]*))?$/;
const BACKGROUND_TASK_ID_REGEX = /task id:\s*([^\s\r\n"]+)/i;
const TASK_STEP_INDEX_REGEX = /(?:^|\/)task-(\d+)$/i;

const SEARCH_BINARIES = new Set(["rg", "grep", "findstr", "select-string"]);
const GIT_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);

const DIFF_ERROR_REGEX =
  /(?:^|\r?\n)(?:fatal:|error:|usage:)|is not recognized as the name of a cmdlet|(?:\+\s*(?:CategoryInfo|FullyQualifiedErrorId)\s*:[^\r\n]*(?:CommandNotFoundException|ParserError))|(?:^|\r?\n)\s*(?:CommandNotFoundException|ParserError)\b/i;

const GATE_INVOCATION_FAILURE_REGEX =
  /is not recognized as the name of a cmdlet|cannot be loaded because running scripts is disabled|(?:^|\r?\n)\s*(?:\+\s*(?:CategoryInfo|FullyQualifiedErrorId)\s*:[^\r\n]*)?(?:CommandNotFoundException|ParserError)\b|The token '&&' is not a valid statement separator/i;

export interface TrackedBackgroundTask {
  rawToolName: string;
  observationName: string;
  commandLine?: string;
  isGate: boolean;
  stepIndex: number;
}

export interface ToolErrorEvaluation {
  isError: boolean;
  countsAsToolError: boolean;
  statusMessage?: string;
}

export interface ParsedSystemTaskEvent extends ToolErrorEvaluation {
  kind: "canceled" | "failed" | "finished";
  taskId: string;
  tracked?: TrackedBackgroundTask;
}

export function extractCommandLineArg(args: Record<string, unknown>): string | undefined {
  for (const key of ["CommandLine", "commandLine", "command"]) {
    const value = args[key];

    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }

  return undefined;
}

export function extractBackgroundTaskId(cleanBody: string): string | undefined {
  const match = cleanBody.match(BACKGROUND_TASK_ID_REGEX);

  return match?.[1]?.trim().toLowerCase() || undefined;
}

export function extractTaskStepIndex(taskId: string): number | undefined {
  const match = taskId.trim().match(TASK_STEP_INDEX_REGEX);

  if (!match?.[1]) {
    return undefined;
  }

  const parsed = Number.parseInt(match[1], 10);

  return Number.isNaN(parsed) ? undefined : parsed;
}

function splitByDelimitersRespectingQuotes(
  input: string,
  predicate: (ch: string, next: string | undefined) => number,
): string[] {
  const parts: string[] = [];
  let current = "";
  let quoteChar: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (quoteChar) {
      if (ch === "\\" && quoteChar === '"' && next !== undefined) {
        current += ch + next;
        i++;
        continue;
      }

      if (ch === quoteChar) {
        quoteChar = null;
      }

      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      current += ch;
      continue;
    }

    const consumed = predicate(ch, next);

    if (consumed > 0) {
      if (current.trim()) {
        parts.push(current.trim());
      }

      current = "";
      i += consumed - 1;
      continue;
    }

    current += ch;
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

function tokenizeCommand(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quoteChar: '"' | "'" | null = null;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    const next = segment[i + 1];

    if (quoteChar) {
      if (ch === "\\" && quoteChar === '"' && next !== undefined) {
        current += next;
        i++;
        continue;
      }

      if (ch === quoteChar) {
        quoteChar = null;
        continue;
      }

      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }

      continue;
    }

    current += ch;
  }

  if (current) {
    tokens.push(current);
  }

  return tokens;
}

function extractEffectiveCommandTokens(commandLine: string): string[] {
  const chainedSegments = splitByDelimitersRespectingQuotes(commandLine, (ch, next) => {
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      return 2;
    }

    if (ch === ";" || ch === "\n" || ch === "\r") {
      return 1;
    }

    return 0;
  });

  const lastSegment = chainedSegments[chainedSegments.length - 1];

  if (!lastSegment) {
    return [];
  }

  const pipelineStages = splitByDelimitersRespectingQuotes(lastSegment, (ch, next) => {
    if (ch === "|" && next !== "|") {
      return 1;
    }

    return 0;
  });

  let finalStage = pipelineStages[pipelineStages.length - 1]?.trim() ?? "";

  while (/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]+)\s+/.test(finalStage)) {
    finalStage = finalStage.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]+)\s+/, "");
  }

  // Strip PowerShell call operator `& ` if present
  finalStage = finalStage.replace(/^&\s+/, "").trim();

  return tokenizeCommand(finalStage);
}

function normalizeBinaryName(rawToken: string): string {
  const baseName = rawToken.split(/[\\/]/).pop() ?? rawToken;

  return baseName.replace(/\.(?:exe|cmd|bat|ps1)$/i, "").toLowerCase();
}

function findGitSubcommand(tokens: string[]): { subcommand: string; argStartIndex: number } | null {
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];

    if (GIT_VALUE_FLAGS.has(token)) {
      i++;
      continue;
    }

    if (token.startsWith("-")) {
      continue;
    }

    return {
      subcommand: token.toLowerCase(),
      argStartIndex: i + 1,
    };
  }

  return null;
}

function classifyBenignExitOneCommand(commandLine: string): "search" | "diff" | null {
  const tokens = extractEffectiveCommandTokens(commandLine);

  if (tokens.length === 0) {
    return null;
  }

  const binary = normalizeBinaryName(tokens[0]);

  if (SEARCH_BINARIES.has(binary)) {
    return "search";
  }

  if (binary === "diff") {
    return "diff";
  }

  if (binary === "git") {
    const gitSub = findGitSubcommand(tokens);

    if (!gitSub) {
      return null;
    }

    if (gitSub.subcommand === "grep") {
      return "search";
    }

    if (gitSub.subcommand === "diff") {
      for (let i = gitSub.argStartIndex; i < tokens.length; i++) {
        const arg = tokens[i];

        if (arg === "--") {
          break;
        }

        if (arg === "--exit-code" || arg === "--no-index") {
          return "diff";
        }
      }
    }
  }

  return null;
}

function stripRunCommandPreambleAndTiming(rawBody: string, fallbackTime: Date): string {
  let normalized = extractGenericTimingAndBody(rawBody, fallbackTime).cleanBody;
  const withoutTruncation = normalized.replace(TRUNCATED_OUTPUT_PREAMBLE_REGEX, "");

  if (withoutTruncation !== normalized) {
    normalized = extractGenericTimingAndBody(withoutTruncation.trimStart(), fallbackTime).cleanBody;
  }

  return normalized;
}

function extractCommandOutput(remainder: string): { outputText: string; isEmptyOutput: boolean } {
  const body = remainder.replace(TRAILING_TASK_LOG_LINE_REGEX, "").trim();

  if (!body || NO_OUTPUT_SENTINEL_REGEX.test(body)) {
    return { outputText: "", isEmptyOutput: true };
  }

  const outputHeaderMatch = body.match(/^(?:Command output|Output):[ \t]*(?:\r?\n|$)([\s\S]*)$/i);

  if (outputHeaderMatch) {
    const inner = outputHeaderMatch[1].trim();

    if (!inner || NO_OUTPUT_SENTINEL_REGEX.test(inner)) {
      return { outputText: "", isEmptyOutput: true };
    }

    return { outputText: inner, isEmptyOutput: false };
  }

  if (/^(?:Stdout|Stderr):/i.test(body)) {
    const withoutHeaders = body.replace(/(?:^|\r?\n)(?:Stdout|Stderr):[ \t]*/gi, "\n").trim();

    if (!withoutHeaders || NO_OUTPUT_SENTINEL_REGEX.test(withoutHeaders)) {
      return { outputText: "", isEmptyOutput: true };
    }

    return { outputText: withoutHeaders, isEmptyOutput: false };
  }

  return { outputText: body, isEmptyOutput: false };
}

function firstMeaningfulOutputLine(outputText: string): string | undefined {
  const nonEmptyLines = outputText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (nonEmptyLines.length === 0) {
    return undefined;
  }

  return nonEmptyLines.find((line) => !line.startsWith("$ ")) ?? nonEmptyLines[0];
}

function evaluateRunCommandResult(options: {
  rawBody: string;
  commandLine?: string;
  isGate: boolean;
  fallbackTime: Date;
}): ToolErrorEvaluation {
  const normalized = stripRunCommandPreambleAndTiming(options.rawBody, options.fallbackTime);

  if (!normalized) {
    return { isError: false, countsAsToolError: false };
  }

  const failedToRunMatch = normalized.match(COMMAND_FAILED_TO_RUN_REGEX);

  if (failedToRunMatch) {
    return {
      isError: true,
      countsAsToolError: true,
      statusMessage: failedToRunMatch[0].trim().slice(0, MAX_STATUS_MESSAGE_LENGTH),
    };
  }

  const exitMatch = normalized.match(COMMAND_EXIT_CODE_REGEX);

  if (!exitMatch) {
    return { isError: false, countsAsToolError: false };
  }

  const exitCode = Number.parseInt(exitMatch[1], 10);

  if (Number.isNaN(exitCode) || exitCode === 0) {
    return { isError: false, countsAsToolError: false };
  }

  const remainder = normalized.slice(exitMatch[0].length).trim();
  const { outputText, isEmptyOutput } = extractCommandOutput(remainder);

  // Decision 2A: strict false-positive exclusions at exitCode === 1
  if (exitCode === 1 && options.commandLine) {
    const benignKind = classifyBenignExitOneCommand(options.commandLine);

    if (benignKind === "search" && isEmptyOutput) {
      return { isError: false, countsAsToolError: false };
    }

    if (benignKind === "diff" && !DIFF_ERROR_REGEX.test(outputText)) {
      return { isError: false, countsAsToolError: false };
    }
  }

  const exitPrefix = `Command exited with code ${exitCode}.`;
  const detailLine = isEmptyOutput ? undefined : firstMeaningfulOutputLine(outputText);
  const statusMessage = (detailLine ? `${exitPrefix} — ${detailLine}` : exitPrefix).slice(
    0,
    MAX_STATUS_MESSAGE_LENGTH,
  );

  // Decision 1B: normal gate check failures remain level ERROR for gateSummary
  // but do not increment errorCount/failedTools; gate invocation failures do.
  const isGateInvocationFailure =
    options.isGate && GATE_INVOCATION_FAILURE_REGEX.test(outputText.slice(0, 1500));
  const countsAsToolError = !options.isGate || isGateInvocationFailure;

  return {
    isError: true,
    countsAsToolError,
    statusMessage,
  };
}

export function evaluateGenericStepError(options: {
  rawToolName: string;
  genericResult?: RawTranscriptStep;
  cleanBody: string;
  commandLine?: string;
  isGate: boolean;
  fallbackTime: Date;
}): ToolErrorEvaluation {
  const { rawToolName, genericResult, cleanBody, commandLine, isGate, fallbackTime } = options;

  if (!genericResult || genericResult.status === "RUNNING") {
    return { isError: false, countsAsToolError: false };
  }

  const hasExplicitError =
    genericResult.status === "ERROR" ||
    genericResult.status === "INVALID" ||
    Boolean(genericResult.error);

  if (hasExplicitError) {
    const fallbackMessage =
      genericResult.status === "INVALID" ? "Invalid tool call" : "Tool execution failed";
    const statusMessage =
      genericResult.error ??
      (cleanBody ? cleanBody.slice(0, MAX_STATUS_MESSAGE_LENGTH) : fallbackMessage);

    return {
      isError: true,
      countsAsToolError: true,
      statusMessage,
    };
  }

  if (rawToolName !== "run_command") {
    return { isError: false, countsAsToolError: false };
  }

  return evaluateRunCommandResult({
    rawBody: cleanBody,
    commandLine,
    isGate,
    fallbackTime,
  });
}

export function parseSystemMessageTaskEvent(
  systemContent: string,
  fallbackTime: Date,
  resolveTask: (taskId: string) => TrackedBackgroundTask | undefined,
): ParsedSystemTaskEvent | null {
  const envelopeMatch = systemContent.match(SYSTEM_TASK_ENVELOPE_REGEX);

  if (!envelopeMatch?.[1] || !envelopeMatch[2]) {
    return null;
  }

  const taskId = envelopeMatch[1];
  const rawKind = envelopeMatch[2];
  const rawPayload = envelopeMatch[3] ?? "";

  if (rawKind === "was canceled") {
    return {
      kind: "canceled",
      taskId,
      isError: false,
      countsAsToolError: false,
    };
  }

  if (rawKind === "failed") {
    const payload = rawPayload.replace(TRAILING_TASK_LOG_LINE_REGEX, "").trim();
    const firstLine = payload
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    const cleanedLine = firstLine?.replace(/^Encountered error in tool execution:\s*/i, "").trim();
    const statusMessage = (cleanedLine || `Task "${taskId}" failed`).slice(
      0,
      MAX_STATUS_MESSAGE_LENGTH,
    );

    return {
      kind: "failed",
      taskId,
      tracked: resolveTask(taskId),
      isError: true,
      countsAsToolError: true,
      statusMessage,
    };
  }

  const tracked = resolveTask(taskId);

  if (tracked && tracked.rawToolName !== "run_command") {
    return {
      kind: "finished",
      taskId,
      tracked,
      isError: false,
      countsAsToolError: false,
    };
  }

  const evaluation = evaluateRunCommandResult({
    rawBody: rawPayload,
    commandLine: tracked?.commandLine,
    isGate: Boolean(tracked?.isGate),
    fallbackTime,
  });

  return {
    kind: "finished",
    taskId,
    tracked,
    ...evaluation,
  };
}

export function pairGenericsToToolCalls(
  plannerStepIndex: number,
  toolCallCount: number,
  matchingGenerics: RawTranscriptStep[],
): Array<RawTranscriptStep | undefined> {
  if (toolCallCount === 0) {
    return [];
  }

  const genericsByStepIndex = new Map<number, RawTranscriptStep>();
  let hasDuplicateStepIndex = false;

  for (const genericStep of matchingGenerics) {
    if (genericsByStepIndex.has(genericStep.step_index)) {
      hasDuplicateStepIndex = true;
    } else {
      genericsByStepIndex.set(genericStep.step_index, genericStep);
    }
  }

  const minExpected = plannerStepIndex + 1;
  const maxExpected = plannerStepIndex + toolCallCount;
  const allInExpectedRange =
    !hasDuplicateStepIndex &&
    matchingGenerics.length > 0 &&
    matchingGenerics.every((g) => g.step_index >= minExpected && g.step_index <= maxExpected);

  if (allInExpectedRange) {
    return Array.from({ length: toolCallCount }, (_, tcIdx) =>
      genericsByStepIndex.get(plannerStepIndex + 1 + tcIdx),
    );
  }

  const used = new Set<RawTranscriptStep>();
  const paired: Array<RawTranscriptStep | undefined> = [];

  for (let tcIdx = 0; tcIdx < toolCallCount; tcIdx++) {
    const byStepIndex = genericsByStepIndex.get(plannerStepIndex + 1 + tcIdx);

    if (byStepIndex && !used.has(byStepIndex)) {
      used.add(byStepIndex);
      paired.push(byStepIndex);
      continue;
    }

    const positional = matchingGenerics[tcIdx];

    if (positional && !used.has(positional)) {
      used.add(positional);
      paired.push(positional);
      continue;
    }

    paired.push(undefined);
  }

  return paired;
}
