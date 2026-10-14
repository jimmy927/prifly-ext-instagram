/**
 * A fake of `api.helper`. Its status is set by the test. `fetch` answers by the URL and, for GraphQL,
 * the friendly name in the form body, from recorded replies in `fixtures/replies/*.json`; `run`
 * answers by the kind of code it is given (the comment on the first line of every string `page.ts`
 * makes) from recorded page results in `fixtures/pages/*.json`. Every call, `pace` included, is
 * recorded. Like the real Helper it refuses a URL outside the manifest's `helper.sites`.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ExtensionHelperApi,
  ExtensionHelperStatus,
  HelperFetchRequest,
  HelperLookup,
  HelperTarget,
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
  /** Which recorded reply it was routed by: a friendly name, a REST route or `picture`. */
  key: string;
  options: Record<string, unknown>;
  request: HelperFetchRequest;
};
export type Call =
  | FetchCall
  | { method: "tab"; url: string; active: boolean; options: Record<string, unknown> }
  | {
      method: "run";
      target: HelperTarget;
      kind: string;
      code: string;
      options: Record<string, unknown>;
    }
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
  /** Replaces the answer for one kind of page code: `probe`, `tokens`. */
  answer(kind: string, value: unknown): void;
  /** The next `run` of this kind answers this, then the recorded answer again. */
  answerOnce(kind: string, value: unknown): void;
  /** The next fetch or run rejects with a HelperError of this kind. */
  failNext(kind: string): void;
  /** The next fetch resolves `{state: "unknown"}`: the browser's answer was lost. */
  loseNextFetch(): void;
  calls: Call[];
  fetches(key?: string): FetchCall[];
  runs(kind?: string): Extract<Call, { method: "run" }>[];
  tabs(): Extract<Call, { method: "tab" }>[];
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

export function loadPages(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURES, "pages", `${name}.json`), "utf8")) as Record<
    string,
    unknown
  >;
}

function routeKey(request: HelperFetchRequest): string {
  const url = new URL(request.url);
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
  userScripts: true,
  browser: "Chrome 154",
};

const COOKIES: Record<string, string> = { csrftoken: "csrf-from-cookie", ds_user_id: "1001" };

export function fakeHelper(
  page = "signed-in",
  status: Partial<ExtensionHelperStatus> = {},
): FakeHelper {
  const answers = loadPages(page);
  const routes = { ...DEFAULT_ROUTES };
  const literal: Record<string, Recorded> = {};
  const calls: Call[] = [];
  const sites = declaredSites();
  let handler: ((status: ExtensionHelperStatus) => void) | undefined;
  let failure: string | null = null;
  let lose = false;
  const onceRuns: Record<string, unknown[]> = {};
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
    answer: (kind, value) => {
      answers[kind] = value;
    },
    answerOnce: (kind, value) => {
      onceRuns[kind] = [...(onceRuns[kind] ?? []), value];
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
    runs: (kind) =>
      calls.filter(
        (c): c is Extract<Call, { method: "run" }> =>
          c.method === "run" && (kind === undefined || c.kind === kind),
      ),
    tabs: () => calls.filter((c): c is Extract<Call, { method: "tab" }> => c.method === "tab"),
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
          queued !== undefined
            ? asRecorded(queued)
            : (literal[key] ?? loadReply(routes[key] ?? "missing"));
        const body =
          typeof recorded.body === "string" ? recorded.body : JSON.stringify(recorded.body ?? "");
        const cookies = Object.fromEntries(
          (options.cookies ?? []).flatMap((name) => {
            const value = COOKIES[name];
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
      tab: async (target, options = {}) => {
        guard(target);
        calls.push({
          method: "tab",
          url: target,
          active: options.active === true,
          options: { ...options },
        });
        throwIfFailing();
        return {
          tabId: 7,
          url: target,
          created: calls.filter((c) => c.method === "tab").length === 1,
        };
      },
      run: async (target, code, options = {}) => {
        const kind = /\/\* instagram:(\w+) /.exec(code)?.[1] ?? "other";
        calls.push({ method: "run", target, kind, code, options: { ...options } });
        throwIfFailing();
        const queued = onceRuns[kind]?.shift();
        if (queued !== undefined) return { value: queued };
        if (!(kind in answers))
          throw new HelperError("script", `No recorded page result for ${kind}`);
        return { value: answers[kind] };
      },
      screenshot: async () => {
        throw new Error("No screenshots in this plugin.");
      },
      pace: (site, pace) => void calls.push({ method: "pace", site, pace }),
      lookup: (): HelperLookup | null => null,
    },
  };
  return fake;
}
