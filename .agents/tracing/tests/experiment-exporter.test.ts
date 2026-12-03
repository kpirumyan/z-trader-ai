// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { LangfuseOtelSpanAttributes } from "@langfuse/tracing";
import { describe, expect, it } from "vitest";

import {
  exportExperimentRun,
  flattenMetadataAttributes,
  parseExperimentCliArgs,
  type FetchedDatasetContext,
} from "../exporters/index.ts";
import { createTurnTraceId, parseTranscriptTurns } from "../index.ts";

interface CapturedSpan {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  attributes: Record<string, unknown>;
}

type CustomSpanExporter = NonNullable<Parameters<typeof exportExperimentRun>[1]>["spanExporter"];

function createCaptureExporter(captured: CapturedSpan[]): CustomSpanExporter {
  return {
    export(spans, resultCallback) {
      for (const span of spans) {
        const spanCtx = span.spanContext();
        const rawSpan = span as unknown as { parentSpanContext?: { spanId?: string } };

        captured.push({
          name: span.name,
          traceId: spanCtx.traceId,
          spanId: spanCtx.spanId,
          parentSpanId: rawSpan.parentSpanContext?.spanId,
          attributes: { ...span.attributes },
        });
      }

      resultCallback({ code: 0 });
    },
    shutdown: async () => {},
  };
}

function writeSampleTranscript(
  appDataDir: string,
  conversationId: string,
  userPrompt: string,
  assistantReply: string,
): void {
  const logsDir = path.join(appDataDir, "brain", conversationId, ".system_generated", "logs");

  fs.mkdirSync(logsDir, { recursive: true });

  const lines = [
    JSON.stringify({
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-12-01T18:00:00Z",
      content: `<USER_REQUEST>\n${userPrompt}\n</USER_REQUEST>`,
    }),
    JSON.stringify({
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-01T18:00:02Z",
      model: "gemini-4-neon-high",
      input_tokens: 1200,
      cache_read_tokens: 800,
      output_tokens: 95,
      thinking: "Searching references in chart module.",
      tool_calls: [
        {
          id: "call-1",
          name: "read_file",
          args: {
            Path: '"src/modules/chart/types.ts"',
          },
        },
      ],
    }),
    JSON.stringify({
      step_index: 2,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: "2026-12-01T18:00:04Z",
      content:
        "Created At: 2026-12-01T18:00:03Z\nCompleted At: 2026-12-01T18:00:04Z\nexport interface ChartWindowState {}",
    }),
    JSON.stringify({
      step_index: 3,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-01T18:00:07Z",
      model: "gemini-4-neon-high",
      input_tokens: 1500,
      cache_read_tokens: 1200,
      output_tokens: 140,
      content: assistantReply,
    }),
  ];

  fs.writeFileSync(path.join(logsDir, "transcript_full.jsonl"), `${lines.join("\n")}\n`, "utf8");
}

describe("export-experiment runner", () => {
  it("exports an isolated OTel experiment trace with dataset item attributes across root and child spans", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "z-trader-exp-test-"));

    try {
      const conversationId = "conv-baseline-1";
      const prompt = "Assess renaming ChartWindowState.symbol.";
      const reply = "Updated files: src/modules/chart/types.ts, chart-store.ts, chart.test.tsx.";

      writeSampleTranscript(tempDir, conversationId, prompt, reply);

      const captured: CapturedSpan[] = [];
      const fetchedContext: FetchedDatasetContext = {
        datasetId: "ds_123",
        datasetName: "agent-code-nav",
        itemsById: new Map([
          [
            "nav-impact-chart-symbol-rename",
            {
              id: "nav-impact-chart-symbol-rename",
              input: { prompt },
              expectedOutput: {
                keyFiles: ["src/modules/chart/types.ts"],
                keyFacts: ["Line 25"],
              },
              metadata: { category: "disambiguation-impact", favors: "semantic" },
              version: "2026-12-01T19:48:00.367Z",
            },
          ],
        ]),
      };

      const result = await exportExperimentRun(
        {
          datasetName: "agent-code-nav",
          experimentName: "baseline-grep",
          description: "Baseline grep and read_file run",
          metadata: { variant: "baseline", tools: ["grep", "read_file"] },
          items: [
            {
              datasetItemId: "nav-impact-chart-symbol-rename",
              conversationId,
            },
          ],
        },
        {
          appDataDir: tempDir,
          dryRun: false,
          spanExporter: createCaptureExporter(captured),
          skillDirs: [],
          datasetLoader: async () => fetchedContext,
        },
      );

      expect(result.datasetId).toBe("ds_123");
      expect(result.environment).toBe("experiment");
      expect(result.exportedItems).toBe(1);
      expect(result.items[0]?.durationMs).toBe(7000);
      expect(result.items[0]?.tokens).toEqual({
        input: 2700,
        cacheReadInputTokens: 2000,
        output: 235,
        total: 4935,
      });

      const raw = fs.readFileSync(
        path.join(
          tempDir,
          "brain",
          conversationId,
          ".system_generated",
          "logs",
          "transcript_full.jsonl",
        ),
        "utf8",
      );
      const [parsedTurn] = parseTranscriptTurns(raw, { conversationId });
      const prodTraceId = await createTurnTraceId(parsedTurn);

      expect(result.items[0]?.traceId).not.toBe(prodTraceId);

      const rootSpan = captured.find((span) => span.name === "agent-turn");

      expect(rootSpan).toBeDefined();
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.ENVIRONMENT]).toBe("experiment");
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_ID]).toBe(
        result.experimentId,
      );
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_NAME]).toBe(
        "baseline-grep",
      );
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_DATASET_ID]).toBe("ds_123");
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_ID]).toBe(
        "nav-impact-chart-symbol-rename",
      );
      expect(
        rootSpan?.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_ROOT_OBSERVATION_ID],
      ).toBe(rootSpan?.spanId);
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_DESCRIPTION]).toBe(
        "Baseline grep and read_file run",
      );
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_VERSION]).toBe(
        "2026-12-01T19:48:00.367Z",
      );
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_EXPECTED_OUTPUT]).toBe(
        JSON.stringify({
          keyFiles: ["src/modules/chart/types.ts"],
          keyFacts: ["Line 25"],
        }),
      );
      expect(rootSpan?.attributes["langfuse.experiment.metadata.variant"]).toBe("baseline");
      expect(rootSpan?.attributes["langfuse.experiment.item.metadata.favors"]).toBe("semantic");
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.OBSERVATION_INPUT]).toBe(
        JSON.stringify({ prompt }),
      );
      expect(rootSpan?.attributes[LangfuseOtelSpanAttributes.OBSERVATION_OUTPUT]).toBe(reply);

      const childSpans = captured.filter((span) => span.spanId !== rootSpan?.spanId);

      expect(childSpans.length).toBeGreaterThanOrEqual(3);

      const genSpan = childSpans.find((span) => span.name === "llm-generation");

      expect(genSpan?.attributes[LangfuseOtelSpanAttributes.OBSERVATION_MODEL]).toBe(
        "gemini-4-neon",
      );

      for (const child of childSpans) {
        expect(child.traceId).toBe(rootSpan?.traceId);
        expect(child.attributes[LangfuseOtelSpanAttributes.ENVIRONMENT]).toBe("experiment");
        expect(child.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_ID]).toBe(
          result.experimentId,
        );
        expect(child.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_ID]).toBe(
          "nav-impact-chart-symbol-rename",
        );
        expect(
          child.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_ITEM_ROOT_OBSERVATION_ID],
        ).toBe(rootSpan?.spanId);
        expect(child.attributes[LangfuseOtelSpanAttributes.EXPERIMENT_DESCRIPTION]).toBeUndefined();
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("flattens metadata attributes and parses CLI arguments cleanly", () => {
    expect(
      flattenMetadataAttributes("langfuse.experiment.metadata", {
        variant: "option-a",
        retries: 0,
        nested: { a: 1 },
        ignored: undefined,
      }),
    ).toEqual({
      "langfuse.experiment.metadata.variant": "option-a",
      "langfuse.experiment.metadata.retries": "0",
      "langfuse.experiment.metadata.nested": '{"a":1}',
    });

    expect(
      parseExperimentCliArgs([
        "--manifest",
        "runs/baseline.json",
        "--experiment-name",
        "baseline-v1",
        "--dry-run",
        "--no-fetch-dataset",
      ]),
    ).toEqual({
      manifestPath: "runs/baseline.json",
      experimentName: "baseline-v1",
      experimentId: undefined,
      datasetName: undefined,
      dryRun: true,
      fetchDataset: false,
      inlineSubagents: true,
      appDataDir: undefined,
      cwd: undefined,
      timeoutMs: undefined,
    });
  });
});
