/** Words about a conversation: its name and address, a transcript of its messages, its pictures on disk. */

import type { Message, ThreadRow } from "./parse";

export function threadUrl(id: string): string {
  return `https://www.instagram.com/direct/t/${encodeURIComponent(id)}/`;
}

/** "@ada" for a one-to-one, the group's title for a group, `fallback` for a thread not read yet. */
export function nameOf(row: ThreadRow | undefined, fallback: string): string {
  if (row === undefined) return fallback;
  const handle = row.usernames[0];
  return !row.isGroup && handle !== undefined ? `@${handle}` : row.name;
}

/** A thread id as a folder name. */
export function safeName(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "thread";
}

export function short(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** "2026-10-11 14:02" in the reader's time zone; "" for an unknown time. */
export function stamp(ms: number): string {
  if (!(ms > 0)) return "";
  return new Date(ms).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

/** A picture fetched and saved: where it is, and its bytes. */
export type Saved = { path: string; mediaType: string; base64: string };

function sharedLines(message: Message): string[] {
  const shared = message.shared;
  if (shared === null) return [];
  const by = shared.title === "" ? "" : ` by ${shared.title}`;
  const head =
    shared.kind === "story"
      ? `[the story that was replied to: ${shared.url}]`
      : `[shared ${shared.kind}${by}: ${shared.url}${shared.mediaId === "" ? "" : ` (media id ${shared.mediaId})`}]`;
  return shared.caption === "" ? [head] : [head, `[caption: ${shared.caption}]`];
}

function pictureLines(message: Message, saved: Map<string, Saved>): string[] {
  return message.pictures.map((url) => `[picture: ${saved.get(url)?.path ?? url}]`);
}

function head(message: Message): string {
  const at = stamp(message.atMs);
  return `${message.from}${at === "" ? "" : ` (${at})`}`;
}

/** A readable transcript, oldest first: `Ada (2026-10-11 14:02): text`, with a line per picture. */
export function transcript(messages: Message[], saved: Map<string, Saved> = new Map()): string {
  return messages
    .map((message) => {
      const video = message.videos > 0 ? [`[${message.videos} video, not shown]`] : [];
      const lines = [
        message.text,
        ...pictureLines(message, saved),
        ...video,
        ...sharedLines(message),
      ].filter((line) => line !== "");
      return `${head(message)}: ${lines.join("\n")}`;
    })
    .join("\n");
}
