/**
 * The plugin's core: what it knows of the reader's Instagram, how it reads it through the Helper, and
 * when. The state is kept in `state.json`; reads are fetches paced by the Helper; the poll loop wakes
 * only while the Helper is connected with user scripts on, reads the first page of the inbox and
 * nothing else in the background, and stops for an hour when Instagram says to slow down and fully on
 * a checkpoint. Threads, posts and comments are read on demand only, and a tool's read this young is
 * answered from the cache.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import type { Helper } from "./helper";
import type { Comment, Media, Message, Post, ThreadRow } from "./parse";
import { type Problem, problemOf, whyNot } from "./problem";
import { type Read, Web } from "./session";
import { type State, saveState } from "./state";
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
/** After two failed polls in a row the next one waits this long. */
export const FAIL_BACKOFF_MS = 30 * 60_000;
/** A reply is sent at most this often. */
export const SEND_GAP_MS = 60_000;
const MOST_PAGES = 3;
const MOST_CHILD_READS = 5;
const MOST_PICTURE_BASE64 = 8_000_000;
const CDN = /^https:\/\/[^/]+\.(cdninstagram\.com|fbcdn\.net)\//;

export type Hooks = { changed(): void };
export type ThreadRead = { name: string; messages: Message[] };
export type PictureBytes = { mediaType: string; base64: string };
export type SendOutcome =
  | { state: "sent"; messageId: string }
  | { state: "not-sent"; reason: string }
  | { state: "unknown" };

const NEVER_SENT: readonly string[] = [
  "paused",
  "checkpoint",
  "signed-out",
  "doc-stale",
  "failed",
  "not-paired",
  "offline",
  "no-user-scripts",
  "refused",
];
const QUIET: readonly string[] = ["signed-out", "checkpoint", "paused"];

export class Instagram {
  lastError = "";
  showIgnored = false;
  private failures = 0;
  private lastTry = 0;
  private polls = 0;
  private running: Promise<void> | null = null;
  private ticking: Promise<void> | null = null;
  private cancel: (() => void) | null = null;
  private stopped = true;
  private wasReady = false;
  private readonly cache = new Map<string, { at: number; value: unknown }>();
  private readonly seen = new Map<string, ThreadRow>();

  readonly api: ExtensionApi;
  readonly helper: Helper;
  readonly state: State;
  readonly web: Web;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly hooks: Hooks;

  constructor(
    api: ExtensionApi,
    helper: Helper,
    state: State,
    clock: Clock,
    random: () => number,
    hooks: Hooks,
  ) {
    this.api = api;
    this.helper = helper;
    this.state = state;
    this.clock = clock;
    this.random = random;
    this.hooks = hooks;
    this.web = new Web({
      api,
      helper,
      state,
      now: () => clock.now(),
      save: () => this.save(),
      changed: () => hooks.changed(),
    });
  }

  now(): number {
    return this.clock.now();
  }

  pollMinutes(): number {
    const value = this.api.settings?.["pollMinutes"];
    return typeof value === "number" && value >= 0 ? Math.min(value, 1440) : 5;
  }

  readRequests(): boolean {
    return this.api.settings?.["readRequests"] === true;
  }

  ready(): boolean {
    return this.helper.readiness() === "ready";
  }

  /** Whether a read may go out now: connected, not paused, not stopped by a checkpoint. */
  private canRead(): boolean {
    return this.ready() && !this.web.isStopped() && !this.web.isPaused();
  }

  /** The one thing in the way, or null when DMs can be read. */
  problem(): Problem | null {
    const { pausedUntil, checkpoint } = this.state;
    return problemOf(this.helper.readiness(), this.web.access, checkpoint, pausedUntil, this.now());
  }

  /** Starts watching the Helper and polling; the function it returns stops both. */
  start(): () => void {
    this.stopped = false;
    this.wasReady = this.ready();
    this.helper.onStatus(() => this.statusChanged());
    if (this.canRead() && this.pollMinutes() > 0) {
      this.ticking = this.refresh(false).catch(() => undefined);
    } else {
      this.schedule();
    }
    return () => {
      this.stopped = true;
      this.cancel?.();
      this.cancel = null;
    };
  }

  /** Resolves when the reads that are running have ended. */
  async settled(): Promise<void> {
    await this.running;
    await this.ticking;
  }

  settingsChanged(): void {
    this.schedule();
    this.hooks.changed();
  }

  private statusChanged(): void {
    const ready = this.ready();
    if (ready && !this.wasReady && this.pollMinutes() > 0 && this.canRead()) {
      this.ticking = this.refresh(false).catch(() => undefined);
    }
    this.wasReady = ready;
    this.hooks.changed();
  }

  /** The next poll: `pollMinutes` give or take 30 %, or 30 minutes after two failures in a row. */
  private schedule(): void {
    this.cancel?.();
    this.cancel = null;
    const minutes = this.pollMinutes();
    if (this.stopped || minutes <= 0) return;
    const delay =
      this.failures >= 2
        ? FAIL_BACKOFF_MS
        : Math.round(minutes * 60_000 * (0.7 + this.random() * 0.6));
    this.cancel = this.clock.timer(() => {
      this.ticking = this.tick();
    }, delay);
  }

  private async tick(): Promise<void> {
    if (!this.canRead()) return this.schedule();
    await this.refresh(false).catch(() => undefined);
  }

  /** Reads the first page of the inbox again; concurrent callers share one read. */
  refresh(manual: boolean): Promise<void> {
    if (this.running === null) {
      this.running = this.readAll(manual).finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  /** For the chooser: reads when nothing was tried for two minutes. */
  async ensureFresh(): Promise<void> {
    // A read that is already running is the one the board waits for, not a second one.
    await this.running?.catch(() => undefined);
    if (this.canRead() && this.now() - this.lastTry > CACHE_MS) await this.refresh(false);
  }

  private async readAll(manual: boolean): Promise<void> {
    if (manual && this.web.isStopped()) {
      this.web.clearCheckpoint();
      await this.save();
    }
    if (this.canRead()) {
      this.lastTry = this.now();
      this.polls++;
      try {
        await this.readInbox(manual || this.polls % 3 === 1);
      } catch (caught) {
        this.fail("other", caught instanceof Error ? caught.message : String(caught));
      }
    }
    this.schedule();
    this.hooks.changed();
  }

  private fail(kind: string, message: string): void {
    this.failures++;
    this.lastError = `${kind}: ${message}`;
    this.api.log("read_failed", { kind, message: message.slice(0, 200) });
  }

  private async readInbox(withRequests: boolean): Promise<void> {
    if (this.web.access !== "signed-in" || !this.web.hasTokens()) {
      // A signed-out or never-read account is only asked in the tab, which costs Instagram nothing.
      const probe = await this.web.probe();
      if (!probe.ok) return this.failRead(probe);
      if (probe.value.state !== "signed-in") return;
    }
    let first = await this.web.call(recipes.inbox());
    if (!first.ok && first.kind === "server-error") {
      // Instagram refused the inbox query: the first page is read once the way the later pages are.
      this.api.log("inbox_fallback", { message: first.message.slice(0, 200) });
      const fallback = await this.web.call(recipes.inbox("", { viewerFbid: this.viewerFbid() }));
      if (fallback.ok) first = fallback;
    }
    if (!first.ok) return this.failRead(first);
    let requests = this.state.threads.filter((row) => row.folder === "requests");
    if (this.readRequests() && withRequests) {
      const asked = await this.web.call(
        recipes.inbox("", { folder: "requests", viewerFbid: first.value.viewerFbid }),
      );
      if (asked.ok) requests = asked.value.rows;
    }
    this.state.threads = [...first.value.rows.filter((r) => r.folder === "primary"), ...requests];
    this.state.readAt = this.now();
    this.failures = 0;
    this.lastError = "";
    await this.save();
  }

  private failRead(read: Extract<Read<never>, { ok: false }>): void {
    if (QUIET.includes(read.kind)) {
      this.failures = 0;
      this.lastError = "";
      return;
    }
    this.fail(read.kind, read.message);
  }

  /** Why Instagram cannot be read now, as an Error; returns when it can. */
  mustBeReady(): void {
    const problem = this.problem();
    if (problem !== null) throw new Error(whyNot(problem));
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
    this.mustBeReady();
    const fresh = this.state.readAt > 0 && this.now() - this.state.readAt < CACHE_MS;
    if (!fresh) await this.refresh(false);
    this.mustBeReady();
    if (this.state.readAt === 0) {
      throw new Error(`Instagram could not be read: ${this.lastError || "no answer"}.`);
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

  /** One thread: its newest `max` messages, oldest first, reading older pages while more are needed. */
  async readThread(id: string, max: number): Promise<ThreadRead> {
    this.mustBeReady();
    return await this.cached(`thread:${id}:${max}`, async () => {
      const pages = await this.paged(
        "The conversation could not be read",
        (cursor) => recipes.thread(id, cursor, this.viewerFbid()),
        (page) => page.cursor,
        (all) => new Set(all.flatMap((p) => p.messages.map((m) => m.id))).size >= max,
      );
      const byId = new Map(pages.flatMap((p) => p.messages).map((m) => [m.id, m]));
      const row = pages.find((p) => p.row !== null)?.row ?? null;
      if (row !== null) this.seen.set(id, row);
      const messages = [...byId.values()].sort((a, b) => a.atMs - b.atMs).slice(-max);
      return { name: row?.name ?? "", messages };
    });
  }

  /** The reader's own newest posts. */
  async readPosts(limit: number): Promise<Post[]> {
    this.mustBeReady();
    return await this.cached(`posts:${limit}`, async () => {
      const creds = this.unwrap(await this.web.ensureCreds(), "Instagram could not be read");
      const pages = await this.paged(
        "The posts could not be read",
        (cursor) => recipes.posts(creds.userId, cursor),
        (page) => page.next,
        (all) => all.flatMap((p) => p.posts).length >= limit,
      );
      return pages.flatMap((p) => p.posts).slice(0, limit);
    });
  }

  /** A post's comments, newest page first, with the replies of the first few that have any. */
  async readComments(mediaId: string, limit: number): Promise<Comment[]> {
    this.mustBeReady();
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

  /** One media item (a post a DM shares), or null when it cannot be read. */
  async readMedia(id: string): Promise<Media | null> {
    this.mustBeReady();
    return await this.cached(`media:${id}`, async () => {
      const read = await this.web.call(recipes.media(id));
      return read.ok ? read.value : null;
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

  /**
   * Sends a text now, in the thread named: only ever called from the reader's click. At most one a
   * minute, and never sent again when the answer is lost.
   */
  async sendText(threadId: string, text: string): Promise<SendOutcome> {
    const wait = this.state.lastSendAt + SEND_GAP_MS - this.now();
    if (wait > 0) {
      return {
        state: "not-sent",
        reason: `replies go out one a minute; try again in ${Math.ceil(wait / 1000)} s`,
      };
    }
    const problem = this.problem();
    if (problem !== null) return { state: "not-sent", reason: problem.title };
    const row = this.row(threadId);
    const offline = (BigInt(this.now()) << 22n) | BigInt(Math.floor(this.random() * 4_194_304));
    this.state.lastSendAt = this.now();
    await this.save();
    const read = await this.web.call(
      recipes.send(threadId, row?.userIds ?? [], text, offline.toString()),
    );
    if (read.ok) return { state: "sent", messageId: read.value.messageId };
    // Only a failure that provably came before the request left, or an HTTP error answer, means
    // nothing went out. A lost answer, a timeout, a dropped connection or a 200 that could not
    // be read may all hide a message that was sent.
    if (!NEVER_SENT.includes(read.kind)) return { state: "unknown" };
    // Nothing went out: the minute is not used up.
    this.state.lastSendAt = 0;
    await this.save();
    return { state: "not-sent", reason: read.message };
  }

  /** Brings the Instagram tab to the front. */
  async openTab(): Promise<string> {
    const said = await this.helper.openTab();
    return said.ok
      ? "Instagram is open in your browser."
      : `Could not open the tab: ${said.message}`;
  }

  knows(sessionId: string): boolean {
    return (
      (this.api.session?.(sessionId) ?? null) !== null ||
      this.api.sessions().some((s) => s.id === sessionId)
    );
  }

  /** The linked sessions of a conversation that still exist. */
  sessionsOf(id: string): string[] {
    return (this.state.links[id] ?? []).filter((sessionId) => this.knows(sessionId));
  }

  async save(): Promise<void> {
    await saveState(this.api.folder, this.state);
  }

  changed(): void {
    this.hooks.changed();
  }
}
