import { expect, test } from "bun:test";
import { markdown, stamp } from "../format";
import { dig, parseBody } from "../parse";
import { mediaIdOfCode, parseInbox, parseSent, parseThread } from "../parse-dm";
import { parseChildComments, parseComments, parsePosts, parseProfile } from "../parse-rest";
import { emptyState, parseState } from "../state";
import { loadReply } from "./fake-helper";
import { ADA, CREW, GRACE } from "./harness";

const body = (name: string): unknown => loadReply(name).body;

test("the inbox becomes rows: names, handles, unread, groups and what the last message was", () => {
  const inbox = parseInbox(body("inbox"));
  expect(inbox?.rows.map((r) => r.id)).toEqual([ADA, GRACE, CREW]);
  expect(inbox?.cursor).toBe("inbox-cursor-2");
  expect(inbox?.viewerFbid).toBe("17841400000000001");
  const [ada, grace, crew] = inbox?.rows ?? [];
  expect(ada).toMatchObject({
    name: "Ada Lovelace",
    usernames: ["ada.codes"],
    userIds: ["2002"],
    unread: true,
    isGroup: false,
    folder: "primary",
    snippet: "Can you look at the booking page?",
    lastKind: "text",
  });
  // The reader is never one of the people they are talking to.
  expect(ada?.userIds).not.toContain("1001");
  expect(grace).toMatchObject({ unread: false, lastKind: "story", snippet: "Love this one!" });
  expect(crew).toMatchObject({
    name: "Weekend crew",
    isGroup: true,
    unread: false,
    pictures: 2,
    lastKind: "picture",
    snippet: "[picture]",
  });
});

test("the requests folder stamps every row as a request", () => {
  const requests = parseInbox(body("inbox-requests"), "requests");
  expect(requests?.rows).toHaveLength(1);
  expect(requests?.rows[0]).toMatchObject({ folder: "requests", name: "Sam Stranger" });
  expect(requests?.cursor).toBeNull();
});

test("a thread's messages come back oldest first; admin lines and junk are dropped", () => {
  const page = parseThread(body("thread"));
  expect(page?.messages.map((m) => m.id)).toEqual([
    "mid.ada.1a",
    "mid.ada.1b",
    "mid.jimmy.2",
    "mid.ada.3",
    "mid.jimmy.4",
    "mid.ada.5",
  ]);
  expect(page?.cursor).toBe("older-cursor-1");
  expect(page?.row?.id).toBe(ADA);
  const [text, picture, mine, shared] = page?.messages ?? [];
  expect(text).toMatchObject({ from: "ada.codes", mine: false, pictures: [] });
  expect(picture?.pictures).toEqual(["https://scontent.cdninstagram.com/v/t51/screenshot-1.jpg"]);
  expect(mine).toMatchObject({ mine: true, text: "Sure, send me a screenshot" });
  expect(shared?.text).toBe("Can you look at the booking page?");
  expect(shared?.shared).toEqual({
    kind: "post",
    url: "https://www.instagram.com/p/CxYz123AbcD/",
    mediaId: "3400000000000009999",
    title: "jimmy_dev",
    caption: "Booking page v2 preview",
    image: "https://scontent.cdninstagram.com/v/t51/shared-preview.jpg",
  });
});

test("reactions are read on text, picture, video and multi-photo messages, named and marked", () => {
  const page = parseThread(body("thread"));
  const reactions = (id: string) => page?.messages.find((m) => m.id === id)?.reactions;
  expect(reactions("mid.ada.1a")).toEqual([{ emoji: "❤", from: "jimmy_dev", mine: true }]);
  expect(reactions("mid.ada.1b")).toEqual([{ emoji: "👍", from: "jimmy_dev", mine: true }]);
  expect(reactions("mid.jimmy.4")).toEqual([
    { emoji: "❤", from: "ada.codes", mine: false },
    { emoji: "🔥", from: "jimmy_dev", mine: true },
  ]);
  expect(reactions("mid.ada.5")).toEqual([{ emoji: "❤", from: "jimmy_dev", mine: true }]);
  // Unreacted messages carry an empty list.
  expect(reactions("mid.ada.3")).toEqual([]);
  // The admin log stays dropped: no "Ada liked a message" message.
  expect(page?.messages.some((m) => m.id === "mid.admin.1")).toBe(false);
});

test("empty reactions but a msg_reactions entry gives a reaction without an emoji", () => {
  const page = parseThread(body("thread"));
  expect(page?.messages.find((m) => m.id === "mid.jimmy.2")?.reactions).toEqual([
    { emoji: "", from: "ada.codes", mine: false },
  ]);
});

test("a reacted last message marks the thread's snippet", () => {
  expect(parseThread(body("thread"))?.row?.snippet).toBe("[picture] · ❤");
  const reacted = structuredClone(loadReply("thread").body) as {
    data: { get_slide_thread_nullable: { as_ig_direct_thread: { slide_messages: unknown } } };
  };
  const thread = reacted.data.get_slide_thread_nullable.as_ig_direct_thread;
  thread.slide_messages = {
    edges: [
      {
        node: {
          message_id: "m",
          sender_fbid: "17841400000000002",
          timestamp_ms: "1791720000000",
          text_body: "Hello",
          msg_reactions: [{ sender_fbid: "17841400000000001" }],
        },
      },
    ],
  };
  expect(parseThread(reacted)?.row?.snippet).toBe("Hello · reacted");
});

test("the Markdown export puts reactions on their own line under the heading", () => {
  const messages = parseThread(body("thread"))?.messages ?? [];
  const file = markdown("Chat", [], messages);
  const at = (id: string) => stamp(messages.find((m) => m.id === id)?.atMs ?? 0);
  expect(file).toContain(`### jimmy_dev · ${at("mid.jimmy.4")}\n\n· ❤ ada.codes, 🔥 jimmy_dev\n\n`);
  expect(file).toContain(`### ada.codes · ${at("mid.ada.1a")}\n\n· ❤ jimmy_dev\n\nHi! The booking`);
  expect(file).toContain(`### jimmy_dev · ${at("mid.jimmy.2")}\n\n· reacted: ada.codes\n\n`);
  // An unreacted message is exactly as before: heading, then its body.
  expect(file).toContain(`### ada.codes · ${at("mid.ada.3")}\n\nCan you look at the booking page?`);
});

test("an older page holds only messages: the viewer is taken from the inbox, the row stays unknown", () => {
  const page = parseThread(body("thread-older"), "17841400000000001");
  expect(page?.row).toBeNull();
  expect(page?.cursor).toBeNull();
  expect(page?.messages.map((m) => [m.id, m.mine])).toEqual([
    ["mid.ada.0", false],
    ["mid.jimmy.0", true],
  ]);
});

test("a story reply is a shared story with its numeric id from the address", () => {
  const page = parseThread(body("thread-story"));
  expect(page?.messages[0]?.shared).toMatchObject({
    kind: "story",
    mediaId: "3400000000000001234",
    caption: "Sunset over the harbour",
    title: "Replied to your story",
  });
});

test("a shortcode is a media id", () => {
  expect(mediaIdOfCode("A")).toBe("0");
  expect(mediaIdOfCode("B")).toBe("1");
  expect(mediaIdOfCode("BA")).toBe("64");
  expect(mediaIdOfCode("_")).toBe("63");
  expect(mediaIdOfCode("")).toBe("");
  expect(mediaIdOfCode("not a code!")).toBe("");
});

test("a shared post without a numeric target id falls back to its shortcode", () => {
  const inbox = {
    data: {
      fetch__SlideThread: {
        id: "t",
        as_ig_direct_thread: {
          slide_messages: {
            edges: [
              {
                node: {
                  message_id: "m1",
                  timestamp_ms: "5",
                  content: {
                    __typename: "SlideMessageXMAContent",
                    xma: { target_url: "https://www.instagram.com/reel/BA/?igsh=x" },
                  },
                },
              },
            ],
          },
        },
      },
    },
  };
  expect(parseThread(inbox)?.messages[0]?.shared).toMatchObject({ kind: "reel", mediaId: "64" });
});

test("parsing is tolerant: unknown fields are ignored, missing optional ones never blank the inbox", () => {
  const sparse = {
    data: {
      get_slide_mailbox_for_iris_subscription: {
        extra_field: { nested: [1, 2, 3] },
        threads_by_folder: {
          edges: [
            null,
            { node: null },
            { node: { as_ig_direct_thread: {} } },
            {
              node: { as_ig_direct_thread: { thread_fbid: 99, users: "nope", slide_messages: 7 } },
            },
            { node: { as_ig_direct_thread: { thread_fbid: "100", unknown_thing: true } } },
          ],
        },
      },
    },
  };
  const inbox = parseInbox(sparse);
  expect(inbox?.rows.map((r) => r.id)).toEqual(["99", "100"]);
  expect(inbox?.rows[0]).toMatchObject({
    name: "Unnamed conversation",
    snippet: "",
    unread: false,
  });
  expect(parseInbox({})).toBeNull();
  expect(parseInbox({ data: { get_slide_mailbox_for_iris_subscription: "x" } })).toBeNull();
  expect(parseThread({ data: {} })).toBeNull();
});

test("the answer to a send is its message id", () => {
  expect(parseSent(body("send-ok"))).toEqual({ messageId: "mid.sent.1", atMs: 1791721000000 });
  expect(parseSent({ data: {} })).toBeNull();
  expect(parseSent(null)).toBeNull();
});

test("posts: three kinds, junk dropped, and a cursor only while more is available", () => {
  const first = parsePosts(body("posts"));
  expect(first?.next).toBe("post-cursor-2");
  expect(first?.posts.map((p) => [p.id, p.kind, p.parts, p.likes])).toEqual([
    ["3400000000000009999", "photo", 0, 42],
    ["3400000000000008888", "carousel", 2, 7],
    ["3400000000000007777", "video", 0, 11],
  ]);
  expect(first?.posts[0]).toMatchObject({
    code: "CxYz123AbcD",
    url: "https://www.instagram.com/p/CxYz123AbcD/",
    caption: "Booking page v2 preview",
    atMs: 1791000000000,
    image: "https://scontent.cdninstagram.com/v/t51/media-full.jpg",
  });
  expect(first?.posts[1]?.caption).toBe("");
  expect(parsePosts(body("posts-2"))?.next).toBeNull();
  expect(parsePosts({ items: "x" })).toBeNull();
});

test("a profile with its counts, and comments", () => {
  expect(parseProfile(body("profile"))).toEqual({
    id: "1001",
    username: "jimmy_dev",
    name: "Jimmy Dev",
    followers: 1234,
    following: 321,
    posts: 56,
  });
  // A count that is missing or odd is unknown, never 0.
  const odd = {
    data: { user: { id: 5, edge_followed_by: { count: "12" }, edge_follow: { count: "x" } } },
  };
  expect(parseProfile(odd)).toEqual({
    id: "5",
    username: "",
    name: "",
    followers: 12,
    following: null,
    posts: null,
  });
  expect(parseProfile({ data: { user: {} } })).toBeNull();
  expect(parseProfile({ user: { pk: "5", follower_count: 3 } })).toBeNull();
  const comments = parseComments(body("comments"));
  expect(comments?.comments.map((c) => [c.id, c.by, c.childCount, c.likes])).toEqual([
    ["17900000000000001", "ada.codes", 2, 3],
    ["17900000000000002", "grace_h", 0, 0],
  ]);
  expect(comments?.next).toBeNull();
  expect(parseChildComments(body("child-comments"))?.map((c) => c.text)).toEqual([
    "Yes, iOS 18 too.",
    "Thanks!",
  ]);
  expect(parseChildComments({})).toBeNull();
});

test("a body may carry Instagram's anti-JSON prefix, and a body that is not JSON is null", () => {
  expect(parseBody('for (;;);{"a":1}')).toEqual({ a: 1 });
  expect(parseBody("<html>")).toBeNull();
  expect(parseBody(undefined)).toBeNull();
  expect(dig({ a: { b: 1 } }, "a", "b")).toBe(1);
  expect(dig({ a: 1 }, "a", "b")).toBeNull();
});

test("a damaged state file starts empty; a good one keeps what it can and drops old fields", () => {
  expect(parseState("nonsense")).toEqual(emptyState());
  expect(parseState(null)).toEqual(emptyState());
  const kept = parseState({
    threads: [{ id: "1", name: "A" }, { nope: true }],
    drafts: [{ id: "d", session: "s", thread: "1", text: "hi" }],
    ignored: ["1"],
    links: { "1": ["s"] },
    pausedUntil: "soon",
    checkpoint: true,
    lastWriteAt: 5,
  });
  expect(kept.threads.map((t) => t.id)).toEqual(["1"]);
  expect(Object.keys(kept).sort()).toEqual(Object.keys(emptyState()).sort());
  expect(kept.pausedUntil).toBe(0);
  expect(kept.checkpoint).toBe(true);
  expect(kept.lastWriteAt).toBe(5);
});
