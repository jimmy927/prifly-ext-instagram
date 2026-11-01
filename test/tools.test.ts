import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { loadHtml } from "./fake-helper";
import { ADA, CREW, type Harness, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const SECOND = 1000;
const TWO_MINUTES_AND_A_BIT = 121 * SECOND;

test("activate registers the reading and the writing tools, with strict schemas", async () => {
  h = await start();
  const tools = h.api.tools();
  expect(tools.map((t) => t.name)).toEqual([
    "instagram_inbox",
    "instagram_thread",
    "instagram_export",
    "instagram_posts",
    "instagram_comments",
    "instagram_followers",
    "instagram_send",
    "instagram_comment_reply",
    "instagram_post",
    "instagram_api",
    "instagram_resume",
  ]);
  for (const tool of tools) {
    expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    expect(tool.name).toMatch(/^[a-z][a-z0-9_]{0,47}$/);
  }
  const schema = (name: string) => tools.find((t) => t.name === name)?.inputSchema;
  expect(schema("instagram_thread")).toMatchObject({ required: ["id"] });
  expect(schema("instagram_export")).toMatchObject({ required: ["id"] });
  expect(schema("instagram_comments")).toMatchObject({ required: ["mediaId"] });
  expect(schema("instagram_send")).toMatchObject({ required: ["threadId", "text"] });
  expect(schema("instagram_comment_reply")).toMatchObject({
    required: ["mediaId", "commentId", "text"],
  });
  expect(schema("instagram_post")).toMatchObject({ required: ["path"] });
  expect(schema("instagram_api")).toMatchObject({ required: ["path"] });
  for (const name of ["instagram_send", "instagram_comment_reply", "instagram_post"]) {
    expect(tools.find((t) => t.name === name)?.description).toContain("confirm card");
  }
});

const PROFILE = "/api/v1/users/web_profile_info/";

test("instagram_followers asks web_profile_info by the home page's username, or another account's by username", async () => {
  h = await start();
  // The status line asks for no profile: the first one is the tool's.
  expect(h.helper.fetches(PROFILE)).toEqual([]);
  const own = await h.api.callTool("instagram_followers", {});
  expect(own).toBe(
    "@jimmy_dev (Jimmy Dev), user id 1001: 1234 followers, 321 following, 56 posts.",
  );
  const first = h.helper.fetches(PROFILE);
  expect(first).toHaveLength(1);
  expect(first[0]?.url).toBe(
    "https://www.instagram.com/api/v1/users/web_profile_info/?username=jimmy_dev",
  );
  expect(first[0]?.httpMethod).toBe("GET");
  expect(first[0]?.headers["x-ig-app-id"]).toBe("936619743392459");
  h.helper.reply(PROFILE, {
    status: 200,
    url: "https://www.instagram.com/api/v1/users/web_profile_info/?username=ada.codes",
    headers: { "content-type": "application/json" },
    body: { data: { user: { id: "2002", username: "ada.codes", edge_followed_by: { count: 7 } } } },
  });
  const other = await h.api.callTool("instagram_followers", { username: "@ada.codes" });
  expect(other).toBe("@ada.codes, user id 2002: 7 followers, unknown following, unknown posts.");
  expect(h.helper.fetches(PROFILE).at(-1)?.url).toBe(
    "https://www.instagram.com/api/v1/users/web_profile_info/?username=ada.codes",
  );
  await expect(h.api.callTool("instagram_followers", { username: "ada codes" })).rejects.toThrow(
    "username must be an Instagram username",
  );
});

test("instagram_followers without a username on the home page says so and sends nothing", async () => {
  h = await start({
    before: (helper) => helper.html(loadHtml("signed-in").replace('"username":"jimmy_dev",', "")),
  });
  await expect(h.api.callTool("instagram_followers", {})).rejects.toThrow(
    "did not show the reader's username",
  );
  expect(h.helper.fetches(PROFILE)).toEqual([]);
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
  h = await start({ settings: { readRequests: true } });
  // The status line read only the primary inbox; a tool's read two minutes on asks the requests too.
  expect(h.helper.fetches("IGDThreadListOffMsysPaginationQuery")).toEqual([]);
  await h.clock.advance(TWO_MINUTES_AND_A_BIT, h.settle);
  expect(await h.api.callTool("instagram_inbox", {})).toContain("direct, request |");
  expect(h.helper.fetches("IGDThreadListOffMsysPaginationQuery")).toHaveLength(1);
  await h.cleanup();
  h = await start();
  expect(await h.api.callTool("instagram_inbox", {})).not.toContain("request");
});

test("a tool that wants the requests does not settle for a status read running without them", async () => {
  h = await start({ settings: { readRequests: true } });
  // The 15-minute status read starts (primary inbox only) and is not waited for.
  await h.clock.advance(15 * 60 * SECOND, async () => undefined);
  const out = await h.api.callTool("instagram_inbox", {});
  await h.settle();
  expect(out).toContain("direct, request |");
  expect(h.helper.fetches("PolarisDirectInboxQuery")).toHaveLength(3);
  expect(h.helper.fetches("IGDThreadListOffMsysPaginationQuery")).toHaveLength(1);
});

test("instagram_thread reads one DM: oldest first, shared post and pictures, with paths", async () => {
  h = await start();
  const out = await h.api.callTool("instagram_thread", { id: ADA });
  expect(out).toContain(
    `Conversation with @ada.codes (${ADA}), the last 8 messages, oldest first:`,
  );
  expect(out.indexOf("Earlier note about the invoice.")).toBeLessThan(
    out.indexOf("Can you look at the booking page?"),
  );
  expect(out).toContain(
    "[shared post by jimmy_dev: https://www.instagram.com/p/CxYz123AbcD/ (media id 3400000000000009999)]",
  );
  expect(out).toContain("[caption: Booking page v2 preview]");
  expect(out).toContain(`[picture: ${join(h.folder, "threads", ADA, "1.png")}]`);
  expect(out).toContain("4 pictures saved; the paths are in the transcript.");
});

test("instagram_thread shows who reacted to a message, with the emoji, on any kind of message", async () => {
  h = await start();
  const lines = (await h.api.callTool("instagram_thread", { id: ADA })).split("\n");
  const line = (needle: string) => lines.find((l) => l.includes(needle));
  expect(line("Hi! The booking page")).toEndWith("broken on mobile. · ❤ jimmy_dev");
  expect(line("1.png")).toEndWith(" · 👍 jimmy_dev");
  expect(line("Sure, send me")).toEndWith("screenshot · reacted: ada.codes");
  expect(line("[1 video, not shown]")).toEndWith(" · ❤ ada.codes, 🔥 jimmy_dev");
  expect(line("4.png")).toEndWith(" · ❤ jimmy_dev");
  expect(line("Can you look")).toEndWith("(2026-10-11 12:00): Can you look at the booking page?");
  expect(line("Earlier note")).not.toContain("·");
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

test("the reading tools only read: nothing but GETs and the query POSTs, and no card", async () => {
  h = await start();
  await h.api.callTool("instagram_inbox", {});
  await h.api.callTool("instagram_thread", { id: ADA });
  await h.api.callTool("instagram_posts", {});
  await h.api.callTool("instagram_comments", { mediaId: "3400000000000009999" });
  await h.api.callTool("instagram_followers", {});
  const fetched = h.helper.fetches();
  expect(fetched.some((c) => c.key === "IGDirectTextSendMutation")).toBe(false);
  for (const call of fetched.filter((c) => c.url.includes("/api/v1/"))) {
    expect(call.httpMethod).toBe("GET");
    expect(call.request.body).toBeUndefined();
  }
  expect(h.api.confirms).toEqual([]);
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
  expect(h.helper.requests()).toEqual([]);
});

test("no tab is ever opened, found or scripted; only Instagram's own addresses are fetched", async () => {
  h = await start();
  await h.clock.advance(15 * 60 * SECOND, h.settle);
  await h.api.callTool("instagram_thread", { id: ADA });
  expect(h.helper.tabUse()).toEqual([]);
  expect(h.helper.calls.some((c) => c.method === "fetch")).toBe(true);
  // Every address fetched is Instagram's own or its CDN's, and the home page is asked for with the cookies.
  for (const call of h.helper.fetches()) {
    expect(new URL(call.url).hostname).toMatch(/^(www\.instagram\.com|.*\.cdninstagram\.com)$/);
    expect(call.options["site"]).toBe("instagram.com");
  }
  expect(h.helper.fetches("home")[0]?.url).toBe("https://www.instagram.com/");
  expect(h.helper.fetches("home")[0]?.options["cookies"]).toEqual(["csrftoken", "ds_user_id"]);
  // The CDN scripts are fetched without the reader's cookies.
  for (const call of h.helper.fetches().filter((c) => c.key.startsWith("bundle:"))) {
    expect(call.options["cookies"]).toBeUndefined();
    expect(call.request.credentials).toBe("omit");
  }
});
