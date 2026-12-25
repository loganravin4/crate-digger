import { afterEach, describe, expect, it, vi } from "vitest";

const siteUrl = async (env: Record<string, string>) => {
  vi.resetModules();
  for (const k of ["NEXT_PUBLIC_SITE_URL", "VERCEL_PROJECT_PRODUCTION_URL"]) vi.stubEnv(k, env[k] ?? "");
  return (await import("@/lib/site")).SITE_URL;
};

afterEach(() => vi.unstubAllEnvs());

describe("SITE_URL", () => {
  it("uses the Vercel production domain when no site URL is set, not localhost", async () => {
    expect(await siteUrl({ VERCEL_PROJECT_PRODUCTION_URL: "dig.example.com" })).toBe("https://dig.example.com");
  });

  it("prefers the configured URL, and falls back to localhost off Vercel", async () => {
    expect(await siteUrl({ NEXT_PUBLIC_SITE_URL: "https://set.example.com", VERCEL_PROJECT_PRODUCTION_URL: "dig.example.com" })).toBe("https://set.example.com");
    expect(await siteUrl({})).toBe("http://localhost:3000");
  });
});
