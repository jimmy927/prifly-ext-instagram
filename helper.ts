/**
 * The only module that touches `api.helper`. It turns the three ways a Helper call can end (a value,
 * `{state: "unknown"}`, a rejection with a `HelperError`) into one small result the rest of the
 * plugin switches on, keeps the one background tab, and sets the pace once.
 *
 * The Helper's `tab` only FINDS an open tab matching the URL, else creates one; it never navigates.
 * So the tab is always asked for `https://www.instagram.com/` with `match: "origin"` and for nothing
 * else. Reading is fetch-based, so the tab is only needed to run the page code (`tokensCode`,
 * `probeCode`) and to be brought to the front for the sign-in row.
 *
 * Every call carries `site: "instagram.com"`, so all of them share one lane and one pace.
 *
 * The Helper's types are not in `@prifly/extension-api` yet: `helper-types.ts` holds them, and
 * `api.helper` is read as a field that may be absent.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import type {
  ExtensionHelperApi,
  ExtensionHelperStatus,
  HelperFetchRequest,
  HelperFetchResponse,
} from "./helper-types";

/** All of this plugin's calls share one lane, so they are paced as one person would be. */
export const SITE = "instagram.com";
export const TAB_URL = "https://www.instagram.com/";
/** The cookies asked for with every fetch: the CSRF token and the signed-in user's id. */
export const COOKIES = ["csrftoken", "ds_user_id"];
/** A person's pace: 5 s between calls, up to 50 % more, and 90 an hour at the most. */
export const PACE = { gapMs: 5000, jitter: 0.5, maxPerHour: 90 };

export type FailKind =
  | "not-paired"
  | "offline"
  | "no-user-scripts"
  | "timeout"
  | "unknown"
  | "network"
  | "refused"
  | "other";
export type Outcome<T> = { ok: true; value: T } | { ok: false; kind: FailKind; message: string };

/** Why the Helper cannot be used now, or "ready". */
export type Readiness =
  | "ready"
  | "no-helper"
  | "not-installed"
  | "needs-pairing"
  | "offline"
  | "no-user-scripts";

export type CallOptions = { retry: "safe" | "never"; timeoutMs?: number };

/** A fetch's answer: the body as text and, for pictures, as base64. */
export type Fetched = {
  status: number;
  url: string;
  body: string;
  bodyBase64: string;
  contentType: string;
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
  /** Runs page code in the one tab (finding or opening it first); the value must be JSON. */
  run(code: string, options: CallOptions): Promise<Outcome<unknown>>;
  /** Brings the one tab to the front. */
  openTab(): Promise<Outcome<null>>;
};

type WithHelper = ExtensionApi & { helper?: ExtensionHelperApi };

const KINDS: readonly string[] = [
  "not-paired",
  "offline",
  "no-user-scripts",
  "timeout",
  "network",
  "refused",
];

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
    cookies: answer.cookies ?? {},
  };
}

class Link implements Helper {
  private readonly helper: ExtensionHelperApi | undefined;
  private tabId: number | null = null;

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
    if (now.state !== "connected") return now.state;
    return now.userScripts ? "ready" : "no-user-scripts";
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

  private async tab(active: boolean): Promise<Outcome<number>> {
    if (this.helper === undefined) return NONE;
    try {
      const tab = await this.helper.tab(TAB_URL, {
        site: SITE,
        match: "origin",
        reuse: true,
        active,
      });
      if (isUnknown(tab) || !("tabId" in tab)) return LOST;
      this.tabId = tab.tabId;
      return { ok: true, value: tab.tabId };
    } catch (caught) {
      return failure(caught);
    }
  }

  async run(code: string, options: CallOptions): Promise<Outcome<unknown>> {
    if (this.helper === undefined) return NONE;
    if (this.tabId === null) {
      const tab = await this.tab(false);
      if (!tab.ok) return tab;
    }
    try {
      const answer = await this.helper.run(this.tabId ?? TAB_URL, code, {
        site: SITE,
        world: "MAIN",
        retry: options.retry,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      });
      return isUnknown(answer) || !("value" in answer) ? LOST : { ok: true, value: answer.value };
    } catch (caught) {
      // The tab may be the reader's closed one: find or open it again next time.
      this.tabId = null;
      return failure(caught);
    }
  }

  async openTab(): Promise<Outcome<null>> {
    const tab = await this.tab(true);
    return tab.ok ? { ok: true, value: null } : tab;
  }
}

export function createHelper(api: ExtensionApi): Helper {
  const helper = (api as WithHelper).helper;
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
