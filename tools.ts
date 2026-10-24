/**
 * The reading tools every session sees as `mcp__prifly__instagram_*`. They run at once, through the
 * Helper's pace (5 s apart, 90 an hour), and a read under two minutes old is answered from the cache.
 * The writing tools, each asked of the reader on a confirm card first, are in `write-tools.ts`.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionTool } from "@prifly/extension-api";
import { markdown, nameOf, safeName, short, stamp, transcript } from "./format";
import { MOST_THREAD_PAGES, type ThreadHistory } from "./history";
import type { Instagram } from "./instagram";
import type { Comment, Me, Post, ThreadRow } from "./parse";
import { readAndSave, savePictures } from "./pictures";

/** The most messages `instagram_thread` returns (25 pages of 20). */
const MOST_THREAD_MESSAGES = 500;

export function text(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${key} must be a non-empty string.`);
  }
  return value;
}

/** A numeric Instagram id (a media id, a comment id, a user id). */
export function digits(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  const found = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof found !== "string" || !/^[0-9]{1,30}$/.test(found)) {
    throw new Error(`${key} must be a numeric Instagram id.`);
  }
  return found;
}

function whole(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const value = args[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function line(row: ThreadRow): string {
  const kind = [
    row.unread ? "UNREAD" : "read",
    row.isGroup ? "group" : "direct",
    row.folder === "requests" ? "request" : "",
  ]
    .filter((part) => part !== "")
    .join(", ");
  const said = [row.snippet, stamp(row.atMs)].filter((part) => part !== "").join(" · ");
  return `- ${row.id} | ${nameOf(row, row.name)} | ${kind} | ${said}`;
}

async function inbox(ig: Instagram, args: Record<string, unknown>): Promise<string> {
  const limit = whole(args, "limit", 1, 100, 30);
  const unreadOnly = args["unreadOnly"] === true;
  const rows = (await ig.list()).filter((row) => !unreadOnly || row.unread).slice(0, limit);
  if (rows.length === 0) return unreadOnly ? "No unread conversations." : "No DMs were found.";
  return [
    `${rows.length} conversation${rows.length === 1 ? "" : "s"}, newest first (id | name | state | last message):`,
    ...rows.map(line),
  ].join("\n");
}

async function thread(ig: Instagram, args: Record<string, unknown>): Promise<string> {
  const id = text(args, "id");
  const limit = whole(args, "limit", 1, MOST_THREAD_MESSAGES, 30);
  const { read, saved } = await readAndSave(ig, id, limit);
  const name = nameOf(ig.row(id), read.name || id);
  const body =
    read.messages.length === 0 ? "No messages could be read." : transcript(read.messages, saved);
  const note =
    saved.size === 0
      ? ""
      : `\n\n${saved.size} picture${saved.size === 1 ? "" : "s"} saved; the paths are in the transcript.`;
  return `Conversation with ${name} (${id}), the last ${read.messages.length} messages, oldest first:\n${body}${note}`;
}

/** What a history's ending means, for the file's first lines and the answer. */
function ending(history: ThreadHistory, why: string): { complete: boolean; text: string } {
  switch (history.stopped) {
    case "start":
      return { complete: true, text: "Read back to the conversation's first message." };
    case "enough":
      return { complete: true, text: `Stopped where asked (${why}); older messages exist.` };
    case "failed":
      return {
        complete: false,
        text: `INCOMPLETE: page ${history.pages + 1} failed (${history.failure}), so older messages were not read. Run it again to retry.`,
      };
    case "aborted":
      return { complete: false, text: "INCOMPLETE: cancelled before the first message." };
    case "stuck":
      return {
        complete: false,
        text: "INCOMPLETE: Instagram repeated a page, so older messages were not read.",
      };
    case "pages":
      return {
        complete: false,
        text: `INCOMPLETE: stopped after ${MOST_THREAD_PAGES} pages; older messages exist.`,
      };
  }
}

/** The limits an export was asked for, in words. */
function limitsText(max: number | undefined, since: number | undefined): string {
  return [
    ...(max === undefined ? [] : [`the newest ${max} messages`]),
    ...(since === undefined ? [] : [`from ${stamp(since)} on`]),
  ].join(" and ");
}

async function exportThread(
  ig: Instagram,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<string> {
  const id = text(args, "id");
  const max = args["max"] === undefined ? undefined : whole(args, "max", 1, 100_000, 100_000);
  let since: number | undefined;
  if (args["since"] !== undefined) {
    since = Date.parse(text(args, "since"));
    if (Number.isNaN(since)) throw new Error("since must be a date such as 2026-01-31.");
  }
  const history = await ig.readHistory(id, {
    ...(since === undefined ? {} : { since }),
    ...(max === undefined ? {} : { max }),
    ...(signal === undefined ? {} : { signal }),
  });
  const name = nameOf(ig.row(id), history.name || id);
  const { messages } = history;
  const why = limitsText(max, since);
  const end = ending(history, why);
  if (messages.length === 0) {
    return `No messages in the conversation with ${name} (${id})${since === undefined ? "" : " since that date"}; no file written. ${end.text}`;
  }
  const dir = join(ig.api.folder, "threads");
  const saved = await savePictures(ig, join(dir, safeName(id)), messages);
  const range = `${stamp(messages[0]?.atMs ?? 0)} to ${stamp(messages.at(-1)?.atMs ?? 0)}`;
  const notes = [`${messages.length} messages, ${range}, oldest first.`, end.text];
  const path = join(dir, `${safeName(id)}.md`);
  await mkdir(dir, { recursive: true });
  const title = `Conversation with ${name} (${id})`;
  await writeFile(path, `${markdown(title, notes, messages, saved)}\n`, { mode: 0o600 });
  return `${end.complete ? "Exported" : "Partly exported"} ${title}: ${messages.length} messages, ${range}, oldest first, to ${path}. ${end.text}`;
}

function postLine(post: Post): string {
  const caption =
    post.caption === "" ? "(no caption)" : short(post.caption.replace(/\s+/g, " "), 160);
  const parts = post.parts > 0 ? `, ${post.parts} pictures` : "";
  return `- ${post.id} | ${stamp(post.atMs)} | ${post.kind}${parts} | ${post.likes} likes, ${post.comments} comments | ${post.url}\n  ${caption}`;
}

async function posts(ig: Instagram, args: Record<string, unknown>): Promise<string> {
  const limit = whole(args, "limit", 1, 36, 12);
  const found = await ig.readPosts(limit);
  if (found.length === 0) return "No posts were found.";
  return [
    `${found.length} post${found.length === 1 ? "" : "s"}, newest first (id | time | kind | counts | link, then the caption):`,
    ...found.map(postLine),
  ].join("\n");
}

function commentLines(comment: Comment, indent: string): string[] {
  const head = `${indent}- ${comment.id} | @${comment.by} | ${stamp(comment.atMs)} | ${comment.likes} likes: ${comment.text.replace(/\s+/g, " ")}`;
  const hidden = comment.childCount - comment.replies.length;
  return [
    head,
    ...comment.replies.flatMap((reply) => commentLines(reply, `${indent}    `)),
    ...(hidden > 0 && comment.replies.length === 0
      ? [`${indent}    (${hidden} repl${hidden === 1 ? "y" : "ies"} not read)`]
      : []),
  ];
}

async function comments(ig: Instagram, args: Record<string, unknown>): Promise<string> {
  const mediaId = text(args, "mediaId");
  const limit = whole(args, "limit", 1, 50, 20);
  const found = await ig.readComments(mediaId, limit);
  if (found.length === 0) return `No comments on ${mediaId}.`;
  return [
    `${found.length} comment${found.length === 1 ? "" : "s"} on ${mediaId} (id | author | time | likes: text), with replies indented:`,
    ...found.flatMap((comment) => commentLines(comment, "")),
  ].join("\n");
}

function countOf(value: number | null): string {
  return value === null ? "unknown" : String(value);
}

async function followers(ig: Instagram, args: Record<string, unknown>): Promise<string> {
  const given = args["username"];
  if (
    given !== undefined &&
    (typeof given !== "string" || !/^@?[A-Za-z0-9._]{1,30}$/.test(given))
  ) {
    throw new Error("username must be an Instagram username (letters, digits, . and _).");
  }
  const user: Me = await ig.readUser(typeof given === "string" ? given.replace(/^@/, "") : "");
  const who = `@${user.username || user.id}${user.name === "" ? "" : ` (${user.name})`}`;
  return `${who}, user id ${user.id}: ${countOf(user.followers)} followers, ${countOf(user.following)} following, ${countOf(user.posts)} posts.`;
}

export const LIMIT = (max: number, fallback: number) => ({
  type: "integer",
  minimum: 1,
  maximum: max,
  description: `At most this many; default ${fallback}.`,
});

/** Throws when the plugin is not running. */
export type Need = () => Instagram;

export function readTools(need: Need): ExtensionTool[] {
  return [
    {
      name: "instagram_inbox",
      description:
        "Lists the reader's Instagram DMs (thread id, name, unread, last message), newest first, as of the last two minutes. Use it to find a conversation; never loop over many.",
      inputSchema: {
        type: "object",
        properties: {
          unreadOnly: { type: "boolean", description: "Only conversations with unread messages." },
          limit: LIMIT(100, 30),
        },
        additionalProperties: false,
      },
      call: (args) => inbox(need(), args),
    },
    {
      name: "instagram_thread",
      description:
        "Reads one Instagram DM conversation by thread id (from instagram_inbox): its last messages as a transcript, oldest first, with shared posts and their captions. Pictures are saved to disk and their paths are in the transcript. Reads back 20 messages per paced request (5 s apart, 90 an hour), so ask for only what you need; for a whole conversation use instagram_export.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, description: "The thread id from instagram_inbox." },
          limit: LIMIT(MOST_THREAD_MESSAGES, 30),
        },
        required: ["id"],
        additionalProperties: false,
      },
      call: (args) => thread(need(), args),
    },
    {
      name: "instagram_export",
      description:
        "Exports one Instagram DM conversation (thread id from instagram_inbox) as a Markdown file in the extension's folder, oldest message first, each with its sender, date and time and its full text; shared posts, pictures and videos as in instagram_thread. Reads back to the first message, or to `since`, or the newest `max` messages, 20 per paced request (5 s apart, 90 an hour), so a long conversation takes minutes. Returns the file's path, the message count, the date range and whether the start was reached; if a later page fails, the file keeps what was read and the answer says so. Open the file with Read.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, description: "The thread id from instagram_inbox." },
          since: {
            type: "string",
            description:
              "Only messages from this date on, such as 2026-01-31; default the whole conversation.",
          },
          max: {
            type: "integer",
            minimum: 1,
            maximum: 100000,
            description: "At most this many of the newest messages; default no limit.",
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
      call: (args, ctx) => exportThread(need(), args, ctx.signal),
    },
    {
      name: "instagram_posts",
      description:
        "Lists the reader's own newest Instagram posts (media id, time, kind, counts, link, caption).",
      inputSchema: {
        type: "object",
        properties: { limit: LIMIT(36, 12) },
        additionalProperties: false,
      },
      call: (args) => posts(need(), args),
    },
    {
      name: "instagram_comments",
      description:
        "Reads the comments on one post by media id (from instagram_posts, or a shared post's media id in instagram_thread), with the replies of the first few. Comment ids here are what instagram_comment_reply answers.",
      inputSchema: {
        type: "object",
        properties: {
          mediaId: { type: "string", minLength: 1, description: "The numeric media id." },
          limit: LIMIT(50, 20),
        },
        required: ["mediaId"],
        additionalProperties: false,
      },
      call: (args) => comments(need(), args),
    },
    {
      name: "instagram_followers",
      description:
        "Follower, following and post counts of the reader's own Instagram account, or of another account by its username.",
      inputSchema: {
        type: "object",
        properties: {
          username: {
            type: "string",
            pattern: "^@?[A-Za-z0-9._]{1,30}$",
            description: "Another account's username; left out, the reader's own.",
          },
        },
        additionalProperties: false,
      },
      call: (args) => followers(need(), args),
    },
  ];
}
