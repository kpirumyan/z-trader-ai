import type { LangfuseSpanProcessor } from "@langfuse/otel";
import type {
  SkillReference,
  setLangfuseTracerProvider,
  startObservation,
} from "@langfuse/tracing";

interface RawToolCall {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
}

export interface RawTranscriptStep {
  step_index: number;
  _lineIndex?: number;
  source?: string;
  type: string;
  status?: string;
  created_at?: string;
  model?: string;
  content?: string;
  thinking?: string;
  tool_calls?: RawToolCall[];
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  error?: string;
}

export interface TokenUsageSummary {
  input: number;
  output: number;
  cacheReadInputTokens: number;
  total: number;
}

export interface ObservationCounts {
  generation: number;
  agent: number;
  retriever: number;
  evaluator: number;
  guardrail: number;
  tool: number;
  event: number;
}

export interface TurnGateSummary {
  totalRuns: number;
  firstTryPassed: boolean | null;
  finalPassed: boolean | null;
  retryCount: number;
  failedGates: string[];
}

export interface AssistantToolCallOutput {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: ChatRole;
  content: string | null;
  tool_calls?: AssistantToolCallOutput[];
  tool_call_id?: string;
}

type ToolObservationType = "tool" | "retriever" | "evaluator" | "guardrail";

export interface SkillFileMatch {
  skillName: string;
  relativePath: string;
}

export interface ToolClassificationResult {
  type: ToolObservationType;
  observationName: string;
  normalizedInput?: Record<string, unknown>;
  skillMatch?: SkillFileMatch;
}

export interface ParsedGenerationObservation {
  type: "generation";
  name: "llm-generation";
  stepIndex: number;
  model: string;
  startTime: Date;
  endTime: Date;
  input: ChatMessage[];
  output: {
    role: "assistant";
    content: string | null;
    thinking?: string;
    tool_calls?: AssistantToolCallOutput[];
  };
  usageDetails: {
    input: number;
    output: number;
    input_cache_read?: number;
    total: number;
  };
  metadata: Record<string, unknown>;
  level?: "DEFAULT" | "WARNING" | "ERROR";
  statusMessage?: string;
}

export interface ParsedToolObservation {
  type: ToolObservationType;
  name: string;
  rawToolName?: string;
  stepIndex: number;
  toolCallId: string;
  startTime: Date;
  endTime: Date;
  input: Record<string, unknown>;
  output: string;
  level: "DEFAULT" | "ERROR";
  statusMessage?: string;
  metadata: Record<string, unknown>;
}

export interface ParsedEventObservation {
  type: "event";
  name: string;
  stepIndex: number;
  startTime: Date;
  endTime: Date;
  input: Record<string, unknown>;
  level: "DEFAULT" | "WARNING" | "ERROR";
  statusMessage?: string;
  metadata: Record<string, unknown>;
}

export interface ParsedAgentObservation {
  type: "agent";
  name: string;
  stepIndex: number;
  toolCallId?: string;
  subagentConversationId?: string;
  subagentConversationIds?: string[];
  role?: string;
  subagentType?: string;
  startTime: Date;
  endTime: Date;
  input: Record<string, unknown>;
  output: string;
  level: "DEFAULT" | "ERROR";
  statusMessage?: string;
  children: ParsedChildObservation[];
  usageSummary: TokenUsageSummary;
  metadata: Record<string, unknown>;
}

export type ParsedChildObservation =
  | ParsedGenerationObservation
  | ParsedToolObservation
  | ParsedAgentObservation
  | ParsedEventObservation;

export interface ParsedTurnTrace {
  turnIndex: number;
  traceSeed: string;
  traceName: "agent-turn";
  sessionId: string;
  startStepIndex: number;
  endStepIndex: number;
  endLineIndex?: number;
  startTime: Date;
  endTime: Date;
  input: string;
  output: string;
  level?: "DEFAULT" | "WARNING" | "ERROR";
  statusMessage?: string;
  children: ParsedChildObservation[];
  usageSummary: TokenUsageSummary;
  tags: string[];
  metadata: Record<string, unknown>;
}

export interface ParseTranscriptOptions {
  conversationId: string;
  modelName?: string;
  terminationReason?: string;
  afterStepIndex?: number;
  afterLineIndex?: number;
  resolveSubagentTranscript?: (subagentConversationId: string) => string | null;
  visitedConversationIds?: Set<string>;
}

export interface ParsedModelIdentifier {
  model: string;
  rawModel: string;
  reasoningEffort?: string;
  tiered?: boolean;
}

export interface ParsedSettingsChange {
  setting: string;
  from?: string;
  to: string;
  raw: string;
  normalizedModel?: string;
}

export interface ExtractedUserRequest {
  prompt: string;
  additionalMetadata?: string;
  userSettingsChange?: string;
}

export interface StopHookInput {
  conversationId?: string;
  transcriptPath?: string;
  artifactDirectoryPath?: string;
  modelName?: string;
  terminationReason?: string;
  fullyIdle?: boolean;
  continuationActive?: boolean;
  cwd?: string;
  workspacePaths?: string[];
}

export interface SessionStartHookInput {
  conversationId?: string;
  transcriptPath?: string;
  artifactDirectoryPath?: string;
  modelName?: string;
  cwd?: string;
  workspacePaths?: string[];
}

export interface ContextAnchor {
  gitSha: string;
  gitShortSha: string;
  gitBranch: string;
  isDirty: boolean;
  agentsHash: string;
  release: string;
  version: string;
}

export interface LangfuseCursorState {
  lastExportedStepIndex: number;
  lastExportedLineIndex?: number;
  lastExportedTurnIndex: number;
  updatedAt: string;
}

export interface PendingExportSpool {
  conversationId?: string;
  parentConversationId?: string;
  awaitingWorkflowMatch?: boolean;
  workspaceRoot?: string;
  cursorPath?: string;
  contextAnchor?: ContextAnchor;
  attemptCount?: number;
  pendingTurns: ParsedTurnTrace[];
  updatedAt: string;
}

export interface SubagentLinkRecord {
  subagentConversationId: string;
  parentConversationId: string;
  parentTraceId: string;
  parentSpanId: string;
  parentSessionId: string;
  agentName: string;
  updatedAt: string;
}

export interface WorkflowWatchRecord {
  taskKey: string;
  taskId: string;
  parentConversationId: string;
  parentSessionId: string;
  parentTraceId: string;
  parentSpanId: string;
  taskLogPath?: string;
  description?: string;
  status: "running" | "completed";
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface WorkflowLinkRecord {
  workerConversationId: string;
  parentConversationId: string;
  parentSessionId: string;
  parentTraceId?: string;
  parentSpanId?: string;
  taskId: string;
  taskLogPath?: string;
  updatedAt: string;
}

export type SpanExporterLike = NonNullable<
  ConstructorParameters<typeof LangfuseSpanProcessor>[0]
>["exporter"];

export type TracerProviderLike = Parameters<typeof setLangfuseTracerProvider>[0];

export type ParentSpanContextLike = NonNullable<
  Parameters<typeof startObservation>[2]
>["parentSpanContext"];

export interface RunStopHookOptions {
  dryRun?: boolean;
  persistCursorInDryRun?: boolean;
  timeoutMs?: number;
  spanExporter?: SpanExporterLike;
  skillDirs?: string[];
  spoolDir?: string;
  drainBacklog?: boolean;
  inlineSubagents?: boolean;
  orphanGraceMs?: number;
  workflowGraceMs?: number;
  simulateFlushFailure?: Error;
  onWarning?: (message: string) => void;
}

export interface RunStopHookResult {
  decision: "allow";
  exportedTurns: number;
  spooledTurns: number;
  drainedFiles: number;
  drainedTurns: number;
  spoolDir?: string;
  release: string;
  version: string;
  dryRun: boolean;
  summary: Array<{
    turnIndex: number;
    traceId: string;
    childCount: number;
    tags: string[];
    totalTokens: number;
  }>;
}

export interface DrainSpoolOptions {
  spoolDir: string;
  workspaceRoot: string;
  excludeConversationIds?: string[];
  dryRun?: boolean;
  persistCursorInDryRun?: boolean;
  timeoutMs?: number;
  spanExporter?: SpanExporterLike;
  skillDirs?: string[];
  orphanGraceMs?: number;
  workflowGraceMs?: number;
  simulateFlushFailure?: Error;
  onWarning?: (message: string) => void;
}

export interface DrainSpoolResult {
  drainedFiles: number;
  drainedTurns: number;
  failedFiles: number;
  dryRun: boolean;
  spoolDir: string;
}

export interface RunSessionStartHookOptions {
  dryRun?: boolean;
  persistCursorInDryRun?: boolean;
  timeoutMs?: number;
  spanExporter?: SpanExporterLike;
  skillDirs?: string[];
  spoolDir?: string;
  orphanGraceMs?: number;
  workflowGraceMs?: number;
  simulateFlushFailure?: Error;
  onWarning?: (message: string) => void;
}

export interface RunSessionStartHookResult extends DrainSpoolResult {
  continue: true;
}

export type { SkillReference };
