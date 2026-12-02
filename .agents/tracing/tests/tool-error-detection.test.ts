// @vitest-environment node
import { describe, expect, it } from "vitest";

import { parseTranscriptTurns } from "../index.ts";

interface StepFixture {
  step_index: number;
  type: string;
  status?: string;
  source?: string;
  created_at?: string;
  content?: string;
  error?: string;
  tool_calls?: Array<{
    id?: string;
    name: string;
    args?: Record<string, unknown>;
  }>;
}

function buildJsonl(steps: StepFixture[]): string {
  return steps.map((step) => JSON.stringify(step)).join("\n");
}

function buildSingleRunCommandTranscript(commandLine: string, genericStep: Partial<StepFixture>) {
  return buildJsonl([
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-12-01T10:00:00Z",
      content: "<USER_REQUEST>\nRun command\n</USER_REQUEST>",
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-01T10:00:01Z",
      tool_calls: [
        {
          name: "run_command",
          args: { CommandLine: JSON.stringify(commandLine) },
        },
      ],
    },
    {
      step_index: 2,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: "2026-12-01T10:00:02Z",
      ...genericStep,
    },
    {
      step_index: 3,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-01T10:00:03Z",
      content: "Done.",
    },
  ]);
}

describe("TOOL_ERROR_SPEC: silent run_command error detection (current, legacy, truncated)", () => {
  it("detects silent run_command exit code 1 with CommandNotFoundException (bug 263634e9)", () => {
    const raw = buildSingleRunCommandTranscript("rg foo src/", {
      status: "DONE",
      content: [
        "Created At: 2026-12-01T14:00:01+04:00",
        "Completed At: 2026-12-01T14:00:02+04:00",
        "Command exited with code 1.",
        "",
        "Command output:",
        "rg : The term 'rg' is not recognized as the name of a cmdlet, function, script file, or operable program.",
        "    + CategoryInfo          : ObjectNotFound: (rg:String) [], CommandNotFoundException",
        "    + FullyQualifiedErrorId : CommandNotFoundException",
      ].join("\n"),
    });

    const turns = parseTranscriptTurns(raw, {
      conversationId: "263634e9-cdc1-48a4-969b-911a929de836",
    });

    expect(turns).toHaveLength(1);
    expect(turns[0].metadata.errorCount).toBe(1);
    expect(turns[0].metadata.failedTools).toEqual(["run_command:rg (step 2)"]);

    const toolObs = turns[0].children.find((c) => c.type === "tool");

    expect(toolObs).toBeDefined();
    expect(toolObs?.level).toBe("ERROR");
    expect(toolObs?.statusMessage).toContain("Command exited with code 1.");
    expect(toolObs?.statusMessage).toContain("rg : The term 'rg' is not recognized");
  });

  it("detects legacy 'The command exited with code 1.' format", () => {
    const raw = buildSingleRunCommandTranscript("node scripts/missing.mjs", {
      status: "DONE",
      content: [
        "Created At: 2026-12-01T14:00:01+04:00",
        "Completed At: 2026-12-01T14:00:02+04:00",
        "The command exited with code 1.",
        "",
        "Output:",
        "Error: Cannot find module scripts/missing.mjs",
      ].join("\n"),
    });

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-legacy-exit" });

    expect(turns[0].metadata.errorCount).toBe(1);
    expect(turns[0].metadata.failedTools).toEqual(["run_command:node (step 2)"]);

    const toolObs = turns[0].children.find((c) => c.type === "tool");

    expect(toolObs?.level).toBe("ERROR");
    expect(toolObs?.statusMessage).toBe(
      "Command exited with code 1. — Error: Cannot find module scripts/missing.mjs",
    );
  });

  it.each([
    { code: 2, cmd: "rg --invalid-flag" },
    { code: 127, cmd: "nonexistent-bin" },
    { code: -1, cmd: "node crash.js" },
  ])("detects non-zero exit code $code as ERROR", ({ code, cmd }) => {
    const raw = buildSingleRunCommandTranscript(cmd, {
      status: "DONE",
      content: `Command exited with code ${code}.\n\nCommand output:\nFailed with ${code}`,
    });

    const turns = parseTranscriptTurns(raw, { conversationId: `conv-exit-${code}` });

    expect(turns[0].metadata.errorCount).toBe(1);

    const toolObs = turns[0].children.find((c) => c.type === "tool");

    expect(toolObs?.level).toBe("ERROR");
    expect(toolObs?.statusMessage).toBe(`Command exited with code ${code}. — Failed with ${code}`);
  });

  it("detects silent 'Command failed to run:' runner/sandbox errors", () => {
    const raw = buildSingleRunCommandTranscript("git status", {
      status: "DONE",
      content: [
        "Created At: 2026-12-01T14:00:01+04:00",
        "Completed At: 2026-12-01T14:00:01+04:00",
        "Command failed to run: sandbox configuration error: deny .env: non-absolute file path.",
      ].join("\n"),
    });

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-failed-to-run" });

    expect(turns[0].metadata.errorCount).toBe(1);
    expect(turns[0].metadata.failedTools).toEqual(["run_command:git:status (step 2)"]);

    const toolObs = turns[0].children.find((c) => c.type === "tool");

    expect(toolObs?.level).toBe("ERROR");
    expect(toolObs?.statusMessage).toBe(
      "Command failed to run: sandbox configuration error: deny .env: non-absolute file path.",
    );
  });

  it("strips truncated output preamble and inner timing headers before detecting non-zero exit", () => {
    const raw = buildSingleRunCommandTranscript("node build.mjs", {
      status: "DONE",
      content: [
        "The tool's output was truncated due to being too long. You can find the full output in a file at file:///C:/tmp/output.txt.",
        "",
        "Here is a preview with the middle of the output truncated:",
        "Created At: 2026-12-01T14:00:01+04:00",
        "Completed At: 2026-12-01T14:00:05+04:00",
        "Command exited with code 1.",
        "",
        "Command output:",
        "$ node build.mjs",
        "Fatal build error: missing entrypoint",
      ].join("\n"),
    });

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-truncated-err" });

    expect(turns[0].metadata.errorCount).toBe(1);

    const toolObs = turns[0].children.find((c) => c.type === "tool");

    expect(toolObs?.level).toBe("ERROR");
    expect(toolObs?.statusMessage).toBe(
      "Command exited with code 1. — Fatal build error: missing entrypoint",
    );
  });
});

describe("TOOL_ERROR_SPEC: Decision 1B (tool_error_count vs gate_outcome)", () => {
  it.each([
    { cmd: "pnpm check:fast", expectedType: "evaluator", expectedName: "run_command:check:fast" },
    { cmd: "pnpm typecheck", expectedType: "guardrail", expectedName: "run_command:typecheck" },
    { cmd: "pnpm test:unit", expectedType: "evaluator", expectedName: "run_command:test:unit" },
    { cmd: "pnpm lint", expectedType: "guardrail", expectedName: "run_command:lint" },
    { cmd: "pnpm knip", expectedType: "guardrail", expectedName: "run_command:knip" },
    { cmd: "pnpm adr:check", expectedType: "guardrail", expectedName: "run_command:adr:check" },
  ])(
    "records normal check failure for $cmd in gateSummary with level ERROR while keeping errorCount=0",
    ({ cmd, expectedType, expectedName }) => {
      const raw = buildSingleRunCommandTranscript(cmd, {
        status: "DONE",
        content: [
          "Created At: 2026-12-01T14:00:01+04:00",
          "Completed At: 2026-12-01T14:00:04+04:00",
          "Command exited with code 1.",
          "",
          "Command output:",
          `$ ${cmd}`,
          "Check failed: 1 violation found",
        ].join("\n"),
      });

      const turns = parseTranscriptTurns(raw, { conversationId: `conv-gate-${expectedName}` });
      const gateObs = turns[0].children.find((c) => c.type === expectedType);

      expect(gateObs).toBeDefined();
      expect(gateObs?.name).toBe(expectedName);
      expect(gateObs?.level).toBe("ERROR");
      expect(gateObs?.statusMessage).toBe(
        "Command exited with code 1. — Check failed: 1 violation found",
      );

      expect(turns[0].metadata.gateSummary).toEqual({
        totalRuns: 1,
        firstTryPassed: false,
        finalPassed: false,
        retryCount: 0,
        failedGates: [expectedName],
      });
      expect(turns[0].metadata.errorCount).toBe(0);
      expect(turns[0].metadata.failedTools).toEqual([]);
    },
  );

  it("tracks retried gate passing on second try with retryCount=1 and errorCount=0", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nFix failing test\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:01Z",
        tool_calls: [{ name: "run_command", args: { CommandLine: '"pnpm test:unit"' } }],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-01T10:00:03Z",
        content: "Command exited with code 1.\n\nCommand output:\nFAIL src/foo.test.ts",
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:04Z",
        tool_calls: [{ name: "run_command", args: { CommandLine: '"pnpm test:unit"' } }],
      },
      {
        step_index: 4,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-01T10:00:06Z",
        content: "Command exited with code 0.\n\nCommand output:\nPASS src/foo.test.ts",
      },
      {
        step_index: 5,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:07Z",
        content: "All tests pass now.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-gate-retry" });

    expect(turns[0].metadata.gateSummary).toEqual({
      totalRuns: 2,
      firstTryPassed: false,
      finalPassed: true,
      retryCount: 1,
      failedGates: ["run_command:test:unit"],
    });
    expect(turns[0].metadata.errorCount).toBe(0);
    expect(turns[0].metadata.failedTools).toEqual([]);
  });

  it.each([
    {
      label: "Command failed to run",
      cmd: "pnpm check:fast",
      step: {
        status: "DONE",
        content: "Command failed to run: sandbox error: cannot spawn process",
      },
    },
    {
      label: "status ERROR",
      cmd: "pnpm check:fast",
      step: {
        status: "ERROR",
        error: "permission denied",
        content: "Encountered error in step execution: permission denied",
      },
    },
    {
      label: "status INVALID",
      cmd: "pnpm check:fast",
      step: {
        status: "INVALID",
        error: "invalid arguments",
        content: "Error invalid tool call: invalid arguments",
      },
    },
    {
      label: "PowerShell CommandNotFoundException",
      cmd: "pnpm check:fast",
      step: {
        status: "DONE",
        content: [
          "Command exited with code 1.",
          "",
          "Command output:",
          "pnpm : The term 'pnpm' is not recognized as the name of a cmdlet, function, script file, or operable program.",
          "    + FullyQualifiedErrorId : CommandNotFoundException",
        ].join("\n"),
      },
    },
    {
      label: "PowerShell ParserError on &&",
      cmd: "pnpm lint && pnpm typecheck",
      step: {
        status: "DONE",
        content: [
          "Command exited with code 1.",
          "",
          "Command output:",
          "At line:1 char:11",
          "+ pnpm lint && pnpm typecheck",
          "+           ~~",
          "The token '&&' is not a valid statement separator in this version.",
          "    + CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException",
        ].join("\n"),
      },
    },
  ])(
    "counts broken gate invocation ($label) in both level ERROR and errorCount",
    ({ cmd, step }) => {
      const raw = buildSingleRunCommandTranscript(cmd, step);
      const turns = parseTranscriptTurns(raw, { conversationId: "conv-broken-gate" });

      expect(turns[0].metadata.errorCount).toBe(1);
      expect(turns[0].metadata.failedTools).toHaveLength(1);

      const gateObs = turns[0].children.find(
        (c) => c.type === "evaluator" || c.type === "guardrail",
      );

      expect(gateObs?.level).toBe("ERROR");
      expect(turns[0].metadata.gateSummary).toMatchObject({
        totalRuns: 1,
        firstTryPassed: false,
        finalPassed: false,
      });
    },
  );
});

describe("TOOL_ERROR_SPEC: Decision 2A (strict false-positive exclusions at exit code 1)", () => {
  it.each([
    {
      cmd: 'git grep "nonexistent"',
      output: "Command exited with code 1.\n\nNo output from the command.",
    },
    {
      cmd: 'rg "nonexistent" src/',
      output: "Command exited with code 1.\n\nNo output from the command.",
    },
    {
      cmd: 'grep -rn "nonexistent" src/',
      output: "Command exited with code 1.\n\nStdout:\n\nStderr:\n",
    },
    {
      cmd: 'findstr /s "nonexistent" *.ts',
      output: "Command exited with code 1.\n\nNo output from the command.",
    },
    {
      cmd: 'Select-String -Path "src/*.ts" -Pattern "nonexistent"',
      output: "Command exited with code 1.\n\nNo output from the command.",
    },
    {
      cmd: 'Get-Content foo.txt | Select-String "nonexistent"',
      output: "Command exited with code 1.\n\nNo output from the command.",
    },
  ])("excludes search 0-match ($cmd) with empty output from errors", ({ cmd, output }) => {
    const raw = buildSingleRunCommandTranscript(cmd, { status: "DONE", content: output });
    const turns = parseTranscriptTurns(raw, { conversationId: "conv-search-empty" });
    const toolObs = turns[0].children.find((c) => c.type === "tool");

    expect(toolObs?.level).toBe("DEFAULT");
    expect(turns[0].metadata.errorCount).toBe(0);
    expect(turns[0].metadata.failedTools).toEqual([]);
  });

  it("keeps git grep with exit code 1 and fatal/ParserError output as ERROR", () => {
    const fatalRaw = buildSingleRunCommandTranscript('git grep "foo" -- badref', {
      status: "DONE",
      content: "Command exited with code 1.\n\nCommand output:\nfatal: bad revision 'badref'",
    });
    const fatalTurns = parseTranscriptTurns(fatalRaw, { conversationId: "conv-git-grep-fatal" });

    expect(fatalTurns[0].metadata.errorCount).toBe(1);
    expect(fatalTurns[0].children.find((c) => c.type === "tool")?.level).toBe("ERROR");

    const parserErrRaw = buildSingleRunCommandTranscript('git grep "foo" && echo ok', {
      status: "DONE",
      content:
        "Command exited with code 1.\n\nCommand output:\nParserError: The token '&&' is not a valid statement separator",
    });
    const parserErrTurns = parseTranscriptTurns(parserErrRaw, {
      conversationId: "conv-git-grep-parser",
    });

    expect(parserErrTurns[0].metadata.errorCount).toBe(1);
    expect(parserErrTurns[0].children.find((c) => c.type === "tool")?.level).toBe("ERROR");
  });

  it.each(["git diff --exit-code", "git diff --no-index a.txt b.txt", "diff -u a.txt b.txt"])(
    "excludes %s with exit code 1 and normal diff output from errors",
    (cmd) => {
      const raw = buildSingleRunCommandTranscript(cmd, {
        status: "DONE",
        content: [
          "Command exited with code 1.",
          "",
          "Command output:",
          "diff --git a/a.txt b/a.txt",
          "--- a/a.txt",
          "+++ b/a.txt",
          "@@ -1 +1 @@",
          "-error: old",
          "+error: new",
        ].join("\n"),
      });

      const turns = parseTranscriptTurns(raw, { conversationId: "conv-diff-ok" });
      const toolObs = turns[0].children.find((c) => c.type === "tool");

      expect(toolObs?.level).toBe("DEFAULT");
      expect(turns[0].metadata.errorCount).toBe(0);
    },
  );

  it("keeps git diff with exit code 1 and fatal error output as ERROR", () => {
    const raw = buildSingleRunCommandTranscript("git diff --exit-code badref", {
      status: "DONE",
      content:
        "Command exited with code 1.\n\nCommand output:\nfatal: ambiguous argument 'badref': unknown revision",
    });

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-diff-fatal" });

    expect(turns[0].metadata.errorCount).toBe(1);
    expect(turns[0].children.find((c) => c.type === "tool")?.level).toBe("ERROR");
  });

  it.each([
    "curl.exe -s http://127.0.0.1:3000/health",
    "Get-Command missing-tool -ErrorAction SilentlyContinue",
    "Get-Process missing-proc -ErrorAction SilentlyContinue",
    "Get-ChildItem C:\\restricted -ErrorAction SilentlyContinue",
  ])("does NOT mask %s when exiting with code 1 and empty output", (cmd) => {
    const raw = buildSingleRunCommandTranscript(cmd, {
      status: "DONE",
      content: "Command exited with code 1.\n\nNo output from the command.",
    });

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-no-mask" });

    expect(turns[0].metadata.errorCount).toBe(1);
    expect(turns[0].children.find((c) => c.type === "tool")?.level).toBe("ERROR");
  });

  it("never flags exit code 0 even with stderr text or truncation preamble", () => {
    const raw = buildSingleRunCommandTranscript("pnpm build", {
      status: "DONE",
      content: [
        "The tool's output was truncated due to being too long. You can find the full output in a file at file:///C:/tmp/out.txt.",
        "",
        "Here is a preview with the middle of the output truncated:",
        "Created At: 2026-12-01T14:00:01+04:00",
        "Completed At: 2026-12-01T14:00:05+04:00",
        "Command exited with code 0.",
        "",
        "Stderr:",
        "DeprecationWarning: something benign",
      ].join("\n"),
    });

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-exit-zero" });

    expect(turns[0].metadata.errorCount).toBe(0);
    expect(turns[0].children.find((c) => c.type === "tool")?.level).toBe("DEFAULT");
  });
});

describe("TOOL_ERROR_SPEC: universal GENERIC statuses, non-run_command traps, and parallel pairing", () => {
  it("flags status INVALID even when error field is omitted", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nWrite file\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:01Z",
        tool_calls: [{ name: "write_file", args: { Path: '""', Content: '"hello"' } }],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        status: "INVALID",
        created_at: "2026-12-01T10:00:02Z",
        content: "Error invalid tool call: /Path minLength: got 0, want 1",
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:03Z",
        content: "Fixing path.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-invalid" });
    const toolObs = turns[0].children.find((c) => c.type === "tool");

    expect(toolObs?.level).toBe("ERROR");
    expect(toolObs?.statusMessage).toContain("Error invalid tool call");
    expect(turns[0].metadata.errorCount).toBe(1);
    expect(turns[0].metadata.failedTools).toEqual(["write_file (step 2)"]);
  });

  it("keeps status RUNNING non-error for run_command, schedule, and run_workflow", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nLaunch background jobs\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:01Z",
        tool_calls: [
          { name: "run_command", args: { CommandLine: '"pnpm dev"' } },
          { name: "schedule", args: { DurationSeconds: "60", Prompt: '"Check status"' } },
          { name: "run_workflow", args: { Script: '"print(1)"' } },
        ],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        created_at: "2026-12-01T10:00:02Z",
        content: "Tool is running as a background task with task id: conv-running/task-2",
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        created_at: "2026-12-01T10:00:02Z",
        content: "Timer scheduled",
      },
      {
        step_index: 4,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        created_at: "2026-12-01T10:00:02Z",
        content: "Tool is running as a background task with task id: conv-running/task-4",
      },
      {
        step_index: 5,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:03Z",
        content: "Started background tasks.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-running" });

    expect(turns[0].metadata.errorCount).toBe(0);
    expect(turns[0].metadata.failedTools).toEqual([]);

    for (const child of turns[0].children) {
      if (child.type === "tool") {
        expect(child.level).toBe("DEFAULT");
      }
    }
  });

  it("never flags DONE bodies of manage_task, read_file, search_web, or call_mcp_tool even when they contain error text", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nInspect status and docs\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:01Z",
        tool_calls: [
          { name: "manage_task", args: { Action: '"status"', TaskId: '"conv/task-9"' } },
          { name: "read_file", args: { Path: '"c:\\\\repo\\\\TOOL_ERROR_SPEC.md"' } },
          { name: "search_web", args: { query: '"Command exited with code 1."' } },
          {
            name: "call_mcp_tool",
            args: { ServerName: '"next-devtools"', ToolName: '"nextjs_docs"' },
          },
        ],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-01T10:00:02Z",
        content: "Task: conv/task-9\nStatus: ERROR\nCommand exited with code 1.",
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-01T10:00:02Z",
        content: "Command exited with code 1.\nCommand failed to run: example in doc",
      },
      {
        step_index: 4,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-01T10:00:02Z",
        content: "Error: this web search result discusses Command exited with code 1.",
      },
      {
        step_index: 5,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-01T10:00:02Z",
        content: "Error handling docs: Command failed to run: example",
      },
      {
        step_index: 6,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:03Z",
        content: "Reviewed all four.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-no-text-scan" });

    expect(turns[0].metadata.errorCount).toBe(0);
    expect(turns[0].metadata.failedTools).toEqual([]);

    for (const child of turns[0].children) {
      if (child.type === "tool" || child.type === "retriever") {
        expect(child.level).toBe("DEFAULT");
      }
    }
  });

  it("keeps unanswered ask_question without a paired GENERIC step as DEFAULT with errorCount=0", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nHelp me decide\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:01Z",
        tool_calls: [
          {
            name: "ask_question",
            args: { questions: '[{"question":"Option?","options":["A","B"]}]' },
          },
        ],
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-ask-unanswered" });
    const askObs = turns[0].children.find((c) => c.type === "tool" && c.name === "ask_question");

    expect(askObs?.level).toBe("DEFAULT");
    expect(turns[0].metadata.errorCount).toBe(0);
    expect(turns[0].metadata.failedTools).toEqual([]);
  });

  it("pairs out-of-order parallel GENERIC steps by step_index so fast INVALID failure is attributed to call #2", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nRead and edit in parallel\n</USER_REQUEST>",
      },
      {
        step_index: 10,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:01Z",
        tool_calls: [
          { name: "read_file", args: { Path: '"c:\\\\repo\\\\ok.ts"' } },
          { name: "edit_file", args: { Path: '""', Target: '""', Replacement: '"x"' } },
        ],
      },
      // Call #2 (step_index 12) failed fast and was written to JSONL before call #1 (step_index 11)
      {
        step_index: 12,
        source: "MODEL",
        type: "GENERIC",
        status: "INVALID",
        error: "invalid arguments: /Path must not be empty",
        created_at: "2026-12-01T10:00:01.100Z",
        content: "Error invalid tool call: /Path must not be empty",
      },
      {
        step_index: 11,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-12-01T10:00:02.000Z",
        content: "export const ok = true;",
      },
      {
        step_index: 13,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:03Z",
        content: "Saw invalid edit_file call.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-parallel-ooo" });
    const readObs = turns[0].children.find((c) => c.type === "retriever" && c.name === "read_file");
    const editObs = turns[0].children.find((c) => c.type === "tool" && c.name === "edit_file");

    expect(readObs?.type).toBe("retriever");

    if (readObs?.type === "retriever") {
      expect(readObs.level).toBe("DEFAULT");
      expect(readObs.output).toBe("export const ok = true;");
      expect(readObs.stepIndex).toBe(11);
    }

    expect(editObs?.type).toBe("tool");

    if (editObs?.type === "tool") {
      expect(editObs.level).toBe("ERROR");
      expect(editObs.statusMessage).toBe("invalid arguments: /Path must not be empty");
      expect(editObs.stepIndex).toBe(12);
    }

    expect(turns[0].metadata.errorCount).toBe(1);
    expect(turns[0].metadata.failedTools).toEqual(["edit_file (step 12)"]);
  });
});

describe("TOOL_ERROR_SPEC: async SYSTEM_MESSAGE background task handling", () => {
  it("flags async workflow 'failed with result:' as ERROR event and increments errorCount", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nRun workflow\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:01Z",
        tool_calls: [{ name: "run_workflow", args: { Script: '"def broken(:"' } }],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        created_at: "2026-12-01T10:00:02Z",
        content: "Tool is running as a background task with task id: conv-wf-fail/task-2",
      },
      {
        step_index: 3,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-01T10:00:03Z",
        content: [
          "<SYSTEM_MESSAGE>",
          '[Message] timestamp=2026-12-01T10:00:03Z sender=conv-wf-fail/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "conv-wf-fail/task-2" failed with result:',
          "Encountered error in tool execution: workflow syntax error: expected ')' at line 1",
          "",
          "Log: file:///C:/tmp/task-2.log",
          "</SYSTEM_MESSAGE>",
        ].join("\n"),
      },
      {
        step_index: 4,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:04Z",
        content: "Workflow had a syntax error.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-wf-fail" });
    const eventObs = turns[0].children.find((c) => c.type === "event");

    expect(eventObs?.level).toBe("ERROR");
    expect(eventObs?.statusMessage).toBe("workflow syntax error: expected ')' at line 1");
    expect(turns[0].metadata.errorCount).toBe(1);
    expect(turns[0].metadata.failedTools).toEqual(["system:message (step 3)"]);
  });

  it("evaluates async run_command 'finished with result:' with truncation stripping, 2A, and 1B rules", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nRun background commands\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:01Z",
        tool_calls: [
          { name: "run_command", args: { CommandLine: '"rg nonexistent src/"' } },
          { name: "run_command", args: { CommandLine: '"pnpm test:unit"' } },
          { name: "run_command", args: { CommandLine: '"node scripts/broken.mjs"' } },
        ],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        created_at: "2026-12-01T10:00:02Z",
        content: "Tool is running as a background task with task id: conv-bg-cmd/task-2",
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        created_at: "2026-12-01T10:00:02Z",
        content: "Tool is running as a background task with task id: conv-bg-cmd/task-3",
      },
      {
        step_index: 4,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        created_at: "2026-12-01T10:00:02Z",
        content: "Tool is running as a background task with task id: conv-bg-cmd/task-4",
      },
      // Task 2: rg 0-match with trailing Log line -> excluded by Decision 2A
      {
        step_index: 5,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-01T10:00:05Z",
        content: [
          "<SYSTEM_MESSAGE>",
          '[Message] timestamp=2026-12-01T10:00:05Z sender=conv-bg-cmd/task-2 content=Task id "conv-bg-cmd/task-2" finished with result:',
          "Command exited with code 1.",
          "",
          "No output from the command.",
          "",
          "Log: file:///C:/tmp/task-2.log",
          "</SYSTEM_MESSAGE>",
        ].join("\n"),
      },
      // Task 3: same-turn async gate failure -> updates gate observation + event ERROR, errorCount stays 0 under 1B
      {
        step_index: 6,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-01T10:00:06Z",
        content: [
          "<SYSTEM_MESSAGE>",
          '[Message] timestamp=2026-12-01T10:00:06Z sender=conv-bg-cmd/task-3 content=Task id "conv-bg-cmd/task-3" finished with result:',
          "The tool's output was truncated due to being too long. You can find the full output in a file at file:///C:/tmp/out.txt.",
          "",
          "Here is a preview with the middle of the output truncated:",
          "Created At: 2026-12-01T10:00:02Z",
          "Completed At: 2026-12-01T10:00:06Z",
          "Command exited with code 1.",
          "",
          "Command output:",
          "FAIL src/modules/chart/chart.test.ts",
          "",
          "Log: file:///C:/tmp/task-3.log",
          "</SYSTEM_MESSAGE>",
        ].join("\n"),
      },
      // Task 4: async non-gate tool failure -> event ERROR + errorCount=1
      {
        step_index: 7,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-01T10:00:07Z",
        content: [
          "<SYSTEM_MESSAGE>",
          '[Message] timestamp=2026-12-01T10:00:07Z sender=conv-bg-cmd/task-4 content=Task id "conv-bg-cmd/task-4" finished with result:',
          "Command exited with code 1.",
          "",
          "Command output:",
          "ReferenceError: boom is not defined",
          "",
          "Log: file:///C:/tmp/task-4.log",
          "</SYSTEM_MESSAGE>",
        ].join("\n"),
      },
      {
        step_index: 8,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:08Z",
        content: "Handled background results.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-bg-cmd" });
    const events = turns[0].children.filter((c) => c.type === "event");

    expect(events).toHaveLength(3);
    // Task 2 (rg 0-match)
    expect(events[0].level).toBe("DEFAULT");
    expect(events[0].statusMessage).toBeUndefined();

    // Task 3 (async gate normal check failure)
    expect(events[1].level).toBe("ERROR");
    expect(events[1].statusMessage).toBe(
      "Command exited with code 1. — FAIL src/modules/chart/chart.test.ts",
    );

    // Same-turn RUNNING gate observation was updated to ERROR -> gateSummary reflects failure
    const gateObs = turns[0].children.find((c) => c.type === "evaluator");

    expect(gateObs?.level).toBe("ERROR");
    expect(turns[0].metadata.gateSummary).toEqual({
      totalRuns: 1,
      firstTryPassed: false,
      finalPassed: false,
      retryCount: 0,
      failedGates: ["run_command:test:unit"],
    });

    // Task 4 (async non-gate failure) -> ONLY Task 4 counted in errorCount under Decision 1B
    expect(events[2].level).toBe("ERROR");
    expect(events[2].statusMessage).toBe(
      "Command exited with code 1. — ReferenceError: boom is not defined",
    );
    expect(turns[0].metadata.errorCount).toBe(1);
    expect(turns[0].metadata.failedTools).toEqual(["run_command:node (step 7)"]);
  });

  it("correlates async gate failure across turn boundaries on reactive wakeup without counting normal check failure in errorCount", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nStart tests\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:01Z",
        tool_calls: [{ name: "run_command", args: { CommandLine: '"pnpm check:fast"' } }],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        status: "RUNNING",
        created_at: "2026-12-01T10:00:02Z",
        content: "Tool is running as a background task with task id: conv-wakeup-gate/task-2",
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:03Z",
        content: "Waiting for checks to finish.",
      },
      // Reactive wakeup turn 2
      {
        step_index: 4,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-01T10:00:20Z",
        content: [
          "<SYSTEM_MESSAGE>",
          '[Message] timestamp=2026-12-01T10:00:20Z sender=conv-wakeup-gate/task-2 content=Task id "conv-wakeup-gate/task-2" finished with result:',
          "Command exited with code 1.",
          "",
          "Command output:",
          "ELIFECYCLE Command failed with exit code 1.",
          "</SYSTEM_MESSAGE>",
        ].join("\n"),
      },
      {
        step_index: 5,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:22Z",
        content: "Checks failed; investigating.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-wakeup-gate" });

    expect(turns).toHaveLength(2);

    const wakeupEvent = turns[1].children.find((c) => c.type === "event");

    expect(wakeupEvent?.level).toBe("ERROR");
    expect(wakeupEvent?.statusMessage).toBe(
      "Command exited with code 1. — ELIFECYCLE Command failed with exit code 1.",
    );
    expect(turns[1].metadata.errorCount).toBe(0);
    expect(turns[1].metadata.failedTools).toEqual([]);
  });

  it("keeps canceled background task SYSTEM_MESSAGE as DEFAULT with errorCount=0", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nCancel task\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-01T10:00:05Z",
        content: [
          "<SYSTEM_MESSAGE>",
          '[Message] timestamp=2026-12-01T10:00:05Z sender=conv-cancel/task-2 content=Task id "conv-cancel/task-2" was canceled with result:',
          "Tool execution was canceled",
          "</SYSTEM_MESSAGE>",
        ].join("\n"),
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:06Z",
        content: "Task canceled.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-cancel" });
    const eventObs = turns[0].children.find((c) => c.type === "event");

    expect(eventObs?.level).toBe("DEFAULT");
    expect(eventObs?.statusMessage).toBeUndefined();
    expect(turns[0].metadata.errorCount).toBe(0);
    expect(turns[0].metadata.failedTools).toEqual([]);
  });

  it("matches SYSTEM_MESSAGE task envelope strictly on header line so body prose cannot mask a failed command", () => {
    const raw = buildJsonl([
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-01T10:00:00Z",
        content: "<USER_REQUEST>\nRun script\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-01T10:00:05Z",
        content: [
          "<SYSTEM_MESSAGE>",
          '[Message] timestamp=2026-12-01T10:00:05Z sender=conv-envelope/task-2 content=Task id "conv-envelope/task-2" finished with result:',
          "Command exited with code 1.",
          "",
          "Command output:",
          'AssertionError: expected Task id "other/task-9" was canceled with result: to pass',
          "</SYSTEM_MESSAGE>",
        ].join("\n"),
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-01T10:00:06Z",
        content: "Saw error.",
      },
    ]);

    const turns = parseTranscriptTurns(raw, { conversationId: "conv-envelope" });
    const eventObs = turns[0].children.find((c) => c.type === "event");

    expect(eventObs?.level).toBe("ERROR");
    expect(eventObs?.statusMessage).toContain("Command exited with code 1.");
    expect(turns[0].metadata.errorCount).toBe(1);
  });
});
