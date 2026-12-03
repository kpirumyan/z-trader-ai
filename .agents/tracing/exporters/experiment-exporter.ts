import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { LangfuseOtelSpanAttributes } from "@langfuse/tracing";

import {
  deriveDeterministicSpanId,
  flushAndShutdown,
  resetTracingProvider,
  startTracingSession,
} from "../instrumentation.ts";
import { createTurnTraceId, emitRootObservation } from "../observations.ts";
import {
  createFilesystemSubagentResolver,
  parseTranscriptTurns,
  resolveFullTranscriptPath,
} from "../parser/index.ts";
import { hasLangfuseCredentials, maybeLoadEnvLocal } from "../runtime.ts";
import { discoverAvailableSkills, resolveDefaultSkillDirs } from "../skills.ts";
import { computeContextAnchor } from "../versioning.ts";

import type { ParsedTurnTrace } from "../types.ts";

type SpanExporterLike = Parameters<typeof startTracingSession>[0]["spanExporter"];
type ExtraSpanProcessor = NonNullable<
  Parameters<typeof startTracingSession>[0]["extraSpanProcessors"]
>[number];

const DEFAULT_EXPERIMENT_ENVIRONMENT = "experiment";
const DEFAULT_EXPORT_TIMEOUT_MS = 15_000;
const DEFAULT_BASE_URL = "https://cloud.langfuse.com";

export interface ExperimentManifestItem {
  datasetItemId: string;
  conversationId?: string;
  transcriptPath?: string;
  turnIndex?: number;
  input?: unknown;
  expectedOutput?: unknown;
  metadata?: Record<string, unknown>;
  itemVersion?: string;
}

export interface ExperimentManifest {
  datasetName?: string;
  datasetId?: string;
  experimentName: string;
  experimentId?: string;
  description?: string;
  environment?: string;
  metadata?: Record<string, unknown>;
  items: ExperimentManifestItem[];
}

export interface FetchedDatasetItem {
  id: string;
  input?: unknown;
  expectedOutput?: unknown;
  metadata?: Record<string, unknown>;
  version?: string;
}

export interface FetchedDatasetContext {
  datasetId: string;
  datasetName: string;
  itemsById: Map<string, FetchedDatasetItem>;
}

export interface ExportExperimentOptions {
  cwd?: string;
  appDataDir?: string;
  dryRun?: boolean;
  fetchDataset?: boolean;
  inlineSubagents?: boolean;
  timeoutMs?: number;
  spanExporter?: SpanExporterLike;
  skillDirs?: string[];
  datasetLoader?: (datasetName: string) => Promise<FetchedDatasetContext>;
}

export interface ExportedExperimentItemSummary {
  datasetItemId: string;
  conversationId: string;
  turnIndex: number;
  traceId: string;
  rootObservationId: string;
  durationMs: number;
  childCount: number;
  tags: string[];
  tokens: ParsedTurnTrace["usageSummary"];
}

export interface ExportExperimentResult {
  experimentId: string;
  experimentName: string;
  datasetId?: string;
  datasetName?: string;
  environment: string;
  dryRun: boolean;
  exportedItems: number;
  items: ExportedExperimentItemSummary[];
}

interface ActiveExperimentSpanContext {
  experimentId: string;
  experimentName: string;
  datasetId?: string;
  itemId: string;
  rootObservationId: string;
  environment: string;
  experimentMetadataAttributes: Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Flattens a metadata object into `<prefix>.<key>` string span attributes.
 */
export function flattenMetadataAttributes(
  prefix: string,
  metadata?: Record<string, unknown>,
): Record<string, string> {
  if (!metadata) {
    return {};
  }

  const attributes: Record<string, string> = {};

  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined) {
      continue;
    }

    const attrKey = `${prefix}.${key}`;

    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      attributes[attrKey] = String(value);
    } else if (value === null) {
      attributes[attrKey] = "null";
    } else {
      attributes[attrKey] = JSON.stringify(value);
    }
  }

  return attributes;
}

export function createStableRunId(seed: string): string {
  return crypto.createHash("sha256").update(seed).digest("hex").slice(0, 16);
}

export function resolveDefaultAppDataDir(): string {
  return process.env.AGY_APP_DATA_DIR ?? path.join(os.homedir(), ".gemini", "antigravity");
}

export function resolveItemTranscriptPath(
  item: ExperimentManifestItem,
  options: { cwd: string; appDataDir: string },
): string {
  if (item.transcriptPath) {
    const candidate = path.isAbsolute(item.transcriptPath)
      ? item.transcriptPath
      : path.resolve(options.cwd, item.transcriptPath);

    return resolveFullTranscriptPath(candidate);
  }

  if (!item.conversationId) {
    throw new Error(
      `Experiment item "${item.datasetItemId}" must specify either "conversationId" or "transcriptPath".`,
    );
  }

  const logsDir = path.join(
    options.appDataDir,
    "brain",
    item.conversationId,
    ".system_generated",
    "logs",
  );
  const fullPath = path.join(logsDir, "transcript_full.jsonl");
  const compactPath = path.join(logsDir, "transcript.jsonl");

  if (fs.existsSync(fullPath)) {
    return fullPath;
  }

  if (fs.existsSync(compactPath)) {
    return resolveFullTranscriptPath(compactPath);
  }

  throw new Error(`Transcript not found for conversation "${item.conversationId}" in ${logsDir}.`);
}

export function selectTurnByIndex(
  turns: ParsedTurnTrace[],
  turnIndex: number,
  label: string,
): ParsedTurnTrace {
  const match = turns.find((turn) => turn.turnIndex === turnIndex);

  if (!match) {
    const available = turns.map((turn) => turn.turnIndex).join(", ") || "none";

    throw new Error(
      `Turn index ${turnIndex} not found for ${label} (available turns: ${available}).`,
    );
  }

  return match;
}

async function fetchLangfuseJson<T>(url: string, authHeader: string): Promise<T> {
  const response = await fetch(url, {
    headers: {
      Authorization: authHeader,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");

    throw new Error(
      `Langfuse API request failed (${response.status} ${response.statusText}) for ${url}: ${body}`,
    );
  }

  return (await response.json()) as T;
}

export async function fetchLangfuseDatasetContext(
  datasetName: string,
): Promise<FetchedDatasetContext> {
  const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
  const secretKey = process.env.LANGFUSE_SECRET_KEY;

  if (!publicKey || !secretKey) {
    throw new Error(
      "Missing LANGFUSE_PUBLIC_KEY or LANGFUSE_SECRET_KEY to fetch dataset metadata.",
    );
  }

  const baseUrl = (process.env.LANGFUSE_BASE_URL ?? process.env.LANGFUSE_HOST ?? DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  const authHeader = `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString("base64")}`;
  const dataset = await fetchLangfuseJson<{ id: string; name: string }>(
    `${baseUrl}/api/public/v2/datasets/${encodeURIComponent(datasetName)}`,
    authHeader,
  );

  const itemsById = new Map<string, FetchedDatasetItem>();
  let page = 1;
  let totalPages = 1;

  while (page <= totalPages) {
    const itemsPage = await fetchLangfuseJson<{
      data?: FetchedDatasetItem[];
      meta?: { totalPages?: number };
    }>(
      `${baseUrl}/api/public/dataset-items?datasetName=${encodeURIComponent(datasetName)}&limit=100&page=${page}`,
      authHeader,
    );

    for (const item of itemsPage.data ?? []) {
      itemsById.set(item.id, item);
    }

    totalPages = Math.max(1, itemsPage.meta?.totalPages ?? 1);
    page += 1;
  }

  return {
    datasetId: dataset.id,
    datasetName: dataset.name,
    itemsById,
  };
}

function createExperimentContextProcessor(
  als: AsyncLocalStorage<ActiveExperimentSpanContext>,
): ExtraSpanProcessor {
  return {
    onStart(span) {
      const ctx = als.getStore();

      if (!ctx) {
        return;
      }

      span.setAttributes({
        [LangfuseOtelSpanAttributes.EXPERIMENT_ID]: ctx.experimentId,
        [LangfuseOtelSpanAttributes.EXPERIMENT_NAME]: ctx.experimentName,
        ...(ctx.datasetId
          ? { [LangfuseOtelSpanAttributes.EXPERIMENT_DATASET_ID]: ctx.datasetId }
          : {}),
        [LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_ID]: ctx.itemId,
        [LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_ROOT_OBSERVATION_ID]: ctx.rootObservationId,
        [LangfuseOtelSpanAttributes.ENVIRONMENT]: ctx.environment,
        ...ctx.experimentMetadataAttributes,
      });
    },
    onEnd() {},
    async shutdown() {},
    async forceFlush() {},
  };
}

function validateManifest(raw: unknown): ExperimentManifest {
  if (!isRecord(raw)) {
    throw new Error("Experiment manifest must be a JSON object.");
  }

  if (typeof raw.experimentName !== "string" || !raw.experimentName.trim()) {
    throw new Error('Experiment manifest must include a non-empty "experimentName".');
  }

  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    throw new Error('Experiment manifest must include a non-empty "items" array.');
  }

  for (const item of raw.items) {
    if (!isRecord(item) || typeof item.datasetItemId !== "string" || !item.datasetItemId.trim()) {
      throw new Error('Every manifest item must specify a non-empty "datasetItemId".');
    }
  }

  return raw as unknown as ExperimentManifest;
}

/**
 * Parses recorded Antigravity transcripts and exports them to Langfuse as an OTel Experiment Run.
 */
export async function exportExperimentRun(
  manifest: ExperimentManifest,
  options: ExportExperimentOptions = {},
): Promise<ExportExperimentResult> {
  const workspaceRoot = options.cwd ?? process.cwd();
  const appDataDir = options.appDataDir ?? resolveDefaultAppDataDir();
  const dryRun = options.dryRun ?? false;
  const inlineSubagents = options.inlineSubagents ?? true;
  const environment = manifest.environment ?? DEFAULT_EXPERIMENT_ENVIRONMENT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_EXPORT_TIMEOUT_MS;

  maybeLoadEnvLocal(workspaceRoot);

  if (!dryRun && !options.spanExporter && !hasLangfuseCredentials()) {
    throw new Error("Missing LANGFUSE_PUBLIC_KEY or LANGFUSE_SECRET_KEY for Langfuse export.");
  }

  const shouldFetchDataset =
    options.fetchDataset ??
    Boolean(
      manifest.datasetName &&
      (!dryRun || options.datasetLoader !== undefined) &&
      (!manifest.datasetId || manifest.items.some((item) => item.expectedOutput === undefined)),
    );

  let fetchedDataset: FetchedDatasetContext | undefined;

  if (shouldFetchDataset && manifest.datasetName) {
    const loader = options.datasetLoader ?? fetchLangfuseDatasetContext;

    fetchedDataset = await loader(manifest.datasetName);
  }

  const datasetId = manifest.datasetId ?? fetchedDataset?.datasetId;
  const datasetName = manifest.datasetName ?? fetchedDataset?.datasetName;
  const experimentId =
    manifest.experimentId ??
    createStableRunId(
      `experiment:${datasetId ?? datasetName ?? "local"}:${manifest.experimentName}`,
    );
  const experimentMetadataAttributes = flattenMetadataAttributes(
    LangfuseOtelSpanAttributes.EXPERIMENT_METADATA,
    manifest.metadata,
  );

  const contextAnchor = computeContextAnchor(workspaceRoot);
  const skillDirs = options.skillDirs ?? resolveDefaultSkillDirs(workspaceRoot);
  const availableSkills = await discoverAvailableSkills(skillDirs);
  const experimentAls = new AsyncLocalStorage<ActiveExperimentSpanContext>();
  const contextProcessor = createExperimentContextProcessor(experimentAls);

  const session = startTracingSession({
    release: contextAnchor.release,
    dryRun,
    spanExporter: options.spanExporter,
    availableSkills,
    environment,
    extraSpanProcessors: [contextProcessor],
  });

  const summaries: ExportedExperimentItemSummary[] = [];

  try {
    for (const item of manifest.items) {
      const resolvedPath = resolveItemTranscriptPath(item, { cwd: workspaceRoot, appDataDir });
      const rawTranscript = fs.readFileSync(resolvedPath, "utf8");
      const conversationId =
        item.conversationId ?? path.basename(path.resolve(path.dirname(resolvedPath), "..", ".."));
      const turns = parseTranscriptTurns(rawTranscript, {
        conversationId,
        ...(inlineSubagents
          ? { resolveSubagentTranscript: createFilesystemSubagentResolver(resolvedPath) }
          : {}),
      });
      const turnIndex = item.turnIndex ?? turns[0]?.turnIndex ?? 1;
      const turn = selectTurnByIndex(turns, turnIndex, `${item.datasetItemId} (${conversationId})`);

      const remoteItem = fetchedDataset?.itemsById.get(item.datasetItemId);
      const effectiveInput = item.input ?? remoteItem?.input ?? { prompt: turn.input };
      const effectiveExpectedOutput = item.expectedOutput ?? remoteItem?.expectedOutput;
      const effectiveVersion = item.itemVersion ?? remoteItem?.version;
      const effectiveItemMetadata = {
        ...remoteItem?.metadata,
        ...item.metadata,
      };
      const itemMetadataAttributes = flattenMetadataAttributes(
        LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_METADATA,
        Object.keys(effectiveItemMetadata).length > 0 ? effectiveItemMetadata : undefined,
      );

      const seedPrefix = `exp:${experimentId}:${item.datasetItemId}:${turn.traceSeed}`;
      const traceId = await createTurnTraceId({ ...turn, traceSeed: seedPrefix });
      const rootObservationId = deriveDeterministicSpanId(`${seedPrefix}:root`);
      let actualRootSpanId = rootObservationId;

      await experimentAls.run(
        {
          experimentId,
          experimentName: manifest.experimentName,
          datasetId,
          itemId: item.datasetItemId,
          rootObservationId,
          environment,
          experimentMetadataAttributes,
        },
        async () => {
          await emitRootObservation(turn, contextAnchor, traceId, {
            seedPrefixOverride: seedPrefix,
            rootInputOverride: effectiveInput,
            traceNameOverride: `experiment:${manifest.experimentName}`,
            onRootCreated(rootObs) {
              actualRootSpanId = rootObs.otelSpan.spanContext().spanId;
              rootObs.otelSpan.setAttributes({
                ...(manifest.description
                  ? { [LangfuseOtelSpanAttributes.EXPERIMENT_DESCRIPTION]: manifest.description }
                  : {}),
                ...(effectiveExpectedOutput !== undefined
                  ? {
                      [LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_EXPECTED_OUTPUT]:
                        JSON.stringify(effectiveExpectedOutput),
                    }
                  : {}),
                ...(effectiveVersion
                  ? { [LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_VERSION]: effectiveVersion }
                  : {}),
                ...itemMetadataAttributes,
              });
            },
          });
        },
      );

      const durationMs = Math.max(0, turn.endTime.getTime() - turn.startTime.getTime());

      summaries.push({
        datasetItemId: item.datasetItemId,
        conversationId,
        turnIndex,
        traceId,
        rootObservationId: actualRootSpanId,
        durationMs,
        childCount: turn.children.length,
        tags: turn.tags,
        tokens: turn.usageSummary,
      });
    }

    await flushAndShutdown(session, timeoutMs);
  } finally {
    resetTracingProvider();
  }

  return {
    experimentId,
    experimentName: manifest.experimentName,
    datasetId,
    datasetName,
    environment,
    dryRun,
    exportedItems: summaries.length,
    items: summaries,
  };
}

export function parseExperimentCliArgs(argv: string[]): {
  manifestPath: string;
  experimentName?: string;
  experimentId?: string;
  datasetName?: string;
  dryRun: boolean;
  fetchDataset?: boolean;
  inlineSubagents: boolean;
  appDataDir?: string;
  cwd?: string;
  timeoutMs?: number;
} {
  const { values } = parseArgs({
    args: argv,
    options: {
      manifest: { type: "string" },
      "experiment-name": { type: "string" },
      "experiment-id": { type: "string" },
      dataset: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "no-fetch-dataset": { type: "boolean", default: false },
      "no-inline-subagents": { type: "boolean", default: false },
      "app-data-dir": { type: "string" },
      cwd: { type: "string" },
      "timeout-ms": { type: "string" },
    },
    strict: true,
  });

  if (!values.manifest) {
    throw new Error("Missing required --manifest <path> argument.");
  }

  const parsedTimeout = values["timeout-ms"] ? Number(values["timeout-ms"]) : undefined;

  if (parsedTimeout !== undefined && (!Number.isFinite(parsedTimeout) || parsedTimeout <= 0)) {
    throw new Error(`Invalid --timeout-ms value: ${values["timeout-ms"]}`);
  }

  return {
    manifestPath: values.manifest,
    experimentName: values["experiment-name"],
    experimentId: values["experiment-id"],
    datasetName: values.dataset,
    dryRun: Boolean(values["dry-run"]),
    fetchDataset: values["no-fetch-dataset"] ? false : undefined,
    inlineSubagents: !values["no-inline-subagents"],
    appDataDir: values["app-data-dir"],
    cwd: values.cwd,
    timeoutMs: parsedTimeout,
  };
}

async function main(): Promise<void> {
  const args = parseExperimentCliArgs(process.argv.slice(2));
  const cwd = args.cwd ?? process.cwd();
  const manifestPath = path.isAbsolute(args.manifestPath)
    ? args.manifestPath
    : path.resolve(cwd, args.manifestPath);
  const rawManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as unknown;
  const baseManifest = validateManifest(rawManifest);

  const manifest: ExperimentManifest = {
    ...baseManifest,
    ...(args.experimentName ? { experimentName: args.experimentName } : {}),
    ...(args.experimentId ? { experimentId: args.experimentId } : {}),
    ...(args.datasetName ? { datasetName: args.datasetName } : {}),
  };

  const result = await exportExperimentRun(manifest, {
    cwd,
    appDataDir: args.appDataDir,
    dryRun: args.dryRun,
    fetchDataset: args.fetchDataset,
    inlineSubagents: args.inlineSubagents,
    timeoutMs: args.timeoutMs,
  });

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);

    process.stderr.write(`[eval-experiment] ${message}\n`);
    process.exitCode = 1;
  });
}
