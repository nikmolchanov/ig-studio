import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Demo data and best times use local hours; one zone keeps results the same everywhere.
    env: { TZ: "UTC" },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "gates/**/*.ts"],
      reporter: ["text-summary", "lcov"],
    },
  },
});
