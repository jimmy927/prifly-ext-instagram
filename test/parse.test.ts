import { expect, test } from "bun:test";
import { dig, parseBody } from "../parse";
import { mediaIdOfCode, parseInbox, parseSent, parseThread } from "../parse-dm";
import { parseProbe, parseTokens } from "../parse-page";
import { parseChildComments, parseComments, parseMe, parsePosts } from "../parse-rest";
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
  expect(parseMe(body("user"))).toEqual({
    id: "1001",
    username: "jimmy_dev",
    name: "Jimmy Dev",
    followers: 1234,
    following: 321,
    posts: 56,
  });
  // A count that is missing or odd is unknown, never 0.
  expect(parseMe({ user: { pk: 5, follower_count: "12", following_count: "x" } })).toEqual({
    id: "5",
    username: "",
    name: "",
    followers: 12,
    following: null,
    posts: null,
  });
  expect(parseMe({ user: {} })).toBeNull();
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

test("page results: a probe needs a known state, tokens need fb_dtsg and lsd, doc ids must look like ids", () => {
  expect(parseProbe({ state: "signed-in", username: "a", userId: 5 })).toEqual({
    state: "signed-in",
    username: "a",
    userId: "5",
  });
  expect(parseProbe({ state: "weird" })).toBeNull();
  expect(parseProbe(null)).toBeNull();
  const tokens = parseTokens({
    fb_dtsg: "d",
    lsd: "l",
    jazoest: "2100",
    csrf: "c",
    userId: "1001",
    docIds: { Good: "12345678", Bad: "abc", AlsoBad: {} },
  });
  expect(tokens?.docIds).toEqual({ Good: "12345678" });
  // A page that showed no rollout hash leaves it empty; the write headers fall back.
  expect(tokens?.ajax).toBe("");
  expect(parseTokens({ fb_dtsg: "d", lsd: "l", ajax: "1028" })?.ajax).toBe("1028");
  expect(parseTokens({ fb_dtsg: "", lsd: "l" })).toBeNull();
  expect(parseTokens("x")).toBeNull();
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
