// E2E against a production build: it's what ships, and it uses less memory than `next dev`.
import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI, // a stray test.only fails CI instead of silently skipping the suite
  retries: process.env.CI ? 2 : 0,
  globalTimeout: 15 * 60_000,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "on-first-retry",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: `npm run build && npm run start -- -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    // Always our own server: a reused one could be a dev server with the real database behind it.
    reuseExistingServer: false,
    timeout: 300_000,
    // Next loads .env.local, which can hold a real DATABASE_URL. An empty one wins over the file, so the
    // build runs without a database, and a few test prompts (e2e/prompts.json) stand in for it.
    env: { DATABASE_URL: "", GEMINI_API_KEY: "", PROMPT_FIXTURE: "e2e/prompts.json" },
  },
});
