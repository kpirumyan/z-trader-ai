import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_TIMEOUT_MS,
  FlushTimeoutError,
  flushAndShutdown,
  resetTracingProvider,
  startTracingSession,
  type TracingSession,
} from "../instrumentation.ts";
import { createTurnTraceId, emitLinkedSubagentTurn, emitRootObservation } from "../observations.ts";
import {
  createFilesystemSubagentResolver,
  extractParentConversationFromTranscript,
  parseJsonlSteps,
  parseTranscriptTurns,
  resolveFullTranscriptPath,
} from "../parser/index.ts";
import {
  emitHookWarning,
  hasLangfuseCredentials,
  maybeLoadEnvLocal,
  resolveDryRunFlag,
} from "../runtime.ts";
import { discoverAvailableSkills, resolveDefaultSkillDirs } from "../skills.ts";
import {
  acquireSpoolLockWithRetry,
  advanceCursorForTurns,
  drainSpoolDirectory,
  getSpoolFilePath,
  isLikelyWorkflowWorkerTranscript,
  listActiveWorkflowWatches,
  mergeTurnsForExport,
  readCursorState,
  readPendingSpool,
  readSpoolEntry,
  readSubagentLink,
  releaseSpoolLock,
  removeSpoolFile,
  resolveSpoolDir,
  resolveWorkflowLink,
  syncWorkflowStateFromTranscriptSteps,
  writePendingSpool,
  writeSubagentLink,
  type SpoolLockHandle,
} from "../spool/index.ts";
import { computeContextAnchor } from "../versioning.ts";

import type {
  RunStopHookOptions,
  RunStopHookResult,
  StopHookInput,
  SubagentLinkRecord,
} from "../types.ts";

const MIN_REMAINING_BUDGET_MS = 500;

function detectSiblingParentConversationId(
  transcriptDir: string,
  rawTranscript: string,
  conversationId: string,
): string | undefined {
  if (
    path.basename(transcriptDir) !== "logs" ||
    path.basename(path.dirname(transcriptDir)) !== ".system_generated"
  ) {
    return undefined;
  }

  const steps = parseJsonlSteps(rawTranscript);
  const candidateParentId = extractParentConversationFromTranscript(steps, conversationId);

  if (!candidateParentId) {
    return undefined;
  }

  const brainDir = path.resolve(transcriptDir, "..", "..", "..");
  const parentDir = path.join(brainDir, candidateParentId);

  return fs.existsSync(parentDir) ? candidateParentId : undefined;
}

/**
 * Executes the Antigravity Stop hook workflow:
 * 1. Resolves `transcript_full.jsonl` and loads cursor + per-conversation spool state.
 * 2. Parses unexported turns into the Langfuse v6 observation hierarchy.
 * 3. Persists unexported turns write-ahead into `<appDataDir>/brain/.langfuse-spool/<conversationId>.json`.
 * 4. Emits OpenTelemetry spans via `NodeSDK` + `LangfuseSpanProcessor`.
 * 5. On success, advances cursor, unlinks the spooled file, and drains any other backlogged session files.
 * 6. On failure or timeout, soft fails open keeping the spool file intact for automatic retry.
 */
export async function runStopHook(
  input: StopHookInput,
  options: RunStopHookOptions = {},
): Promise<RunStopHookResult> {
  const startedAt = Date.now();
  const workspaceRoot = input.cwd ?? input.workspacePaths?.[0] ?? process.cwd();

  maybeLoadEnvLocal(workspaceRoot);

  const contextAnchor = computeContextAnchor(workspaceRoot);
  const dryRun = resolveDryRunFlag(options.dryRun);
  const shouldPersistState = !dryRun || options.persistCursorInDryRun === true;
  const totalBudgetMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const spoolDir = resolveSpoolDir({
    spoolDir: options.spoolDir,
    transcriptPath: input.transcriptPath,
    artifactDirectoryPath: input.artifactDirectoryPath,
  });

  const drainBacklogIfEnabled = async (
    excludeIds: string[],
  ): Promise<{ drainedFiles: number; drainedTurns: number }> => {
    if (options.drainBacklog === false) {
      return { drainedFiles: 0, drainedTurns: 0 };
    }

    const remainingMs = totalBudgetMs - (Date.now() - startedAt);

    if (remainingMs < MIN_REMAINING_BUDGET_MS) {
      return { drainedFiles: 0, drainedTurns: 0 };
    }

    const drainResult = await drainSpoolDirectory({
      spoolDir,
      workspaceRoot,
      excludeConversationIds: excludeIds,
      dryRun,
      persistCursorInDryRun: options.persistCursorInDryRun,
      timeoutMs: remainingMs,
      spanExporter: options.spanExporter,
      skillDirs: options.skillDirs,
      orphanGraceMs: options.orphanGraceMs,
      workflowGraceMs: options.workflowGraceMs,
      onWarning: options.onWarning,
    });

    return {
      drainedFiles: drainResult.drainedFiles,
      drainedTurns: drainResult.drainedTurns,
    };
  };

  const resolvedTranscriptPath = input.transcriptPath
    ? resolveFullTranscriptPath(input.transcriptPath)
    : undefined;

  if (!resolvedTranscriptPath || !fs.existsSync(resolvedTranscriptPath)) {
    const drained = await drainBacklogIfEnabled(input.conversationId ? [input.conversationId] : []);

    return {
      decision: "allow",
      exportedTurns: 0,
      spooledTurns: 0,
      drainedFiles: drained.drainedFiles,
      drainedTurns: drained.drainedTurns,
      spoolDir,
      release: contextAnchor.release,
      version: contextAnchor.version,
      dryRun,
      summary: [],
    };
  }

  const transcriptDir = path.dirname(resolvedTranscriptPath);
  const cursorPath = path.join(transcriptDir, ".langfuse-cursor.json");
  const legacySpoolPath = path.join(transcriptDir, ".pending-export.json");
  const conversationId =
    input.conversationId ?? path.basename(path.resolve(transcriptDir, "..", ".."));
  const spoolFilePath = getSpoolFilePath(spoolDir, conversationId);

  const lockWaitBudgetMs = Math.min(1000, Math.max(100, Math.floor(totalBudgetMs / 3)));
  let conversationLock: SpoolLockHandle | null = await acquireSpoolLockWithRetry(
    spoolDir,
    `conv-${conversationId}`,
    lockWaitBudgetMs,
  );

  if (!conversationLock) {
    emitHookWarning(
      options.onWarning,
      `Skipped concurrent export for ${conversationId} while another process holds the spool lock`,
    );

    return {
      decision: "allow",
      exportedTurns: 0,
      spooledTurns: 0,
      drainedFiles: 0,
      drainedTurns: 0,
      spoolDir,
      release: contextAnchor.release,
      version: contextAnchor.version,
      dryRun,
      summary: [],
    };
  }

  let shouldDrainAfterUnlock = false;
  let drainExcludeIds: string[] = [conversationId];

  try {
    const cursor = readCursorState(cursorPath);
    const legacySpooledTurns = readPendingSpool(legacySpoolPath);
    const existingSpoolEntry = readSpoolEntry(spoolFilePath);
    const spooledTurns = existingSpoolEntry?.pendingTurns ?? [];

    const rawTranscript = fs.readFileSync(resolvedTranscriptPath, "utf8");

    const newlyParsedTurns = parseTranscriptTurns(rawTranscript, {
      conversationId,
      modelName: input.modelName,
      ...(input.terminationReason ? { terminationReason: input.terminationReason } : {}),
      ...(typeof cursor?.lastExportedLineIndex === "number"
        ? { afterLineIndex: cursor.lastExportedLineIndex }
        : { afterStepIndex: cursor?.lastExportedStepIndex }),
      ...(options.inlineSubagents === true
        ? { resolveSubagentTranscript: createFilesystemSubagentResolver(resolvedTranscriptPath) }
        : {}),
    });

    const turnsToExport = mergeTurnsForExport(
      mergeTurnsForExport(legacySpooledTurns, spooledTurns),
      newlyParsedTurns,
    );

    if (turnsToExport.length === 0) {
      if (shouldPersistState) {
        removeSpoolFile(spoolFilePath);

        if (fs.existsSync(legacySpoolPath)) {
          fs.rmSync(legacySpoolPath, { force: true });
        }
      }

      releaseSpoolLock(conversationLock);
      conversationLock = null;

      const drained = await drainBacklogIfEnabled([conversationId]);

      return {
        decision: "allow",
        exportedTurns: 0,
        spooledTurns: 0,
        drainedFiles: drained.drainedFiles,
        drainedTurns: drained.drainedTurns,
        spoolDir,
        release: contextAnchor.release,
        version: contextAnchor.version,
        dryRun,
        summary: [],
      };
    }

    const turnTraceIds = new Map<number, string>();

    for (const turn of turnsToExport) {
      turnTraceIds.set(turn.turnIndex, await createTurnTraceId(turn));
    }

    const existingLink = readSubagentLink(spoolDir, conversationId);
    const existingWorkflowLink = existingLink
      ? null
      : resolveWorkflowLink(spoolDir, conversationId);
    const effectiveParentSessionId =
      existingLink?.parentSessionId ?? existingWorkflowLink?.parentSessionId ?? conversationId;

    if (shouldPersistState) {
      syncWorkflowStateFromTranscriptSteps(parseJsonlSteps(rawTranscript), {
        spoolDir,
        parentConversationId: conversationId,
        parentSessionId: effectiveParentSessionId,
        turns: turnsToExport,
        turnTraceIds,
      });
    }

    const detectedParentId =
      existingLink?.parentConversationId ??
      existingSpoolEntry?.parentConversationId ??
      detectSiblingParentConversationId(transcriptDir, rawTranscript, conversationId);

    if (!existingLink && !existingWorkflowLink && detectedParentId && shouldPersistState) {
      try {
        writePendingSpool(spoolFilePath, turnsToExport, {
          conversationId,
          parentConversationId: detectedParentId,
          workspaceRoot,
          cursorPath,
          contextAnchor,
        });

        if (fs.existsSync(legacySpoolPath)) {
          fs.rmSync(legacySpoolPath, { force: true });
        }
      } catch {
        // Ignore spool write failure here
      }

      const parentSpoolExists = fs.existsSync(getSpoolFilePath(spoolDir, detectedParentId));

      releaseSpoolLock(conversationLock);
      conversationLock = null;

      const drained = await drainBacklogIfEnabled(parentSpoolExists ? [] : [conversationId]);

      return {
        decision: "allow",
        exportedTurns: 0,
        spooledTurns: turnsToExport.length,
        drainedFiles: drained.drainedFiles,
        drainedTurns: drained.drainedTurns,
        spoolDir,
        release: contextAnchor.release,
        version: contextAnchor.version,
        dryRun,
        summary: [],
      };
    }

    const activeWorkflows =
      !existingLink && !existingWorkflowLink && !detectedParentId
        ? listActiveWorkflowWatches(spoolDir)
        : [];
    const shouldDeferForWorkflow =
      !existingLink &&
      !existingWorkflowLink &&
      !detectedParentId &&
      options.workflowGraceMs !== 0 &&
      isLikelyWorkflowWorkerTranscript(rawTranscript, turnsToExport, activeWorkflows);

    if (shouldDeferForWorkflow && shouldPersistState) {
      try {
        writePendingSpool(spoolFilePath, turnsToExport, {
          conversationId,
          awaitingWorkflowMatch: true,
          workspaceRoot,
          cursorPath,
          contextAnchor,
        });

        if (fs.existsSync(legacySpoolPath)) {
          fs.rmSync(legacySpoolPath, { force: true });
        }
      } catch {
        // Ignore spool write failure here
      }

      releaseSpoolLock(conversationLock);
      conversationLock = null;

      const drained = await drainBacklogIfEnabled([conversationId]);

      return {
        decision: "allow",
        exportedTurns: 0,
        spooledTurns: turnsToExport.length,
        drainedFiles: drained.drainedFiles,
        drainedTurns: drained.drainedTurns,
        spoolDir,
        release: contextAnchor.release,
        version: contextAnchor.version,
        dryRun,
        summary: [],
      };
    }

    if (shouldPersistState) {
      try {
        writePendingSpool(spoolFilePath, turnsToExport, {
          conversationId,
          ...(detectedParentId ? { parentConversationId: detectedParentId } : {}),
          workspaceRoot,
          cursorPath,
          contextAnchor,
        });

        if (fs.existsSync(legacySpoolPath)) {
          fs.rmSync(legacySpoolPath, { force: true });
        }
      } catch {
        // Ignore write-ahead failure here; catch block will retry spool write if export fails
      }
    }

    const skillDirs = options.skillDirs ?? resolveDefaultSkillDirs(workspaceRoot);
    const availableSkills = await discoverAvailableSkills(skillDirs);

    const summary: RunStopHookResult["summary"] = [];
    const createdLinks: SubagentLinkRecord[] = [];
    let session: TracingSession | undefined;

    try {
      if (options.simulateFlushFailure) {
        throw options.simulateFlushFailure;
      }

      if (!dryRun && !options.spanExporter && !hasLangfuseCredentials()) {
        throw new Error(
          "Missing LANGFUSE_PUBLIC_KEY or LANGFUSE_SECRET_KEY; turns spooled for later retry",
        );
      }

      const flushBudgetMs = Math.max(
        MIN_REMAINING_BUDGET_MS,
        totalBudgetMs - (Date.now() - startedAt),
      );

      session = startTracingSession({
        release: contextAnchor.release,
        dryRun,
        spanExporter: options.spanExporter,
        availableSkills,
        timeoutMs: flushBudgetMs,
      });

      for (const turn of turnsToExport) {
        if (existingLink) {
          const links = await emitLinkedSubagentTurn(turn, contextAnchor, existingLink);

          createdLinks.push(...links);

          summary.push({
            turnIndex: turn.turnIndex,
            traceId: existingLink.parentTraceId,
            childCount: turn.children.length,
            tags: turn.tags,
            totalTokens: turn.usageSummary.total,
          });
        } else {
          const traceId = turnTraceIds.get(turn.turnIndex) ?? (await createTurnTraceId(turn));

          summary.push({
            turnIndex: turn.turnIndex,
            traceId,
            childCount: turn.children.length,
            tags: turn.tags,
            totalTokens: turn.usageSummary.total,
          });

          const links = await emitRootObservation(
            turn,
            contextAnchor,
            traceId,
            existingWorkflowLink ? { workflowLink: existingWorkflowLink } : undefined,
          );

          createdLinks.push(...links);
        }
      }

      const effectiveTimeoutMs = Math.max(
        MIN_REMAINING_BUDGET_MS,
        totalBudgetMs - (Date.now() - startedAt),
      );

      await flushAndShutdown(session, effectiveTimeoutMs);

      if (shouldPersistState) {
        for (const link of createdLinks) {
          writeSubagentLink(spoolDir, link);
        }

        advanceCursorForTurns(cursorPath, turnsToExport);
        removeSpoolFile(spoolFilePath);

        if (fs.existsSync(legacySpoolPath)) {
          fs.rmSync(legacySpoolPath, { force: true });
        }
      }

      resetTracingProvider();
      shouldDrainAfterUnlock = true;
      drainExcludeIds = [conversationId];
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const isFlushTimeout = err instanceof FlushTimeoutError;

      if (isFlushTimeout) {
        // Match Langfuse's Claude Code hook: on a 5s flush timeout, do not await sdk.shutdown()
        // or re-queue the turn in spool, preventing in-flight uploads from duplicating on retry.
        emitHookWarning(
          options.onWarning,
          `Langfuse flush timed out for ${turnsToExport.length} turn(s) (${message}); skipping retry to prevent duplicate traces`,
        );

        if (shouldPersistState) {
          for (const link of createdLinks) {
            writeSubagentLink(spoolDir, link);
          }

          advanceCursorForTurns(cursorPath, turnsToExport);
          removeSpoolFile(spoolFilePath);

          if (fs.existsSync(legacySpoolPath)) {
            fs.rmSync(legacySpoolPath, { force: true });
          }
        }

        return {
          decision: "allow",
          exportedTurns: 0,
          spooledTurns: 0,
          drainedFiles: 0,
          drainedTurns: 0,
          spoolDir,
          release: contextAnchor.release,
          version: contextAnchor.version,
          dryRun,
          summary,
        };
      }

      emitHookWarning(
        options.onWarning,
        `Failed to export ${turnsToExport.length} turn(s) to Langfuse: ${message}`,
      );

      if (shouldPersistState) {
        try {
          writePendingSpool(spoolFilePath, turnsToExport, {
            conversationId,
            ...(detectedParentId ? { parentConversationId: detectedParentId } : {}),
            workspaceRoot,
            cursorPath,
            contextAnchor,
            ...(existingSpoolEntry?.attemptCount !== undefined
              ? { attemptCount: existingSpoolEntry.attemptCount }
              : {}),
          });
        } catch {
          // Ignore secondary spool write failure
        }
      }

      try {
        await session?.sdk.shutdown();
      } catch {
        // Ignore shutdown error during fail-open
      }

      return {
        decision: "allow",
        exportedTurns: 0,
        spooledTurns: shouldPersistState ? turnsToExport.length : 0,
        drainedFiles: 0,
        drainedTurns: 0,
        spoolDir,
        release: contextAnchor.release,
        version: contextAnchor.version,
        dryRun,
        summary,
      };
    } finally {
      resetTracingProvider();
    }

    releaseSpoolLock(conversationLock);
    conversationLock = null;

    const drained = shouldDrainAfterUnlock
      ? await drainBacklogIfEnabled(drainExcludeIds)
      : { drainedFiles: 0, drainedTurns: 0 };

    return {
      decision: "allow",
      exportedTurns: turnsToExport.length,
      spooledTurns: 0,
      drainedFiles: drained.drainedFiles,
      drainedTurns: drained.drainedTurns,
      spoolDir,
      release: contextAnchor.release,
      version: contextAnchor.version,
      dryRun,
      summary,
    };
  } finally {
    releaseSpoolLock(conversationLock);
  }
}
