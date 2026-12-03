import type { orderBookDepthLimitSchema, orderBookRowSchema } from "./schema";
import type { OrderBookSnapshot, WidgetProps } from "@/src/shared/contracts";
import type { z } from "zod";

export type OrderBookDepthLimit = z.infer<typeof orderBookDepthLimitSchema>;

export type OrderBookRow = z.infer<typeof orderBookRowSchema>;

export interface OrderBookWindowState {
  readonly windowId: string;
  readonly symbol: string;
  readonly depthLimit: OrderBookDepthLimit;
  readonly bids: readonly OrderBookRow[];
  readonly asks: readonly OrderBookRow[];
  readonly bestBid: number | null;
  readonly bestAsk: number | null;
  readonly spread: number | null;
  readonly spreadPct: number | null;
  readonly maxCumulativeSize: number;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly lastUpdated: number | null;
}

interface OrderBookStoreState {
  readonly windows: Readonly<Record<string, OrderBookWindowState>>;
}

interface OrderBookStoreActions {
  readonly initWindow: (windowId: string, symbol: string, depthLimit?: OrderBookDepthLimit) => void;
  readonly updateSnapshot: (windowId: string, snapshot: OrderBookSnapshot) => void;
  readonly setDepthLimit: (windowId: string, limit: OrderBookDepthLimit) => void;
  readonly setError: (windowId: string, error: string) => void;
  readonly closeWindow: (windowId: string) => void;
}

export type OrderBookStore = OrderBookStoreState & OrderBookStoreActions;

export interface OrderBookWidgetProps extends WidgetProps {
  readonly onSelectPrice?: (price: number) => void;
}
