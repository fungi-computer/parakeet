import { hangLimits } from "../../tooling/repository/scripts/test-limits.mjs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...hangLimits,
    environment: "jsdom",
    include: ["test/**/*.test.js", "test/**/*.test.ts", "test/**/*.test.tsx"],
    setupFiles: [...hangLimits.setupFiles, "./test/vitest.setup.ts"],
  },
});
