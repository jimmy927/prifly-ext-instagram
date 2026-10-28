/**
 * What every parser of Instagram's replies shares: tolerant zod pieces, the types the rest of the
 * plugin works with, and the small readers of a body. Every reply crosses a boundary, and Instagram
 * changes it without notice: an unknown field is ignored, a missing or odd optional one becomes an
 * empty value, and one bad message or row is dropped, never allowed to blank the inbox. A reply that
 * has not even the outer shape that was asked for reads as null, and the caller treats that as a
 * failed read.
 *
 * The parsers are `parse-dm.ts` (GraphQL), `parse-rest.ts` (posts, comments) and `parse-html.ts`
 * (what the home page's HTML says). Their field paths come from mautrix-meta's `slidetypes` and from
 * instaloader / yt-dlp, and are UNVERIFIED against a live reply: docs/page-notes.md lists them.
 */

import { z } from "zod";

/** A string, or a number written as one; anything else is "". */
export const str = z
  .union([z.string(), z.number()])
  .transform((value) => String(value))
  .catch("");
export const bool = z.boolean().catch(false);
export const count = z
  .union([z.number(), z.string()])
  .transform((value) => Number(value))
  .catch(0)
  .transform((value) => (Number.isFinite(value) ? value : 0));

/** A list whose bad items are dropped one by one. */
type Parses<T> = { safeParse(data: unknown): { success: true; data: T } | { success: false } };

export function tolerantList<T>(item: Parses<T>) {
  return z
    .array(z.unknown())
    .catch([])
    .transform((items) =>
      items.flatMap((each) => {
        const parsed = item.safeParse(each);
        return parsed.success ? [parsed.data] : [];
      }),
    );
}

/** A value that may be absent or odd: then undefined. */
export function maybe<S extends z.ZodTypeAny>(schema: S) {
  return schema.nullish().catch(undefined);
}

export type SharedKind = "post" | "reel" | "story" | "link";
export type LastKind = "text" | "picture" | "video" | "post" | "reel" | "story" | "link" | "other";
export type Shared = {
  kind: SharedKind;
  url: string;
  /** The numeric media id, or "" when it could not be worked out. */
  mediaId: string;
  title: string;
  caption: string;
  image: string;
};
/** One person's reaction to a message; `emoji` is "" when Instagram named only who reacted. */
export type Reaction = { emoji: string; from: string; mine: boolean };
export type Message = {
  id: string;
  from: string;
  mine: boolean;
  atMs: number;
  text: string;
  pictures: string[];
  videos: number;
  shared: Shared | null;
  reactions: Reaction[];
};
export type Folder = "primary" | "requests";
export type ThreadRow = {
  /** The id the plugin and the tools use: Instagram's long thread id. */
  id: string;
  name: string;
  /** The other people's Instagram user ids, for a send that names recipients. */
  userIds: string[];
  usernames: string[];
  isGroup: boolean;
  unread: boolean;
  folder: Folder;
  snippet: string;
  atMs: number;
  lastKind: LastKind;
  pictures: number;
  viewerFbid: string;
};
export type Inbox = { rows: ThreadRow[]; cursor: string | null; viewerFbid: string };
/** What a reaction needs to name its reactor. */
export type Person = { username: string; full_name: string };
/** `people` (by messaging fbid): the page's own users and viewer; older pages carry none of their own. */
export type ThreadPage = {
  row: ThreadRow | null;
  messages: Message[];
  cursor: string | null;
  people: Record<string, Person>;
};
export type Sent = { messageId: string; atMs: number };
export type Me = {
  id: string;
  username: string;
  name: string;
  /** Null when the answer did not carry the count. */
  followers: number | null;
  following: number | null;
  posts: number | null;
};
export type Post = {
  id: string;
  code: string;
  url: string;
  atMs: number;
  kind: "photo" | "video" | "carousel";
  caption: string;
  likes: number;
  comments: number;
  image: string;
  parts: number;
};
export type Posts = { posts: Post[]; next: string | null };
export type Comment = {
  id: string;
  by: string;
  text: string;
  atMs: number;
  likes: number;
  childCount: number;
  replies: Comment[];
};
export type Comments = { comments: Comment[]; next: string | null };

const ANTI_JS = "for (;;);";

/** The JSON of a reply body (Instagram sometimes prefixes `for (;;);`), or null. */
export function parseBody(body: string | undefined): unknown {
  if (body === undefined) return null;
  const text = body.trimStart().startsWith(ANTI_JS) ? body.trimStart().slice(ANTI_JS.length) : body;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** `value.a.b.c` for a path of keys, null when any step is not an object. */
export function dig(value: unknown, ...path: string[]): unknown {
  let at: unknown = value;
  for (const key of path) {
    const found = record(at);
    if (found === null) return null;
    at = found[key];
  }
  return at ?? null;
}

/** A conversation row as `state.json` keeps it. */
export const ThreadRowShape = z.object({
  id: z.string().min(1),
  name: str,
  userIds: z.array(z.string()).catch([]),
  usernames: z.array(z.string()).catch([]),
  isGroup: bool,
  unread: bool,
  folder: z.enum(["primary", "requests"]).catch("primary"),
  snippet: str,
  atMs: count,
  lastKind: z
    .enum(["text", "picture", "video", "post", "reel", "story", "link", "other"])
    .catch("other"),
  pictures: count,
  viewerFbid: str,
});
