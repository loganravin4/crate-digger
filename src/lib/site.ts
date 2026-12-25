// Settings that differ per deployment, read from the environment in one place. NEXT_PUBLIC_ values are
// inlined at build time, so a change needs a redeploy.

// Vercel sets this one, so a deploy without NEXT_PUBLIC_SITE_URL doesn't publish localhost links
const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL;

/** The site's own origin, for canonical, sitemap, and Open Graph URLs. */
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || (vercelHost ? `https://${vercelHost}` : "http://localhost:3000");

/**
 * Where players write about their data or an accessibility problem; the privacy and accessibility
 * pages show it. Public by design, so a shared inbox or alias rather than a personal address.
 * next.config.ts stops a Vercel production build without it; elsewhere it falls back to a placeholder.
 */
export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "hello@example.com";

/** True when the deployment set a real contact address. */
export const HAS_CONTACT_EMAIL = Boolean(process.env.NEXT_PUBLIC_CONTACT_EMAIL);
