/**
 * The plugin's core: what it knows of the reader's Instagram, how it reads it through the Helper, the
 * status line, and the one gate every write goes through. The state is kept in `state.json`.
 *
 * Nothing is read in the background but the status line: the first inbox page (for the unread count),
 * at most every 15 minutes, only while the Helper is connected. Threads, posts, comments and profiles
 * are read when a tool asks, and a tool's read this young is answered from the cache. A checkpoint
 * stops everything until the reader says they answered it; a 429 or `feedback_required` on a tool's
 * request pauses everything for an hour. On the status line's own read it pauses nothing: the line
 * says it skipped and tries again (an hour after a 429, else at the next interval).
 */

import type { ExtensionApi } from "@prifly/extension-api";
import type { Helper } from "./helper";
import { type HistoryLimits, readBack, type ThreadHistory } from "./history";
import type { Comment, Me, Message, Post, ThreadRow } from "./parse";
import { type Problem, problemOf, whyNot } from "./problem";
import { type Read, Web } from "./session";
import { type State, saveState } from "./state";
import { connectedLine, notConnectedLine, skippedLine } from "./status";
import type { Recipe } from "./web";
import * as recipes from "./web";

export type Clock = { now(): number; timer(fn: () => void, ms: number): () => void };

export const realClock: Clock = {
  now: () => Date.now(),
  timer: (fn, ms) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
};

/** A read this young answers a tool without going to the browser. */
export const CACHE_MS = 120_000;
/** The status line's counts are read at most this often. */
export const STATUS_EVERY_MS = 15 * 60_000;
/** After a 429 on the status line's read, the next one waits this long. */
export const STATUS_BACKOFF_MS = 60 * 60_000;
/** A write (a DM, a comment, a post, an API call that changes something) goes out at most this often. */
export const WRITE_GAP_MS = 60_000;
const MOST_PAGES = 3;
const MOST_CHILD_READS = 5;
const MOST_PICTURE_BASE64 = 8_000_000;
const CDN = /^https:\/\/[^/]+\.(cdninstagram\.com|fbcdn\.net)\//;

export type ThreadRead = { name: string; messages: Message[] };
export type PictureBytes = { mediaType: string; base64: string };
export type WriteOutcome<T> =
  | { state: "done"; value: T }
  | { state: "not-done"; reason: string }
  | { state: "unknown" };

/** Failures that provably came before the request left, or an HTTP error answer: nothing went out. */
const NEVER_SENT: readonly string[] = [
  "paused",
  "checkpoint",
  "signed-out",
  "doc-stale",
  "failed",
  "not-paired",
  "offline",
  "refused",
];

/** What the last status read found, so the line can be said again without reading. */
type StatusRead =
  | { ok: true; unread: number }
  | { ok: false; why: string }
  | { ok: false; skipped: true; why: string; retryAt: number };

export class Instagram {
  lastError = "";
  private inboxRun: Promise<string | null> | null = null;
  private inboxRunHasRequests = false;
  private statusRun: Promise<void> | null = null;
  /** When the status line is read next (epoch ms); null when it is due now. */
  private statusDueAt: number | null = null;
  private lastStatus: StatusRead | null = null;
  private cancel: (() => void) | null = null;
  private stopped = true;
  private readonly cache = new Map<string, { at: number; value: unknown }>();
  private readonly seen = new Map<string, ThreadRow>();
  /** Writes whose answer was lost: the same one is never sent again in this run. */
  private readonly maybeSent = new Set<string>();

  readonly api: ExtensionApi;
  readonly helper: Helper;
  readonly state: State;
  readonly web: Web;
  private readonly clock: Clock;
  private readonly random: () => number;

  constructor(api: ExtensionApi, helper: Helper, state: State, clock: Clock, random: () => number) {
    this.api = api;
    this.helper = helper;
    this.state = state;
    this.clock = clock;
    this.random = random;
    this.web = new Web({
      api,
      helper,
      state,
      now: () => clock.now(),
      save: () => this.save(),
      changed: () => this.showProblem(),
    });
  }

  now(): number {
    return this.clock.now();
  }

  readRequests(): boolean {
    return this.api.settings?.["readRequests"] === true;
  }

  ready(): boolean {
    return this.helper.readiness() === "ready";
  }

  /** The one thing in the way, or null when Instagram can be reached. */
  problem(): Problem | null {
    const { pausedUntil, checkpoint } = this.state;
    return problemOf(this.helper.readiness(), this.web.access, checkpoint, pausedUntil, this.now());
  }

  /** Why Instagram cannot be reached now, as an Error; returns when it can. */
  mustBeReady(): void {
    const problem = this.problem();
    if (problem !== null) throw new Error(whyNot(problem));
  }

  /** As `mustBeReady`, but a signed-out account has the home page fetched again first (one paced request). */
  async beReady(): Promise<void> {
    if (this.problem()?.kind === "sign-in") await this.web.probe();
    this.mustBeReady();
  }

  // -------------------------------------------------------------------------------------------
  // The status line.

  /** Starts the status line and watches the Helper; the function it returns stops both. */
  start(): () => void {
    this.stopped = false;
    this.helper.onStatus(() => void this.refreshStatus());
    void this.refreshStatus();
    return () => {
      this.stopped = true;
      this.cancel?.();
      this.cancel = null;
    };
  }

  /** Resolves when the reads that are running have ended. */
  async settled(): Promise<void> {
    await this.statusRun;
    await this.inboxRun;
  }

  private setStatus(text: string): void {
    this.api.status?.(text);
  }

  /** Says what is in the way on the status line, with no request; nothing when nothing is. */
  private showProblem(): void {
    const problem = this.problem();
    if (problem !== null) this.setStatus(problem.status);
  }

  /** Says the line again now, and reads its counts when the last read is 15 minutes old. */
  refreshStatus(): Promise<void> {
    if (this.statusRun === null) {
      this.statusRun = this.updateStatus().finally(() => {
        this.statusRun = null;
        this.schedule();
      });
    }
    return this.statusRun;
  }

  /** The next status read, 15 minutes after the last one. */
  private schedule(): void {
    this.cancel?.();
    this.cancel = null;
    if (this.stopped) return;
    // A read that was due but skipped (something in the way) waits a whole interval, never 0.
    const due = this.statusDueAt ?? 0;
    const delay = due > this.now() ? due - this.now() : STATUS_EVERY_MS;
    this.cancel = this.clock.timer(() => void this.refreshStatus(), delay);
  }

  private say(read: StatusRead): void {
    const browser = this.helper.browser();
    if (read.ok) this.setStatus(connectedLine(browser, read.unread));
    else if ("skipped" in read) this.setStatus(skippedLine(browser, read.why, read.retryAt));
    else this.setStatus(notConnectedLine(read.why));
  }

  private async updateStatus(): Promise<void> {
    const problem = this.problem();
    // Signed out has the home page fetched again on the next read; anything else waits for a change.
    if (problem !== null && problem.kind !== "sign-in") return this.setStatus(problem.status);
    const young = this.statusDueAt !== null && this.now() < this.statusDueAt;
    if (young && problem !== null) return this.setStatus(problem.status);
    if (young && this.lastStatus !== null) return this.say(this.lastStatus);
    if (young) return;
    this.statusDueAt = this.now() + STATUS_EVERY_MS;
    this.lastStatus = await this.readStatus();
    if ("skipped" in this.lastStatus) this.statusDueAt = this.lastStatus.retryAt;
    const after = this.problem();
    if (after !== null) return this.setStatus(after.status);
    this.say(this.lastStatus);
  }

  /** The unread count, from the inbox read: the only request the status line makes. */
  private async readStatus(): Promise<StatusRead> {
    this.web.backedOff = null;
    const failed = await this.inboxNow(false, true);
    const backedOff = this.web.backedOff;
    if (backedOff !== null) {
      const wait = backedOff === "rate-limited" ? STATUS_BACKOFF_MS : STATUS_EVERY_MS;
      return { ok: false, skipped: true, why: failed ?? "", retryAt: this.now() + wait };
    }
    if (failed !== null) return { ok: false, why: failed };
    const unread = this.state.threads.filter((r) => r.folder === "primary" && r.unread).length;
    return { ok: true, unread };
  }

  // -------------------------------------------------------------------------------------------
  // Reads.

  /**
   * Reads the first page of the inbox; concurrent callers share one read. Null, or why it failed.
   * A caller that wants the Requests folder waits for a running read without it, then reads again.
   */
  private async inboxNow(withRequests: boolean, background = false): Promise<string | null> {
    while (this.inboxRun !== null && withRequests && !this.inboxRunHasRequests) {
      await this.inboxRun;
    }
    if (this.inboxRun === null) {
      this.inboxRunHasRequests = withRequests;
      this.inboxRun = this.readInbox(withRequests, background)
        .catch((caught: unknown) => (caught instanceof Error ? caught.message : String(caught)))
        .then((failed) => {
          this.lastError = failed ?? "";
          if (failed !== null) this.api.log("read_failed", { message: failed.slice(0, 200) });
          return failed;
        })
        .finally(() => {
          this.inboxRun = null;
        });
    }
    return await this.inboxRun;
  }

  private async readInbox(withRequests: boolean, background: boolean): Promise<string | null> {
    if (this.web.access !== "signed-in" || !this.web.hasTokens()) {
      // A signed-out or never-read account first has the home page fetched, which also reads the tokens.
      const probe = await this.web.probe(background);
      if (!probe.ok) return `${probe.kind}: ${probe.message}`;
      if (probe.value.state !== "signed-in") return `${probe.value.state}`;
    }
    let first = await this.web.call(recipes.inbox(), background);
    if (!first.ok && first.kind === "server-error") {
      // Instagram refused the inbox query: the first page is read once the way the later pages are.
      this.api.log("inbox_fallback", { message: first.message.slice(0, 200) });
      const fallback = await this.web.call(
        recipes.inbox("", { viewerFbid: this.viewerFbid() }),
        background,
      );
      if (fallback.ok) first = fallback;
    }
    if (!first.ok) return `${first.kind}: ${first.message}`;
    let requests = this.state.threads.filter((row) => row.folder === "requests");
    if (withRequests) {
      const asked = await this.web.call(
        recipes.inbox("", { folder: "requests", viewerFbid: first.value.viewerFbid }),
      );
      if (asked.ok) requests = asked.value.rows;
    }
    this.state.threads = [...first.value.rows.filter((r) => r.folder === "primary"), ...requests];
    this.state.readAt = this.now();
    await this.save();
    return null;
  }

  /** `fn`'s answer, kept for two minutes under `key`. */
  private async cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const found = this.cache.get(key);
    if (found !== undefined && this.now() - found.at < CACHE_MS) return found.value as T;
    const value = await fn();
    this.cache.set(key, { at: this.now(), value });
    return value;
  }

  private unwrap<T>(read: Read<T>, what: string): T {
    if (read.ok) return read.value;
    throw new Error(`${what}: ${read.message}`);
  }

  /** The conversations for a tool: the cache when under two minutes old, else a read. */
  async list(): Promise<ThreadRow[]> {
    await this.beReady();
    const fresh = this.state.readAt > 0 && this.now() - this.state.readAt < CACHE_MS;
    const failed = fresh ? null : await this.inboxNow(this.readRequests());
    this.mustBeReady();
    if (failed !== null || this.state.readAt === 0) {
      throw new Error(`Instagram could not be read: ${failed ?? "no answer"}.`);
    }
    return this.state.threads.filter((row) => row.folder === "primary" || this.readRequests());
  }

  /** The reader's own messaging id, as the inbox last showed it ("" before it was read). */
  private viewerFbid(): string {
    return this.state.threads.find((row) => row.viewerFbid !== "")?.viewerFbid ?? "";
  }

  row(id: string): ThreadRow | undefined {
    return this.state.threads.find((row) => row.id === id) ?? this.seen.get(id);
  }

  /**
   * Reads pages of one thing until `enough` or there is no next; a later page that fails keeps what
   * was read, the first one that fails is an error.
   */
  private async paged<P>(
    what: string,
    ask: (cursor: string | undefined) => Recipe<P>,
    cursorOf: (page: P) => string | null,
    enough: (pages: P[]) => boolean,
  ): Promise<P[]> {
    const pages: P[] = [];
    let cursor: string | undefined;
    for (let n = 0; n < MOST_PAGES; n++) {
      const read = await this.web.call(ask(cursor));
      if (!read.ok && pages.length > 0) break;
      const page = this.unwrap(read, what);
      pages.push(page);
      const next = cursorOf(page);
      if (next === null || enough(pages)) break;
      cursor = next;
    }
    return pages;
  }

  /**
   * One thread read back in time, oldest first: to its first message, or `since` (epoch ms), or its
   * newest `max` messages; see `history.ts`. Not cached. The first page failing is an error, a later
   * one keeps what was read (`stopped: "failed"`).
   */
  async readHistory(id: string, limits: HistoryLimits): Promise<ThreadHistory> {
    await this.beReady();
    const { history, row, first } = await readBack({
      id,
      viewerFbid: this.viewerFbid(),
      call: (recipe) => this.web.call(recipe),
      limits,
    });
    if (first !== null) throw new Error(`The conversation could not be read: ${first}`);
    if (row !== null) this.seen.set(id, row);
    return history;
  }

  /** One thread: its newest `max` messages, oldest first. */
  async readThread(id: string, max: number): Promise<ThreadRead> {
    await this.beReady();
    return await this.cached(`thread:${id}:${max}`, async () => {
      const { name, messages } = await this.readHistory(id, { max });
      return { name, messages };
    });
  }

  /** The signed-in user's id, reading the page's tokens once if they are not in hand. */
  private async ownId(): Promise<string> {
    const creds = this.unwrap(await this.web.ensureCreds(), "Instagram could not be read");
    return creds.userId;
  }

  /** The reader's own newest posts. */
  async readPosts(limit: number): Promise<Post[]> {
    await this.beReady();
    return await this.cached(`posts:${limit}`, async () => {
      const userId = await this.ownId();
      const pages = await this.paged(
        "The posts could not be read",
        (cursor) => recipes.posts(userId, cursor),
        (page) => page.next,
        (all) => all.flatMap((p) => p.posts).length >= limit,
      );
      return pages.flatMap((p) => p.posts).slice(0, limit);
    });
  }

  /**
   * A profile with its counts, by username: the reader's own when `username` is "", which is the name
   * the home page showed (without it nothing is asked).
   */
  async readUser(username: string): Promise<Me> {
    await this.beReady();
    const name = username === "" ? await this.ownName() : username;
    return await this.cached(`user:${name.toLowerCase()}`, async () =>
      this.unwrap(await this.web.call(recipes.profile(name)), "The profile could not be read"),
    );
  }

  /** The signed-in user's name from the home page; throws, with no request, when it showed none. */
  private async ownName(): Promise<string> {
    const creds = this.unwrap(await this.web.ensureCreds(), "Instagram could not be read");
    if (creds.username === "") {
      throw new Error(
        "Instagram's page did not show the reader's username, so their own profile cannot be asked for. Ask for it by username instead.",
      );
    }
    return creds.username;
  }

  /** A post's comments, newest page first, with the replies of the first few that have any. */
  async readComments(mediaId: string, limit: number): Promise<Comment[]> {
    await this.beReady();
    return await this.cached(`comments:${mediaId}:${limit}`, async () => {
      const pages = await this.paged(
        "The comments could not be read",
        (cursor) => recipes.comments(mediaId, cursor),
        (page) => page.next,
        (all) => all.flatMap((p) => p.comments).length >= limit,
      );
      const shown = pages.flatMap((p) => p.comments).slice(0, limit);
      for (const comment of shown.filter((c) => c.childCount > 0).slice(0, MOST_CHILD_READS)) {
        const replies = await this.web.call(recipes.childComments(mediaId, comment.id));
        if (replies.ok) comment.replies = replies.value;
      }
      return shown;
    });
  }

  /** A picture from Instagram's CDN, or null when it could not be fetched or is not a picture. */
  async fetchPicture(url: string): Promise<PictureBytes | null> {
    if (!CDN.test(url)) return null;
    return await this.cached(`picture:${url}`, () => this.downloadPicture(url));
  }

  private async downloadPicture(url: string): Promise<PictureBytes | null> {
    const got = await this.helper.fetch(
      { url, credentials: "omit" },
      { retry: "safe", cookies: false },
    );
    if (!got.ok || got.value.status !== 200) return null;
    const mediaType = got.value.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    const { bodyBase64 } = got.value;
    if (!mediaType.startsWith("image/") || bodyBase64 === "") return null;
    return bodyBase64.length > MOST_PICTURE_BASE64 ? null : { mediaType, base64: bodyBase64 };
  }

  // -------------------------------------------------------------------------------------------
  // Writes. A tool asks the reader first (`write-tools.ts`); these only send.

  /** Throws when a write may not go out now: something in the way, too soon, or it may have gone. */
  mustBeWritable(key: string): void {
    this.mustBeReady();
    const wait = this.state.lastWriteAt + WRITE_GAP_MS - this.now();
    if (wait > 0) {
      throw new Error(
        `Not done: writes go out one a minute; this one may go in ${Math.ceil(wait / 1000)} s. Nothing was sent.`,
      );
    }
    if (this.maybeSent.has(key)) {
      throw new Error(
        "Not done: this exact write was sent before and Instagram's answer was lost, so it may already have gone out. It is never sent again: ask the reader to look in Instagram.",
      );
    }
  }

  /**
   * Sends one write the reader confirmed: at most one a minute, never sent again when its answer is
   * lost (`key` names it). `steps` makes the request or requests.
   */
  async write<T>(key: string, steps: () => Promise<Read<T>>): Promise<WriteOutcome<T>> {
    try {
      this.mustBeWritable(key);
    } catch (caught) {
      return {
        state: "not-done",
        reason: caught instanceof Error ? caught.message : String(caught),
      };
    }
    this.state.lastWriteAt = this.now();
    await this.save();
    const read = await steps();
    if (read.ok) return { state: "done", value: read.value };
    if (!NEVER_SENT.includes(read.kind)) {
      this.maybeSent.add(key);
      return { state: "unknown" };
    }
    // Nothing went out: the minute is not used up.
    this.state.lastWriteAt = 0;
    await this.save();
    return { state: "not-done", reason: read.message };
  }

  /** The `offline_threading_id` of a DM: the time shifted left 22 bits and 22 random bits. */
  offlineId(): string {
    const random = BigInt(Math.floor(this.random() * 4_194_304));
    return ((BigInt(this.now()) << 22n) | random).toString();
  }

  /** The reader said they answered Instagram's check: reading may start again. */
  async resume(): Promise<void> {
    this.web.clearCheckpoint();
    await this.save();
    this.statusDueAt = null;
    await this.refreshStatus();
  }

  async save(): Promise<void> {
    await saveState(this.api.folder, this.state);
  }
}
