import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  envDir: false,
  plugins: [react()],
  resolve: { tsconfigPaths: true },
  test: {
    restoreMocks: true,
    environment: "jsdom",
    include: [
      ".agents/evals/tests/**/*.test.ts",
      ".agents/tracing/tests/**/*.test.ts",
      ".agents/hooks/**/tests/**/*.test.{ts,tsx}",
      ".agents/skills/*/tests/**/*.test.{ts,tsx}",
      "scripts/tests/**/*.test.ts",
      "src/modules/*/tests/**/*.test.{ts,tsx}",
      "src/shared/**/tests/**/*.test.{ts,tsx}",
      "src/composition/**/tests/**/*.test.{ts,tsx}",
    ],
    exclude: ["tests/e2e/**", "**/node_modules/**"],
  },
});
