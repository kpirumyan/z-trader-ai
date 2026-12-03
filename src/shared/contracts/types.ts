import type {
  candleSchema,
  instrumentSchema,
  orderBookLevelSchema,
  orderBookSnapshotSchema,
  orderSideSchema,
  tickerQuoteSchema,
  timeframeSchema,
  tradeSchema,
  windowKindSchema,
} from "./schema";
import type { ComponentType } from "react";
import type { z } from "zod";

export type WindowKind = z.infer<typeof windowKindSchema>;

export type Instrument = z.infer<typeof instrumentSchema>;

export interface WidgetProps {
  readonly windowId: string;
  readonly instrument: Instrument;
  readonly onChangeInstrument?: () => void;
  readonly isFocused?: boolean;
}

export interface WidgetDefinition {
  readonly kind: WindowKind;
  readonly title: string;
  readonly component: ComponentType<WidgetProps>;
}

// Market Data Contracts
export type Timeframe = z.infer<typeof timeframeSchema>;
export type OrderSide = z.infer<typeof orderSideSchema>;

export type Candle = z.infer<typeof candleSchema>;
export type Trade = z.infer<typeof tradeSchema>;
export type OrderBookLevel = z.infer<typeof orderBookLevelSchema>;
export type OrderBookSnapshot = z.infer<typeof orderBookSnapshotSchema>;
export type TickerQuote = z.infer<typeof tickerQuoteSchema>;
