/**
 * What instagram.com's home page (and the script bundles it names) says, read as text. The plugin
 * never opens, finds or scripts a browser tab: the tokens, the signed-in user and the sign-in /
 * checkpoint state all come from one `helper.fetch` of `https://www.instagram.com/` (the browser's
 * cookies go with it; `csrftoken` and `ds_user_id` come back by name) and from the page's own HTML.
 *
 * Every pattern here is UNVERIFIED against a live Instagram page: docs/page-notes.md sections 1 and 2
 * list them. A wrong one reads as an empty value, so the plugin says "not signed in" or "cannot read
 * the page's tokens", never crashes. All functions are pure.
 */

import type { Fetched } from "./helper";
import { CHECKPOINT_PATH, LOGIN_PATH, pathOf } from "./web";

/** Bumped whenever a pattern below changes; it is in the unreadable-answer messages and the raw files. */
export const PAGE_VERSION = "2026-10-d";

export const HOME_URL = "https://www.instagram.com/";
/** At most this many script bundles are fetched to look for doc ids, and only while some are missing. */
export const MOST_BUNDLES = 8;

export type PageState = "signed-in" | "signed-out" | "checkpoint";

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
  /** The doc ids the page's own HTML names; the bundles may add more (`findDocIds`). */
  docIds: Record<string, string>;
};

export type Home = {
  state: PageState;
  username: string;
  userId: string;
  /** Only for a signed-in page that showed both `fb_dtsg` and `lsd`; null otherwise. */
  tokens: Tokens | null;
};

/** JSON strings escape `/` and non-ASCII; tokens are plain, but undo it where it was done. */
function unescaped(raw: string): string {
  if (!raw.includes("\\")) return raw;
  try {
    const value: unknown = JSON.parse(`"${raw}"`);
    return typeof value === "string" ? value : raw;
  } catch {
    return raw;
  }
}

/** The first capture group of the first pattern that matches, "" when none does. */
function firstOf(source: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const found = pattern.exec(source)?.[1];
    if (found !== undefined && found !== "") return unescaped(found);
  }
  return "";
}

const DTSG = [
  /"DTSGInitialData",\[\],\{"token":"([^"]+)"/,
  /"dtsg":\{"token":"([^"]+)"/,
  /"DTSGInitData",\[\],\{"token":"([^"]+)"/,
];
const LSD = [/"LSD",\[\],\{"token":"([^"]+)"/, /"lsd":"([^"]+)"/];
const DEVICE = [
  /"IGDMqttWebDeviceID",\[\],\{"clientId":"([^"]+)"/,
  /"MqttWebDeviceID",\[\],\{"clientId":"([^"]+)"/,
];
const AJAX = [/"rollout_hash":"([^"]+)"/];
const CSRF_JSON = [/"csrf_token":"([^"]+)"/];
const USER_JSON = [
  /"viewer":\{[^}]{0,300}?"id":"([0-9]{3,})"/,
  /"viewerId":"([0-9]{3,})"/,
  /"USER_ID":"([0-9]{3,})"/,
];
const USERNAME = [/"viewer":\{[^}]{0,600}?"username":"([A-Za-z0-9._]+)"/];
/** Words of the interstitial a doubted session is shown in place of the app. */
const CHECKPOINT_WORDS = /checkpoint_required|challenge_required/;

/** Instagram's `jazoest`: "2" followed by the sum of the char codes of `fb_dtsg`. */
export function jazoestOf(fbDtsg: string): string {
  if (fbDtsg === "") return "";
  let sum = 0;
  for (let i = 0; i < fbDtsg.length; i++) sum += fbDtsg.charCodeAt(i);
  return `2${sum}`;
}

const ID = /^[0-9]{6,}$/;

/**
 * The doc id of each named query in some page or bundle text. Two shapes are tried, both of Facebook's
 * Relay compiler: the operation module `__d("<Name>_instagramRelayOperation",…exports="<id>")` and the
 * parameters object `{id:"<id>",metadata:{…},name:"<Name>"`. Names already in `have` are skipped.
 */
export function findDocIds(
  source: string,
  names: readonly string[],
  have: Record<string, string> = {},
): Record<string, string> {
  const out: Record<string, string> = { ...have };
  for (const name of names) {
    if (out[name] !== undefined || !/^[A-Za-z0-9_]+$/.test(name)) continue;
    const operation = new RegExp(
      `"${name}_instagramRelayOperation"[\\s\\S]{0,200}?exports\\s*=\\s*"([0-9]+)"`,
    );
    const parameters = new RegExp(`\\bid:"([0-9]+)",metadata:\\{[^}]{0,200}\\},name:"${name}"`);
    const found = operation.exec(source)?.[1] ?? parameters.exec(source)?.[1];
    if (found !== undefined && ID.test(found)) out[name] = found;
  }
  return out;
}

/**
 * What the home page answer means. Signed out is a redirect to /accounts/login or no `ds_user_id`
 * (cookie, else the page's own viewer id); a checkpoint is a redirect to /challenge/, /checkpoint/ or
 * /auth_platform/, or the interstitial's words on a page that has no `fb_dtsg`.
 */
export function readHome(reply: Fetched, docNames: readonly string[]): Home {
  const html = reply.body;
  const path = pathOf(reply.url);
  const fbDtsg = firstOf(html, DTSG);
  const userId = reply.cookies["ds_user_id"] || firstOf(html, USER_JSON);
  let state: PageState = "signed-in";
  if (CHECKPOINT_PATH.test(path) || (fbDtsg === "" && CHECKPOINT_WORDS.test(html))) {
    state = "checkpoint";
  } else if (LOGIN_PATH.test(path) || userId === "") state = "signed-out";
  if (state !== "signed-in") return { state, username: "", userId: "", tokens: null };
  const username = firstOf(html, USERNAME);
  const lsd = firstOf(html, LSD);
  if (fbDtsg === "" || lsd === "") return { state, username, userId, tokens: null };
  return {
    state,
    username,
    userId,
    tokens: {
      fbDtsg,
      lsd,
      deviceId: firstOf(html, DEVICE),
      jazoest: jazoestOf(fbDtsg),
      ajax: firstOf(html, AJAX),
      csrf: reply.cookies["csrftoken"] || firstOf(html, CSRF_JSON),
      userId,
      docIds: findDocIds(html, docNames),
    },
  };
}

/** The https script addresses on Instagram's CDN that a page names, in order, without repeats. */
export function bundleUrls(html: string, limit: number = MOST_BUNDLES): string[] {
  const seen: string[] = [];
  const pattern = /<(?:script|link)\b[^>]*?\b(?:src|href)="(https:\/\/[^"]+\.js(?:\?[^"]*)?)"/g;
  for (const match of html.matchAll(pattern)) {
    const url = (match[1] ?? "").replaceAll("&amp;", "&");
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      continue;
    }
    if (/(^|\.)cdninstagram\.com$/.test(host) && !seen.includes(url)) seen.push(url);
    if (seen.length >= limit) break;
  }
  return seen;
}
