/**
 * A fake of `api.helper`. Its status is set by the test. `fetch` answers by the URL and, for GraphQL,
 * the friendly name in the form body, from recorded replies in `fixtures/replies/*.json`; the home
 * page `https://www.instagram.com/` answers with the saved HTML of `fixtures/pages/<page>.html`
 * (signed in, signed out after a redirect to the login page, or a checkpoint) and the script bundles
 * on Instagram's CDN with `fixtures/bundles/<file>`. The plugin never uses a tab: `tab`, `run` and
 * `screenshot` only record that they were called (`tabUse()`) and reject. Every call, `pace`
 * included, is recorded. Like the real Helper it refuses a URL outside the manifest's `helper.sites`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ExtensionHelperApi,
  ExtensionHelperStatus,
  HelperFetchRequest,
  HelperLookup,
} from "@prifly/extension-api";

export const FIXTURES = join(import.meta.dir, "fixtures");

/** What the Helper rejects with; `kind` is what the plugin branches on. */
export class HelperError extends Error {
  readonly kind: string;
  constructor(kind: string, message = kind) {
    super(message);
    this.kind = kind;
  }
}

export type FetchCall = {
  method: "fetch";
  url: string;
  httpMethod: string;
  headers: Record<string, string>;
  /** The urlencoded body as fields. */
  form: Record<string, string>;
  /** Which recorded reply it was routed by: a friendly name, a REST route, `home`, `bundle:<file>` or `picture`. */
  key: string;
  options: Record<string, unknown>;
  request: HelperFetchRequest;
};
export type TabCall = { method: "tab" | "run" | "screenshot"; target: string | number };
export type Call =
  | FetchCall
  | TabCall
  | { method: "pace"; site: string; pace: { gapMs: number; jitter?: number; maxPerHour?: number } };

type Recorded = {
  status: number;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
  bodyBase64?: string;
};

export type FakeHelper = {
  helper: ExtensionHelperApi;
  status: ExtensionHelperStatus;
  setStatus(next: Partial<ExtensionHelperStatus>): void;
  /** Replaces the reply for one route key with a recorded one (by file name) or a literal one. */
  reply(key: string, reply: string | Recorded): void;
  /** The next fetch of this route answers this, then the usual reply again. */
  replyOnce(key: string, reply: string | Recorded): void;
  /** Replaces the home page's HTML (its status, final URL and cookies stay the page's). */
  html(body: string): void;
  /** The next fetch of the home page answers this HTML, then the usual page again. */
  htmlOnce(body: string): void;
  /** The next fetch or run rejects with a HelperError of this kind. */
  failNext(kind: string): void;
  /** The next fetch resolves `{state: "unknown"}`: the browser's answer was lost. */
  loseNextFetch(): void;
  calls: Call[];
  fetches(key?: string): FetchCall[];
  /** The fetches that are not reads of the home page or its script bundles: the plugin's real requests. */
  requests(): FetchCall[];
  /** Every use of a tab (`tab`, `run`, `screenshot`): the plugin must make none. */
  tabUse(): TabCall[];
};

const DEFAULT_ROUTES: Record<string, string> = {
  PolarisDirectInboxQuery: "inbox",
  IGDThreadListOffMsysPaginationQuery: "inbox-requests",
  IGDThreadDetailQuery: "thread",
  IGDMessageListOffMsysQuery: "thread-older",
  IGDirectTextSendMutation: "send-ok",
  "users.info": "user",
  "feed.user": "posts",
  "media.info": "media",
  "media.comments": "comments",
  "media.child_comments": "child-comments",
  "web.comments.add": "comment-ok",
  rupload_igphoto: "upload-ok",
  "media.configure": "configure-ok",
  picture: "picture",
};

export function loadReply(name: string): Recorded {
  return JSON.parse(readFileSync(join(FIXTURES, "replies", `${name}.json`), "utf8")) as Recorded;
}

/** The saved home page HTML of a state: `signed-in`, `signed-out` or `checkpoint`. */
export function loadHtml(name: string): string {
  return readFileSync(join(FIXTURES, "pages", `${name}.html`), "utf8");
}

/** What the home page answers in each state: where the browser ended up and which cookies it had. */
const HOME_STATES: Record<string, { url: string; cookies: Record<string, string> }> = {
  "signed-in": {
    url: "https://www.instagram.com/",
    cookies: { csrftoken: "csrf-from-cookie", ds_user_id: "1001" },
  },
  "signed-out": {
    url: "https://www.instagram.com/accounts/login/",
    cookies: { csrftoken: "csrf-logged-out" },
  },
  checkpoint: {
    url: "https://www.instagram.com/challenge/?next=%2F",
    cookies: { csrftoken: "csrf-challenge", ds_user_id: "1001" },
  },
};

function routeKey(request: HelperFetchRequest): string {
  const url = new URL(request.url);
  if (url.hostname === "www.instagram.com" && url.pathname === "/") return "home";
  if (/\.cdninstagram\.com$/.test(url.hostname) && url.pathname.endsWith(".js")) {
    return `bundle:${url.pathname.split("/").pop()}`;
  }
  if (/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(url.hostname)) return "picture";
  if (url.pathname === "/api/graphql") {
    return new URLSearchParams(request.body ?? "").get("fb_api_req_friendly_name") ?? "graphql";
  }
  if (/\/child_comments\/$/.test(url.pathname)) return "media.child_comments";
  if (/\/media\/[^/]+\/comments\/$/.test(url.pathname)) return "media.comments";
  if (/^\/api\/v1\/web\/comments\/[^/]+\/add\/$/.test(url.pathname)) return "web.comments.add";
  if (url.pathname.startsWith("/rupload_igphoto/")) return "rupload_igphoto";
  if (url.pathname === "/api/v1/media/configure/") return "media.configure";
  if (/\/feed\/user\/[^/]+\/$/.test(url.pathname)) return "feed.user";
  if (/\/users\/[^/]+\/info\/$/.test(url.pathname)) return "users.info";
  return url.pathname;
}

/** The manifest's `helper.sites` as regular expressions, so the fake refuses what the Helper would. */
function declaredSites(): RegExp[] {
  const manifest = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "prifly-extension.json"), "utf8"),
  ) as { helper: { sites: string[] } };
  return manifest.helper.sites.map((pattern) => {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(`^${escaped}$`);
  });
}

const CONNECTED: ExtensionHelperStatus = {
  state: "connected",
  userScripts: false,
  browser: "Chrome 154",
};

export function fakeHelper(
  page = "signed-in",
  status: Partial<ExtensionHelperStatus> = {},
): FakeHelper {
  const home = HOME_STATES[page];
  if (home === undefined) throw new Error(`no home state ${page}`);
  let homeHtml = loadHtml(page);
  const onceHtml: string[] = [];
  const routes = { ...DEFAULT_ROUTES };
  const literal: Record<string, Recorded> = {};
  const calls: Call[] = [];
  const sites = declaredSites();
  let handler: ((status: ExtensionHelperStatus) => void) | undefined;
  let failure: string | null = null;
  let lose = false;
  const onceReplies: Record<string, (string | Recorded)[]> = {};
  const asRecorded = (reply: string | Recorded): Recorded =>
    typeof reply === "string" ? loadReply(reply) : reply;
  const guard = (url: string): void => {
    if (!sites.some((site) => site.test(url))) {
      throw new HelperError("undeclared", `${url} is not in the manifest's helper.sites`);
    }
  };
  const throwIfFailing = (): void => {
    if (failure === null) return;
    const kind = failure;
    failure = null;
    throw new HelperError(kind);
  };
  const recordedFor = (key: string): Recorded => {
    if (key === "home") {
      return {
        status: 200,
        url: home.url,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: onceHtml.shift() ?? homeHtml,
      };
    }
    if (key.startsWith("bundle:")) {
      const file = join(FIXTURES, "bundles", key.slice("bundle:".length));
      return existsSync(file)
        ? {
            status: 200,
            url: "",
            headers: { "content-type": "text/javascript" },
            body: readFileSync(file, "utf8"),
          }
        : { status: 404, url: "", headers: {}, body: "" };
    }
    return loadReply(routes[key] ?? "missing");
  };
  const fake: FakeHelper = {
    status: { ...CONNECTED, ...status },
    setStatus(next) {
      fake.status = { ...fake.status, ...next };
      handler?.(fake.status);
    },
    reply: (key, reply) => {
      if (typeof reply === "string") routes[key] = reply;
      else literal[key] = reply;
    },
    replyOnce: (key, reply) => {
      onceReplies[key] = [...(onceReplies[key] ?? []), reply];
    },
    html: (body) => {
      homeHtml = body;
    },
    htmlOnce: (body) => {
      onceHtml.push(body);
    },
    failNext: (kind) => {
      failure = kind;
    },
    loseNextFetch: () => {
      lose = true;
    },
    calls,
    fetches: (key) =>
      calls.filter(
        (c): c is FetchCall => c.method === "fetch" && (key === undefined || c.key === key),
      ),
    requests: () =>
      calls.filter(
        (c): c is FetchCall =>
          c.method === "fetch" && c.key !== "home" && !c.key.startsWith("bundle:"),
      ),
    tabUse: () =>
      calls.filter(
        (c): c is TabCall => c.method === "tab" || c.method === "run" || c.method === "screenshot",
      ),
    helper: {
      status: () => fake.status,
      onStatus: (given) => {
        handler = given;
      },
      fetch: async (request, options = {}) => {
        guard(request.url);
        const key = routeKey(request);
        calls.push({
          method: "fetch",
          url: request.url,
          httpMethod: request.method ?? "GET",
          headers: { ...request.headers },
          form: Object.fromEntries(new URLSearchParams(request.body ?? "")),
          key,
          options: { ...options },
          request,
        });
        throwIfFailing();
        if (lose) {
          lose = false;
          return { state: "unknown", commandId: "c1" };
        }
        const queued = onceReplies[key]?.shift();
        const recorded =
          queued !== undefined ? asRecorded(queued) : (literal[key] ?? recordedFor(key));
        const body =
          typeof recorded.body === "string" ? recorded.body : JSON.stringify(recorded.body ?? "");
        const cookies = Object.fromEntries(
          (options.cookies ?? []).flatMap((name) => {
            const value = home.cookies[name];
            return value === undefined ? [] : [[name, value]];
          }),
        );
        return {
          status: recorded.status,
          statusText: "",
          url: recorded.url,
          headers: recorded.headers,
          ...(recorded.bodyBase64 === undefined ? { body } : { bodyBase64: recorded.bodyBase64 }),
          cookies,
        };
      },
      tab: async (target) => {
        calls.push({ method: "tab", target });
        throw new Error("This plugin never opens a tab.");
      },
      run: async (target) => {
        calls.push({ method: "run", target });
        throw new Error("This plugin never runs code in a tab.");
      },
      screenshot: async (target) => {
        calls.push({ method: "screenshot", target });
        throw new Error("This plugin never takes a screenshot.");
      },
      pace: (site, pace) => void calls.push({ method: "pace", site, pace }),
      lookup: (): HelperLookup | null => null,
    },
  };
  return fake;
}
