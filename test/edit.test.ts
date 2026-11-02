/** On a prifly with "confirm-edit" the DM, reply and caption are edited on the card and what the reader confirmed goes out. */

import { afterEach, expect, test } from "bun:test";
import type { CardSpec } from "../card";
import { CANCELLED } from "../write-tools";
import { ADA, type Harness, start } from "./harness";
import { jpeg, kitten } from "./pictures";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const SECOND = 1000;
const SENDS = "IGDirectTextSendMutation";

/** The text of the DM the fake helper was asked to send. */
function sentDm(harness: Harness): string | undefined {
  const variables = JSON.parse(harness.helper.fetches(SENDS)[0]?.form["variables"] ?? "{}");
  return variables.text?.sensitive_string_value;
}

test("with confirm-edit the DM is the card's content and what the reader left goes out, said so", async () => {
  h = await start({ editable: true });
  h.api.edited.text = "On it. Back at 5.";
  const out = await h.api.callTool("instagram_send", { threadId: ADA, text: "On it." });
  expect(h.api.confirms).toEqual([]);
  expect(h.api.edits).toHaveLength(1);
  expect(h.api.edits[0]?.content).toBe("On it.");
  expect(h.api.edits[0]?.summary).toBe("Send this message to @ada.codes on Instagram.");
  expect(sentDm(h)).toBe("On it. Back at 5.");
  expect(out).toContain("Sent to @ada.codes (message id mid.sent.1).");
  expect(out).toContain("The reader edited the message");
  expect(out).toContain('"On it. Back at 5."');
});

test("with confirm-edit a text left as it was goes out unchanged, with no edited note", async () => {
  h = await start({ editable: true });
  const out = await h.api.callTool("instagram_send", { threadId: ADA, text: "On it." });
  expect(sentDm(h)).toBe("On it.");
  expect(out).toBe("Sent to @ada.codes (message id mid.sent.1). Do not send it again.");
});

test("with confirm-edit an edited reply and caption go out as left, and a caption may be emptied", async () => {
  h = await start({ editable: true });
  h.api.edited.text = "@ada.codes thanks!";
  const reply = await h.api.callTool("instagram_comment_reply", {
    mediaId: "34",
    commentId: "179",
    text: "@ada.codes thx",
  });
  expect(h.api.edits[0]?.content).toBe("@ada.codes thx");
  expect(h.helper.fetches("web.comments.add")[0]?.form["comment_text"]).toBe("@ada.codes thanks!");
  expect(reply).toContain("The reader edited the reply");
  await h.clock.advance(61 * SECOND, h.settle);
  const path = await kitten(h);
  h.api.edited.text = "";
  const posted = await h.api.callTool("instagram_post", { path, caption: "A kitten." });
  expect(h.api.edits[1]?.content).toBe("A kitten.");
  expect(h.helper.fetches("media.configure")[0]?.form["caption"]).toBe("");
  expect(posted).toContain("The reader edited the caption");
});

test("with confirm-edit the post's editable card shows the photo, and a DM's shows none", async () => {
  h = await start({ editable: true });
  const path = await kitten(h);
  await h.api.callTool("instagram_post", { path, caption: "A kitten." });
  const [image] = (h.api.edits[0] as CardSpec).images ?? [];
  expect(image?.mimeType).toBe("image/jpeg");
  expect(image?.name).toBe("kitten.jpg");
  expect(Buffer.from(image?.bytes ?? []).equals(jpeg(1080, 1350))).toBe(true);
  await h.clock.advance(61 * SECOND, h.settle);
  await h.api.callTool("instagram_send", { threadId: ADA, text: "hi" });
  expect(h.api.edits[1]).not.toHaveProperty("images");
});

test("with confirm-edit, Cancel (null) sends nothing", async () => {
  h = await start({ editable: true });
  h.api.edited.text = null;
  const path = await kitten(h);
  const before = h.helper.calls.length;
  const calls: [string, Record<string, unknown>][] = [
    ["instagram_send", { threadId: ADA, text: "hi" }],
    ["instagram_comment_reply", { mediaId: "34", commentId: "179", text: "hi" }],
    ["instagram_post", { path, caption: "A kitten." }],
  ];
  for (const [name, args] of calls) expect(await h.api.callTool(name, args)).toBe(CANCELLED);
  expect(h.api.edits).toHaveLength(3);
  expect(h.helper.calls.length).toBe(before);
  expect(h.instagram.state.lastWriteAt).toBe(0);
});

test("with confirm-edit a DM or reply edited to nothing is refused and nothing is sent", async () => {
  h = await start({ editable: true });
  h.api.edited.text = " \n ";
  const before = h.helper.calls.length;
  await expect(h.api.callTool("instagram_send", { threadId: ADA, text: "hi" })).rejects.toThrow(
    "Not done: the reader emptied the message",
  );
  await expect(
    h.api.callTool("instagram_comment_reply", { mediaId: "34", commentId: "179", text: "hi" }),
  ).rejects.toThrow("Not done: the reader emptied the reply");
  expect(h.helper.calls.length).toBe(before);
  expect(h.instagram.state.lastWriteAt).toBe(0);
});

test("plain confirm stays for instagram_api even with confirm-edit", async () => {
  h = await start({ editable: true });
  h.api.answer.confirm = false;
  const out = await h.api.callTool("instagram_api", {
    method: "POST",
    path: "/api/v1/web/likes/34/like/",
  });
  expect(out).toBe(CANCELLED);
  expect(h.api.confirms).toHaveLength(1);
  expect(h.api.edits).toEqual([]);
});

test("a prifly without confirm-edit shows the plain card and sends the text as given", async () => {
  h = await start();
  await h.api.callTool("instagram_send", { threadId: ADA, text: "On it." });
  expect(h.api.confirms[0]?.content).toBe("To @ada.codes:\n\nOn it.");
  expect(h.api.edits).toEqual([]);
  expect(sentDm(h)).toBe("On it.");
});
