/**
 * The code that runs inside the reader's instagram.com tab (MAIN world). Each function is real
 * TypeScript, so it is typechecked and tested against a fake page, and `page.ts` sends its source text
 * into the tab with `fn.toString()`.
 *
 * That is why every function is self-contained: it may call only the other `page*` functions listed
 * with it in `page.ts` and the globals of a page (`window` and `document` come in as arguments), never
 * an import or a constant of this module. It only READS: it never clicks, types or navigates, and it
 * fetches nothing.
 *
 * Every read of the page's internals here is UNVERIFIED: docs/page-notes.md lists them.
 */

/** The little of `window` and `document` the page code touches; a test passes plain objects. */
export type PageWindow = {
  location: { pathname: string };
  require?: unknown;
};
export type PageDocument = {
  cookie: string;
  querySelectorAll(selector: string): ArrayLike<{ textContent: string | null }>;
};

export type ProbeArgs = { version: string };
export type TokensArgs = { version: string; docNames: string[] };

/** A cookie the page can read (`csrftoken`, `ds_user_id`; `sessionid` is HttpOnly and cannot be). */
export function pageCookie(doc: PageDocument, name: string): string {
  for (const part of doc.cookie.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) {
      return decodeURIComponent(part.slice(at + 1).trim());
    }
  }
  return "";
}

/** Facebook's module system, `window.require("Name")`; null where it is not there. */
export function pageNeed(win: PageWindow, name: string): unknown {
  try {
    return typeof win.require === "function" ? (win.require as (n: string) => unknown)(name) : null;
  } catch {
    return null;
  }
}

/** The text of the page's inline JSON scripts, for a pattern to look through. */
export function pageScripts(doc: PageDocument): string {
  const out: string[] = [];
  const list = doc.querySelectorAll('script[type="application/json"]');
  for (let i = 0; i < list.length; i++) out.push(list[i]?.textContent ?? "");
  return out.join("\n");
}

/** `{version, state: "signed-in" | "signed-out" | "checkpoint", username, userId}`; no navigation. */
export function pageProbe(win: PageWindow, doc: PageDocument, args: ProbeArgs) {
  const path = win.location.pathname;
  const userId = pageCookie(doc, "ds_user_id");
  let state = "signed-in";
  if (/^\/(challenge|checkpoint|auth_platform)(\/|$)/.test(path)) state = "checkpoint";
  else if (/^\/accounts\/login/.test(path) || userId === "") state = "signed-out";
  let username = "";
  if (state === "signed-in") {
    const viewer = pageNeed(win, "PolarisViewer") as {
      getViewer?: () => { username?: unknown };
    } | null;
    const named = viewer?.getViewer?.().username;
    if (typeof named === "string") username = named;
    else {
      const found = /"viewer":\{[^}]{0,600}?"username":"([A-Za-z0-9._]+)"/.exec(pageScripts(doc));
      username = found?.[1] ?? "";
    }
  }
  return { version: args.version, state, username, userId };
}

/**
 * `{version, fb_dtsg, lsd, deviceId, jazoest, ajax, csrf, userId, docIds: {friendlyName: id}}`: the
 * tokens the GraphQL form carries, the page's MQTT web device id (the inbox query sends it), its
 * rollout hash (the `x-instagram-ajax` header of a write), the cookies that are readable, and the doc
 * ids this page itself uses.
 */
export function pageTokens(win: PageWindow, doc: PageDocument, args: TokensArgs) {
  const tokenOf = (name: string): string => {
    const found = pageNeed(win, name) as { token?: unknown } | null;
    return typeof found?.token === "string" ? found.token : "";
  };
  let source: string | null = null;
  const scan = (pattern: RegExp): string => {
    source = source ?? pageScripts(doc);
    return pattern.exec(source)?.[1] ?? "";
  };
  const fbDtsg =
    tokenOf("DTSGInitialData") ||
    scan(/"DTSGInitialData",\[\],\{"token":"([^"]+)"/) ||
    scan(/"dtsg":\{"token":"([^"]+)"/);
  const lsd = tokenOf("LSD") || scan(/"LSD",\[\],\{"token":"([^"]+)"/);
  const clientOf = (name: string): string => {
    const found = pageNeed(win, name) as { clientId?: unknown } | null;
    return typeof found?.clientId === "string" ? found.clientId : "";
  };
  const deviceId =
    clientOf("IGDMqttWebDeviceID") ||
    clientOf("MqttWebDeviceID") ||
    scan(/"IGDMqttWebDeviceID",\[\],\{"clientId":"([^"]+)"/) ||
    scan(/"MqttWebDeviceID",\[\],\{"clientId":"([^"]+)"/);
  const push = pageNeed(win, "InstagramWebPushInfo") as { rollout_hash?: unknown } | null;
  const ajax =
    (typeof push?.rollout_hash === "string" ? push.rollout_hash : "") ||
    scan(/"rollout_hash":"([^"]+)"/);
  let sum = 0;
  for (let i = 0; i < fbDtsg.length; i++) sum += fbDtsg.charCodeAt(i);
  const docIds: Record<string, string> = {};
  for (const name of args.docNames) {
    const found = pageNeed(win, `${name}$Parameters`) as { params?: { id?: unknown } } | null;
    const id = found?.params?.id;
    if (typeof id === "string" || typeof id === "number") docIds[name] = String(id);
  }
  return {
    version: args.version,
    fb_dtsg: fbDtsg,
    lsd,
    deviceId,
    jazoest: fbDtsg === "" ? "" : `2${sum}`,
    ajax,
    csrf: pageCookie(doc, "csrftoken"),
    userId: pageCookie(doc, "ds_user_id"),
    docIds,
  };
}
