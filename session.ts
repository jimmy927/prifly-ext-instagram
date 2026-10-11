/**
 * Talking to Instagram for the plugin: the page's tokens and doc ids (read in the tab, kept in memory
 * until Instagram says they are stale or the reader signed out), one request at a time through the
 * Helper, and what each kind of answer does:
 *
 *  - signed-out: forget the tokens, and the plugin shows the sign-in row.
 *  - checkpoint: stop everything until the reader picks "Read again now".
 *  - rate-limited / action-block: pause for one hour.
 *  - doc-stale: forget the tokens and doc ids, read them again from the page, and ask once more.
 *
 * It never reads the cookie jar in bulk: only `csrftoken` and `ds_user_id` come back with a fetch.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import type { FailKind, Helper } from "./helper";
import { PAGE_VERSION, probeCode, tokensCode } from "./page";
import { parseBody } from "./parse";
import { type Probe, parseProbe, parseTokens } from "./parse-page";
import type { Access } from "./problem";
import type { PauseReason, State } from "./state";
import { type Creds, classify, type Recipe } from "./web";

export const HOUR_MS = 60 * 60_000;

export type WhyNot =
  | FailKind
  | "paused"
  | "checkpoint"
  | "signed-out"
  | "doc-stale"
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
        message: "Instagram wants the reader to confirm it is them.",
      };
    }
    if (this.isPaused()) {
      return { ok: false, kind: "paused", message: "Instagram paused actions for a while." };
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
    const sent = await this.deps.helper.fetch(recipe.build(creds.value), { retry: recipe.retry });
    if (!sent.ok) return sent;
    const reply = sent.value;
    if (this.creds !== null) {
      this.creds.csrf = reply.cookies["csrftoken"] || this.creds.csrf;
      this.creds.userId = reply.cookies["ds_user_id"] || this.creds.userId;
    }
    const kind = classify(reply);
    if (kind === "ok") return this.read(recipe, reply.body);
    return await this.refuse(kind, recipe.name, reply.status);
  }

  private read<T>(recipe: Recipe<T>, body: string): Read<T> {
    const json = parseBody(body);
    const value = json === null ? null : recipe.parse(json);
    if (value !== null) return { ok: true, value };
    return {
      ok: false,
      kind: "unreadable",
      message: `Instagram's answer to ${recipe.name} was not in a shape this plugin can read (page code ${PAGE_VERSION}).`,
    };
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
        message: "Instagram wants you to confirm it is you.",
      };
    }
    if (kind === "rate-limited" || kind === "action-block") {
      await this.stopFor(kind);
      return {
        ok: false,
        kind: "paused",
        message: `Instagram paused actions for a while (${kind}).`,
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
