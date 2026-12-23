import type { Metadata } from "next";
import localFont from "next/font/local";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { AppShell } from "../components/shell/AppShell";
import { SourceBanner } from "../components/shell/SourceBanner";
import { ApiRecovery } from "../components/shell/ApiRecovery";
import { NodeSourceProvider } from "../components/shell/SourceContext";
import { WebVitals } from "../components/shell/WebVitals";
import { siteUrl } from "../lib/env";
import { assertNetworkConfigured } from "../lib/network";
import { isNodeSource } from "../lib/source";
import { Providers } from "./providers";
import "./globals.css";

// Fails the production build, and the server's start, when the deployment did
// not declare its network and addresses.
assertNetworkConfigured();

/* Two families across three functional roles.
 *
 * Geist Sans and Geist Mono share a skeleton and proportions, so the prose and
 * the data stop looking like strangers. A monospace is not a style choice
 * here: a hash column needs a fixed advance width, which is the one place the
 * body face cannot do the job.
 *
 * Platypi supplies the carved, angular note for the Midgard brand and top-level
 * page titles only. Its wedge serifs change the register without substituting
 * decorative rune shapes for readable Latin letters. Interface headings,
 * metrics, links and controls stay in Geist Sans.
 */
/* Vendored rather than fetched. `next/font/google` downloads each family at
 * build time, so the production build needed the network: CI and any
 * air-gapped deployment could not build at all, and the e2e gate could not run
 * because it builds first. These are the basic-latin variable subsets, which
 * carry digits and punctuation. The narrower default subset does not, and a
 * hash column rendered in a fallback face is the visible symptom.
 *
 * Refresh with scripts/vendor-fonts.mjs. */
const geistSans = localFont({
  src: "./fonts/geist-sans.woff2",
  weight: "100 900",
  display: "swap",
  variable: "--font-geist-sans",
});
const geistMono = localFont({
  src: "./fonts/geist-mono.woff2",
  weight: "100 900",
  display: "swap",
  variable: "--font-geist-mono",
});
const platypi = localFont({
  src: "./fonts/platypi.woff2",
  weight: "300 800",
  display: "swap",
  variable: "--font-platypi",
});

export const generateMetadata = (): Metadata => ({
  metadataBase: new URL(siteUrl()),
  title: {
    default: "Midgard Explorer",
    template: "%s · Midgard Explorer",
  },
  description:
    "Block explorer for Midgard: blocks, transactions, addresses, deposits, withdrawals, and forced transactions.",
  openGraph: {
    siteName: "Midgard Explorer",
    type: "website",
  },
});

/** Applies the persisted theme before first paint to avoid a flash. */
const themeInit = `try{var t=localStorage.getItem("mg_theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const nodeSource = await isNodeSource();
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${platypi.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col">
        {/* Nonce hiding is defined platform behaviour: once the browser has
            parsed the element it blanks the content attribute, so
            `getAttribute("nonce")` reads empty while the `.nonce` property
            keeps the value. React's development hydration check reads the
            attribute and has no way to tell that deliberate transformation
            apart from a real mismatch, so it reports one.

            Suppressing here also suppresses a genuine nonce mismatch on this
            element, which is why the guarantee is asserted directly instead:
            see e2e/security-headers.spec.ts, which checks that the header
            nonce and this script's nonce agree, that this script runs, and
            that an inline script without the nonce does not. */}
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: themeInit }}
        />
        <Providers>
          <WebVitals />
          <ApiRecovery />
          {/* Above the shell on purpose: a viewer must see that the figures
              are a fixture before they read any of them. */}
          <SourceBanner />
          <NodeSourceProvider value={nodeSource}>
            <AppShell nodeSource={nodeSource}>{children}</AppShell>
          </NodeSourceProvider>
        </Providers>
      </body>
    </html>
  );
}
