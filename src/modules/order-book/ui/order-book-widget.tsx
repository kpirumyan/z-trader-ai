"use client";

import { useEffect } from "react";

import { cn } from "@/src/shared/lib";

import { DEFAULT_DEPTH_LIMIT } from "../constants";
import { OrderBookHeader } from "./order-book-header";
import { OrderBookLadder } from "./order-book-ladder";
import styles from "./order-book-widget.module.css";
import { useOrderBookStore } from "../model/order-book-store";

import type { OrderBookRow, OrderBookWidgetProps } from "../types";

interface OrderBookBodyProps {
  readonly error: string | null;
  readonly isLoading: boolean;
  readonly hasData: boolean;
  readonly bids: readonly OrderBookRow[];
  readonly asks: readonly OrderBookRow[];
  readonly bestBid: number | null;
  readonly bestAsk: number | null;
  readonly spread: number | null;
  readonly spreadPct: number | null;
  readonly onRetry: () => void;
  readonly onSelectPrice?: (price: number) => void;
}

function OrderBookBody({
  error,
  isLoading,
  hasData,
  bids,
  asks,
  bestBid,
  bestAsk,
  spread,
  spreadPct,
  onRetry,
  onSelectPrice,
}: OrderBookBodyProps) {
  if (error) {
    return (
      <div className={styles.errorState} role="alert">
        <p className={styles.errorMessage}>{error}</p>
        <button type="button" className={styles.retryButton} onClick={onRetry}>
          Retry
        </button>
      </div>
    );
  }

  if (isLoading && !hasData) {
    return (
      <div className={styles.loadingState} role="status">
        <div className={styles.loadingSpinner} aria-hidden="true" />
        <p className={styles.loadingText}>Connecting to order book feed...</p>
      </div>
    );
  }

  if (!hasData) {
    return (
      <div className={styles.emptyState}>
        <p className={styles.emptyText}>No depth data available</p>
      </div>
    );
  }

  return (
    <OrderBookLadder
      bids={bids}
      asks={asks}
      bestBid={bestBid}
      bestAsk={bestAsk}
      spread={spread}
      spreadPct={spreadPct}
      onSelectPrice={onSelectPrice}
    />
  );
}

export function OrderBookWidget({
  windowId,
  instrument,
  isFocused = false,
  onSelectPrice,
}: OrderBookWidgetProps) {
  const windowState = useOrderBookStore((state) => state.windows[windowId]);
  const initWindow = useOrderBookStore((state) => state.initWindow);
  const setDepthLimit = useOrderBookStore((state) => state.setDepthLimit);
  const closeWindow = useOrderBookStore((state) => state.closeWindow);

  useEffect(() => {
    const existing = useOrderBookStore.getState().windows[windowId];

    if (!existing || existing.symbol !== instrument.symbol) {
      initWindow(windowId, instrument.symbol);
    }

    return () => {
      closeWindow(windowId);
    };
  }, [windowId, instrument.symbol, initWindow, closeWindow]);

  const depthLimit = windowState?.depthLimit ?? DEFAULT_DEPTH_LIMIT;
  const bids = windowState?.bids ?? [];
  const asks = windowState?.asks ?? [];
  const isLoading = windowState ? windowState.isLoading : true;
  const error = windowState?.error ?? null;
  const hasData = bids.length > 0 || asks.length > 0;

  return (
    <div
      className={cn(styles.root, isFocused && styles.focused)}
      data-window-id={windowId}
      data-testid={`order-book-widget-${windowId}`}
    >
      <OrderBookHeader
        symbol={instrument.symbol}
        name={instrument.name}
        depthLimit={depthLimit}
        onChangeDepthLimit={(limit) => setDepthLimit(windowId, limit)}
      />

      <div className={styles.body}>
        <OrderBookBody
          error={error}
          isLoading={isLoading}
          hasData={hasData}
          bids={bids}
          asks={asks}
          bestBid={windowState?.bestBid ?? null}
          bestAsk={windowState?.bestAsk ?? null}
          spread={windowState?.spread ?? null}
          spreadPct={windowState?.spreadPct ?? null}
          onRetry={() => initWindow(windowId, instrument.symbol, depthLimit)}
          onSelectPrice={onSelectPrice}
        />
      </div>
    </div>
  );
}
