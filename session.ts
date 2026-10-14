/**
 * Talking to Instagram for the plugin: the page's tokens and doc ids (read in the tab, kept in memory
 * until Instagram says they are stale or the reader signed out), one request at a time through the
 * Helper, and what each kind of answer does:
 *
 *  - signed-out: forget the tokens; tools and the status line say to sign in.
 *  - checkpoint: stop everything until the reader confirms they answered it (`instagram_resume`).
 *  - rate-limited / action-block: pause for one hour.
 *  - server-error: a GraphQL error with no data; said as what Instagram said, the raw answer kept.
 *  - doc-stale: forget the tokens and doc ids, read them again from the page, and ask once more.
 *
 * It never reads the cookie jar in bulk: only `csrftoken` and `ds_user_id` come back with a fetch.
 */

import type { ExtensionApi, HelperFetchRequest } from "@prifly/extension-api";
import { keepRaw } from "./debug";
import type { FailKind, Fetched, Helper } from "./helper";
import { PAGE_VERSION, probeCode, tokensCode } from "./page";
import { parseBody } from "./parse";
import { type Probe, parseProbe, parseTokens } from "./parse-page";
import { type Access, STOP } from "./problem";
import type { PauseReason, State } from "./state";
import {
  type Classification,
  type Creds,
  classify,
  graphqlError,
  type Recipe,
  refusedMessage,
} from "./web";

export const HOUR_MS = 60 * 60_000;

export type WhyNot =
  | FailKind
  | "paused"
  | "checkpoint"
  | "signed-out"
  | "doc-stale"
  | "server-error"
  | "unreadable"
  | "failed";
export type Read<T> = { ok: true; value: T } | { ok: false; kind: WhyNot; message: string };

export type WebDeps = {
  api: ExtensionApi;
  helper: Helper;
  state: State;
  now: () => number;
  save: () => Promise<void>;
  changed: () => void;
};

/**
 * What a reply means for this request. Only a request that named a doc id can have a stale one; for
 * any other (a REST write above all) the words are just text, and calling them stale would ask again.
 */
function kindOf(request: HelperFetchRequest, reply: Fetched): Classification {
  const kind = classify(reply);
  if (kind !== "doc-stale" || new URLSearchParams(request.body ?? "").has("doc_id")) return kind;
  return reply.status >= 400 ? "failed" : "ok";
}

export class Web {
  access: Access = "unknown";
  lastError = "";
  private creds: Creds | null = null;
  private readonly deps: WebDeps;

  constructor(deps: WebDeps) {
    this.deps = deps;
  }

  /** The signed-in user's Instagram id, once the page has been read. */
  userId(): string {
    return this.creds?.userId ?? "";
  }

  hasTokens(): boolean {
    return this.creds !== null;
  }

  /** The token values in hand, to remove from any answer handed back to a session. */
  secrets(): string[] {
    const creds = this.creds;
    return creds === null ? [] : [creds.fbDtsg, creds.lsd, creds.csrf].filter((s) => s.length >= 4);
  }

  isPaused(): boolean {
    return this.deps.state.pausedUntil > this.deps.now();
  }

  isStopped(): boolean {
    return this.deps.state.checkpoint;
  }

  /** The reader said they dealt with the check: reading may start again. */
  clearCheckpoint(): void {
    this.deps.state.checkpoint = false;
    if (this.access === "checkpoint") this.access = "unknown";
  }

  private guard(): Read<never> | null {
    if (this.deps.state.checkpoint) {
      return {
        ok: false,
        kind: "checkpoint",
        message: `Instagram wants the reader to confirm it is them. ${STOP}`,
      };
    }
    if (this.isPaused()) {
      return {
        ok: false,
        kind: "paused",
        message: `Instagram paused actions for a while. ${STOP}`,
      };
    }
    return null;
  }

  private async stopFor(reason: PauseReason): Promise<void> {
    this.deps.state.pausedUntil = this.deps.now() + HOUR_MS;
    this.deps.state.pauseReason = reason;
    await this.deps.save();
    this.deps.api.log("paused", { reason, until: this.deps.state.pausedUntil });
    this.deps.changed();
  }

  private async setCheckpoint(): Promise<void> {
    this.access = "checkpoint";
    this.creds = null;
    this.deps.state.checkpoint = true;
    await this.deps.save();
    this.deps.api.log("checkpoint", {});
    this.deps.changed();
  }

  /** Reads whether the tab is signed in; a checkpoint is remembered and stops everything. */
  async probe(): Promise<Read<Probe>> {
    const stopped = this.guard();
    if (stopped !== null) return stopped;
    const out = await this.deps.helper.run(probeCode(), { retry: "safe" });
    if (!out.ok) return out;
    const probe = parseProbe(out.value);
    if (probe === null) {
      return {
        ok: false,
        kind: "unreadable",
        message: `Instagram's page gave an answer this plugin cannot read (page code ${PAGE_VERSION}).`,
      };
    }
    this.access = probe.state;
    if (probe.state === "checkpoint") await this.setCheckpoint();
    if (probe.state === "signed-out") this.creds = null;
    return { ok: true, value: probe };
  }

  /** The page's tokens and doc ids, read once and kept until they go stale. */
  async ensureCreds(): Promise<Read<Creds>> {
    if (this.creds !== null) return { ok: true, value: this.creds };
    const out = await this.deps.helper.run(tokensCode(), { retry: "safe" });
    if (!out.ok) return out;
    const tokens = parseTokens(out.value);
    if (tokens === null) {
      return {
        ok: false,
        kind: "unreadable",
        message: `Instagram's page gave tokens this plugin cannot read (page code ${PAGE_VERSION}).`,
      };
    }
    if (tokens.userId === "") {
      this.access = "signed-out";
      return { ok: false, kind: "signed-out", message: "Not signed in to Instagram." };
    }
    this.creds = { ...tokens };
    return { ok: true, value: this.creds };
  }

  /** Sends a recipe's request and reads its answer; a stale doc id is healed once. */
  async call<T>(recipe: Recipe<T>): Promise<Read<T>> {
    const first = await this.once(recipe);
    if (first.ok || first.kind !== "doc-stale") return first;
    this.creds = null;
    this.deps.api.log("doc_stale", { recipe: recipe.name });
    const second = await this.once(recipe);
    if (!second.ok && second.kind === "doc-stale") this.creds = null;
    return second;
  }

  private async once<T>(recipe: Recipe<T>): Promise<Read<T>> {
    const stopped = this.guard();
    if (stopped !== null) return stopped;
    const creds = await this.ensureCreds();
    if (!creds.ok) return creds;
    const request = recipe.build(creds.value);
    const sent = await this.deps.helper.fetch(request, { retry: recipe.retry });
    if (!sent.ok) return sent;
    const reply = sent.value;
    if (this.creds !== null) {
      this.creds.csrf = reply.cookies["csrftoken"] || this.creds.csrf;
      this.creds.userId = reply.cookies["ds_user_id"] || this.creds.userId;
    }
    const kind = kindOf(request, reply);
    const handBack = recipe.anyStatus === true && (kind === "failed" || kind === "server-error");
    if (kind === "ok" || handBack) return await this.read(recipe, request, reply);
    if (kind === "server-error") return await this.refused(recipe, request, reply);
    return await this.refuse(kind, recipe.name, reply.status);
  }

  /** A GraphQL error with no data: said as what Instagram said, with the raw answer kept. */
  private async refused<T>(
    recipe: Recipe<T>,
    request: HelperFetchRequest,
    reply: Fetched,
  ): Promise<Read<T>> {
    const error = graphqlError(reply.body);
    const message =
      error === null ? `Instagram refused ${recipe.name}` : refusedMessage(recipe.name, error);
    const kept = await this.keep(recipe, request, reply);
    const where = kept === null ? "" : ` The raw answer is in ${kept}.`;
    return { ok: false, kind: "server-error", message: `${message}.${where}` };
  }

  private async read<T>(
    recipe: Recipe<T>,
    request: HelperFetchRequest,
    reply: Fetched,
  ): Promise<Read<T>> {
    let value: T | null;
    if (recipe.parseReply !== undefined) value = recipe.parseReply(reply);
    else {
      const json = parseBody(reply.body);
      value = json === null ? null : recipe.parse(json);
    }
    if (value !== null) return { ok: true, value };
    const message = `Instagram's answer to ${recipe.name} was not in a shape this plugin can read (page code ${PAGE_VERSION}).`;
    const kept = await this.keep(recipe, request, reply);
    const where = kept === null ? "" : ` The raw answer is in ${kept}.`;
    return { ok: false, kind: "unreadable", message: message + where };
  }

  /** Keeps the raw answer of a request that could not be read; null if the file could not be written. */
  private async keep<T>(
    recipe: Recipe<T>,
    request: HelperFetchRequest,
    reply: Fetched,
  ): Promise<string | null> {
    const form = new URLSearchParams(request.body ?? "");
    const isGraphql = form.has("fb_api_req_friendly_name");
    // What the request itself carried: the answer might echo it, and it never goes to disk.
    const secrets = [
      form.get("fb_dtsg"),
      form.get("lsd"),
      request.headers?.["x-csrftoken"],
      request.headers?.["x-fb-lsd"],
    ].filter((each): each is string => each !== undefined && each !== null);
    try {
      const path = await keepRaw({
        folder: this.deps.api.folder,
        at: this.deps.now(),
        name: recipe.name,
        isGraphql,
        requestUrl: request.url,
        docId: isGraphql ? form.get("doc_id") : null,
        pageVersion: PAGE_VERSION,
        reply,
        secrets,
      });
      this.deps.api.log("raw_kept", { query: recipe.name, path });
      return path;
    } catch (caught) {
      this.deps.api.log("raw_keep_failed", {
        query: recipe.name,
        message: caught instanceof Error ? caught.message : String(caught),
      });
      return null;
    }
  }

  private async refuse(kind: string, name: string, status: number): Promise<Read<never>> {
    if (kind === "signed-out") {
      this.access = "signed-out";
      this.creds = null;
      this.deps.changed();
      return { ok: false, kind: "signed-out", message: "Not signed in to Instagram." };
    }
    if (kind === "checkpoint") {
      await this.setCheckpoint();
      return {
        ok: false,
        kind: "checkpoint",
        message: `Instagram wants the reader to confirm it is them (a checkpoint); prifly reads and writes nothing until they do. ${STOP}`,
      };
    }
    if (kind === "rate-limited" || kind === "action-block") {
      await this.stopFor(kind);
      const said = kind === "action-block" ? "feedback_required" : "HTTP 429";
      return {
        ok: false,
        kind: "paused",
        message: `Instagram paused actions on this account (${said}); prifly sends nothing to it for an hour. ${STOP}`,
      };
    }
    if (kind === "doc-stale") {
      return {
        ok: false,
        kind: "doc-stale",
        message: `Instagram no longer knows the query ${name}.`,
      };
    }
    return { ok: false, kind: "failed", message: `Instagram answered ${status} to ${name}.` };
  }
}
