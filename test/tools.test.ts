import { afterEach, expect, test } from "bun:test";
import { loadPages } from "./fake-helper";
import { ADA, CREW, type Harness, module, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const SECOND = 1000;
const TWO_MINUTES_AND_A_BIT = 121 * SECOND;

test("activate registers exactly the five tools, with strict schemas", async () => {
  h = await start();
  const tools = h.api.tools();
  expect(tools.map((t) => t.name)).toEqual([
    "instagram_inbox",
    "instagram_thread",
    "instagram_posts",
    "instagram_comments",
    "instagram_reply",
  ]);
  for (const tool of tools) {
    expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    expect(tool.name).toMatch(/^[a-z][a-z0-9_]{0,47}$/);
  }
  expect(tools[1]?.inputSchema).toMatchObject({ required: ["id"] });
  expect(tools[3]?.inputSchema).toMatchObject({ required: ["mediaId"] });
  expect(tools[4]?.inputSchema).toMatchObject({ required: ["threadId", "text"] });
  expect(tools[2]?.description).toContain("Read-only");
  expect(tools[3]?.description).toContain("Read-only");
});

test("instagram_inbox lists the DMs as readable lines, newest first", async () => {
  h = await start();
  const out = await h.api.callTool("instagram_inbox", {});
  expect(out).toContain("3 conversations");
  expect(out).toContain(
    `- ${ADA} | @ada.codes | UNREAD, direct | Can you look at the booking page? · 20`,
  );
  expect(out).toContain(`- ${CREW} | Weekend crew | read, group | [picture] · 20`);
  expect(out.indexOf(ADA)).toBeLessThan(out.indexOf(CREW));
});

test("unreadOnly and limit narrow the list; bad arguments are said plainly", async () => {
  h = await start();
  const unread = await h.api.callTool("instagram_inbox", { unreadOnly: true });
  expect(unread).toContain(ADA);
  expect(unread).not.toContain(CREW);
  const one = await h.api.callTool("instagram_inbox", { limit: 1 });
  expect(one).toContain("1 conversation,");
  await expect(h.api.callTool("instagram_inbox", { limit: 0 })).rejects.toThrow(
    "limit must be a whole number from 1 to 100",
  );
});

test("requests are listed only with readRequests on", async () => {
  h = await start({ settings: { pollMinutes: 5, readRequests: true } });
  expect(await h.api.callTool("instagram_inbox", {})).toContain("direct, request |");
  await h.cleanup();
  h = await start();
  expect(await h.api.callTool("instagram_inbox", {})).not.toContain("request");
});

test("instagram_thread reads one DM: oldest first, shared post and pictures, with paths", async () => {
  h = await start();
  const out = await h.api.callTool("instagram_thread", { id: ADA });
  expect(out).toContain(
    `Conversation with @ada.codes (${ADA}), the last 6 messages, oldest first:`,
  );
  expect(out.indexOf("Earlier note about the invoice.")).toBeLessThan(
    out.indexOf("Can you look at the booking page?"),
  );
  expect(out).toContain(
    "[shared post by jimmy_dev: https://www.instagram.com/p/CxYz123AbcD/ (media id 3400000000000009999)]",
  );
  expect(out).toContain("[caption: Booking page v2 preview]");
  expect(out).toContain(`[picture: ${h.folder}/threads/${ADA}/1.png]`);
  expect(out).toContain("1 picture saved; the paths are in the transcript.");
});

test("limit asks for fewer messages and then needs no older page", async () => {
  h = await start();
  const out = await h.api.callTool("instagram_thread", { id: ADA, limit: 2 });
  expect(out).toContain("the last 2 messages");
  expect(out).not.toContain("Earlier note");
  expect(h.helper.fetches("IGDMessageListOffMsysQuery")).toEqual([]);
  await expect(h.api.callTool("instagram_thread", {})).rejects.toThrow(
    "id must be a non-empty string",
  );
});

test("a thread that cannot be read is an error that says why", async () => {
  h = await start({
    before: (helper) =>
      helper.reply("IGDThreadDetailQuery", {
        status: 500,
        url: "https://www.instagram.com/api/graphql",
        headers: { "content-type": "text/plain" },
        body: "oops",
      }),
  });
  await expect(h.api.callTool("instagram_thread", { id: ADA })).rejects.toThrow(
    "The conversation could not be read: Instagram answered 500",
  );
});

test("instagram_posts lists the reader's own posts, a page at a time", async () => {
  h = await start();
  h.helper.replyOnce("feed.user", "posts");
  h.helper.replyOnce("feed.user", "posts-2");
  const out = await h.api.callTool("instagram_posts", { limit: 36 });
  expect(out).toContain("4 posts, newest first");
  expect(out).toContain("- 3400000000000009999 | ");
  expect(out).toContain("photo | 42 likes, 2 comments | https://www.instagram.com/p/CxYz123AbcD/");
  expect(out).toContain("carousel, 2 pictures");
  expect(out).toContain("(no caption)");
  expect(out).toContain("An older post");
  const asked = h.helper.fetches("feed.user").map((c) => c.url);
  expect(asked).toEqual([
    "https://www.instagram.com/api/v1/feed/user/1001/?count=12&max_id=",
    "https://www.instagram.com/api/v1/feed/user/1001/?count=12&max_id=post-cursor-2",
  ]);
});

test("a small limit stops after the first page", async () => {
  h = await start();
  const out = await h.api.callTool("instagram_posts", { limit: 1 });
  expect(out).toContain("1 post, newest first");
  expect(h.helper.fetches("feed.user")).toHaveLength(1);
});

test("instagram_comments reads a post's comments with the replies of those that have any", async () => {
  h = await start();
  const out = await h.api.callTool("instagram_comments", { mediaId: "3400000000000009999" });
  expect(out).toContain("2 comments on 3400000000000009999");
  const lines = out.split("\n");
  const first = lines.findIndex((l) => l.includes("17900000000000001 | @ada.codes"));
  expect(lines[first]).toContain("Does this work on iPhone?");
  expect(lines[first + 1]).toMatch(
    /^ {4}- 17900000000000011 \| @jimmy_dev \| .* \| 1 likes: Yes, iOS 18 too\.$/,
  );
  expect(lines[first + 2]).toContain("    - 17900000000000012 | @ada.codes");
  expect(lines[first + 3]).toContain("- 17900000000000002 | @grace_h");
  expect(h.helper.fetches("media.comments").map((c) => c.url)).toEqual([
    "https://www.instagram.com/api/v1/media/3400000000000009999/comments/?min_id=",
  ]);
  expect(h.helper.fetches("media.child_comments").map((c) => c.url)).toEqual([
    "https://www.instagram.com/api/v1/media/3400000000000009999/comments/17900000000000001/child_comments/",
  ]);
  await expect(h.api.callTool("instagram_comments", {})).rejects.toThrow("mediaId must be");
});

test("posts and comments are read-only: nothing but GETs and the query POSTs ever goes out", async () => {
  h = await start();
  await h.api.callTool("instagram_inbox", {});
  await h.api.callTool("instagram_thread", { id: ADA });
  await h.api.callTool("instagram_posts", {});
  await h.api.callTool("instagram_comments", { mediaId: "3400000000000009999" });
  const fetched = h.helper.fetches();
  expect(fetched.some((c) => c.key === "IGDirectTextSendMutation")).toBe(false);
  for (const call of fetched.filter((c) => c.url.includes("/api/v1/"))) {
    expect(call.httpMethod).toBe("GET");
    expect(call.request.body).toBeUndefined();
  }
});

test("a read under two minutes old is answered from the cache; an older one goes to the browser again", async () => {
  h = await start({ before: (helper) => helper.reply("feed.user", "posts-2") });
  const asked = (key: string) => h?.helper.fetches(key).length;
  await h.api.callTool("instagram_inbox", {});
  await h.api.callTool("instagram_thread", { id: ADA });
  await h.api.callTool("instagram_posts", {});
  await h.api.callTool("instagram_comments", { mediaId: "3400000000000009999" });
  const before = h.helper.fetches().length;
  const pictures = asked("picture");

  await h.clock.advance(100 * SECOND, h.settle);
  await h.api.callTool("instagram_inbox", {});
  await h.api.callTool("instagram_thread", { id: ADA });
  await h.api.callTool("instagram_posts", {});
  await h.api.callTool("instagram_comments", { mediaId: "3400000000000009999" });
  expect(h.helper.fetches()).toHaveLength(before);
  expect(asked("picture")).toBe(pictures);

  await h.clock.advance(TWO_MINUTES_AND_A_BIT - 100 * SECOND, h.settle);
  await h.api.callTool("instagram_inbox", {});
  await h.api.callTool("instagram_thread", { id: ADA });
  await h.api.callTool("instagram_posts", {});
  await h.api.callTool("instagram_comments", { mediaId: "3400000000000009999" });
  expect(asked("PolarisDirectInboxQuery")).toBe(2);
  expect(asked("IGDThreadDetailQuery")).toBe(2);
  expect(asked("feed.user")).toBe(2);
  expect(asked("media.comments")).toBe(2);
  expect(asked("media.child_comments")).toBe(2);
});

test("a tool says what is in the way instead of reading", async () => {
  h = await start({ page: "signed-out" });
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow(
    "Sign in to Instagram in your browser",
  );
  await expect(h.api.callTool("instagram_thread", { id: ADA })).rejects.toThrow("Sign in");
  await expect(h.api.callTool("instagram_posts", {})).rejects.toThrow("Sign in");
  await expect(h.api.callTool("instagram_comments", { mediaId: "1" })).rejects.toThrow("Sign in");
  expect(h.helper.fetches()).toEqual([]);
});

test("only one tab URL is ever asked for, always by origin and reused", async () => {
  h = await start({ page: "signed-out" });
  await module.launch?.("dm", "setup:sign-in", "", { again: false });
  h.helper.answer("probe", {
    version: "2026-10-a",
    state: "signed-in",
    username: "jimmy_dev",
    userId: "1001",
  });
  h.helper.answer("tokens", loadPages("signed-in")["tokens"]);
  await module.launch?.("dm", "view:refresh", "", { again: false });
  await h.api.callTool("instagram_thread", { id: ADA });
  await module.launch?.("dm", ADA, "", { again: false });
  const tabs = h.helper.tabs();
  expect(tabs.length).toBeGreaterThan(0);
  expect(new Set(tabs.map((t) => t.url))).toEqual(new Set(["https://www.instagram.com/"]));
  for (const tab of tabs) {
    expect(tab.options).toMatchObject({ match: "origin", reuse: true, site: "instagram.com" });
  }
  // Page code runs in the tab it found; no run names a URL of its own after that.
  for (const run of h.helper.runs()) expect(run.target).toBe(7);
  // Every address fetched is Instagram's own or its picture CDN's.
  for (const call of h.helper.fetches()) {
    expect(new URL(call.url).hostname).toMatch(/^(www\.instagram\.com|.*\.cdninstagram\.com)$/);
  }
});
