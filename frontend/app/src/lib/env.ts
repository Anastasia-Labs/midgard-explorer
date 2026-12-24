/** API base URLs, explicit per context (redesign brief: deployment topology).
 * - Browser: NEXT_PUBLIC_API_BASE (inlined at build time; "" = same-origin proxy).
 * - Server Components: API_BASE_SERVER, falling back to the public base.
 */
const stripTrailingSlash = (s: string): string => s.replace(/\/+$/, "");

export const PUBLIC_API_BASE = stripTrailingSlash(
  // The backend, directly. Development needs no generated file and no reverse
  // proxy: `cd backend && pnpm dev` serves here, and nothing about the API's
  // meaning changes when the cache is absent.
  //
  // Deployment still names both bases explicitly. `assertNetworkConfigured` in
  // ./network.ts refuses a production build that leaves them unset, so this
  // default cannot become a deployment's answer by accident.
  process.env.NEXT_PUBLIC_API_BASE ?? "http://127.0.0.1:3101",
);

/** This site's own public address, read when the server runs so one image can
 * serve any deployment. */
export const siteUrl = (): string =>
  stripTrailingSlash(process.env.SITE_URL ?? "http://localhost:3000");

export const apiBase = (): string => {
  if (typeof window !== "undefined") return PUBLIC_API_BASE;
  return stripTrailingSlash(process.env.API_BASE_SERVER ?? PUBLIC_API_BASE);
};
