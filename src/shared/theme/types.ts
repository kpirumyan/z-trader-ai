import type { themeSchema } from "./schema";
import type { z } from "zod";

export type Theme = z.infer<typeof themeSchema>;

export interface UseThemeResult {
  toggleTheme: () => void;
}
