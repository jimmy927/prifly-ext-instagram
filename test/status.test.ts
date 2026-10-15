/** The status line, the only background reading, and how Instagram's push-backs stop everything. */

import { afterEach, expect, test } from "bun:test";
import { STATUS_EVERY_MS } from "../instagram";
import { CANCELLED } from "../write-tools";
import { type Harness, MIN, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const CONNECTED = "Connected through Chrome 154 · 1234 followers · 1 unread DM";
const STOP = "Stop here and tell the reader; do not retry.";

function sent(harness: Harness): number {
  return harness.helper.calls.filter((c) => c.method !== "pace").length;
}

test("on start, while connected, it reads the first inbox page and the profile, and says the line", async () => {
  h = await start();
  // The tokens come from one fetch of the home page and the bundles it names: no tab is ever used.
  expect(h.helper.tabUse()).toEqual([]);
  expect(h.helper.fetches().map((f) => f.key)).toEqual([
    "home",
    "bundle:aaaa1111.js",
    "bundle:bbbb2222.js",
    "PolarisDirectInboxQuery",
    "users.info",
  ]);
  expect(h.api.statuses).toEqual([CONNECTED]);
  expect(h.clock.waiting()).toEqual([STATUS_EVERY_MS]);
});

test("the counts are read at most every 15 minutes, however often the line is asked for", async () => {
  h = await start();
  await h.clock.advance(14 * MIN, h.settle);
  await h.instagram.refreshStatus();
  await h.instagram.refreshStatus();
  expect(h.helper.requests()).toHaveLength(2);
  await h.clock.advance(1 * MIN, h.settle);
  expect(h.helper.requests().map((f) => f.key)).toEqual([
    "PolarisDirectInboxQuery",
    "users.info",
    "PolarisDirectInboxQuery",
    "users.info",
  ]);
  // The home page is not asked again: the tokens are kept.
  expect(h.helper.fetches("home")).toHaveLength(1);
  expect(h.helper.tabUse()).toEqual([]);
  expect(h.api.statuses.at(-1)).toBe(CONNECTED);
});

test("the Helper going away is said at once, with no request; back within 15 minutes, the last counts are said again", async () => {
  h = await start();
  const before = sent(h);
  h.helper.setStatus({ state: "offline" });
  await h.settle();
  expect(h.api.statuses.at(-1)).toBe(
    "Not connected: the prifly Helper is not paired or not running",
  );
  // User scripts are not needed: a Helper without them is connected all the same.
  h.helper.setStatus({ state: "connected", userScripts: false, browser: "Edge 150" });
  await h.settle();
  expect(h.api.statuses.at(-1)).toBe("Connected through Edge 150 · 1234 followers · 1 unread DM");
  expect(sent(h)).toBe(before);
});

test("started without the Helper it reads nothing, and reads as soon as it connects", async () => {
  h = await start({ status: { state: "needs-pairing" } });
  await h.clock.advance(40 * MIN, h.settle);
  expect(sent(h)).toBe(0);
  expect(h.api.statuses.at(-1)).toContain("Not connected: the prifly Helper");
  h.helper.setStatus({ state: "connected" });
  await h.settle();
  expect(h.helper.requests()).toHaveLength(2);
  expect(h.api.statuses.at(-1)).toBe(CONNECTED);
});

test("a read that fails says so, shortly, on the line", async () => {
  h = await start({
    before: (helper) =>
      helper.replyOnce("PolarisDirectInboxQuery", {
        status: 500,
        url: "https://www.instagram.com/api/graphql",
        headers: { "content-type": "text/plain" },
        body: "oops",
      }),
  });
  expect(h.api.statuses).toEqual([
    "Not connected: failed: Instagram answered 500 to PolarisDirectInboxQuery",
  ]);
  expect(h.helper.fetches("users.info")).toEqual([]);
  await h.clock.advance(15 * MIN, h.settle);
  expect(h.api.statuses.at(-1)).toBe(CONNECTED);
});

test("signed out: the line says so, and the next read only fetches the home page until the reader is back", async () => {
  h = await start({ page: "signed-out" });
  expect(h.api.statuses).toEqual(["Not connected: signed out of Instagram"]);
  expect(h.helper.requests()).toEqual([]);
  expect(h.helper.fetches().map((f) => f.key)).toEqual(["home"]);
  await h.clock.advance(15 * MIN, h.settle);
  expect(h.helper.fetches().map((f) => f.key)).toEqual(["home", "home"]);
  expect(h.helper.requests()).toEqual([]);
  expect(h.helper.tabUse()).toEqual([]);
});

test("an old prifly without a status line runs all the same", async () => {
  h = await start({ old: true });
  expect(h.api.statuses).toEqual([]);
  expect(h.helper.requests()).toHaveLength(2);
});

test("the Helper is paced once, and every call goes in the one instagram.com lane", async () => {
  h = await start();
  await h.api.callTool("instagram_posts", {});
  const paces = h.helper.calls.filter((c) => c.method === "pace");
  expect(paces).toEqual([
    {
      method: "pace",
      site: "instagram.com",
      pace: { gapMs: 5000, jitter: 0.5, maxPerHour: 90 },
    },
  ]);
  const others = h.helper.fetches();
  expect(others.length).toBeGreaterThan(3);
  for (const call of others) expect(call.options["site"]).toBe("instagram.com");
});

test.each([
  ["rate-limited", "rate-limited", "HTTP 429"],
  ["an action block (feedback_required)", "feedback-required", "feedback_required"],
])(
  "%s stops everything for one hour and tells the session to stop",
  async (_name, fixture, said) => {
    h = await start({ before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", fixture) });
    expect(h.instagram.state.pausedUntil).toBe(h.clock.clock.now() + 60 * MIN);
    expect(h.instagram.lastError).toContain(said);
    expect(h.instagram.lastError).toContain(STOP);
    expect(h.api.statuses.at(-1)).toContain("Not connected: Instagram paused actions until");
    const asked = sent(h);
    await h.clock.advance(59 * MIN, h.settle);
    await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow(STOP);
    await expect(h.api.callTool("instagram_send", { threadId: "1", text: "hi" })).rejects.toThrow(
      "Instagram paused actions for a while",
    );
    expect(sent(h)).toBe(asked);
    expect(h.api.confirms).toEqual([]);
    await h.clock.advance(2 * MIN, h.settle);
    await h.instagram.refreshStatus();
    expect(h.instagram.problem()).toBeNull();
    expect(h.api.statuses.at(-1)).toBe(CONNECTED);
  },
);

test("a pause survives a restart", async () => {
  h = await start({
    before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", "rate-limited"),
  });
  const { folder } = h;
  h.stop();
  h = await start({ folder });
  expect(sent(h)).toBe(0);
  expect(h.instagram.problem()?.kind).toBe("paused");
});

test("a checkpoint stops everything until the reader confirms they answered it", async () => {
  h = await start({
    before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", "checkpoint-required"),
  });
  expect(h.instagram.problem()?.kind).toBe("checkpoint");
  expect(h.api.statuses.at(-1)).toBe("Not connected: Instagram wants you to confirm it is you");
  const asked = sent(h);
  await h.clock.advance(6 * 60 * MIN, h.settle);
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow("confirm it is you");
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow(STOP);
  expect(sent(h)).toBe(asked);

  h.api.answer.confirm = false;
  expect(await h.api.callTool("instagram_resume", {})).toBe(CANCELLED);
  expect(h.instagram.state.checkpoint).toBe(true);
  expect(sent(h)).toBe(asked);

  h.api.answer.confirm = true;
  expect(await h.api.callTool("instagram_resume", {})).toBe("Instagram can be used again.");
  expect(h.api.confirms).toHaveLength(2);
  expect(h.instagram.state.checkpoint).toBe(false);
  // After a checkpoint the home page is fetched again for the tokens: the old ones are not trusted.
  expect(h.helper.fetches("home")).toHaveLength(2);
  expect(h.api.statuses.at(-1)).toBe(CONNECTED);
});

test("a checkpoint survives a restart, and resume is only for a checkpoint", async () => {
  h = await start({
    before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", "checkpoint-required"),
  });
  const { folder } = h;
  h.stop();
  h = await start({ folder });
  expect(sent(h)).toBe(0);
  expect(h.instagram.problem()?.kind).toBe("checkpoint");
  await h.cleanup();
  h = await start();
  expect(await h.api.callTool("instagram_resume", {})).toContain("nothing to resume");
  expect(h.api.confirms).toEqual([]);
});

test("a checkpoint that is still there after resume stops again", async () => {
  h = await start({ page: "checkpoint" });
  expect(h.instagram.state.checkpoint).toBe(true);
  expect(await h.api.callTool("instagram_resume", {})).toContain("Still in the way");
  expect(h.instagram.state.checkpoint).toBe(true);
  expect(h.helper.requests()).toEqual([]);
});
