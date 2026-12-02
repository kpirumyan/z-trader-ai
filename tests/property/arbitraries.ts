import fc from "fast-check";

import type {
  Candle,
  Instrument,
  OrderBookLevel,
  OrderBookSnapshot,
  OrderSide,
  TickerQuote,
  Trade,
} from "@/src/shared/contracts";

export const positivePriceArb: fc.Arbitrary<number> = fc.double({
  min: 0.01,
  max: 100_000,
  noNaN: true,
  noDefaultInfinity: true,
});

const nonNegativeVolumeArb: fc.Arbitrary<number> = fc.double({
  min: 0,
  max: 1_000_000,
  noNaN: true,
  noDefaultInfinity: true,
});

const positiveSizeArb: fc.Arbitrary<number> = fc.double({
  min: 0.01,
  max: 10_000,
  noNaN: true,
  noDefaultInfinity: true,
});

const positiveTimestampArb: fc.Arbitrary<number> = fc.integer({
  min: 1_600_000_000,
  max: 2_000_000_000,
});

const orderSideArb: fc.Arbitrary<OrderSide> = fc.constantFrom<OrderSide>("buy", "sell");

export const nonBlankTokenArb: fc.Arbitrary<string> = fc.stringMatching(
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,14}$/,
);

export const whitespaceArb: fc.Arbitrary<string> = fc.string({
  unit: fc.constantFrom(" ", "\t", "\n"),
  maxLength: 4,
});

export const instrumentArb: fc.Arbitrary<Instrument> = fc.record({
  symbol: nonBlankTokenArb,
  name: nonBlankTokenArb,
});

export const candleArb: fc.Arbitrary<Candle> = fc
  .tuple(
    positiveTimestampArb,
    positivePriceArb,
    positivePriceArb,
    positivePriceArb,
    positivePriceArb,
    nonNegativeVolumeArb,
  )
  .map(([time, p1, p2, p3, p4, volume]) => ({
    time,
    open: p2,
    high: Math.max(p1, p2, p3, p4),
    low: Math.min(p1, p2, p3, p4),
    close: p3,
    volume,
  }));

export function candleSeriesArb(options?: {
  minLength?: number;
  maxLength?: number;
}): fc.Arbitrary<readonly Candle[]> {
  const minLength = options?.minLength ?? 0;
  const maxLength = options?.maxLength ?? 40;

  return fc
    .tuple(
      positiveTimestampArb,
      fc.array(
        fc.tuple(
          fc.integer({ min: 1, max: 3600 }),
          positivePriceArb,
          positivePriceArb,
          positivePriceArb,
          positivePriceArb,
          nonNegativeVolumeArb,
        ),
        { minLength, maxLength },
      ),
    )
    .map(([startTime, rows]) => {
      let currentTime = startTime;

      return rows.map(([step, p1, p2, p3, p4, volume]) => {
        currentTime += step;

        return {
          time: currentTime,
          open: p2,
          high: Math.max(p1, p2, p3, p4),
          low: Math.min(p1, p2, p3, p4),
          close: p3,
          volume,
        };
      });
    });
}

export const tradeArb: fc.Arbitrary<Trade> = fc.record({
  id: nonBlankTokenArb,
  time: positiveTimestampArb,
  price: positivePriceArb,
  size: positiveSizeArb,
  side: orderSideArb,
});

const orderBookLevelArb: fc.Arbitrary<OrderBookLevel> = fc.record({
  price: positivePriceArb,
  size: nonNegativeVolumeArb,
});

export const orderBookSnapshotArb: fc.Arbitrary<OrderBookSnapshot> = fc.record({
  symbol: nonBlankTokenArb,
  timestamp: positiveTimestampArb,
  bids: fc.array(orderBookLevelArb, { minLength: 0, maxLength: 35 }),
  asks: fc.array(orderBookLevelArb, { minLength: 0, maxLength: 35 }),
});

export const tickerQuoteArb: fc.Arbitrary<TickerQuote> = fc.record({
  symbol: nonBlankTokenArb,
  timestamp: positiveTimestampArb,
  lastPrice: positivePriceArb,
  bid: positivePriceArb,
  ask: positivePriceArb,
  volume24h: nonNegativeVolumeArb,
  change24hPct: fc.double({
    min: -99.99,
    max: 1_000,
    noNaN: true,
    noDefaultInfinity: true,
  }),
});
