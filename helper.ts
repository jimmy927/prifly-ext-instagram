/**
 * The only module that touches `api.helper`. It turns the three ways a Helper call can end (a value,
 * `{state: "unknown"}`, a rejection with a `HelperError`) into one small result the rest of the
 * plugin switches on, and sets the pace once.
 *
 * Only `helper.fetch` is ever used: the plugin never opens, finds or scripts a browser tab, so it
 * needs no user scripts. Even the page's tokens are read from a fetched page (`parse-html.ts`).
 *
 * Every call carries `site: "instagram.com"`, so all of them share one lane and one pace.
 *
 * `api.helper` is a field that may be absent (a prifly that predates the Helper).
 */

import type {
  ExtensionApi,
  ExtensionHelperApi,
  ExtensionHelperStatus,
  HelperFetchRequest,
  HelperFetchResponse,
} from "@prifly/extension-api";

/** All of this plugin's calls share one lane, so they are paced as one person would be. */
export const SITE = "instagram.com";
/** The cookies asked for with every fetch: the CSRF token and the signed-in user's id. */
export const COOKIES = ["csrftoken", "ds_user_id"];
/** A person's pace: 5 s between calls, up to 50 % more, and 90 an hour at the most. */
export const PACE = { gapMs: 5000, jitter: 0.5, maxPerHour: 90 };

export type FailKind =
  | "not-paired"
  | "offline"
  | "timeout"
  | "unknown"
  | "network"
  | "refused"
  | "other";
export type Outcome<T> = { ok: true; value: T } | { ok: false; kind: FailKind; message: string };

/** Why the Helper cannot be used now, or "ready". */
export type Readiness = "ready" | "no-helper" | "not-installed" | "needs-pairing" | "offline";

export type CallOptions = { retry: "safe" | "never"; timeoutMs?: number };

/** A fetch's answer: the body as text and, for pictures, as base64. */
export type Fetched = {
  status: number;
  url: string;
  body: string;
  bodyBase64: string;
  contentType: string;
  headers: Record<string, string>;
  cookies: Record<string, string>;
};

export type Helper = {
  readiness(): Readiness;
  /** One handler; a second call replaces it. */
  onStatus(handler: () => void): void;
  fetch(
    request: HelperFetchRequest,
    options: CallOptions & { cookies?: boolean },
  ): Promise<Outcome<Fetched>>;
  /** The connected browser, "Chrome 154"; "" when none is. */
  browser(): string;
};

const KINDS: readonly string[] = ["not-paired", "offline", "timeout", "network", "refused"];

function failure(caught: unknown): { ok: false; kind: FailKind; message: string } {
  const found =
    typeof caught === "object" && caught !== null ? (caught as Record<string, unknown>) : {};
  const kind = typeof found["kind"] === "string" ? found["kind"] : "other";
  const message = caught instanceof Error ? caught.message : String(found["message"] ?? caught);
  return { ok: false, kind: KINDS.includes(kind) ? (kind as FailKind) : "other", message };
}

const LOST = {
  ok: false,
  kind: "unknown",
  message: "The browser's answer was lost.",
} as const;
const NONE = { ok: false, kind: "not-paired", message: "No prifly Helper." } as const;

function isUnknown(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { state?: unknown }).state === "unknown"
  );
}

function fetched(answer: HelperFetchResponse): Fetched {
  return {
    status: answer.status,
    url: answer.url,
    body: answer.body ?? "",
    bodyBase64: answer.bodyBase64 ?? "",
    contentType: answer.headers["content-type"] ?? answer.headers["Content-Type"] ?? "",
    headers: answer.headers,
    cookies: answer.cookies ?? {},
  };
}

class Link implements Helper {
  private readonly helper: ExtensionHelperApi | undefined;

  constructor(helper: ExtensionHelperApi | undefined) {
    this.helper = helper;
  }

  private status(): ExtensionHelperStatus | null {
    try {
      return this.helper?.status() ?? null;
    } catch {
      return null;
    }
  }

  readiness(): Readiness {
    const now = this.status();
    if (this.helper === undefined || now === null) return "no-helper";
    return now.state === "connected" ? "ready" : now.state;
  }

  onStatus(handler: () => void): void {
    this.helper?.onStatus(handler);
  }

  async fetch(
    request: HelperFetchRequest,
    options: CallOptions & { cookies?: boolean },
  ): Promise<Outcome<Fetched>> {
    if (this.helper === undefined) return NONE;
    try {
      const answer = await this.helper.fetch(request, {
        site: SITE,
        retry: options.retry,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.cookies === false ? {} : { cookies: COOKIES }),
      });
      return isUnknown(answer) || !("status" in answer)
        ? LOST
        : { ok: true, value: fetched(answer) };
    } catch (caught) {
      return failure(caught);
    }
  }

  browser(): string {
    return this.status()?.browser ?? "";
  }
}

export function createHelper(api: ExtensionApi): Helper {
  const helper = api.helper;
  if (helper !== undefined) {
    try {
      helper.pace(SITE, PACE);
    } catch (caught) {
      api.log("pace_failed", {
        message: caught instanceof Error ? caught.message : String(caught),
      });
    }
  }
  return new Link(helper);
}
