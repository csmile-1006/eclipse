import { type NextRequest, NextResponse } from "next/server";
import { remoteAccess } from "@/lib/reader/remote";

/**
 * On your other devices the computer's short name (http://mac) is enough: it leads to the full address. Everything
 * happens there, as a browser keeps settings and unsaved handwriting separately for each address.
 */
export function proxy(request: NextRequest) {
  const remote = request.headers.has("tailscale-user-login") ? remoteAccess() : null;
  const host = request.headers.get("host") ?? "";
  if (!remote?.url || host === new URL(remote.url).host || !remote.hosts.includes(host.replace(/:\d+$/, ""))) return NextResponse.next();
  const { pathname, search } = request.nextUrl;
  return NextResponse.redirect(new URL(pathname + search, remote.url), { status: 307, headers: { "cache-control": "no-store" } });
}

export const config = { matcher: ["/", "/paper/:path*"] };
