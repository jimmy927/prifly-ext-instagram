/**
 * A DM thread read back in time. Instagram answers newest first, 20 messages a page; the next page
 * (`after: end_cursor`) holds the older ones. Every page is one `web.call`, so it goes through the
 * Helper's pace (5 s apart, 90 an hour): this module adds no pace and bypasses none.
 */

import type { Message, Person, ThreadPage, ThreadRow } from "./parse";
import type { Read } from "./session";
import type { Recipe } from "./web";
import * as recipes from "./web";

/** The most pages one thread read asks for: 20 messages each, so 10 000 messages. */
export const MOST_THREAD_PAGES = 500;

/** A thread read back in time; `stopped` says why: its first message, enough, a failed page, the page cap, a cursor that repeated, or a cancel. */
export type ThreadHistory = {
  name: string;
  messages: Message[];
  stopped: "start" | "enough" | "failed" | "pages" | "stuck" | "aborted";
  /** Why the page failed, when `stopped` is "failed". */
  failure: string;
  /** How many pages were read. */
  pages: number;
};

/** Where to stop: the newest `max` messages, or those from `since` (epoch ms) on; neither is the whole thread. */
export type HistoryLimits = { max?: number; since?: number; signal?: AbortSignal | undefined };

export type HistoryAsk = {
  id: string;
  viewerFbid: string;
  /** One page of the thread, run through the plugin's web session. */
  call: (recipe: Recipe<ThreadPage>) => Promise<Read<ThreadPage>>;
  limits: HistoryLimits;
};

/** True once `messages` reach back past the limits, so no older page is needed. */
function enough(messages: Message[], { max, since }: HistoryLimits): boolean {
  if (max !== undefined && messages.length >= max) return true;
  return since !== undefined && messages.some((m) => m.atMs > 0 && m.atMs < since);
}

/** The messages inside the limits. */
function within(messages: Message[], { max, since }: HistoryLimits): Message[] {
  const from = since === undefined ? messages : messages.filter((m) => m.atMs >= since);
  return max === undefined ? from : from.slice(-max);
}

/** Why to read no further after a page whose next cursor is `next`; "pages" when to go on. */
function whyStop(
  next: string | null,
  asked: Set<string>,
  messages: Message[],
  limits: HistoryLimits,
): ThreadHistory["stopped"] {
  if (next === null) return "start";
  if (asked.has(next)) return "stuck";
  if (enough(messages, limits)) return "enough";
  return limits.signal?.aborted === true ? "aborted" : "pages";
}

/**
 * Reads older pages until the limits are met, the first message, a page that fails, a cursor
 * Instagram repeats, or `MOST_THREAD_PAGES`. The first page failing is returned as `first`; a later
 * one keeps what was read and says why it stopped. Messages are de-duplicated by id and sorted
 * oldest first.
 */
export async function readBack(
  ask: HistoryAsk,
): Promise<{ history: ThreadHistory; row: ThreadRow | null; first: string | null }> {
  const byId = new Map<string, Message>();
  const asked = new Set<string>();
  let row: ThreadRow | null = null;
  let cursor: string | undefined;
  let people: Record<string, Person> = {};
  let pages = 0;
  let stopped: ThreadHistory["stopped"] = "pages";
  let failure = "";
  while (pages < MOST_THREAD_PAGES) {
    const read = await ask.call(recipes.thread(ask.id, cursor, ask.viewerFbid, people));
    if (!read.ok && pages === 0) {
      const none: ThreadHistory = { name: "", messages: [], stopped: "failed", failure: "", pages };
      return { history: none, row: null, first: read.message };
    }
    if (!read.ok) {
      stopped = "failed";
      failure = read.message;
      break;
    }
    pages++;
    row ??= read.value.row;
    people = { ...people, ...read.value.people };
    for (const message of read.value.messages) byId.set(message.id, message);
    const next = read.value.cursor;
    stopped = whyStop(next, asked, [...byId.values()], ask.limits);
    if (next === null || stopped !== "pages") break;
    asked.add(next);
    cursor = next;
  }
  const sorted = [...byId.values()].sort((a, b) => a.atMs - b.atMs);
  const messages = within(sorted, ask.limits);
  return {
    history: { name: row?.name ?? "", messages, stopped, failure, pages },
    row,
    first: null,
  };
}
