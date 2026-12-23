import { apiBase } from "../../../lib/env";
import { forwardedForHeader } from "../../../lib/forwardClient";

export const dynamic = "force-dynamic";

/** Headers that describe the hop to the backend, not the answer. */
const HOP = ["connection", "content-encoding", "content-length", "keep-alive", "transfer-encoding"];

/**
 * The backend's API on this site's own origin.
 *
 * One public address then serves both the pages and the API they document, and
 * the backend needs no address a visitor can reach. Routes with a folder of
 * their own under `app/api` answer for themselves.
 */
export async function GET(request: Request) {
  const { pathname, search } = new URL(request.url);
  try {
    const upstream = await fetch(`${apiBase()}${pathname}${search}`, {
      cache: "no-store",
      // Without this the backend rate-limits every viewer as one client.
      headers: forwardedForHeader(request),
      signal: AbortSignal.timeout(15_000),
    });
    const headers = new Headers(upstream.headers);
    for (const name of HOP) headers.delete(name);
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return Response.json(
      { error: "The explorer API could not be reached." },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
