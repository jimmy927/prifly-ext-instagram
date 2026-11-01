import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stamp } from "../format";
import { parseThread } from "../parse-dm";
import type { FakeHelper } from "./fake-helper";
import { ADA, type Harness, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

// Shapes captured live on 2026-10-24 (docs/page-notes.md sections 4 and 5); every text is redacted.
const AVA = "100000000000001";
const VIEWER = "100000000000002";
const BASE = 1_792_000_000_000;
const MINUTE = 60_000;
const DETAIL = "IGDThreadDetailQuery";
const OLDER = "IGDMessageListOffMsysQuery";
const REDACTED = "<redacted>";

type Info = { end: string; next: boolean; previous: boolean };

/** Message number n of a thread: sent n minutes after BASE, by Ava when odd, else by the viewer. */
function edge(n: number) {
  const ava = n % 2 === 1;
  return {
    node: {
      id: `mid.${n}`,
      message_id: `mid.${n}`,
      sender_fbid: ava ? AVA : VIEWER,
      content: { __typename: "SlideMessageText", text_body: REDACTED },
      content_type: "TEXT",
      timestamp_ms: String(BASE + n * MINUTE),
      text_body: REDACTED,
      sender: ava
        ? { name: "Ava", id: AVA, igid: "100000000000003" }
        : { name: "Jimmy", id: VIEWER },
    },
    cursor: `C${n}`,
  };
}

/** A "Liked a message" log: a reaction, dropped by the parser. */
function reaction(n: number) {
  return {
    node: {
      id: `mid.react.${n}`,
      message_id: `mid.react.${n}`,
      sender_fbid: AVA,
      content: { __typename: "SlideMessageAdminText", text_body: REDACTED },
      content_type: "REACTION_LOG_XMAT",
      timestamp_ms: String(BASE + n * MINUTE),
    },
    cursor: `R${n}`,
  };
}

function pageInfo({ end, next, previous }: Info, first: boolean) {
  return {
    end_cursor: end,
    has_next_page: next,
    has_previous_page: previous,
    start_cursor: first ? end : "START",
  };
}

/** The first page: `IGDThreadDetailQuery`, newest first, has_previous_page false. */
function firstBody(edges: unknown[], info: Omit<Info, "previous">) {
  return {
    data: {
      get_slide_thread_nullable: {
        id: ADA,
        as_ig_direct_thread: {
          thread_subtype: "IG_ONLY_ONE_TO_ONE",
          viewer_id: "100000000000004",
          thread_title: "Ava",
          users: [
            {
              interop_messaging_user_fbid: AVA,
              username: "ava_example",
              full_name: "Ava",
              id: "100000000000003",
              pk: "100000000000003",
            },
          ],
          id: ADA,
          thread_key: AVA,
          thread_fbid: ADA,
          slide_messages: { edges, page_info: pageInfo({ ...info, previous: false }, true) },
          viewer: {
            id: "100000000000004",
            interop_messaging_user_fbid: VIEWER,
            username: "viewer_example",
          },
          is_group: false,
          thread_id: "340282366841710301244259299618289349250",
          last_activity_timestamp_ms: String(BASE),
          marked_as_unread: false,
          system_folder: "INBOX",
        },
      },
    },
  };
}

/** An older page: `IGDMessageListOffMsysQuery`, messages only, has_previous_page true. */
function olderBody(edges: unknown[], info: Omit<Info, "previous">) {
  return {
    data: {
      fetch__SlideThread: {
        id: ADA,
        as_ig_direct_thread: {
          id: ADA,
          slide_messages: { edges, page_info: pageInfo({ ...info, previous: true }, false) },
        },
      },
    },
  };
}

const ok = (body: unknown) => ({
  status: 200,
  url: "https://www.instagram.com/api/graphql",
  headers: { "content-type": "application/json" },
  body,
});

/** Messages `from` down to `to`, newest first. */
const range = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, i) => edge(from - i));

/**
 * A thread of `total` messages served `size` at a time as Instagram does: newest first, the next
 * page older. The first page is the detail query, the rest the list query.
 */
function serve(helper: FakeHelper, total: number, size = 20) {
  const pages: number[][] = [];
  for (let top = total; top >= 1; top -= size) pages.push([top, Math.max(1, top - size + 1)]);
  pages.forEach(([top, bottom], i) => {
    const last = i === pages.length - 1;
    const info = { end: `END${i + 1}`, next: !last };
    const edges = range(top ?? 0, bottom ?? 0);
    if (i === 0) helper.reply(DETAIL, ok(firstBody(edges, info)));
    else helper.replyOnce(OLDER, ok(olderBody(edges, info)));
  });
}

function olderVariables(helper: FakeHelper): Record<string, unknown>[] {
  return helper.fetches(OLDER).map((call) => JSON.parse(call.form["variables"] ?? "{}"));
}

test("the first page comes newest first; its next page, not its previous, is the cursor", () => {
  const body = firstBody([edge(4), reaction(3), edge(2), edge(1)], { end: "END1", next: true });
  const page = parseThread(body);
  expect(page?.messages.map((m) => m.id)).toEqual(["mid.1", "mid.2", "mid.4"]);
  expect(page?.cursor).toBe("END1");
  expect(page?.row?.id).toBe(ADA);
  expect(page?.messages.map((m) => m.text)).toEqual([REDACTED, REDACTED, REDACTED]);
  const lastPage = parseThread(firstBody([edge(1)], { end: "END1", next: false }));
  expect(lastPage?.cursor).toBeNull();
});

test("an older page has has_previous_page true and still pages by has_next_page", () => {
  const more = parseThread(olderBody([edge(3), edge(2)], { end: "END2", next: true }), VIEWER);
  expect(more?.row).toBeNull();
  expect(more?.cursor).toBe("END2");
  expect(more?.messages.map((m) => [m.id, m.mine])).toEqual([
    ["mid.2", true],
    ["mid.3", false],
  ]);
  const end = parseThread(olderBody([edge(1)], { end: "END3", next: false }), VIEWER);
  expect(end?.cursor).toBeNull();
});

test("readThread pages back three times and stops when has_next_page is false", async () => {
  h = await start({ before: (helper) => serve(helper, 50, 20) });
  const read = await h.instagram.readThread(ADA, 100);
  expect(read.messages).toHaveLength(50);
  expect(read.messages.map((m) => m.id).slice(0, 2)).toEqual(["mid.1", "mid.2"]);
  expect(read.messages.at(-1)?.id).toBe("mid.50");
  expect(h.helper.fetches(DETAIL)).toHaveLength(1);
  expect(h.helper.fetches(OLDER)).toHaveLength(2);
  expect(read.name).toBe("Ava");
});

test("an older page asks with after and first, the last page's end_cursor, never before and last", async () => {
  h = await start({ before: (helper) => serve(helper, 50, 20) });
  await h.instagram.readThread(ADA, 100);
  const asked = olderVariables(h.helper);
  expect(asked).toHaveLength(2);
  expect(asked[0]).toMatchObject({ after: "END1", first: 20, before: null, last: null, id: ADA });
  expect(asked[1]).toMatchObject({ after: "END2", first: 20, before: null, last: null, id: ADA });
});

test("a read stops paging once it has enough, and a thread asks beyond the old three pages", async () => {
  h = await start({ before: (helper) => serve(helper, 200, 20) });
  const read = await h.instagram.readThread(ADA, 45);
  expect(read.messages).toHaveLength(45);
  expect(read.messages.at(-1)?.id).toBe("mid.200");
  expect(h.helper.fetches(OLDER)).toHaveLength(2);
});

test("instagram_thread with limit 200 returns 200 messages when the thread has that many", async () => {
  h = await start({ before: (helper) => serve(helper, 230, 20) });
  const out = await h.api.callTool("instagram_thread", { id: ADA, limit: 200 });
  expect(out).toContain("the last 200 messages, oldest first:");
  expect(out.split("\n").filter((line) => line.includes(REDACTED))).toHaveLength(200);
  expect(h.helper.fetches(OLDER)).toHaveLength(9);
  await expect(h.api.callTool("instagram_thread", { id: ADA, limit: 501 })).rejects.toThrow(
    "limit must be a whole number from 1 to 500",
  );
});

test("a reaction on an older page's message names its reactor from the first page's users", async () => {
  const reacted = (n: number) => {
    const node = edge(n).node;
    const reactions = [
      { reaction: "❤", sender_fbid: AVA },
      { reaction: "👍", sender_fbid: VIEWER },
    ];
    return { ...edge(n), node: { ...node, reactions } };
  };
  h = await start({
    before: (helper) => {
      helper.reply(DETAIL, ok(firstBody(range(30, 11), { end: "END1", next: true })));
      helper.replyOnce(
        OLDER,
        ok(olderBody([reacted(10), ...range(9, 1)], { end: "END2", next: false })),
      );
    },
  });
  const out = await h.api.callTool("instagram_thread", { id: ADA, limit: 30 });
  expect(out).toContain("· ❤ ava_example, 👍 viewer_example");
  expect(out).not.toContain("Unknown");
  const read = await h.instagram.readThread(ADA, 30);
  const found = read.messages.find((m) => m.id === "mid.10")?.reactions;
  expect(found?.map((r) => [r.emoji, r.from])).toEqual([
    ["❤", "ava_example"],
    ["👍", "viewer_example"],
  ]);
});

test("parseThread names an older page's reactors from the people it is given", () => {
  const first = parseThread(firstBody([edge(2)], { end: "END1", next: true }));
  const node = { ...edge(1).node, reactions: [{ reaction: "❤", sender_fbid: AVA }] };
  const older = olderBody([{ ...edge(1), node }], { end: "END2", next: false });
  expect(parseThread(older, VIEWER)?.messages[0]?.reactions[0]?.from).toBe("Unknown");
  const named = parseThread(older, VIEWER, first?.people);
  expect(named?.messages[0]?.reactions[0]?.from).toBe("ava_example");
  // A page that names the person itself wins over what was carried.
  const carried = { [AVA]: { username: "stale", full_name: "Stale" } };
  const firstPage = parseThread(
    firstBody([{ ...edge(1), node }], { end: "E", next: false }),
    "",
    carried,
  );
  expect(firstPage?.messages[0]?.reactions[0]?.from).toBe("ava_example");
});

function failOlder(helper: FakeHelper) {
  helper.replyOnce(OLDER, {
    status: 500,
    url: "https://www.instagram.com/api/graphql",
    headers: { "content-type": "text/plain" },
    body: "oops",
  });
}

test("instagram_export writes the whole thread, oldest first, with date, time and sender", async () => {
  h = await start({ before: (helper) => serve(helper, 45, 20) });
  const out = await h.api.callTool("instagram_export", { id: ADA });
  const path = join(h.folder, "threads", `${ADA}.md`);
  expect(out).toContain(path);
  expect(out).toContain("45 messages");
  expect(out).toContain(`${stamp(BASE + MINUTE)} to ${stamp(BASE + 45 * MINUTE)}`);
  expect(out).toContain("Read back to the conversation's first message.");
  const file = readFileSync(path, "utf8");
  expect(file.startsWith("# Conversation with ")).toBe(true);
  const headings = file.split("\n").filter((line) => line.startsWith("### "));
  expect(headings).toHaveLength(45);
  expect(headings[0]).toBe(`### Ava · ${stamp(BASE + MINUTE)}`);
  expect(headings[1]).toBe(`### Jimmy · ${stamp(BASE + 2 * MINUTE)}`);
  expect(headings.at(-1)).toBe(`### Ava · ${stamp(BASE + 45 * MINUTE)}`);
  expect(file).toContain(REDACTED);
  expect(h.helper.fetches(OLDER)).toHaveLength(2);
});

test("instagram_export keeps long text whole and writes shared posts, pictures and videos as the thread does", async () => {
  const long = `${"word ".repeat(2000)}end`;
  const sharedNode = (n: number) => {
    const node = edge(n).node;
    return {
      node: {
        ...node,
        text_body: "",
        content: {
          __typename: "SlideMessageXMAContent",
          xma: {
            target_url: "https://www.instagram.com/p/CxYz123AbcD/",
            target_id: "3400000000000009999",
            title_text: "someone",
            caption_body_text: "A caption",
          },
        },
      },
      cursor: `C${n}`,
    };
  };
  const videoNode = (n: number) => ({
    node: {
      ...edge(n).node,
      text_body: "",
      content: {
        __typename: "SlideMessageVideosContent",
        videos: [{ preview_cdn_url: "https://scontent.cdninstagram.com/v/p.jpg" }],
      },
    },
    cursor: `C${n}`,
  });
  const longNode = { ...edge(1), node: { ...edge(1).node, text_body: long } };
  longNode.node.content = { __typename: "SlideMessageText", text_body: long };
  h = await start({
    before: (helper) =>
      helper.reply(
        DETAIL,
        ok(firstBody([videoNode(3), sharedNode(2), longNode], { end: "E", next: false })),
      ),
  });
  await h.api.callTool("instagram_export", { id: ADA });
  const file = readFileSync(`${h.folder}/threads/${ADA}.md`, "utf8");
  expect(file).toContain(long);
  expect(file).toContain(
    "[shared post by someone: https://www.instagram.com/p/CxYz123AbcD/ (media id 3400000000000009999)]",
  );
  expect(file).toContain("[caption: A caption]");
  expect(file).toContain("[1 video, not shown]");
});

test("instagram_export with max keeps the newest, and with since stops at that date", async () => {
  h = await start({ before: (helper) => serve(helper, 100, 20) });
  const newest = await h.api.callTool("instagram_export", { id: ADA, max: 25 });
  expect(newest).toContain("25 messages");
  expect(newest).toContain("Stopped where asked (the newest 25 messages); older messages exist.");
  expect(h.helper.fetches(OLDER)).toHaveLength(1);
  expect(readFileSync(`${h.folder}/threads/${ADA}.md`, "utf8")).not.toContain(
    `${stamp(BASE + 75 * MINUTE)}`,
  );
  const since = new Date(BASE + 90 * MINUTE).toISOString();
  const recent = await h.api.callTool("instagram_export", { id: ADA, since });
  expect(recent).toContain("11 messages");
  await expect(h.api.callTool("instagram_export", { id: ADA, since: "last week" })).rejects.toThrow(
    "since must be a date",
  );
});

test("when a later page fails, instagram_export keeps what was read and says so", async () => {
  h = await start({
    before: (helper) => {
      helper.reply(DETAIL, ok(firstBody(range(60, 41), { end: "END1", next: true })));
      failOlder(helper);
    },
  });
  const out = await h.api.callTool("instagram_export", { id: ADA });
  expect(out).toContain("Partly exported");
  expect(out).toContain("INCOMPLETE: page 2 failed");
  expect(out).toContain("20 messages");
  const file = readFileSync(`${h.folder}/threads/${ADA}.md`, "utf8");
  expect(file).toContain("> INCOMPLETE: page 2 failed");
  expect(file.split("\n").filter((line) => line.startsWith("### "))).toHaveLength(20);
});

test("when the first page fails instagram_export is an error and writes nothing", async () => {
  h = await start({
    before: (helper) =>
      helper.reply(DETAIL, {
        status: 500,
        url: "https://www.instagram.com/api/graphql",
        headers: { "content-type": "text/plain" },
        body: "oops",
      }),
  });
  await expect(h.api.callTool("instagram_export", { id: ADA })).rejects.toThrow(
    "The conversation could not be read: Instagram answered 500",
  );
  const folder = h?.folder ?? "";
  expect(() => readFileSync(`${folder}/threads/${ADA}.md`, "utf8")).toThrow();
});

test("an empty thread writes no file and says so", async () => {
  h = await start({
    before: (helper) => helper.reply(DETAIL, ok(firstBody([], { end: "", next: false }))),
  });
  const out = await h.api.callTool("instagram_export", { id: ADA });
  expect(out).toContain("No messages in the conversation");
  expect(out).toContain("no file written");
  const folder = h?.folder ?? "";
  expect(() => readFileSync(`${folder}/threads/${ADA}.md`, "utf8")).toThrow();
});

test("instagram_thread keeps what it read when a later page fails", async () => {
  h = await start({
    before: (helper) => {
      helper.reply(DETAIL, ok(firstBody(range(40, 21), { end: "END1", next: true })));
      failOlder(helper);
    },
  });
  const out = await h.api.callTool("instagram_thread", { id: ADA, limit: 100 });
  expect(out).toContain("the last 20 messages");
});
