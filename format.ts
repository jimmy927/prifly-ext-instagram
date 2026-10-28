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

/** " · ❤ Ava" or " · ❤ Ava, 👍 Jimmy"; " · reacted: Ava" for reactions without an emoji; "" for none. */
function reactionLine(message: Message): string {
  if (message.reactions.length === 0) return "";
  const withEmoji = message.reactions.filter((r) => r.emoji !== "");
  const bare = message.reactions.filter((r) => r.emoji === "");
  const parts = [
    ...(withEmoji.length > 0 ? [withEmoji.map((r) => `${r.emoji} ${r.from}`).join(", ")] : []),
    ...(bare.length > 0 ? [`reacted: ${bare.map((r) => r.from).join(", ")}`] : []),
  ];
  return ` · ${parts.join(" · ")}`;
}

/** What a message holds besides who and when: its text, pictures, videos and shared item, a line each. */
function bodyLines(message: Message, saved: Map<string, Saved>): string[] {
  const video = message.videos > 0 ? [`[${message.videos} video, not shown]`] : [];
  return [message.text, ...pictureLines(message, saved), ...video, ...sharedLines(message)].filter(
    (line) => line !== "",
  );
}

/** A readable transcript, oldest first: `Ada (2026-10-11 14:02): text`, with a line per picture. */
export function transcript(messages: Message[], saved: Map<string, Saved> = new Map()): string {
  return messages
    .map(
      (message) =>
        `${head(message)}: ${bodyLines(message, saved).join("\n")}${reactionLine(message)}`,
    )
    .join("\n");
}

/**
 * A whole conversation as a Markdown file, oldest first: a heading per message with its sender, date
 * and time, then its full text and the same lines for pictures, videos and shared items that
 * `transcript` has. `notes` go in a quote under the title.
 */
export function markdown(
  title: string,
  notes: string[],
  messages: Message[],
  saved: Map<string, Saved> = new Map(),
): string {
  const entries = messages.map((message) => {
    const at = stamp(message.atMs);
    const heading = `### ${message.from}${at === "" ? "" : ` · ${at}`}`;
    const reactions = reactionLine(message).trim();
    return [heading, ...(reactions === "" ? [] : [reactions]), ...bodyLines(message, saved)].join(
      "\n\n",
    );
  });
  const quoted = notes.map((note) => `> ${note}`).join("\n");
  return [`# ${title}`, ...(quoted === "" ? [] : [quoted]), ...entries].join("\n\n");
}
