import fc from "fast-check";

function parseIntegerEnv(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }

  const parsed = Number(value);

  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

const configuredNumRuns = parseIntegerEnv(process.env.FC_NUM_RUNS);
const defaultNumRuns = process.env.CI === "true" || process.env.CI === "1" ? 100 : 50;
const configuredSeed = parseIntegerEnv(process.env.FC_SEED);
const configuredPath = process.env.FC_PATH?.trim();
const configuredEndOnFailure =
  process.env.FC_END_ON_FAILURE === "true" || process.env.FC_END_ON_FAILURE === "1";

fc.configureGlobal({
  numRuns:
    configuredNumRuns !== undefined && configuredNumRuns > 0 ? configuredNumRuns : defaultNumRuns,
  ...(configuredSeed !== undefined ? { seed: configuredSeed } : {}),
  ...(configuredPath ? { path: configuredPath } : {}),
  ...(configuredEndOnFailure ? { endOnFailure: true } : {}),
});
