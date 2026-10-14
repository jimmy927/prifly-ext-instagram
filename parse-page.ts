/** What the page code returns (`page.ts`), read tolerantly. */

import { z } from "zod";
import { str } from "./parse";

export type ProbeState = "signed-in" | "signed-out" | "checkpoint";
export type Probe = { state: ProbeState; username: string; userId: string };
export type Tokens = {
  fbDtsg: string;
  lsd: string;
  /** The page's MQTT web device id, "" when the page did not show one. */
  deviceId: string;
  jazoest: string;
  /** The page's rollout hash for `x-instagram-ajax`, "" when the page did not show one. */
  ajax: string;
  csrf: string;
  userId: string;
  docIds: Record<string, string>;
};

const ProbeShape = z.object({
  state: z.enum(["signed-in", "signed-out", "checkpoint"]),
  username: str,
  userId: str,
});

export function parseProbe(value: unknown): Probe | null {
  const found = ProbeShape.safeParse(value);
  return found.success ? found.data : null;
}

const TokensShape = z.object({
  fb_dtsg: str,
  lsd: str,
  deviceId: str,
  jazoest: str,
  ajax: str,
  csrf: str,
  userId: str,
  docIds: z
    .record(z.string(), z.unknown())
    .catch({})
    .transform((ids) => {
      const out: Record<string, string> = {};
      for (const [name, id] of Object.entries(ids)) {
        if ((typeof id === "string" || typeof id === "number") && /^[0-9]{6,}$/.test(String(id))) {
          out[name] = String(id);
        }
      }
      return out;
    }),
});

/** Tokens need at least `fb_dtsg` and `lsd`; a missing doc id just falls back to `web.ts`'s. */
export function parseTokens(value: unknown): Tokens | null {
  const found = TokensShape.safeParse(value);
  if (!found.success) return null;
  const { fb_dtsg, lsd, deviceId, jazoest, ajax, csrf, userId, docIds } = found.data;
  if (fb_dtsg === "" || lsd === "") return null;
  return { fbDtsg: fb_dtsg, lsd, deviceId, jazoest, ajax, csrf, userId, docIds };
}
