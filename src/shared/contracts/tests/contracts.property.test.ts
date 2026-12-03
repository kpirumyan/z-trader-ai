import { fc, it } from "@fast-check/vitest";
import { describe, expect } from "vitest";

import {
  candleSchema,
  instrumentSchema,
  orderBookSnapshotSchema,
  tickerQuoteSchema,
  tradeSchema,
} from "@/src/shared/contracts";
import {
  candleArb,
  instrumentArb,
  nonBlankTokenArb,
  orderBookSnapshotArb,
  tickerQuoteArb,
  tradeArb,
  whitespaceArb,
} from "@/tests/property/arbitraries";

describe("shared-contracts (property-based)", () => {
  it.prop([candleArb])("accepts every domain-valid OHLCV candle verbatim", (candle) => {
    const result = candleSchema.safeParse(candle);

    expect(result.success).toBe(true);

    if (result.success) {
      expect(result.data).toEqual(candle);
    }
  });

  it.prop([candleArb, fc.double({ min: 0.01, max: 1_000, noNaN: true, noDefaultInfinity: true })])(
    "rejects candles whose high falls below max(open, close, low)",
    (candle, delta) => {
      const corruptedHigh = Math.min(candle.open, candle.close, candle.low) - delta;
      const candidate = {
        ...candle,
        high: corruptedHigh > 0 ? corruptedHigh : candle.low / 2,
      };

      if (candidate.high < Math.max(candidate.open, candidate.close, candidate.low)) {
        expect(candleSchema.safeParse(candidate).success).toBe(false);
      }
    },
  );

  it.prop([tradeArb])("accepts every valid trade and rejects non-positive size", (trade) => {
    expect(tradeSchema.safeParse(trade).success).toBe(true);
    expect(tradeSchema.safeParse({ ...trade, size: 0 }).success).toBe(false);
    expect(tradeSchema.safeParse({ ...trade, size: -trade.size }).success).toBe(false);
  });

  it.prop([orderBookSnapshotArb, whitespaceArb, whitespaceArb])(
    "trims order book symbol idempotently",
    (snapshot, leading, trailing) => {
      const padded = {
        ...snapshot,
        symbol: `${leading}${snapshot.symbol}${trailing}`,
      };

      const firstParse = orderBookSnapshotSchema.parse(padded);
      const secondParse = orderBookSnapshotSchema.parse(firstParse);

      expect(firstParse.symbol).toBe(snapshot.symbol);
      expect(secondParse).toEqual(firstParse);
    },
  );

  it.prop([tickerQuoteArb])("accepts every valid ticker quote", (quote) => {
    const result = tickerQuoteSchema.safeParse(quote);

    expect(result.success).toBe(true);

    if (result.success) {
      expect(result.data).toEqual(quote);
    }
  });

  it.prop([instrumentArb, whitespaceArb, whitespaceArb])(
    "trims instrument symbol and name idempotently",
    (instrument, leading, trailing) => {
      const padded = {
        symbol: `${leading}${instrument.symbol}${trailing}`,
        name: `${leading}${instrument.name}${trailing}`,
      };

      const firstParse = instrumentSchema.parse(padded);
      const secondParse = instrumentSchema.parse(firstParse);

      expect(firstParse).toEqual(instrument);
      expect(secondParse).toEqual(firstParse);
    },
  );

  it.prop([whitespaceArb, nonBlankTokenArb])(
    "rejects instruments with blank symbol or blank name",
    (blank, validToken) => {
      expect(instrumentSchema.safeParse({ symbol: blank, name: validToken }).success).toBe(false);
      expect(instrumentSchema.safeParse({ symbol: validToken, name: blank }).success).toBe(false);
    },
  );
});
