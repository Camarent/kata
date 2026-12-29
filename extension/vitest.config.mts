import { configDefaults, defineConfig } from "vitest/config";
import nodeEnvFiles from "./tests/nodeEnvFiles.json" with { type: "json" };
// An object, not a bare string: knip fails to read this config on a JSON string import, and then reports
// the setup file as unused.
import testFiles from "./tests/testFilePattern.json" with { type: "json" };

// Test files that name no DOM global run in the node environment (listed in tests/nodeEnvFiles.json);
// every other test file runs in jsdom, so a new file gets jsdom unless it is listed.

export default defineConfig({
  // Test files compile JSX with Preact's automatic runtime, as the build does (build/build.mjs).
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  // Root at the repo root so Test-line filters name files as extension/tests/... (npm --prefix runs
  // vitest with cwd=extension, and filters match paths relative to root).
  root: "..",
  test: {
    // Stubs the jsdom gaps Web Awesome calls on connect (dialog modal API, ElementInternals.setValidity).
    setupFiles: ["extension/tests/setupWebAwesome.ts"],
    // Live tests reach real services; they run only with vitest.live.config.mts.
    exclude: [...configDefaults.exclude, "extension/tests/live/**"],
    // Test files run in parallel on a fixed worker count, so the run time does not depend on how many cores
    // the machine has. Build tests write into their own mkdtemp folder (KATA_EXTENSION_DIST_DIR), so parallel
    // builds do not race on dist/<browser>.
    fileParallelism: true,
    maxWorkers: 4,
    testTimeout: 15000,
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary"],
      include: ["extension/src/**"],
      // Line minimum, enforced by test:cov (the final and full gates). Lower it only with a reason.
      thresholds: { lines: 90 },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: nodeEnvFiles,
        },
      },
      {
        extends: true,
        test: {
          name: "jsdom",
          environment: "jsdom",
          include: [testFiles.pattern],
          exclude: nodeEnvFiles,
        },
      },
    ],
  },
});
