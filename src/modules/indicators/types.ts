import type {
  emaConfigSchema,
  indicatorOverlayTypeSchema,
  indicatorPointSchema,
  indicatorSourceKeySchema,
  indicatorTypeSchema,
  smaConfigSchema,
} from "./schema";
import type { Candle } from "@/src/shared/contracts";
import type { z } from "zod";

export type IndicatorType = z.infer<typeof indicatorTypeSchema>;
export type IndicatorSourceKey = z.infer<typeof indicatorSourceKeySchema>;
type IndicatorOverlayType = z.infer<typeof indicatorOverlayTypeSchema>;

export type IndicatorPoint = z.infer<typeof indicatorPointSchema>;
export type SmaConfig = z.infer<typeof smaConfigSchema>;
export type EmaConfig = z.infer<typeof emaConfigSchema>;

type IndicatorConfig = SmaConfig | EmaConfig;

export interface IndicatorDefinition {
  readonly id: IndicatorType;
  readonly name: string;
  readonly shortName: string;
  readonly description: string;
  readonly overlayType: IndicatorOverlayType;
  readonly defaultPeriod: number;
  readonly defaultSource: IndicatorSourceKey;
}

export type IndicatorCalculateFn = (
  candles: readonly Candle[],
  config?: Partial<IndicatorConfig>,
) => readonly IndicatorPoint[];
