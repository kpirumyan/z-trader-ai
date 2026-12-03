import { fc, it } from "@fast-check/vitest";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { marketStreamService } from "@/src/modules/market-data";
import {
  LARGE_TRADE_THRESHOLD,
  TRADE_BUFFER_LIMIT_OPTIONS,
  useTimeAndSalesStore,
  type TradeBufferLimit,
  type TradeSizeFilter,
} from "@/src/modules/time-and-sales";
import { tradeArb } from "@/tests/property/arbitraries";

const bufferLimitArb = fc.constantFrom<TradeBufferLimit>(...TRADE_BUFFER_LIMIT_OPTIONS);

const sizeFilterArb: fc.Arbitrary<TradeSizeFilter> = fc
  .tuple(
    fc.double({ min: 0, max: 5_000, noNaN: true, noDefaultInfinity: true }),
    fc.option(fc.double({ min: 0.01, max: 10_000, noNaN: true, noDefaultInfinity: true }), {
      nil: null,
    }),
  )
  .map(([minSize, maybeMax]) => ({
    minSize,
    maxSize: maybeMax === null ? null : Math.max(minSize, maybeMax),
  }));

beforeEach(() => {
  vi.spyOn(marketStreamService, "subscribeTrades").mockImplementation(() => vi.fn());
});

afterEach(() => {
  vi.restoreAllMocks();

  for (const windowId of Object.keys(useTimeAndSalesStore.getState().windows)) {
    useTimeAndSalesStore.getState().closeWindow(windowId);
  }
});

describe("time-and-sales store (property-based)", () => {
  it.prop([fc.array(tradeArb, { minLength: 0, maxLength: 80 }), bufferLimitArb, sizeFilterArb])(
    "enforces buffer cap, newest-first order, size filter bounds, and clean filter reset",
    (trades, bufferLimit, sizeFilter) => {
      const windowId = "pbt-tas";
      const store = useTimeAndSalesStore.getState();

      store.initWindow(windowId, "ES", bufferLimit, sizeFilter);

      for (const trade of trades) {
        useTimeAndSalesStore.getState().addTrade(windowId, trade);
      }

      const state = useTimeAndSalesStore.getState().windows[windowId];

      expect(state).toBeDefined();
      expect(state.trades.length).toBe(Math.min(trades.length, bufferLimit));
      expect(state.visibleRows.length).toBeLessThanOrEqual(state.trades.length);

      if (trades.length > 0) {
        expect(state.trades[0]).toEqual(trades[trades.length - 1]);
      }

      for (const row of state.visibleRows) {
        expect(row.size).toBeGreaterThanOrEqual(sizeFilter.minSize);

        if (sizeFilter.maxSize !== null) {
          expect(row.size).toBeLessThanOrEqual(sizeFilter.maxSize);
        }

        expect(row.isLarge).toBe(row.size >= LARGE_TRADE_THRESHOLD);
        expect(row.formattedTime).toMatch(/^\d{2}:\d{2}:\d{2}$/);
      }

      useTimeAndSalesStore.getState().resetSizeFilter(windowId);

      const resetState = useTimeAndSalesStore.getState().windows[windowId];

      expect(resetState.visibleRows).toHaveLength(resetState.trades.length);
    },
  );
});
