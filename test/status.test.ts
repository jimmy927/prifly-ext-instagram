/** The status line (drawn only from what tool calls read), no background reading, and how Instagram's push-backs stop everything. */

import { afterEach, expect, test } from "bun:test";
import { NOT_CHECKED } from "../status";
import { CANCELLED } from "../write-tools";
import { type Harness, MIN, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const STOP = "Stop here and tell the reader; do not retry.";
const HOUR = 60 * MIN;

/** The time of day the line names, as the plugin says it. */
function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("sv-SE", { timeStyle: "short" });
}

/** The line for a read made now: "Connected through Chrome 154 · 1 unread · checked 14:02". */
function connected(harness: Harness, browser = "Chrome 154"): string {
  return `Connected through ${browser} · 1 unread · checked ${clockTime(harness.clock.clock.now())}`;
}

function sent(harness: Harness): number {
  return harness.helper.calls.filter((c) => c.method !== "pace").length;
}

test("on activate it asks Instagram nothing, and the line says it has not asked yet", async () => {
  h = await start({ warm: false });
  expect(sent(h)).toBe(0);
  expect(h.helper.fetches()).toEqual([]);
  expect(h.helper.tabUse()).toEqual([]);
  expect(h.api.statuses).toEqual([NOT_CHECKED]);
  expect(NOT_CHECKED).toBe(
    "Not checked yet: asks Instagram only when a session uses an Instagram tool",
  );
});

test("with no tool call, nothing goes out however much time passes", async () => {
  h = await start({ warm: false });
  for (let i = 0; i < 100; i++) await h.clock.advance(HOUR, h.settle);
  await h.clock.advance(7 * 24 * HOUR, h.settle);
  expect(sent(h)).toBe(0);
  expect(h.helper.fetches()).toEqual([]);
  expect(h.api.statuses).toEqual([NOT_CHECKED]);
});

test("the Helper connecting or reconnecting redraws the line and asks Instagram nothing", async () => {
  h = await start({ warm: false, status: { state: "needs-pairing" } });
  expect(h.api.statuses.at(-1)).toContain("Not connected: the prifly Helper");
  h.helper.setStatus({ state: "connected" });
  await h.settle();
  expect(h.api.statuses.at(-1)).toBe(NOT_CHECKED);
  h.helper.setStatus({ state: "offline" });
  await h.settle();
  expect(h.api.statuses.at(-1)).toBe(
    "Not connected: the prifly Helper is not paired or not running",
  );
  h.helper.setStatus({ state: "connected" });
  await h.settle();
  expect(h.api.statuses.at(-1)).toBe(NOT_CHECKED);
  await h.clock.advance(40 * MIN, h.settle);
  expect(sent(h)).toBe(0);
});

test("a tool call reads the inbox and the line says what it found, and when", async () => {
  h = await start({ warm: false });
  const out = await h.api.callTool("instagram_inbox", {});
  expect(out).toContain("3 conversations");
  // The tokens come from one fetch of the home page and the bundles it names: no tab is ever used.
  expect(h.helper.tabUse()).toEqual([]);
  expect(h.helper.fetches().map((f) => f.key)).toEqual([
    "home",
    "bundle:aaaa1111.js",
    "bundle:bbbb2222.js",
    "PolarisDirectInboxQuery",
  ]);
  expect(h.api.statuses).toEqual([NOT_CHECKED, connected(h)]);
  expect(h.api.statuses.at(-1)).toMatch(
    /^Connected through Chrome 154 · 1 unread · checked \d\d:\d\d$/,
  );
});

test("a read served from the cache asks nothing; a later one redraws the line with its own time", async () => {
  h = await start();
  const first = h.api.statuses.at(-1);
  const asked = sent(h);
  await h.api.callTool("instagram_inbox", {});
  expect(sent(h)).toBe(asked);
  await h.clock.advance(15 * MIN, h.settle);
  // Time alone changes nothing: no timer, no request.
  expect(sent(h)).toBe(asked);
  expect(h.api.statuses.at(-1)).toBe(first);
  await h.api.callTool("instagram_inbox", {});
  expect(h.helper.fetches("PolarisDirectInboxQuery")).toHaveLength(2);
  // The home page is not asked again: the tokens are kept.
  expect(h.helper.fetches("home")).toHaveLength(1);
  expect(h.api.statuses.at(-1)).toBe(connected(h));
  expect(h.api.statuses.at(-1)).not.toBe(first);
});

test("a tool call never asks for a profile", async () => {
  h = await start();
  await h.clock.advance(15 * MIN, h.settle);
  await h.api.callTool("instagram_inbox", {});
  expect(h.helper.fetches().filter((f) => /\/users\/[^/]+\/info\//.test(f.url))).toEqual([]);
  expect(h.helper.fetches().filter((f) => f.url.includes("web_profile_info"))).toEqual([]);
});

test("the Helper going away is said at once, with no request; back, the last read is said again", async () => {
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
  expect(h.api.statuses.at(-1)).toBe(connected(h, "Edge 150"));
  expect(sent(h)).toBe(before);
});

test("started without the Helper, a tool call reads nothing and the line says why", async () => {
  h = await start({ warm: false, status: { state: "needs-pairing" } });
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow();
  expect(sent(h)).toBe(0);
  expect(h.api.statuses.at(-1)).toContain("Not connected: the prifly Helper");
});

test("a read that fails says so, shortly, on the line; the next one that works says so too", async () => {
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
    NOT_CHECKED,
    "Not connected: failed: Instagram answered 500 to PolarisDirectInboxQuery",
  ]);
  await h.clock.advance(15 * MIN, h.settle);
  expect(h.api.statuses.at(-1)).toContain("Not connected: failed");
  await h.api.callTool("instagram_inbox", {});
  expect(h.api.statuses.at(-1)).toBe(connected(h));
});

test("signed out: the line says so, and nothing more is asked until a tool is called again", async () => {
  h = await start({ page: "signed-out" });
  expect(h.api.statuses).toEqual([NOT_CHECKED, "Not connected: signed out of Instagram"]);
  expect(h.helper.requests()).toEqual([]);
  expect(h.helper.fetches().map((f) => f.key)).toEqual(["home"]);
  await h.clock.advance(15 * MIN, h.settle);
  expect(h.helper.fetches().map((f) => f.key)).toEqual(["home"]);
  // A tool call has the home page fetched again (one request), and still no tab.
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow();
  expect(h.helper.fetches().map((f) => f.key)).toEqual(["home", "home"]);
  expect(h.helper.requests()).toEqual([]);
  expect(h.helper.tabUse()).toEqual([]);
});

test("an old prifly without a status line runs all the same", async () => {
  h = await start({ old: true });
  expect(h.api.statuses).toEqual([]);
  expect(h.helper.requests()).toHaveLength(1);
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

/** A tool call whose inbox read Instagram answers with `fixture`; the cache is made stale first. */
async function toolHit(harness: Harness, fixture: string): Promise<void> {
  await harness.clock.advance(3 * MIN, harness.settle);
  harness.helper.replyOnce("PolarisDirectInboxQuery", fixture);
  await expect(harness.api.callTool("instagram_inbox", {})).rejects.toThrow(STOP);
}

test.each([
  ["rate-limited", "rate-limited", "HTTP 429"],
  ["an action block (feedback_required)", "feedback-required", "feedback_required"],
])(
  "%s on a tool's request stops everything for one hour and tells the session to stop",
  async (_name, fixture, said) => {
    h = await start();
    expect(h.instagram.state.pausedUntil).toBe(0);
    await toolHit(h, fixture);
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
    expect(h.instagram.problem()).toBeNull();
    await h.api.callTool("instagram_inbox", {});
    expect(h.api.statuses.at(-1)).toBe(connected(h));
  },
);

test("a pause survives a restart", async () => {
  h = await start();
  await toolHit(h, "rate-limited");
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
  // The resume tool reads the inbox once to see the check cleared; the home page is fetched again
  // for the tokens, since the old ones are not trusted after a checkpoint.
  expect(h.helper.fetches("home")).toHaveLength(2);
  expect(h.api.statuses.at(-1)).toBe(connected(h));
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
