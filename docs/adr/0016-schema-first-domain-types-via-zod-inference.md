---
id: "ADR-0016"
title: "Schema-First Domain Types via Zod Inference"
status: "accepted"
date: "2026-12-02"
decision-makers:
  - "Product Owner"
  - "Architect Agent"
area: "Architecture & Type Safety"
applies_to:
  - "src/shared"
  - "src/modules/chart"
  - "src/modules/indicators"
  - "src/modules/instruments"
  - "src/modules/market-data"
  - "src/modules/order-book"
  - "src/modules/time-and-sales"
  - "src/modules/workspace"
enforced_by:
  - "eslint.config.mjs"
  - "scripts/check.ts"
supersedes: null
superseded_by: null
---

# ADR-0016: Schema-First Domain Types via Zod Inference

## Context and Problem Statement

Under [ADR-0001](./0001-modular-architecture.md), each Z-Trader module and shared segment separates runtime Zod schemas (`schema.ts`) from TypeScript type declarations (`types.ts`). Previously, validated domain models (such as `Candle`, `Trade`, `OrderBookSnapshot`, `WorkspaceWindow`, and `ChartConfig`) were declared twice: once as runtime Zod schemas in `schema.ts` and once manually as `interface` or `type` definitions in `types.ts`.

Maintaining parallel definitions creates structural drift risk: a field added, renamed, or tightened in `schema.ts` can silently diverge from `types.ts` (or vice versa), and duplicate canonical sub-schemas (such as `instrumentSchema` or `windowKindSchema`) across modules undermine single-source-of-truth guarantees.

How should Z-Trader keep runtime Zod validation schemas and compile-time TypeScript types synchronized while preserving the modular anatomy and pure-type `types.ts` invariants of [ADR-0001](./0001-modular-architecture.md)?

## Decision Drivers

- **Single Source of Truth**: Validated domain shapes must be defined once so runtime parsing and compile-time types cannot drift apart.
- **Preservation of Module Anatomy**: `types.ts` must remain the sole module-internal type hub with zero runtime code (`import type` only), and public barrels (`index.ts`) must remain pure re-exports per [ADR-0001](./0001-modular-architecture.md).
- **Schema Reuse Across Boundaries**: Canonical shared schemas in `src/shared/contracts` must be reused rather than redeclared inside feature modules.
- **Compile-Time Immutability**: Domain data contracts must retain `readonly` semantics without introducing unnecessary pipeline latency (such as a separate `vitest --typecheck` pass).

## Decision Outcome

Chosen option: **Schema-First Domain Types in `types.ts` via `import type` + `z.infer`**, treating `schema.ts` as the authoritative structural definition for every Zod-validated data model while preserving `types.ts` as the pure type hub of each slice.

### 1. Deriving Types in `types.ts`

- For any domain model backed by a Zod schema in `schema.ts`, `types.ts` imports the schema strictly with `import type` and derives the TypeScript type via `z.infer<typeof ...>` (or `z.input<typeof ...>` when pre-default input types are required):

  ```ts
  import type { z } from "zod";
  import type { candleSchema } from "./schema";

  export type Candle = Readonly<z.infer<typeof candleSchema>>;
  ```

- Nested arrays or records that require immutability at the contract level use `.readonly()` in `schema.ts` (e.g., `z.array(orderBookLevelSchema).readonly()`) or compile-time `Readonly<...>` wrappers in `types.ts` so `readonly` guarantees remain intact.
- Non-schema TypeScript contracts (React component props, Zustand store interfaces, service interfaces, callback signatures) remain standard TypeScript `interface` / `type` declarations in `types.ts`.

### 2. Reusing Canonical Shared Schemas

- Shared primitive/domain schemas (`instrumentSchema`, `windowKindSchema`, `marketChannelSchema`, `timeframeSchema`, `orderSideSchema`) live in `src/shared/contracts/schema.ts` and are imported by feature modules instead of duplicating equivalent `z.object(...)` or `z.enum(...)` definitions.

### 3. System-Boundary Scope for Zod Schemas

- Author Zod schemas in `schema.ts` **only for data crossing system or trust boundaries**: external market feeds / network payloads, browser storage (`localStorage`), disk/replay files, and untrusted user input / form configurations.
- Purely internal structures (derived UI table/row models, Zustand store state, React component props, and internal service contracts) belong exclusively in `types.ts` as plain TypeScript declarations and must not introduce unnecessary `schema.ts` definitions.

## Confirmation and Enforcement

- **ESLint (`eslint.config.mjs`)**: `no-restricted-syntax` on `src/**/types.ts` continues to forbid runtime declarations and exports; `import type` from `./schema` produces zero runtime code.
- **TypeScript (`scripts/check.ts`)**: `pnpm typecheck` (`tsc --noEmit`) immediately validates every derived type and downstream consumer across all modules and tests.
- **Dead Code & Boundaries (`knip.json`, `.dependency-cruiser.cjs`)**: `pnpm knip` and `pnpm depcruise` verify zero unused schema/type exports and clean unidirectional dependencies.
- **ADR Governance**: Verified via `pnpm adr:check`.

## Consequences

### Positive

- Eliminates manual duplication and two-way drift between `schema.ts` and `types.ts`.
- Preserves [ADR-0001](./0001-modular-architecture.md) module anatomy and existing `../types` imports across all `model/`, `ui/`, `constants.ts`, and `index.ts` files.
- Encourages cross-module reuse of canonical schemas from `@/src/shared/contracts`.
- Requires zero extra test runner passes or Vitest `--typecheck` overhead.

### Negative

- `types.ts` carries a type-only dependency (`import type`) on `schema.ts` for schema-backed types, so inspecting raw fields of a schema-backed type requires reading `schema.ts`.
- Schemas with `.default()` or transforms differentiate `z.input` (pre-parse) and `z.infer` / `z.output` (post-parse), requiring explicit choice when both forms are exposed.

## Rejected Alternatives

- **Vitest `expectTypeOf` (`--typecheck`)**: Adds a second TypeScript compilation pass and `*.test-d.ts` maintenance overhead to test simple application DTOs that `tsc --noEmit` and schema inference already cover natively.
- **Manual `types.ts` + `satisfies z.ZodType<T>`**: Keeps duplicate field definitions across two files and does not catch extra unexpected properties added to a `z.object(...)` schema due to structural subtyping in TypeScript.
- **Exporting Domain Types Directly from `schema.ts`**: Splits a module's public type definitions across `schema.ts` and `types.ts`, diverging from [ADR-0001](./0001-modular-architecture.md)'s uniform module anatomy.
