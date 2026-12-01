# Z-Trader AI

High-performance, multi-window financial trading and market-analysis terminal built with Next.js, React 19, and TypeScript.

**Live Demo:** [z-trader-ai.vercel.app](https://z-trader-ai.vercel.app/)

> **Current data mode:** The deployed terminal runs on the built-in simulated market feed (`DemoMarketDataFeed`). Live CME Futures WebSocket and disk Replay feeds via NinjaTrader 8 are planned (see [ADR-0007](docs/adr/0007-ninjatrader-cme-market-data.md)).

## Features

- **Multi-window MDI workspace** — draggable, resizable, and minimizable windows with cascading placement, focus z-ordering, and resilient `localStorage` persistence (Zod-validated with silent recovery).
- **Chart** — hardware-accelerated canvas charting via TradingView `lightweight-charts` v5 (candlestick, bar, and line styles; `1m` / `5m` / `15m` / `1h` / `1d` timeframes; volume histogram; crosshair OHLCV inspection).
- **Order Book (DOM)** — split Level 2 ask/bid depth ladder with cumulative volume bars, live spread calculation, and selectable depth (`10` / `20` / `50` levels).
- **Time & Sales** — real-time executed trades tape with configurable FIFO buffer (`50` / `100` / `250`), large-trade highlighting, and size filters (presets and custom bounds).
- **Instruments & theming** — keyboard-navigable instrument search dialog, dark/light themes built on semantic CSS tokens, and a docked operational telemetry status bar.
- **Streaming & indicators** — out-of-React, reference-counted market stream multiplexer (`MarketStreamService`) and pure SMA/EMA calculation engine (`indicators`; chart overlay wiring planned).

## Architecture Highlights

- **Vertical domain slices** — isolated modules under `src/modules/` with strict `index.ts` black-box perimeters and zero cross-widget dependencies, enforced by `dependency-cruiser` and ESLint.
- **60 FPS rendering discipline** — market streaming and canvas chart updates run outside React state, with per-window store partitioning and deterministic teardown.
- **Executable governance** — MADR 4.0 Architecture Decision Records validated in CI alongside static checks, unit tests, Playwright E2E, and Stryker mutation testing.

## Tech Stack

- **Core**: Next.js 16 (App Router), React 19 (React Compiler), TypeScript 5.9
- **Charts & Styling**: `lightweight-charts` v5, CSS Modules, semantic design tokens, `clsx`
- **State & Validation**: Zustand 5, Zod 4
- **Quality & Testing**: Vitest 5, Testing Library, Playwright, Stryker, ESLint, Stylelint, Markdownlint, `dependency-cruiser`, Knip

## Quick Start

Requires **Node.js 24+** and **pnpm** (`pnpm@12.21.0`).

```sh
pnpm install
pnpm dev
```

Development server runs at `http://localhost:3000` (or `http://127.0.0.1:3000`).

No environment variables are required to run or deploy the application. `.env.example` contains optional Langfuse credentials used solely for dev-time agent tracing under `.agents/`.

## Verification & Build

```sh
# Fast parallel checks: formatting, types, lint, CSS/MD lint, depcruise, knip, ADRs, unit tests
pnpm check:fast

# Docs-only checks: formatting, Markdown lint, ADR governance
pnpm check:docs

# Code-only static checks: typecheck, lint, CSS lint, depcruise, knip
pnpm check:code

# Full suite: fast checks + Playwright E2E tests
pnpm check

# Individual test suites
pnpm test:unit
pnpm test:e2e
pnpm test:mutate:inc

# Production build and run
pnpm build
pnpm start
```

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — repository layers, vertical module map, data flow, and architectural invariants
- [DESIGN.md](DESIGN.md) — visual design system, brand guidelines, color tokens, and layout rules
- [docs/adr/README.md](docs/adr/README.md) — Architecture Decision Records (MADR 4.0) index
