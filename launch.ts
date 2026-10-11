/**
 * Reading a conversation (`open`), starting a session from it (`launch`) and remembering which
 * session it became (`launched`). The setup rows and the board's own rows are launches too: they
 * return an empty prompt and a message, which leaves the chooser open.
 */

import type { Launch, LaunchItem, LaunchItemFile } from "@prifly/extension-api";
import { REFRESH, SHOW_IGNORED } from "./board";
import { nameOf } from "./drafts";
import { quoted, type Saved, safeName, short, stamp, threadUrl } from "./format";
import type { Instagram } from "./instagram";
import type { Message, Shared } from "./parse";
import { carried, readAndSave, save } from "./pictures";
import { SETUP_KEYS } from "./problem";

/** The most messages a first prompt carries, and a card shows. */
export const LAUNCH_MESSAGES = 40;
export const OPEN_MESSAGES = 40;
/** How many shared posts or stories a first prompt looks into. */
const MOST_SHARED = 2;

export function openMarkdown(messages: Message[]): string {
  if (messages.length === 0) return "No messages could be read from this conversation.";
  return messages
    .map((message) => {
      const at = stamp(message.atMs);
      const parts = [message.text];
      if (message.pictures.length > 0) {
        parts.push(
          `(${message.pictures.length} picture${message.pictures.length === 1 ? "" : "s"})`,
        );
      }
      if (message.shared !== null) {
        const { kind, url, caption } = message.shared;
        parts.push(`Shared ${kind}: ${url}${caption === "" ? "" : `\n\n> ${caption}`}`);
      }
      return `**${message.from}**${at === "" ? "" : ` · ${at}`}\n\n${parts.filter((p) => p !== "").join("\n\n")}`;
    })
    .join("\n\n---\n\n");
}

/** One conversation, read: its messages oldest first, its pictures as files (by address). */
export async function open(ig: Instagram, key: string): Promise<LaunchItem> {
  const row = ig.row(key);
  if (row === undefined) {
    throw new Error("That conversation is not on the board any more: read again.");
  }
  const read = await ig.readThread(key, OPEN_MESSAGES);
  const files: LaunchItemFile[] = read.messages
    .flatMap((message) => message.pictures)
    .map((url, index) => ({ id: String(index + 1), name: `Picture ${index + 1}`, url }));
  return {
    title: row.name,
    url: threadUrl(row.id),
    people: [row.name],
    markdown: openMarkdown(read.messages),
    files,
  };
}

type Context = { lines: string[]; images: Saved[] };

/** The newest shared posts and stories of the messages, each once. */
function newestShared(messages: Message[]): Shared[] {
  const byUrl = new Map<string, Shared>();
  for (const message of [...messages].reverse()) {
    if (message.shared !== null && !byUrl.has(message.shared.url)) {
      byUrl.set(message.shared.url, message.shared);
    }
  }
  return [...byUrl.values()].slice(0, MOST_SHARED);
}

/** One shared post or story: its own caption and picture when they can be read, else the DM's preview. */
async function describeShared(
  ig: Instagram,
  each: Shared,
  dir: string,
  number: number,
): Promise<{ lines: string[]; file: Saved | null }> {
  const readable = each.mediaId !== "" && each.kind !== "story" && each.kind !== "link";
  const media = readable ? await ig.readMedia(each.mediaId) : null;
  const caption = media?.caption || each.caption;
  // A story's title is the DM's own header ("Replied to your story"), not a person.
  const by = each.kind === "story" ? "" : media?.by || each.title;
  const imageUrl = media?.image || each.image;
  const bytes = imageUrl === "" ? null : await ig.fetchPicture(imageUrl);
  const file = bytes === null ? null : await save(dir, `shared-${number}`, bytes);
  const what = each.kind === "story" ? "story that was replied to" : `shared ${each.kind}`;
  return {
    file,
    lines: [
      `The ${what}${by === "" ? "" : ` (by ${by})`}: ${each.url}`,
      caption === "" ? "It has no caption." : `Its caption: ${caption}`,
      file === null
        ? "Its picture could not be read."
        : `Its picture is attached and saved at ${file.path}.`,
    ],
  };
}

/** For the newest shared posts and stories: the post's own caption and picture. */
async function sharedContext(ig: Instagram, messages: Message[], dir: string): Promise<Context> {
  const lines: string[] = [];
  const images: Saved[] = [];
  for (const [index, each] of newestShared(messages).entries()) {
    const described = await describeShared(ig, each, dir, index + 1);
    lines.push(...described.lines);
    if (described.file !== null) images.push(described.file);
  }
  return { lines, images };
}

/** The first prompt: who, where, the last messages oldest first, and where the pictures are. */
export function promptOf(
  name: string,
  group: boolean,
  url: string,
  messages: Message[],
  saved: Map<string, Saved>,
  dir: string,
  extra: Context,
  attached: number,
): string {
  const pictures =
    saved.size === 0 && extra.images.length === 0
      ? "No pictures could be read from it."
      : `${attached} picture${attached === 1 ? " is" : "s are"} attached to this message; all of them are saved under ${dir}/ (the thread's numbered in message order). Look at them before deciding what is being asked.`;
  return [
    `An Instagram DM conversation with ${name}${group ? " (a group chat)" : ""} was picked to start this session.`,
    `Thread: ${url}`,
    "",
    `The last ${messages.length} message${messages.length === 1 ? "" : "s"}, oldest first:`,
    quoted(messages, saved),
    "",
    ...(extra.lines.length === 0 ? [] : [...extra.lines, ""]),
    pictures,
    "",
    "The instagram_inbox, instagram_thread, instagram_posts, instagram_comments and instagram_reply tools reach this conversation and the reader's posts. A reply you write is only a draft: the reader approves it from a chip, and only their click sends it.",
  ].join("\n");
}

async function boardRow(ig: Instagram, key: string): Promise<Launch> {
  if (key === SHOW_IGNORED) {
    ig.showIgnored = !ig.showIgnored;
    return { prompt: "", message: ig.showIgnored ? "Showing the ignored conversations." : "" };
  }
  await ig.refresh(true);
  const problem = ig.problem();
  if (problem !== null) return { prompt: "", message: problem.title };
  return { prompt: "", message: `Read ${ig.state.threads.length} conversations.` };
}

async function setupRow(ig: Instagram, key: string): Promise<Launch> {
  const problem = ig.problem();
  if (problem?.key === key && problem.opensTab) return { prompt: "", message: await ig.openTab() };
  if (key === "setup:retry") return await boardRow(ig, REFRESH);
  return { prompt: "", message: problem?.detail ?? "Nothing more to set up." };
}

/** The session a picked conversation starts, or a message for one of the rows that start none. */
export async function launch(
  ig: Instagram,
  key: string,
  input: string,
  again: boolean,
): Promise<Launch> {
  if (key === SHOW_IGNORED || key === REFRESH) return await boardRow(ig, key);
  if (SETUP_KEYS.includes(key)) return await setupRow(ig, key);
  const row = ig.row(key);
  if (row === undefined) {
    throw new Error("That conversation is not on the board any more: read again.");
  }
  if (ig.sessionsOf(key).length > 0 && input.trim() === "" && !again) {
    return {
      prompt: "",
      message: `“${short(row.name, 60)}” is already a session. Pick it on the board and type “again” to start another one anyway.`,
    };
  }
  const { read, dir, saved } = await readAndSave(ig, key, LAUNCH_MESSAGES);
  const messages = read.messages.slice(-LAUNCH_MESSAGES);
  const extra = await sharedContext(ig, messages, dir);
  const images = carried([...saved.values(), ...extra.images]);
  ig.api.log("launch", {
    thread: safeName(key),
    messages: messages.length,
    carried: images.length,
  });
  return {
    prompt: promptOf(
      nameOf(row, row.name),
      row.isGroup,
      threadUrl(row.id),
      messages,
      saved,
      dir,
      extra,
      images.length,
    ),
    name: short(row.name, 60),
    images,
  };
}

/** The session it became: linked, so the chip and the board's tint find it. */
export async function launched(ig: Instagram, key: string, sessionId: string): Promise<void> {
  const linked = ig.state.links[key] ?? [];
  if (!linked.includes(sessionId)) ig.state.links[key] = [...linked, sessionId];
  await ig.save();
  ig.changed();
}
