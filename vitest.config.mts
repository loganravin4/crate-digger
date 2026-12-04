import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Each database test file starts its own in-memory Postgres; loading one takes a moment.
    testTimeout: 20_000,
  },
});
