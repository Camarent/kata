import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // Test files compile JSX with Preact's automatic runtime, as the build does (build/build.mjs).
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  // Root at the repo root so Test-line filters name files as extension/tests/... (npm --prefix runs
  // vitest with cwd=extension, and filters match paths relative to root).
  root: "..",
  test: {
    environment: "jsdom",
    // Stubs the jsdom gaps Web Awesome calls on connect (dialog modal API, ElementInternals.setValidity).
    setupFiles: ["extension/tests/setupWebAwesome.ts"],
    include: ["extension/tests/**/*.test.{ts,tsx}"],
    // Live tests reach real services; they run only with vitest.live.config.mts.
    exclude: [...configDefaults.exclude, "extension/tests/live/**"],
    // Test files run the shared build (it rm's dist/<browser> first); run them one at a time so builds do not race.
    fileParallelism: false,
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      include: ["extension/src/**"],
    },
  },
});
