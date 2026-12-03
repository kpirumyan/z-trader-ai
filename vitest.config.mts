import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  envDir: false,
  plugins: [react()],
  resolve: { tsconfigPaths: true },
  test: {
    restoreMocks: true,
    setupFiles: ["./vitest.setup.ts"],
    exclude: ["tests/e2e/**", "**/node_modules/**"],
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: [
            ".agents/evals/tests/**/*.test.ts",
            ".agents/tracing/tests/**/*.test.ts",
            ".agents/hooks/**/tests/**/*.test.ts",
            ".agents/skills/*/tests/**/*.test.ts",
            "scripts/tests/**/*.test.ts",
            "src/modules/*/tests/**/*.test.ts",
            "src/shared/**/tests/**/*.test.ts",
            "src/composition/**/tests/**/*.test.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: [
            ".agents/hooks/**/tests/**/*.test.tsx",
            ".agents/skills/*/tests/**/*.test.tsx",
            "src/modules/*/tests/**/*.test.tsx",
            "src/shared/**/tests/**/*.test.tsx",
            "src/composition/**/tests/**/*.test.tsx",
          ],
        },
      },
    ],
    coverage: {
      provider: "v8",
      reportsDirectory: "./coverage",
      reporter: ["text", "html", "json-summary"],
      include: [
        "src/modules/**/*.{ts,tsx}",
        "src/shared/**/*.{ts,tsx}",
        "src/composition/**/*.{ts,tsx}",
      ],
      exclude: [
        "**/*.d.ts",
        "src/**/index.ts",
        "src/**/types.ts",
        "src/**/types/**",
        "src/**/tests/**",
      ],
    },
  },
});
