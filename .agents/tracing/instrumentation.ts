import crypto from "node:crypto";

import { isDefaultExportSpan, LangfuseSpanProcessor } from "@langfuse/otel";
import { setLangfuseTracerProvider } from "@langfuse/tracing";
import { NodeSDK } from "@opentelemetry/sdk-node";

import type { SkillReference, SpanExporterLike, TracerProviderLike } from "./types.ts";

export const DEFAULT_TIMEOUT_MS = 5000;
export const LINK_ANCHOR_SPAN_NAME = "__langfuse_link_anchor__";

export class FlushTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number, label: string) {
    super(`${label} timed out after ${timeoutMs}ms`);
    this.name = "FlushTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

type NodeSdkIdGenerator = NonNullable<ConstructorParameters<typeof NodeSDK>[0]>["idGenerator"];
type SpanProcessorLike = NonNullable<
  NonNullable<ConstructorParameters<typeof NodeSDK>[0]>["spanProcessors"]
>[number];

let pendingDeterministicSpanId: string | undefined;

export function deriveDeterministicSpanId(seed: string): string {
  const hex = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 16);

  return hex === "0000000000000000" ? "0000000000000001" : hex;
}

export function withDeterministicSpanId<T>(seed: string, fn: () => T): T {
  const prevSpanId = pendingDeterministicSpanId;

  pendingDeterministicSpanId = deriveDeterministicSpanId(seed);

  try {
    return fn();
  } finally {
    pendingDeterministicSpanId = prevSpanId;
  }
}

const deterministicIdGenerator: NonNullable<NodeSdkIdGenerator> = {
  generateTraceId(): string {
    return crypto.randomBytes(16).toString("hex");
  },
  generateSpanId(): string {
    if (pendingDeterministicSpanId) {
      const spanId = pendingDeterministicSpanId;

      pendingDeterministicSpanId = undefined;

      return spanId;
    }

    return crypto.randomBytes(8).toString("hex");
  },
};

export function createNoopSpanExporter(): SpanExporterLike {
  return {
    export(_spans, resultCallback) {
      resultCallback({ code: 0 });
    },
    shutdown: async () => {},
  };
}

export interface TracingSession {
  sdk: NodeSDK;
  processor: LangfuseSpanProcessor;
  getExportFailure?: () => Error | undefined;
}

export function startTracingSession(options: {
  release: string;
  dryRun: boolean;
  spanExporter?: SpanExporterLike;
  availableSkills?: SkillReference[];
  environment?: string;
  extraSpanProcessors?: SpanProcessorLike[];
  timeoutMs?: number;
}): TracingSession {
  const rawExporter =
    options.spanExporter ?? (options.dryRun ? createNoopSpanExporter() : undefined);
  let capturedExportError: Error | undefined;
  const exporter: SpanExporterLike | undefined = rawExporter
    ? {
        export(spans, resultCallback) {
          rawExporter.export(spans, (result) => {
            if (Number(result.code) !== 0 && !capturedExportError) {
              capturedExportError =
                result.error instanceof Error
                  ? result.error
                  : new Error("OpenTelemetry span export failed");
            }

            resultCallback(result);
          });
        },
        forceFlush: rawExporter.forceFlush ? () => rawExporter.forceFlush!() : undefined,
        shutdown: () => rawExporter.shutdown(),
      }
    : undefined;
  const effectiveTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // Keep the HTTP transport timeout strictly under the wall budget so timed-out sockets are destroyed before flush rejection.
  const otlpTimeoutSeconds = Math.max(1, Math.min(4.5, (effectiveTimeoutMs - 300) / 1000));
  const processor = new LangfuseSpanProcessor({
    exporter,
    exportMode: exporter ? "immediate" : "batched",
    publicKey: process.env.LANGFUSE_PUBLIC_KEY ?? "pk-lf-dry-run",
    secretKey: process.env.LANGFUSE_SECRET_KEY ?? "sk-lf-dry-run",
    baseUrl: process.env.LANGFUSE_BASE_URL ?? process.env.LANGFUSE_HOST,
    release: options.release,
    environment: options.environment ?? process.env.LANGFUSE_TRACING_ENVIRONMENT ?? "development",
    ...(options.availableSkills && options.availableSkills.length > 0
      ? { skills: { available: options.availableSkills } }
      : {}),
    shouldExportSpan: ({ otelSpan }) =>
      isDefaultExportSpan(otelSpan) && otelSpan.name !== LINK_ANCHOR_SPAN_NAME,
    mediaUploadEnabled: false,
    timeout: otlpTimeoutSeconds,
  });

  const sdk = new NodeSDK({
    spanProcessors: [...(options.extraSpanProcessors ?? []), processor],
    logRecordProcessors: [],
    autoDetectResources: false,
    idGenerator: deterministicIdGenerator,
  });

  sdk.start();

  const internalProvider = (sdk as unknown as { _tracerProvider?: TracerProviderLike })
    ._tracerProvider;

  if (internalProvider) {
    setLangfuseTracerProvider(internalProvider);
  }

  return { sdk, processor, getExportFailure: () => capturedExportError };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new FlushTimeoutError(timeoutMs, label));
    }, timeoutMs);

    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export async function flushAndShutdown(
  session: TracingSession,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<void> {
  await withTimeout(
    (async () => {
      await session.processor.forceFlush();

      const exportFailure = session.getExportFailure?.();

      if (exportFailure) {
        throw exportFailure;
      }

      await session.sdk.shutdown();
    })(),
    timeoutMs,
    "Langfuse span export flush",
  );
}

export function resetTracingProvider(): void {
  pendingDeterministicSpanId = undefined;
  setLangfuseTracerProvider(null);
}
