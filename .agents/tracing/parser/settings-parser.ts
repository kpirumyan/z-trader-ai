import type { ParsedModelIdentifier, ParsedSettingsChange } from "../types.ts";

const ANTIGRAVITY_SETTINGS_REGEX =
  /The user changed setting `([^`]+)`\s+(?:from\s+(.+?)\s+)?to\s+(.+?)(?:\.(?=\s|$)|$)/gi;
const GENERIC_SETTINGS_REGEX =
  /^([A-Za-z0-9 _-]+?)\s+changed\s+(?:from\s+(.+?)\s+)?to\s+(.+?)(?:\.(?=\s|$)|$)/i;

const EFFORT_SUFFIX_REGEX = /-(minimal|low|medium|high|xhigh|thinking)$/;
const MAX_SUFFIX_REGEX = /-max$/;
const TIERED_SUFFIX_REGEX = /-tiered$/;
const CLAUDE_FAMILY_VERSION_DOT_REGEX =
  /^((?:anthropic\/)?claude-(?:opus|sonnet|haiku|fable|mythos)-)(\d+)\.(\d+)(.*)$/;
const GEMINI_PREVIEW_ALIASES: Record<string, string> = {
  "gemini-3.1-pro": "gemini-3.1-pro-preview",
  "gemini-3.1-pro-customtools": "gemini-3.1-pro-preview-customtools",
  "gemini-3-pro": "gemini-3-pro-preview",
  "gemini-3-flash": "gemini-3-flash-preview",
};

/**
 * Parses a display or raw model string (e.g. `Gemini 4 Hydrogen (High)` or `claude-opus-5.5-high`)
 * into a canonical provider model ID compatible with Langfuse built-in pricing definitions,
 * while preserving stripped Antigravity effort/tier metadata separately.
 */
export function parseModelIdentifier(displayName: string): ParsedModelIdentifier | undefined {
  const trimmed = displayName.trim();

  if (!trimmed || /^none$/i.test(trimmed)) {
    return undefined;
  }

  const rawModel = trimmed
    .toLowerCase()
    .replace(/[()[\]]+/g, " ")
    .replace(/[^a-z0-9._/-]+/g, "-")
    .replace(/\/{2,}/g, "/")
    .replace(/-{2,}/g, "-")
    .replace(/^[-/]+|[-/]+$/g, "");

  if (!rawModel) {
    return undefined;
  }

  let candidate = rawModel;
  let reasoningEffort: string | undefined;
  let tiered = false;

  while (true) {
    const effortMatch = candidate.match(EFFORT_SUFFIX_REGEX);

    if (effortMatch?.[1]) {
      reasoningEffort ??= effortMatch[1];
      candidate = candidate.slice(0, -effortMatch[0].length);
      continue;
    }

    if (TIERED_SUFFIX_REGEX.test(candidate)) {
      tiered = true;
      candidate = candidate.slice(0, -"-tiered".length);
      continue;
    }

    if (MAX_SUFFIX_REGEX.test(candidate) && !/^(?:[a-z]+\/)?qwen/i.test(candidate)) {
      reasoningEffort ??= "max";
      candidate = candidate.slice(0, -"-max".length);
      continue;
    }

    break;
  }

  if (!candidate) {
    candidate = rawModel;
  }

  candidate = candidate.replace(CLAUDE_FAMILY_VERSION_DOT_REGEX, "$1$2-$3$4");

  const prefixMatch = candidate.match(/^((?:google(?:ai)?\/)?)(.+)$/);

  if (prefixMatch) {
    const mapped = GEMINI_PREVIEW_ALIASES[prefixMatch[2]];

    if (mapped) {
      candidate = `${prefixMatch[1]}${mapped}`;
    }
  }

  return {
    model: candidate,
    rawModel,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(tiered ? { tiered: true } : {}),
  };
}

/**
 * Normalizes a human-readable model display name (e.g. `Gemini 3.8 Flash (High)`)
 * into a canonical Langfuse-compatible model identifier (`gemini-3.8-flash`).
 */
export function normalizeModelIdentifier(displayName: string): string | undefined {
  return parseModelIdentifier(displayName)?.model;
}

function buildParsedSettingsChange(
  setting: string,
  from: string | undefined,
  to: string,
  raw: string,
): ParsedSettingsChange {
  const cleanSetting = setting.trim();
  const cleanFrom = from?.trim() || undefined;
  const cleanTo = to.trim();
  const isModelSetting = /^model(?:\s*selection)?$/i.test(cleanSetting);
  const normalizedModel = isModelSetting ? normalizeModelIdentifier(cleanTo) : undefined;

  return {
    setting: cleanSetting,
    ...(cleanFrom ? { from: cleanFrom } : {}),
    to: cleanTo,
    raw: raw.trim(),
    ...(normalizedModel ? { normalizedModel } : {}),
  };
}

/**
 * Parses one or more `<USER_SETTINGS_CHANGE>` entries into structured setting updates.
 */
export function parseUserSettingsChanges(rawSettingsChange: string): ParsedSettingsChange[] {
  const trimmed = rawSettingsChange.trim();

  if (!trimmed) {
    return [];
  }

  const results: ParsedSettingsChange[] = [];
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    let matchedInLine = false;

    ANTIGRAVITY_SETTINGS_REGEX.lastIndex = 0;

    for (const match of line.matchAll(ANTIGRAVITY_SETTINGS_REGEX)) {
      if (match[1] && match[3]) {
        results.push(buildParsedSettingsChange(match[1], match[2], match[3], match[0]));
        matchedInLine = true;
      }
    }

    if (matchedInLine) {
      continue;
    }

    const genericMatch = line.match(GENERIC_SETTINGS_REGEX);

    if (genericMatch?.[1] && genericMatch[3]) {
      results.push(
        buildParsedSettingsChange(genericMatch[1], genericMatch[2], genericMatch[3], line),
      );

      continue;
    }

    results.push({
      setting: "unknown",
      to: line,
      raw: line,
    });
  }

  return results;
}
