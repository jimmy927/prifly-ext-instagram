/**
 * The tools every session sees as `mcp__prifly__instagram_*`. Reading is on demand and cached for two
 * minutes; `instagram_posts` and `instagram_comments` only read. Sending is never done by a tool:
 * `instagram_reply` stores a draft and puts a chip on the calling session, and only the reader's click
 * on it reaches Instagram.
 */

import type { ExtensionTool } from "@prifly/extension-api";
import { createDraft, MAX_TEXT, nameOf } from "./drafts";
import { short, stamp, transcript } from "./format";
import type { Instagram } from "./instagram";
import type { Comment, Post, ThreadRow } from "./parse";
import { readAndSave } from "./pictures";

function text(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${key} must be a non-empty string.`);
  }
  return value;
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
  const limit = whole(args, "limit", 1, 100, 30);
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

async function reply(
  ig: Instagram,
  args: Record<string, unknown>,
  session: string,
): Promise<string> {
  const id = text(args, "threadId");
  const body = text(args, "text").trim();
  if (body.length > MAX_TEXT) throw new Error(`text is longer than ${MAX_TEXT} characters.`);
  const draft = await createDraft(ig, session, id, body);
  return `Draft saved for ${draft.name}. NOTHING HAS BEEN SENT: the reader sees a chip "Reply to ${draft.name}" on this session, and only if they click "Send this reply" does the text go to Instagram. You will be told what happened. Do not send it again.`;
}

const LIMIT = (max: number, fallback: number) => ({
  type: "integer",
  minimum: 1,
  maximum: max,
  description: `At most this many; default ${fallback}.`,
});

export function instagramTools(current: () => Instagram | null): ExtensionTool[] {
  const need = (): Instagram => {
    const found = current();
    if (found === null) throw new Error("The Instagram plugin is not running.");
    return found;
  };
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
        "Reads one Instagram DM conversation by thread id (from instagram_inbox): its last messages as a transcript, oldest first, with shared posts and their captions. Pictures are saved to disk and their paths are in the transcript. Slow and paced: read only what you need.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, description: "The thread id from instagram_inbox." },
          limit: LIMIT(100, 30),
        },
        required: ["id"],
        additionalProperties: false,
      },
      call: (args) => thread(need(), args),
    },
    {
      name: "instagram_posts",
      description:
        "Lists the reader's own newest Instagram posts (media id, time, kind, counts, link, caption). Read-only.",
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
        "Reads the comments on one post by media id (from instagram_posts, or a shared post's media id in instagram_thread), with the replies of the first few. Read-only: comments are never answered by a tool.",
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
      name: "instagram_reply",
      description:
        'Drafts a reply in an Instagram DM thread (DMs only; comments are not answered). It sends nothing: the reader gets a chip, and only if they click "Send this reply" is the text sent.',
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            minLength: 1,
            description: "The thread id from instagram_inbox.",
          },
          text: {
            type: "string",
            minLength: 1,
            maxLength: MAX_TEXT,
            description: "The reply, as the reader would write it.",
          },
        },
        required: ["threadId", "text"],
        additionalProperties: false,
      },
      call: (args, ctx) => reply(need(), args, ctx.session),
    },
  ];
}
