import type {
  windowPositionSchema,
  windowSizeSchema,
  workspaceStorageSchema,
  workspaceWindowSchema,
} from "./schema";
import type { Instrument, WidgetDefinition, WindowKind } from "@/src/shared/contracts";
import type { ReactNode, Ref } from "react";
import type { z } from "zod";

export type WindowPosition = z.infer<typeof windowPositionSchema>;
export type WindowSize = z.infer<typeof windowSizeSchema>;
export type WorkspaceWindow = z.infer<typeof workspaceWindowSchema>;

export type WorkspaceStorageEnvelope = z.infer<typeof workspaceStorageSchema>;

interface WorkspaceStoreState {
  readonly windows: readonly WorkspaceWindow[];
  readonly activeWindowId: string | null;
  readonly isInitialized: boolean;
}

interface WorkspaceStoreActions {
  readonly addWindow: (kind: WindowKind, instrument: Instrument) => string;
  readonly closeWindow: (id: string) => void;
  readonly focusWindow: (id: string) => void;
  readonly blurWindow: () => void;
  readonly moveWindow: (id: string, position: WindowPosition) => void;
  readonly resizeWindow: (id: string, size: WindowSize) => void;
  readonly minimizeWindow: (id: string) => void;
  readonly restoreWindow: (id: string) => void;
  readonly toggleMinimizeWindow: (id: string) => void;
  readonly changeInstrument: (id: string, instrument: Instrument) => void;
  readonly resetWorkspace: () => void;
  readonly loadWorkspace: () => void;
  readonly saveWorkspace: () => void;
}

export type WorkspaceStore = WorkspaceStoreState & WorkspaceStoreActions;

export interface TerminalShellProps {
  readonly widgets?: readonly WidgetDefinition[];
  readonly initialInstrument?: Instrument;
  readonly className?: string;
}

export interface TerminalWindowProps {
  readonly window: WorkspaceWindow;
  readonly widgetDefinition?: WidgetDefinition;
  readonly isFocused: boolean;
  readonly renderPosition?: WindowPosition;
  readonly renderSize?: WindowSize;
  readonly onClose: (id: string) => void;
  readonly onFocus: (id: string) => void;
  readonly onMove: (id: string, position: WindowPosition) => void;
  readonly onResize: (id: string, size: WindowSize) => void;
  readonly onToggleMinimize: (id: string) => void;
  readonly onChangeInstrument: (id: string) => void;
}

export interface TopBarProps {
  readonly isNewOpen: boolean;
  readonly newButtonRef: Ref<HTMLButtonElement>;
  readonly onToggleNew: () => void;
  readonly onClearFocus?: () => void;
  readonly children?: ReactNode;
}

export interface NewMenuPopoverProps {
  readonly widgets: readonly WidgetDefinition[];
  readonly onClose: () => void;
  readonly onSelect: (kind: WindowKind) => void;
}

export interface WorkspaceCanvasProps {
  readonly children?: ReactNode;
  readonly isEmpty?: boolean;
  readonly onClearFocus?: () => void;
}

export interface StatusBarProps {
  readonly status?: "connected" | "connecting" | "disconnected";
  readonly latencyMs?: number;
  readonly serverTime?: string;
  readonly onClearFocus?: () => void;
}
