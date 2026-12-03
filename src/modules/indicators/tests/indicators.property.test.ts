import { fc, it } from "@fast-check/vitest";
import { describe, expect } from "vitest";

import { calculateEma, calculateSma, type IndicatorSourceKey } from "@/src/modules/indicators";
import { candleSeriesArb, positivePriceArb } from "@/tests/property/arbitraries";

import type { Candle } from "@/src/shared/contracts";

const sourceArb = fc.constantFrom<IndicatorSourceKey>(
  "close",
  "open",
  "high",
  "low",
  "hl2",
  "hlc3",
  "ohlc4",
);

const validPeriodArb = fc.integer({ min: 1, max: 30 });

const invalidPeriodArb = fc.oneof(
  fc.integer({ min: -100, max: 0 }),
  fc
    .double({ min: 0.1, max: 20, noNaN: true, noDefaultInfinity: true })
    .filter((value) => !Number.isInteger(value)),
);

function expectCloseRelative(actual: number, expected: number, relativeTol = 1e-7): void {
  const tolerance = Math.max(1e-6, Math.abs(expected) * relativeTol);

  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
}

function getSeriesBounds(candles: readonly Candle[]): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const candle of candles) {
    if (candle.low < min) min = candle.low;
    if (candle.high > max) max = candle.high;
  }

  return { min, max };
}

describe("indicators (property-based)", () => {
  it.prop([candleSeriesArb({ minLength: 0, maxLength: 40 }), validPeriodArb, sourceArb])(
    "produces exact expected length and aligns timestamps with the trailing candle",
    (candles, period, source) => {
      const sma = calculateSma(candles, { period, source });
      const ema = calculateEma(candles, { period, source });
      const expectedLength = Math.max(0, candles.length - period + 1);

      expect(sma).toHaveLength(expectedLength);
      expect(ema).toHaveLength(expectedLength);

      for (let i = 0; i < expectedLength; i += 1) {
        const expectedTime = candles[i + period - 1].time;

        expect(sma[i].time).toBe(expectedTime);
        expect(ema[i].time).toBe(expectedTime);
        expect(Number.isFinite(sma[i].value)).toBe(true);
        expect(Number.isFinite(ema[i].value)).toBe(true);
      }
    },
  );

  it.prop([candleSeriesArb({ minLength: 1, maxLength: 20 }), invalidPeriodArb, sourceArb])(
    "returns empty output for non-positive or non-integer periods",
    (candles, period, source) => {
      expect(calculateSma(candles, { period, source })).toEqual([]);
      expect(calculateEma(candles, { period, source })).toEqual([]);
    },
  );

  it.prop([positivePriceArb, fc.integer({ min: 1, max: 30 }), validPeriodArb, sourceArb])(
    "preserves constant price across any period and price source",
    (constantPrice, count, period, source) => {
      const candles: readonly Candle[] = Array.from({ length: count }, (_, idx) => ({
        time: 1_700_000_000 + idx * 60,
        open: constantPrice,
        high: constantPrice,
        low: constantPrice,
        close: constantPrice,
        volume: 10,
      }));

      const sma = calculateSma(candles, { period, source });
      const ema = calculateEma(candles, { period, source });

      for (const point of sma) {
        expectCloseRelative(point.value, constantPrice);
      }

      for (const point of ema) {
        expectCloseRelative(point.value, constantPrice);
      }
    },
  );

  it.prop([candleSeriesArb({ minLength: 1, maxLength: 40 }), validPeriodArb, sourceArb])(
    "keeps every SMA and EMA point within the series [minLow, maxHigh] price envelope",
    (candles, period, source) => {
      const { min, max } = getSeriesBounds(candles);
      const eps = Math.max(1e-6, max * 1e-9);
      const sma = calculateSma(candles, { period, source });
      const ema = calculateEma(candles, { period, source });

      for (const point of sma) {
        expect(point.value).toBeGreaterThanOrEqual(min - eps);
        expect(point.value).toBeLessThanOrEqual(max + eps);
      }

      for (const point of ema) {
        expect(point.value).toBeGreaterThanOrEqual(min - eps);
        expect(point.value).toBeLessThanOrEqual(max + eps);
      }
    },
  );

  it.prop([
    candleSeriesArb({ minLength: 1, maxLength: 30 }),
    validPeriodArb,
    sourceArb,
    fc.double({ min: 0.1, max: 50, noNaN: true, noDefaultInfinity: true }),
  ])("is positively homogeneous under uniform price scaling", (candles, period, source, factor) => {
    const scaledCandles: readonly Candle[] = candles.map((candle) => ({
      ...candle,
      open: candle.open * factor,
      high: candle.high * factor,
      low: candle.low * factor,
      close: candle.close * factor,
    }));

    const sma = calculateSma(candles, { period, source });
    const scaledSma = calculateSma(scaledCandles, { period, source });
    const ema = calculateEma(candles, { period, source });
    const scaledEma = calculateEma(scaledCandles, { period, source });

    expect(scaledSma).toHaveLength(sma.length);
    expect(scaledEma).toHaveLength(ema.length);

    for (let i = 0; i < sma.length; i += 1) {
      expectCloseRelative(scaledSma[i].value, sma[i].value * factor, 1e-6);
      expectCloseRelative(scaledEma[i].value, ema[i].value * factor, 1e-6);
    }
  });

  it.prop([
    candleSeriesArb({ minLength: 1, maxLength: 30 }),
    validPeriodArb,
    sourceArb,
    fc.double({ min: 0.01, max: 10_000, noNaN: true, noDefaultInfinity: true }),
  ])(
    "is shift-equivariant under uniform positive price translation",
    (candles, period, source, offset) => {
      const shiftedCandles: readonly Candle[] = candles.map((candle) => ({
        ...candle,
        open: candle.open + offset,
        high: candle.high + offset,
        low: candle.low + offset,
        close: candle.close + offset,
      }));

      const sma = calculateSma(candles, { period, source });
      const shiftedSma = calculateSma(shiftedCandles, { period, source });
      const ema = calculateEma(candles, { period, source });
      const shiftedEma = calculateEma(shiftedCandles, { period, source });

      for (let i = 0; i < sma.length; i += 1) {
        expectCloseRelative(shiftedSma[i].value, sma[i].value + offset, 1e-6);
        expectCloseRelative(shiftedEma[i].value, ema[i].value + offset, 1e-6);
      }
    },
  );

  it.prop([candleSeriesArb({ minLength: 1, maxLength: 30 }), validPeriodArb, sourceArb])(
    "seeds EMA at the first SMA point whenever output is non-empty",
    (candles, period, source) => {
      const sma = calculateSma(candles, { period, source });
      const ema = calculateEma(candles, { period, source });

      if (sma.length > 0) {
        expect(ema[0].time).toBe(sma[0].time);
        expectCloseRelative(ema[0].value, sma[0].value, 1e-12);
      }
    },
  );

  it.prop([candleSeriesArb({ minLength: 1, maxLength: 30 }), sourceArb])(
    "matches SMA and EMA identically when period is 1 without mutating frozen candles",
    (candles, source) => {
      const frozenCandles: readonly Candle[] = Object.freeze(
        candles.map((candle) => Object.freeze({ ...candle })),
      );

      const sma = calculateSma(frozenCandles, { period: 1, source });
      const ema = calculateEma(frozenCandles, { period: 1, source });

      expect(sma).toHaveLength(frozenCandles.length);
      expect(ema).toHaveLength(frozenCandles.length);

      for (let i = 0; i < sma.length; i += 1) {
        expect(ema[i].time).toBe(sma[i].time);
        expectCloseRelative(ema[i].value, sma[i].value, 1e-12);
      }
    },
  );
});
