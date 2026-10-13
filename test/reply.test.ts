/** The draft, the chip, the reader's click, the send and the word back to the session. */

import { afterEach, expect, test } from "bun:test";
import { MAX_TEXT } from "../drafts";
import { ADA, type Harness, module, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const SENDS = "IGDirectTextSendMutation";

function chips(session = "fake-session") {
  return h?.api.shown.at(-1)?.bySession[session] ?? [];
}

async function draft(text = "Thanks Ada, I will look today."): Promise<string> {
  if (h === undefined) throw new Error("no harness");
  await h.api.callTool("instagram_reply", { threadId: ADA, text });
  const chip = chips()
    .filter((c) => c.key.startsWith("draft:"))
    .at(-1);
  if (chip === undefined) throw new Error("no draft chip");
  return chip.key;
}

test("instagram_reply stores a draft and puts a chip on the calling session; nothing is sent", async () => {
  h = await start();
  const out = await h.api.callTool("instagram_reply", {
    threadId: ADA,
    text: "On it.\nBack soon.",
  });
  expect(out).toContain("NOTHING HAS BEEN SENT");
  expect(out).toContain('"Reply to @ada.codes"');
  expect(h.helper.fetches(SENDS)).toEqual([]);
  const chip = chips().find((c) => c.key.startsWith("draft:"));
  expect(chip).toMatchObject({ label: "Reply to @ada.codes", tone: "warning", icon: "instagram" });
  expect(chip?.url).toBe(`https://www.instagram.com/direct/t/${ADA}/`);
  expect(chip?.details).toContain("On it.\nBack soon.");
  const [send, discard] = chip?.actions ?? [];
  expect(send).toMatchObject({ id: "send", label: "Send this reply" });
  expect(send?.confirm).toContain("On it.\nBack soon.");
  expect(send?.confirm).toContain("@ada.codes");
  expect(discard).toMatchObject({ id: "discard", label: "Discard", destructive: true });
  expect(h.api.prompts).toEqual([]);
});

test("the same text twice is one draft; another text is another", async () => {
  h = await start();
  await draft("one");
  await draft("one");
  expect(h.instagram.state.drafts).toHaveLength(1);
  await draft("two");
  expect(chips().filter((c) => c.key.startsWith("draft:"))).toHaveLength(2);
});

test("only the reader's click sends: one POST of IGDirectTextSendMutation that is never sent again", async () => {
  h = await start();
  const key = await draft("Thanks Ada,\nI will look today.");
  const said = await module.action?.(key, "send");
  expect(said).toBe("Sent the reply to @ada.codes.");
  const sends = h.helper.fetches(SENDS);
  expect(sends).toHaveLength(1);
  const [send] = sends;
  expect(send?.httpMethod).toBe("POST");
  expect(send?.options["retry"]).toBe("never");
  expect(send?.options["site"]).toBe("instagram.com");
  expect(send?.form).toMatchObject({
    doc_id: "26911679871773184",
    fb_api_req_friendly_name: SENDS,
  });
  const variables = JSON.parse(send?.form["variables"] ?? "{}");
  expect(variables).toMatchObject({
    ig_thread_igid: ADA,
    text: { sensitive_string_value: "Thanks Ada,\nI will look today." },
  });
  expect(variables.offline_threading_id).toMatch(/^\d{16,}$/);
  // The chip is gone and the session hears that it went out.
  expect(chips().some((c) => c.key === key)).toBe(false);
  expect(h.api.prompts).toHaveLength(1);
  expect(h.api.prompts[0]).toMatchObject({ session: "fake-session" });
  expect(h.api.prompts[0]?.text).toContain("was sent");
  expect(h.api.prompts[0]?.text).toContain("Do not send it again");
  await expect(module.action?.(key, "send")).rejects.toThrow("no longer waiting");
  expect(h.helper.fetches(SENDS)).toHaveLength(1);
});

test("when the browser's answer to the send is lost it is not sent again, and the session is told so", async () => {
  h = await start();
  const key = await draft();
  h.helper.loseNextFetch();
  await expect(module.action?.(key, "send")).rejects.toThrow("may or may not have been sent");
  expect(h.helper.fetches(SENDS)).toHaveLength(1);
  expect(h.api.prompts[0]?.text).toContain("Do NOT send it again");
  expect(chips().some((c) => c.key === key)).toBe(false);
  await expect(module.action?.(key, "send")).rejects.toThrow("no longer waiting");
  expect(h.helper.fetches(SENDS)).toHaveLength(1);
});

test("replies go out one a minute: the second waits on its chip", async () => {
  h = await start();
  const first = await draft("first");
  const second = await draft("second");
  await module.action?.(first, "send");
  await expect(module.action?.(second, "send")).rejects.toThrow("one a minute");
  expect(h.helper.fetches(SENDS)).toHaveLength(1);
  expect(chips().some((c) => c.key === second)).toBe(true);
  expect(h.api.prompts.at(-1)?.text).toContain("was not sent");
  expect(h.api.prompts.at(-1)?.text).toContain("still waiting on your chip");
  await h.clock.advance(61_000, h.settle);
  await module.action?.(second, "send");
  expect(h.helper.fetches(SENDS)).toHaveLength(2);
});

test("an action block on the send pauses everything and leaves the draft on its chip", async () => {
  h = await start();
  const key = await draft();
  h.helper.replyOnce(SENDS, "feedback-required");
  await expect(module.action?.(key, "send")).rejects.toThrow("was not sent");
  expect(chips().some((c) => c.key === key)).toBe(true);
  expect(h.instagram.problem()?.key).toBe("setup:paused");
  expect(h.api.prompts[0]?.text).toContain("Nothing went out");
  // The minute is not used up by a send that went nowhere.
  expect(h.instagram.state.lastSendAt).toBe(0);
});

test("a stale doc id on the send is healed before it ran, so it is sent once", async () => {
  h = await start();
  const key = await draft();
  h.helper.replyOnce(SENDS, "stale-doc");
  h.helper.answerOnce("tokens", {
    version: "2026-10-a",
    fb_dtsg: "NAcFreshDtsg",
    lsd: "AVqFreshLsd",
    jazoest: "25022",
    csrf: "csrf-fresh",
    userId: "1001",
    docIds: { IGDirectTextSendMutation: "26911679871779999" },
  });
  await module.action?.(key, "send");
  const sends = h.helper.fetches(SENDS);
  expect(sends.map((c) => c.form["doc_id"])).toEqual(["26911679871773184", "26911679871779999"]);
  expect(h.api.prompts[0]?.text).toContain("was sent");
});

test("with no Helper connected the click sends nothing and says why", async () => {
  h = await start();
  const key = await draft();
  h.helper.setStatus({ state: "offline" });
  await expect(module.action?.(key, "send")).rejects.toThrow("Set up the prifly Helper");
  expect(h.helper.fetches(SENDS)).toEqual([]);
  expect(chips().some((c) => c.key === key)).toBe(true);
});

test("discard drops the draft, tells the session and sends nothing", async () => {
  h = await start();
  const key = await draft();
  expect(await module.action?.(key, "discard")).toBe("Discarded the reply to @ada.codes.");
  expect(chips().some((c) => c.key === key)).toBe(false);
  expect(h.helper.fetches(SENDS)).toEqual([]);
  expect(h.api.prompts[0]?.text).toContain("discarded");
  expect(h.api.prompts[0]?.text).toContain("Nothing was sent");
  await expect(module.action?.(key, "discard")).rejects.toThrow("no longer waiting");
});

test("the tool takes DMs only: a thread id and text, nothing about comments", async () => {
  h = await start();
  const tool = h.api.tools().find((t) => t.name === "instagram_reply");
  expect(tool?.inputSchema).toMatchObject({
    required: ["threadId", "text"],
    additionalProperties: false,
  });
  const schema = tool?.inputSchema as { properties?: Record<string, unknown> } | undefined;
  expect(Object.keys(schema?.properties ?? {})).toEqual(["threadId", "text"]);
  expect(tool?.description).toContain("DMs only");
  await expect(h.api.callTool("instagram_reply", { threadId: ADA, text: "  " })).rejects.toThrow(
    "text must be a non-empty string",
  );
  await expect(
    h.api.callTool("instagram_reply", { threadId: ADA, text: "x".repeat(MAX_TEXT + 1) }),
  ).rejects.toThrow("longer than");
  await expect(h.api.callTool("instagram_reply", { text: "hi" })).rejects.toThrow("threadId");
});

test("a waiting draft is still there after a restart, on the session that wrote it", async () => {
  h = await start();
  const key = await draft("still here");
  const { folder } = h;
  h.stop();
  h = await start({ folder });
  expect(chips().map((c) => c.key)).toContain(key);
  expect(await module.action?.(key, "discard")).toContain("Discarded");
});

test("a 200 send answer the plugin cannot read may have sent: the draft is dropped, not offered again", async () => {
  h = await start();
  const key = await draft();
  h.helper.replyOnce(SENDS, {
    status: 200,
    url: "https://www.instagram.com/api/graphql",
    headers: { "content-type": "application/json" },
    body: { data: { something_new: {} } },
  });
  await expect(module.action?.(key, "send")).rejects.toThrow("may or may not have been sent");
  expect(h.api.prompts[0]?.text).toContain("Do NOT send it again");
  expect(chips().some((c) => c.key === key)).toBe(false);
  expect(h.helper.fetches(SENDS)).toHaveLength(1);
});

test("a timeout on the send may have sent too: same result", async () => {
  h = await start();
  const key = await draft();
  h.helper.failNext("timeout");
  await expect(module.action?.(key, "send")).rejects.toThrow("may or may not have been sent");
  expect(h.api.prompts[0]?.text).toContain("Do NOT send it again");
  expect(chips().some((c) => c.key === key)).toBe(false);
});
