import { fc, it } from "@fast-check/vitest";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { marketStreamService } from "@/src/modules/market-data";
import {
  DEPTH_LIMIT_OPTIONS,
  useOrderBookStore,
  type OrderBookDepthLimit,
} from "@/src/modules/order-book";
import { orderBookSnapshotArb } from "@/tests/property/arbitraries";

const depthLimitArb = fc.constantFrom<OrderBookDepthLimit>(...DEPTH_LIMIT_OPTIONS);

beforeEach(() => {
  vi.spyOn(marketStreamService, "subscribeOrderBook").mockImplementation(() => vi.fn());
});

afterEach(() => {
  vi.restoreAllMocks();

  for (const windowId of Object.keys(useOrderBookStore.getState().windows)) {
    useOrderBookStore.getState().closeWindow(windowId);
  }
});

describe("order-book store (property-based)", () => {
  it.prop([orderBookSnapshotArb, depthLimitArb])(
    "maintains sorting, depth truncation, cumulative monotonicity, and normalized depth percentages",
    (snapshot, depthLimit) => {
      const windowId = "pbt-dom";
      const store = useOrderBookStore.getState();

      store.initWindow(windowId, snapshot.symbol, depthLimit);
      store.updateSnapshot(windowId, snapshot);

      const state = useOrderBookStore.getState().windows[windowId];

      expect(state).toBeDefined();
      expect(state.bids.length).toBeLessThanOrEqual(depthLimit);
      expect(state.asks.length).toBeLessThanOrEqual(depthLimit);
      expect(state.bids.length).toBe(Math.min(snapshot.bids.length, depthLimit));
      expect(state.asks.length).toBe(Math.min(snapshot.asks.length, depthLimit));

      for (let i = 1; i < state.bids.length; i += 1) {
        expect(state.bids[i - 1].price).toBeGreaterThanOrEqual(state.bids[i].price);
        expect(state.bids[i].cumulativeSize).toBeGreaterThanOrEqual(
          state.bids[i - 1].cumulativeSize,
        );
      }

      for (let i = 1; i < state.asks.length; i += 1) {
        expect(state.asks[i - 1].price).toBeLessThanOrEqual(state.asks[i].price);
        expect(state.asks[i].cumulativeSize).toBeGreaterThanOrEqual(
          state.asks[i - 1].cumulativeSize,
        );
      }

      for (const row of [...state.bids, ...state.asks]) {
        expect(Number.isFinite(row.depthPercent)).toBe(true);
        expect(row.depthPercent).toBeGreaterThanOrEqual(0);
        expect(row.depthPercent).toBeLessThanOrEqual(100);
      }

      expect(state.bestBid).toBe(state.bids[0]?.price ?? null);
      expect(state.bestAsk).toBe(state.asks[0]?.price ?? null);

      if (state.bestBid !== null && state.bestAsk !== null) {
        expect(state.spread).toBeCloseTo(state.bestAsk - state.bestBid, 10);
        expect(state.spreadPct).not.toBeNull();
        expect(Number.isFinite(state.spreadPct)).toBe(true);
      } else {
        expect(state.spread).toBeNull();
        expect(state.spreadPct).toBeNull();
      }
    },
  );
});
