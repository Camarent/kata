import { defineConfig } from "vitest/config";

export default defineConfig({
  // Test files compile JSX with Preact's automatic runtime, as the build does (build/build.mjs).
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  test: {
    environment: "jsdom",
    // Stubs the jsdom gaps Web Awesome calls on connect (dialog modal API, ElementInternals.setValidity).
    setupFiles: ["tests/setupWebAwesome.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    // Test files run the shared build (it rm's dist/<browser> first); run them one at a time so builds do not race.
    fileParallelism: false,
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      include: ["src/**"],
    },
  },
});
