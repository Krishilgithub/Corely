import { defineConfig } from "vitest/config";
import path from "node:path";

// Unit and route tests. Tests live next to the code as *.test.ts.
// They must not need network access or real API keys: mock fetch/SDKs instead.
// Tests that need Postgres read DATABASE_URL and are skipped when it isn't set
// (see lib/test-utils.ts).
export default defineConfig({
  // tsconfig keeps `jsx: preserve` for Next; tests compile TSX with the automatic runtime.
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { alias: { "@": path.resolve(import.meta.dirname, ".") } },
  test: {
    environment: "node",
    include: ["**/*.test.ts", "**/*.test.tsx"],
    exclude: ["node_modules/**", ".next/**", "videos/**"],
    testTimeout: 20000,
    pool: "forks",
  },
});
