import "server-only";
import type { NextRequest } from "next/server";

import { EXTENSION_ID } from "./extension-id";
import { remoteAccess } from "./remote";

const allowedExtensionOrigins = new Set(
  [EXTENSION_ID, ...(process.env.ECLIPSE_EXTENSION_IDS ?? "").split(",")]
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => `chrome-extension://${id}`),
);

/**
 * Eclipse runs CLIs with your own Claude/ChatGPT login, so its API only answers requests
 * addressed to this machine, from its own pages or the Eclipse extension. After `eclipse remote on` it also
 * answers your own devices in your Tailscale network: Tailscale passes their requests on from this machine and
 * states who is asking (it drops such a header sent by anyone else), which must be you.
 * Set ECLIPSE_ALLOW_REMOTE=1 to opt out.
 */
export function assertLocal(request: NextRequest): Response | null {
  if (process.env.ECLIPSE_ALLOW_REMOTE === "1") return null;
  const host = (request.headers.get("host") ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  const viaTailscale = request.headers.has("tailscale-user-login") || request.headers.has("tailscale-headers-info");
  const away = viaTailscale ? remoteAccess() : null;
  const names = away ? away.hosts : ["localhost", "127.0.0.1", "::1"];
  const local = names.includes(host) && (!viaTailscale || request.headers.get("tailscale-user-login") === away?.login);
  const origin = request.headers.get("origin");
  let originOk = true;
  if (origin && allowedExtensionOrigins.has(origin)) {
    originOk = true;
  } else if (origin) {
    try {
      const h = new URL(origin).hostname.replace(/^\[|\]$/g, "");
      originOk = names.includes(h);
    } catch {
      originOk = false;
    }
  }
  if (local && originOk) return null;
  return Response.json({ error: "Eclipse only accepts requests from localhost." }, { status: 403 });
}
