import { defineConfig } from "vitest/config";

// Live tests reach real services. Run by hand only: npx vitest run --config vitest.live.config.mts
export default defineConfig({
  // Root at the repo root, as vitest.config.mts does, so filters name files as extension/tests/live/...
  root: "..",
  test: {
    environment: "node",
    include: ["extension/tests/live/*.test.ts"],
    fileParallelism: false,
  },
});
