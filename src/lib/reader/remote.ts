import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Written by `eclipse remote on`: the names this computer has in your Tailscale network, and your login there. */
interface Remote {
  hosts: string[];
  login: string;
  /** The full address, such as https://mac.tail1234.ts.net:8443. */
  url?: string;
}
let remote: { at: number; value: Remote | null } = { at: 0, value: null };
export function remoteAccess(): Remote | null {
  if (Date.now() - remote.at > 5000) {
    let value: Remote | null = null;
    try {
      const r = JSON.parse(readFileSync(path.join(/*turbopackIgnore: true*/ os.homedir(), ".config", "eclipse", "remote.json"), "utf8")) as Remote;
      if (Array.isArray(r.hosts) && typeof r.login === "string" && r.login) value = r;
    } catch {
      /* not switched on */
    }
    remote = { at: Date.now(), value };
  }
  return remote.value;
}
