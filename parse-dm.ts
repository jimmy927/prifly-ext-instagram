/**
 * The GraphQL replies of the DMs: the inbox, a thread's messages, the answer to a send. Field paths
 * come from mautrix-meta's `pkg/instameow/slidetypes` and are UNVERIFIED against a live reply.
 *
 * A thread's other people, its messages (text, pictures, a shared post or story) and whether it is
 * unread are worked out here, once, into the small types of `parse.ts`.
 */

import { z } from "zod";
import {
  bool,
  dig,
  type Folder,
  type Inbox,
  type LastKind,
  type Message,
  maybe,
  type Person,
  type Reaction,
  type Sent,
  type Shared,
  type SharedKind,
  str,
  type ThreadPage,
  type ThreadRow,
  tolerantList,
} from "./parse";

const User = z.object({
  id: str,
  pk: str,
  username: str,
  full_name: str,
  interop_messaging_user_fbid: str,
});
type RawUser = z.infer<typeof User>;

const Attachment = z.object({
  attachment_cdn_url: str,
  attachment_cdn_fallback_url: str,
  preview_cdn_url: str,
  preview_cdn_fallback_url: str,
});
type RawAttachment = z.infer<typeof Attachment>;

const Image = maybe(z.object({ url: str, fallback_url: str }));
const Xma = z.object({
  target_id: str,
  target_url: str,
  title_text: str,
  header_title_text: str,
  caption_body_text: str,
  subtitle_text: str,
  xmaTitle: str,
  preview_image: Image,
  xmaPreviewImage: Image,
});

const Content = z.object({
  __typename: str,
  text_body: str,
  attachments: tolerantList(Attachment),
  videos: tolerantList(Attachment),
  ordered_photo_video_attachments: tolerantList(Attachment),
  attachment: maybe(Attachment),
  animated_media: tolerantList(z.object({ preview_cdn_url: str, attachment_webp_url: str })),
  preview_url: str,
  xma: maybe(Xma),
  xma_text_body: str,
});
type RawContent = z.infer<typeof Content>;

const RawMessage = z.object({
  message_id: str,
  id: str,
  sender_fbid: str,
  timestamp_ms: str,
  text_body: str,
  content: maybe(Content),
  sender: maybe(z.object({ name: str, igid: str, user_dict: maybe(User) })),
  reactions: tolerantList(z.object({ reaction: str, sender_fbid: str })),
  // The same reactions without the emoji: the fallback when `reactions` is empty.
  msg_reactions: tolerantList(z.object({ sender_fbid: str })),
});
type RawMessageT = z.infer<typeof RawMessage>;

const Edges = <T extends z.ZodType>(node: T) =>
  z
    .object({
      edges: tolerantList(z.object({ node })),
      page_info: maybe(
        z.object({
          end_cursor: str,
          start_cursor: str,
          has_next_page: bool,
          has_previous_page: bool,
        }),
      ),
    })
    .catch({ edges: [], page_info: undefined });

const RawThread = z.object({
  id: str,
  thread_fbid: str,
  thread_id: str,
  thread_title: str,
  thread_subtype: str,
  is_group: bool,
  viewer: maybe(User),
  users: tolerantList(User),
  last_activity_timestamp_ms: str,
  marked_as_unread: bool,
  folder: str,
  system_folder: str,
  slide_messages: maybe(Edges(maybe(RawMessage))),
  slide_read_receipts: tolerantList(
    z.object({ participant_fbid: str, watermark_timestamp_ms: str }),
  ),
});
type RawThreadT = z.infer<typeof RawThread>;

const Wrapped = z.object({ id: str, as_ig_direct_thread: maybe(RawThread) });

function ms(value: string): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

const MEDIA_PATH = /\/(p|reel|reels|tv|stories)\/([^/?#]+)(?:\/([0-9]+))?/;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Instagram's media id for a shortcode (`/p/<code>/`); "" when the code is not one. */
export function mediaIdOfCode(code: string): string {
  if (code === "" || code.length > 28 || !/^[A-Za-z0-9_-]+$/.test(code)) return "";
  let id = 0n;
  for (const char of code) id = id * 64n + BigInt(ALPHABET.indexOf(char));
  return id.toString();
}

const KIND_OF_PATH: Record<string, SharedKind> = {
  p: "post",
  tv: "post",
  reel: "reel",
  reels: "reel",
  stories: "story",
};

/** The numeric media id a shared item's address or `target_id` names, "" when neither does. */
function mediaIdOf(kind: SharedKind, found: RegExpExecArray | null, targetId: string): string {
  const numeric = /^[0-9]{6,}$/.test(targetId) ? targetId : "";
  if (kind === "story") return found?.[3] ?? numeric;
  if (kind === "link") return numeric;
  return numeric || mediaIdOfCode(found?.[2] ?? "");
}

function sharedOf(xma: z.infer<typeof Xma>): Shared | null {
  const url = xma.target_url;
  if (url === "" && xma.target_id === "") return null;
  const found = MEDIA_PATH.exec(url);
  const kind = KIND_OF_PATH[found?.[1] ?? ""] ?? "link";
  const image = xma.preview_image ?? xma.xmaPreviewImage;
  return {
    kind,
    url,
    mediaId: mediaIdOf(kind, found, xma.target_id),
    title: xma.title_text || xma.header_title_text || xma.xmaTitle,
    caption: xma.caption_body_text || xma.subtitle_text,
    image: image?.url || image?.fallback_url || "",
  };
}

function picturesOf(content: RawContent): string[] {
  const full = (a: RawAttachment) => a.attachment_cdn_url || a.attachment_cdn_fallback_url;
  const preview = (a: RawAttachment) => a.preview_cdn_url || a.preview_cdn_fallback_url;
  const urls = [
    ...content.attachments.map(full),
    ...content.ordered_photo_video_attachments.map(full),
    ...(content.attachment ? [full(content.attachment)] : []),
    ...content.animated_media.map((a) => a.preview_cdn_url || a.attachment_webp_url),
    content.__typename.includes("Sticker") ? content.preview_url : "",
  ];
  return urls
    .filter((url) => url !== "")
    .concat(content.videos.map(preview).filter((u) => u !== ""));
}

type Who = { viewerFbid: string; people: Map<string, Person> };

function nameOf(sender: RawMessageT["sender"], fbid: string, who: Who): string {
  const person = who.people.get(fbid);
  return (
    sender?.name ||
    sender?.user_dict?.username ||
    person?.username ||
    person?.full_name ||
    sender?.igid ||
    "Unknown"
  );
}

function reactionsOf(raw: RawMessageT, who: Who): Reaction[] {
  const found =
    raw.reactions.length > 0
      ? raw.reactions
      : raw.msg_reactions.map((r) => ({ reaction: "", sender_fbid: r.sender_fbid }));
  return found.map((r) => ({
    emoji: r.reaction,
    from: nameOf(undefined, r.sender_fbid, who),
    mine: who.viewerFbid !== "" && r.sender_fbid === who.viewerFbid,
  }));
}

function messageOf(raw: RawMessageT | null | undefined, who: Who): Message | null {
  if (raw === null || raw === undefined) return null;
  const content = raw.content ?? undefined;
  // Admin lines ("X liked a message") carry only text fragments: they are not messages.
  if (content?.__typename === "SlideMessageAdminText") return null;
  const id = raw.message_id || raw.id;
  const shared = content?.xma ? sharedOf(content.xma) : null;
  const text = raw.text_body || content?.text_body || content?.xma_text_body || "";
  const pictures = content === undefined ? [] : picturesOf(content);
  const videos = content?.videos.length ?? 0;
  if (id === "" || (text === "" && pictures.length === 0 && shared === null && videos === 0)) {
    return null;
  }
  return {
    id,
    from: nameOf(raw.sender, raw.sender_fbid, who),
    mine: who.viewerFbid !== "" && raw.sender_fbid === who.viewerFbid,
    atMs: ms(raw.timestamp_ms),
    text,
    pictures,
    videos,
    shared,
    reactions: reactionsOf(raw, who),
  };
}

function peopleOf(thread: RawThreadT): Who {
  const viewerFbid = thread.viewer?.interop_messaging_user_fbid ?? "";
  const people = new Map<string, RawUser>();
  for (const user of [...thread.users, ...(thread.viewer ? [thread.viewer] : [])]) {
    if (user.interop_messaging_user_fbid !== "") people.set(user.interop_messaging_user_fbid, user);
  }
  return { viewerFbid, people };
}

function messagesOf(thread: RawThreadT, who: Who): Message[] {
  const edges = thread.slide_messages?.edges ?? [];
  return edges.flatMap((edge) => messageOf(edge.node, who) ?? []).sort((a, b) => a.atMs - b.atMs);
}

function snippetOf(last: Message | undefined): string {
  if (last === undefined) return "";
  const first = last.reactions[0];
  if (first === undefined) return bareSnippetOf(last);
  return `${bareSnippetOf(last)} · ${first.emoji === "" ? "reacted" : first.emoji}`;
}

function bareSnippetOf(last: Message): string {
  if (last.text !== "") return last.text;
  if (last.shared !== null) return `[shared ${last.shared.kind}]`;
  if (last.pictures.length > 0) return "[picture]";
  return last.videos > 0 ? "[video]" : "";
}

function lastKindOf(last: Message | undefined): LastKind {
  if (last === undefined) return "other";
  if (last.shared !== null) return last.shared.kind;
  if (last.pictures.length > 0) return "picture";
  if (last.videos > 0) return "video";
  return last.text === "" ? "other" : "text";
}

function isUnread(thread: RawThreadT, who: Who, last: Message | undefined): boolean {
  if (thread.marked_as_unread) return true;
  if (last === undefined || last.mine || who.viewerFbid === "") return false;
  const receipt = thread.slide_read_receipts.find((r) => r.participant_fbid === who.viewerFbid);
  return last.atMs > (receipt === undefined ? 0 : ms(receipt.watermark_timestamp_ms));
}

function folderOf(thread: RawThreadT, asked: Folder): Folder {
  if (asked === "requests") return "requests";
  const names = `${thread.folder} ${thread.system_folder}`.toLowerCase();
  return /pending|request|spam|hidden/.test(names) ? "requests" : "primary";
}

function rowOf(raw: RawThreadT, asked: Folder): ThreadRow | null {
  const id = raw.thread_fbid || raw.thread_id || raw.id;
  if (id === "") return null;
  const who = peopleOf(raw);
  const others = raw.users.filter(
    (user) => who.viewerFbid === "" || user.interop_messaging_user_fbid !== who.viewerFbid,
  );
  const last = messagesOf(raw, who).at(-1);
  const names = others.map((user) => user.username || user.full_name).filter((n) => n !== "");
  return {
    id,
    name: raw.thread_title || others[0]?.full_name || names[0] || "Unnamed conversation",
    userIds: others.map((user) => user.id || user.pk).filter((n) => n !== ""),
    usernames: names,
    isGroup: raw.is_group || raw.thread_subtype === "IGD_GROUP" || others.length > 1,
    unread: isUnread(raw, who, last),
    folder: folderOf(raw, asked),
    snippet: snippetOf(last),
    atMs: last?.atMs ?? ms(raw.last_activity_timestamp_ms),
    lastKind: lastKindOf(last),
    pictures: last?.pictures.length ?? 0,
    viewerFbid: who.viewerFbid,
  };
}

const Mailbox = z.object({
  threads_by_folder: Edges(maybe(Wrapped)),
  pinned_threads_v2: tolerantList(Wrapped),
});

/**
 * The first inbox page (`PolarisDirectInboxQuery`, `data.get_slide_mailbox_for_iris_subscription`) or
 * a later one (`IGDThreadListOffMsysPaginationQuery`, `data.fetch__SlideMailbox`).
 */
export function parseInbox(body: unknown, asked: Folder = "primary"): Inbox | null {
  const data = dig(body, "data");
  const mailbox = Mailbox.safeParse(
    dig(data, "get_slide_mailbox_for_iris_subscription") ?? dig(data, "fetch__SlideMailbox"),
  );
  if (!mailbox.success) return null;
  const wrapped = [
    ...mailbox.data.pinned_threads_v2,
    ...mailbox.data.threads_by_folder.edges.flatMap((edge) => edge.node ?? []),
  ];
  const seen = new Set<string>();
  const rows: ThreadRow[] = [];
  for (const each of wrapped) {
    const row = each.as_ig_direct_thread ? rowOf(each.as_ig_direct_thread, asked) : null;
    if (row === null || seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  const info = mailbox.data.threads_by_folder.page_info;
  const cursor = info?.has_next_page ? info.end_cursor : "";
  const viewerFbid = rows.find((row) => row.viewerFbid !== "")?.viewerFbid ?? "";
  return { rows, cursor: cursor === "" ? null : cursor, viewerFbid };
}

/**
 * One thread: the first page (`IGDThreadDetailQuery`, `data.get_slide_thread_nullable`) or an older
 * one (`IGDMessageListOffMsysQuery`, `data.fetch__SlideThread`). Messages come back oldest first; the
 * cursor asks for the page before them (the reply's `end_cursor`, while `has_next_page`).
 */
export function parseThread(
  body: unknown,
  knownViewer = "",
  knownPeople: Record<string, Person> = {},
): ThreadPage | null {
  const data = dig(body, "data");
  const wrapped = Wrapped.safeParse(
    dig(data, "get_slide_thread_nullable") ?? dig(data, "fetch__SlideThread"),
  );
  if (!wrapped.success || !wrapped.data.as_ig_direct_thread) return null;
  const raw = wrapped.data.as_ig_direct_thread;
  const info = raw.slide_messages?.page_info;
  // Messages come newest first: the older ones are the NEXT page. `has_previous_page` is false on the
  // first page and true on older ones, so it says nothing about whether there are more.
  const cursor = info?.has_next_page ? info.end_cursor : "";
  const named = raw.thread_fbid || raw.thread_id ? raw : { ...raw, thread_fbid: wrapped.data.id };
  // An older page holds only messages: the viewer is then the one the inbox already told us of, and
  // the people those the first page named (its own win).
  const who = peopleOf(raw);
  const people = new Map([...Object.entries(knownPeople), ...who.people]);
  const known = { viewerFbid: who.viewerFbid === "" ? knownViewer : who.viewerFbid, people };
  const bare = raw.users.length === 0 && raw.thread_title === "";
  return {
    row: bare ? null : rowOf(named, "primary"),
    messages: messagesOf(raw, known),
    cursor: cursor === "" ? null : cursor,
    people: Object.fromEntries(
      [...people].map(([fbid, p]) => [fbid, { username: p.username, full_name: p.full_name }]),
    ),
  };
}

const SendData = z.object({ message_id: str, id: str, timestamp_ms: str });

/** The answer to `IGDirectTextSendMutation`: the sent message's id, or null when there is none. */
export function parseSent(body: unknown): Sent | null {
  const found = SendData.safeParse(
    dig(body, "data", "xig_direct_text_send_with_slide_messaging_response"),
  );
  if (!found.success) return null;
  const messageId = found.data.message_id || found.data.id;
  return messageId === "" ? null : { messageId, atMs: ms(found.data.timestamp_ms) };
}
