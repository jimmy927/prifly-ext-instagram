/** Every write asks the reader on a card first; Cancel sends nothing; Confirm sends it once, directly. */

import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { ConfirmSpec } from "@prifly/extension-api";
import type { CardSpec } from "../card";
import { CANCELLED } from "../write-tools";
import { ADA, type Harness, start } from "./harness";
import { jpeg, kitten, picture } from "./pictures";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const SECOND = 1000;
const SENDS = "IGDirectTextSendMutation";
const STOP = "Stop here and tell the reader; do not retry.";

function png(width: number, height: number): Buffer {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([head, Buffer.from("IHDR", "latin1"), size, Buffer.alloc(9)]);
}

/** Answers the card with `answer`, noting how many fetches had gone out when it was asked. */
function watchCards(
  harness: Harness,
  answer: boolean,
): { cards: ConfirmSpec[]; fetchesThen: number[] } {
  const seen = { cards: [] as ConfirmSpec[], fetchesThen: [] as number[] };
  harness.api.api.confirm = async (spec) => {
    seen.cards.push(spec);
    seen.fetchesThen.push(harness.helper.requests().length);
    return answer;
  };
  return seen;
}

/** The summary is one plain sentence: no URL, no long numeric id, no JSON. The content has no URL or id of 8+ digits. */
function expectPlain(card: ConfirmSpec | undefined): void {
  expect(card?.summary).toBeDefined();
  expect(card?.summary).not.toMatch(/https?:\/\/|\/api\/|\d{5,}|[{}[\]]/);
  expect(card?.content).not.toMatch(/https?:\/\/|\d{8,}/);
}

test("instagram_send asks first, then sends the text once, directly, never retried", async () => {
  h = await start();
  const seen = watchCards(h, true);
  const before = h.helper.requests().length;
  const out = await h.api.callTool("instagram_send", { threadId: ADA, text: "On it.\nBack soon." });
  expect(out).toBe("Sent to @ada.codes (message id mid.sent.1). Do not send it again.");
  expect(seen.fetchesThen).toEqual([before]);
  const card = seen.cards[0];
  expect(card?.title).toBe("Send an Instagram DM");
  expect(card?.summary).toBe("Send this message to @ada.codes on Instagram.");
  expectPlain(card);
  expect(card?.content).toContain("On it.\nBack soon.");
  expect(card?.content).toContain("@ada.codes");
  expect(card?.details).toContain("On it.\nBack soon.");
  expect(card?.details).toContain(`https://www.instagram.com/direct/t/${ADA}/`);
  expect(card?.details).toContain("IGDirectTextSendMutation");
  const sends = h.helper.fetches(SENDS);
  expect(sends).toHaveLength(1);
  expect(sends[0]?.httpMethod).toBe("POST");
  expect(sends[0]?.options["retry"]).toBe("never");
  expect(JSON.parse(sends[0]?.form["variables"] ?? "{}")).toMatchObject({
    ig_thread_igid: ADA,
    text: { sensitive_string_value: "On it.\nBack soon." },
  });
});

test("the post's card shows the photo, and a text-only write's card shows none", async () => {
  h = await start();
  const path = await picture(h, "dot.png", png(64, 48));
  await h.api.callTool("instagram_post", { path, caption: "A dot." });
  const [image, ...more] = (h.api.confirms[0] as CardSpec).images ?? [];
  expect(more).toEqual([]);
  expect(image?.mimeType).toBe("image/png");
  expect(image?.name).toBe("dot.png");
  expect(Buffer.from(image?.bytes ?? []).equals(png(64, 48))).toBe(true);
  await h.clock.advance(61 * SECOND, h.settle);
  await h.api.callTool("instagram_send", { threadId: ADA, text: "hi" });
  expect(h.api.confirms[1]).toBeDefined();
  expect(h.api.confirms[1]).not.toHaveProperty("images");
});

test("Cancel on any write answers exactly 'Not done: you cancelled' and sends nothing", async () => {
  h = await start();
  const seen = watchCards(h, false);
  const path = await kitten(h);
  const before = h.helper.calls.length;
  const calls: [string, Record<string, unknown>][] = [
    ["instagram_send", { threadId: ADA, text: "hi" }],
    ["instagram_comment_reply", { mediaId: "34", commentId: "179", text: "@ada thanks" }],
    ["instagram_post", { path, caption: "A kitten." }],
    ["instagram_api", { method: "POST", path: "/api/v1/web/likes/34/like/" }],
  ];
  for (const [name, args] of calls) expect(await h.api.callTool(name, args)).toBe(CANCELLED);
  expect(seen.cards).toHaveLength(4);
  expect(h.helper.calls.length).toBe(before);
  expect(h.instagram.state.lastWriteAt).toBe(0);
});

test("a prifly without the confirm card gets no writes at all", async () => {
  h = await start({ old: true });
  const before = h.helper.fetches().length;
  await expect(h.api.callTool("instagram_send", { threadId: ADA, text: "hi" })).rejects.toThrow(
    "cannot show a confirm card",
  );
  expect(h.helper.fetches()).toHaveLength(before);
});

test("writes go out one a minute; the second is refused before any card", async () => {
  h = await start();
  const seen = watchCards(h, true);
  await h.api.callTool("instagram_send", { threadId: ADA, text: "one" });
  await expect(h.api.callTool("instagram_send", { threadId: ADA, text: "two" })).rejects.toThrow(
    "writes go out one a minute",
  );
  expect(seen.cards).toHaveLength(1);
  await h.clock.advance(61 * SECOND, h.settle);
  await h.api.callTool("instagram_send", { threadId: ADA, text: "two" });
  expect(h.helper.fetches(SENDS)).toHaveLength(2);
});

test("a send whose answer was lost is never sent again", async () => {
  h = await start();
  watchCards(h, true);
  h.helper.loseNextFetch();
  await expect(h.api.callTool("instagram_send", { threadId: ADA, text: "Lost?" })).rejects.toThrow(
    "may or may not have gone out. Do NOT try it again",
  );
  await h.clock.advance(61 * SECOND, h.settle);
  await expect(h.api.callTool("instagram_send", { threadId: ADA, text: "Lost?" })).rejects.toThrow(
    "It is never sent again",
  );
  expect(h.helper.fetches(SENDS)).toHaveLength(1);
});

test("an HTTP error means nothing went out, and the minute is not used up", async () => {
  h = await start();
  watchCards(h, true);
  h.helper.replyOnce(SENDS, {
    status: 500,
    url: "https://www.instagram.com/api/graphql",
    headers: { "content-type": "text/plain" },
    body: "oops",
  });
  await expect(h.api.callTool("instagram_send", { threadId: ADA, text: "x" })).rejects.toThrow(
    "Nothing went out.",
  );
  expect(h.instagram.state.lastWriteAt).toBe(0);
  expect(await h.api.callTool("instagram_send", { threadId: ADA, text: "x" })).toContain("Sent to");
});

test("a checkpoint on a write stops everything and tells the session to stop", async () => {
  h = await start();
  watchCards(h, true);
  h.helper.replyOnce(SENDS, "checkpoint-required");
  await expect(h.api.callTool("instagram_send", { threadId: ADA, text: "x" })).rejects.toThrow(
    STOP,
  );
  expect(h.instagram.state.checkpoint).toBe(true);
});

test("instagram_comment_reply asks, then posts the web client's comment form", async () => {
  h = await start();
  const seen = watchCards(h, true);
  const out = await h.api.callTool("instagram_comment_reply", {
    mediaId: "3400000000000009999",
    commentId: "17900000000000001",
    text: "@ada.codes yes, iPhone too.",
  });
  expect(out).toBe(
    "Replied to comment 17900000000000001 on post 3400000000000009999 (comment id 17900000000000099).",
  );
  expectPlain(seen.cards[0]);
  expect(seen.cards[0]?.content).toContain("@ada.codes yes, iPhone too.");
  expect(seen.cards[0]?.content).toContain("Your reply mentions @ada.codes");
  expect(seen.cards[0]?.details).toContain("comment 17900000000000001");
  expect(seen.cards[0]?.details).toContain("media id 3400000000000009999");
  const [call] = h.helper.fetches("web.comments.add");
  expect(call?.url).toBe("https://www.instagram.com/api/v1/web/comments/3400000000000009999/add/");
  expect(call?.httpMethod).toBe("POST");
  expect(call?.options["retry"]).toBe("never");
  expect(call?.form).toEqual({
    comment_text: "@ada.codes yes, iPhone too.",
    replied_to_comment_id: "17900000000000001",
    fb_dtsg: "NAcTestDtsgToken",
    jazoest: "21573",
  });
  expect(call?.headers).toMatchObject({
    "content-type": "application/x-www-form-urlencoded",
    "x-csrftoken": "csrf-from-cookie",
    "x-instagram-ajax": "1028000000",
    "x-ig-app-id": "936619743392459",
  });
  await expect(
    h.api.callTool("instagram_comment_reply", { mediaId: "x", commentId: "1", text: "a" }),
  ).rejects.toThrow("mediaId must be a numeric Instagram id");
});

test("instagram_post uploads the bytes to rupload_igphoto, then configures that upload id", async () => {
  h = await start();
  const seen = watchCards(h, true);
  const path = await kitten(h);
  const uploadId = String(h.clock.clock.now());
  const out = await h.api.callTool("instagram_post", { path, caption: "A kitten." });
  expect(out).toBe(
    "Posted: https://www.instagram.com/p/DNewPost123/ (media id 3500000000000001111). Do not post it again.",
  );
  const card = seen.cards[0];
  expectPlain(card);
  expect(card?.content).toContain("kitten.jpg");
  expect(card?.content).toContain("A kitten.");
  expect(card?.content).not.toContain(path);
  expect(card?.details).toContain(`Image: ${path}`);
  expect(card?.details).toContain("A kitten.");
  expect(card?.details).toContain("JPEG, 1080×1350");
  expect(card?.details).toContain(
    `https://www.instagram.com/rupload_igphoto/fb_uploader_${uploadId}`,
  );
  expect(card?.details).toContain("https://www.instagram.com/api/v1/media/configure/");
  expect(seen.fetchesThen).toEqual([1]);

  const writes = h.helper.requests().slice(1);
  expect(writes.map((c) => c.key)).toEqual(["rupload_igphoto", "media.configure"]);
  const [up, configure] = writes;
  expect(up?.url).toBe(`https://www.instagram.com/rupload_igphoto/fb_uploader_${uploadId}`);
  expect(up?.httpMethod).toBe("POST");
  expect(up?.options["retry"]).toBe("never");
  expect(up?.request.body).toBeUndefined();
  expect(up?.request.bodyBase64).toBe(jpeg(1080, 1350).toString("base64"));
  expect(up?.headers).toMatchObject({
    "content-type": "image/jpeg",
    offset: "0",
    "x-entity-name": `fb_uploader_${uploadId}`,
    "x-entity-length": String(jpeg(1080, 1350).length),
    "x-entity-type": "image/jpeg",
    "x-csrftoken": "csrf-from-cookie",
    "x-instagram-ajax": "1028000000",
  });
  expect(JSON.parse(up?.headers["x-instagram-rupload-params"] ?? "{}")).toEqual({
    media_type: 1,
    upload_id: uploadId,
    upload_media_height: 1350,
    upload_media_width: 1080,
  });
  expect(configure?.url).toBe("https://www.instagram.com/api/v1/media/configure/");
  expect(configure?.options["retry"]).toBe("never");
  expect(configure?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
  expect(configure?.form).toEqual({
    archive_only: "false",
    caption: "A kitten.",
    clips_share_preview_to_feed: "1",
    disable_comments: "0",
    like_and_view_counts_disabled: "0",
    media_share_flow: "creation_flow",
    source_type: "library",
    upload_id: uploadId,
    video_subtitles_enabled: "0",
    fb_dtsg: "NAcTestDtsgToken",
    jazoest: "21573",
  });
});

/** A JPEG stored `width`×`height` with an EXIF orientation (big-endian TIFF, one IFD entry). */
function turnedJpeg(width: number, height: number, orientation: number): Buffer {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(orientation, 18);
  const data = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, data.length + 2]), data]);
  const plain = jpeg(width, height);
  return Buffer.concat([plain.subarray(0, 2), app1, plain.subarray(2)]);
}

test("a JPEG turned by its EXIF orientation is measured as shown", async () => {
  h = await start();
  watchCards(h, true);
  // Stored 1350 wide and 1080 tall, shown turned a quarter: 1080×1350, a 4:5 portrait.
  const path = await picture(h, "turned.jpg", turnedJpeg(1350, 1080, 6));
  await h.api.callTool("instagram_post", { path });
  const [up] = h.helper.fetches("rupload_igphoto");
  expect(JSON.parse(up?.headers["x-instagram-rupload-params"] ?? "{}")).toMatchObject({
    upload_media_height: 1350,
    upload_media_width: 1080,
  });
  // Stored 1000 wide and 2000 tall but shown turned: 2000×1000, too wide.
  await h.clock.advance(61 * SECOND, h.settle);
  const wide = await picture(h, "wide.jpg", turnedJpeg(1000, 2000, 8));
  await expect(h.api.callTool("instagram_post", { path: wide })).rejects.toThrow("2000×1000");
});

test("a REST write whose answer happens to say a stale-doc word is read, never sent twice", async () => {
  h = await start();
  watchCards(h, true);
  h.helper.replyOnce("web.comments.add", {
    status: 200,
    url: "https://www.instagram.com/api/v1/web/comments/34/add/",
    headers: { "content-type": "application/json" },
    body: { id: "1790", text: "error 1357004 persisted query", errors: [], status: "ok" },
  });
  const out = await h.api.callTool("instagram_comment_reply", {
    mediaId: "34",
    commentId: "179",
    text: "error 1357004 persisted query",
  });
  expect(out).toContain("comment id 1790");
  expect(h.helper.fetches("web.comments.add")).toHaveLength(1);
});

test("a PNG goes up as a PNG", async () => {
  h = await start();
  watchCards(h, true);
  const path = await picture(h, "wide.png", png(1910, 1000));
  await h.api.callTool("instagram_post", { path });
  const [up] = h.helper.fetches("rupload_igphoto");
  expect(up?.headers["x-entity-type"]).toBe("image/png");
  expect(h.helper.fetches("media.configure")[0]?.form["caption"]).toBe("");
});

test("a file that is not a fit picture is refused before any card", async () => {
  h = await start();
  const seen = watchCards(h, true);
  const tall = await picture(h, "tall.jpg", jpeg(500, 1000));
  const text = await picture(h, "notes.jpg", Buffer.from("not a picture"));
  const empty = await picture(h, "empty.png", Buffer.alloc(0));
  const big = await picture(
    h,
    "big.jpg",
    Buffer.concat([jpeg(1000, 1000), Buffer.alloc(9_000_000)]),
  );
  const refused: [Record<string, unknown>, string][] = [
    [{ path: "kitten.jpg" }, "absolute path"],
    [{ path: join(h.folder, "missing.jpg") }, "There is no file"],
    [{ path: tall }, "500×1000"],
    [{ path: text }, "not a JPEG or a PNG"],
    [{ path: empty }, "is empty"],
    [{ path: big }, "a photo may be 8 MB"],
  ];
  for (const [args, said] of refused) {
    await expect(h.api.callTool("instagram_post", args)).rejects.toThrow(said);
  }
  expect(seen.cards).toEqual([]);
});

test("an upload that fails posts nothing, never configures, and does not use the minute", async () => {
  h = await start();
  watchCards(h, true);
  h.helper.loseNextFetch();
  await expect(h.api.callTool("instagram_post", { path: await kitten(h) })).rejects.toThrow(
    "The photo upload failed, so nothing was posted",
  );
  expect(h.helper.fetches("media.configure")).toEqual([]);
  expect(h.instagram.state.lastWriteAt).toBe(0);
});

test("instagram_api runs a GET at once, with no card, and hands back the answer without tokens", async () => {
  h = await start();
  const seen = watchCards(h, true);
  h.helper.reply("/api/v1/users/web_profile_info/", {
    status: 200,
    url: "https://www.instagram.com/api/v1/users/web_profile_info/?username=ada.codes",
    headers: { "content-type": "application/json" },
    body: { data: { user: { username: "ada.codes" } }, echo: "csrf-from-cookie" },
  });
  const out = await h.api.callTool("instagram_api", {
    path: "/api/v1/users/web_profile_info/",
    query: { username: "ada.codes" },
  });
  expect(out.split("\n")[0]).toBe("HTTP 200 (application/json)");
  expect(out).toContain('"username":"ada.codes"');
  expect(out).not.toContain("csrf-from-cookie");
  expect(seen.cards).toEqual([]);
  const call = h.helper.fetches("/api/v1/users/web_profile_info/")[0];
  expect(call?.url).toBe(
    "https://www.instagram.com/api/v1/users/web_profile_info/?username=ada.codes",
  );
  expect(call?.httpMethod).toBe("GET");
  expect(call?.options["retry"]).toBe("safe");
  // An error status is an answer too, not a failure.
  h.helper.reply("/api/v1/nothing/", {
    status: 404,
    url: "https://www.instagram.com/api/v1/nothing/",
    headers: { "content-type": "text/html" },
    body: "<html>not found</html>",
  });
  expect(await h.api.callTool("instagram_api", { path: "/api/v1/nothing/" })).toBe(
    "HTTP 404 (text/html)\n<html>not found</html>",
  );
});

test("instagram_api asks before any other method, showing the request, then sends it once", async () => {
  h = await start();
  const seen = watchCards(h, true);
  h.helper.reply("/api/v1/web/likes/34/like/", {
    status: 200,
    url: "https://www.instagram.com/api/v1/web/likes/34/like/",
    headers: { "content-type": "application/json" },
    body: { status: "ok" },
  });
  const out = await h.api.callTool("instagram_api", {
    method: "post",
    path: "/api/v1/web/likes/34/like/",
    form: { container_module: "feed_timeline" },
  });
  expect(out).toBe('HTTP 200 (application/json)\n{"status":"ok"}');
  expectPlain(seen.cards[0]);
  expect(seen.cards[0]?.content).toContain("container_module");
  expect(seen.cards[0]?.content).toContain("Endpoint: POST /api/v1/web/likes/34/like/");
  expect(seen.cards[0]?.content).not.toContain("feed_timeline");
  expect(seen.cards[0]?.details).toContain(
    "POST https://www.instagram.com/api/v1/web/likes/34/like/",
  );
  expect(seen.cards[0]?.details).toContain("container_module=feed_timeline");
  expect(seen.fetchesThen).toEqual([1]);
  const [call] = h.helper.fetches("/api/v1/web/likes/34/like/");
  expect(call?.httpMethod).toBe("POST");
  expect(call?.options["retry"]).toBe("never");
  expect(call?.form).toEqual({
    container_module: "feed_timeline",
    fb_dtsg: "NAcTestDtsgToken",
    jazoest: "21573",
  });
  expect(call?.headers["x-instagram-ajax"]).toBe("1028000000");
});

test("instagram_api refuses paths outside /api/ and bodies on a GET", async () => {
  h = await start();
  const bad: [Record<string, unknown>, string][] = [
    [{ path: "/accounts/edit/" }, "path must start with /api/"],
    [{ path: "/api/../accounts/" }, "path must start with /api/"],
    [{ path: "/api/%2e%2e/accounts/" }, "path must start with /api/"],
    [{ path: "/api/%2E%2E/x" }, "path must start with /api/"],
    [{ path: "/api/v1/%2e/x/" }, "path must start with /api/"],
    [{ path: "/api/v1/x/?a=1" }, "path must start with /api/"],
    [{ path: "/api/v1/x/", body: "a=1" }, "A GET carries no body"],
    [{ method: "POST", path: "/api/v1/x/", body: "a", form: { a: 1 } }, "not both"],
    [{ method: "TRACE", path: "/api/v1/x/" }, "method must be one of"],
  ];
  const before = h.helper.fetches().length;
  for (const [args, said] of bad) {
    await expect(h.api.callTool("instagram_api", args)).rejects.toThrow(said);
  }
  // Nothing went out for any of them: only the status line's two reads.
  expect(h.helper.fetches()).toHaveLength(before);
  expect(h.api.confirms).toEqual([]);
});
