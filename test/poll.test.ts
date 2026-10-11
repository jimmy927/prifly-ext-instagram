import { afterEach, expect, test } from "bun:test";
import { FAIL_BACKOFF_MS } from "../instagram";
import { ADA, type Harness, MIN, module, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const FAILED = {
  status: 500,
  url: "https://www.instagram.com/api/graphql",
  headers: { "content-type": "text/plain" },
  body: "oops",
};

test("on start, while connected, it reads once: probe, tokens, then the first inbox page", async () => {
  h = await start();
  expect(h.helper.runs().map((r) => r.kind)).toEqual(["probe", "tokens"]);
  expect(h.helper.fetches().map((f) => f.key)).toEqual(["PolarisDirectInboxQuery"]);
  expect(h.clock.waiting()).toEqual([5 * MIN]);
});

test("every pollMinutes it reads the first inbox page only: no probe, no tokens, no thread", async () => {
  h = await start();
  await h.clock.advance(5 * MIN, h.settle);
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.helper.fetches().map((f) => f.key)).toEqual([
    "PolarisDirectInboxQuery",
    "PolarisDirectInboxQuery",
    "PolarisDirectInboxQuery",
  ]);
  // The cache is warm, so the tab is not asked again.
  expect(h.helper.runs().map((r) => r.kind)).toEqual(["probe", "tokens"]);
});

test("the delay is pollMinutes give or take 30 percent", async () => {
  h = await start({ random: 0 });
  expect(h.clock.waiting()).toEqual([3.5 * MIN]);
  await h.cleanup();
  h = await start({ random: 1 });
  expect(h.clock.waiting()).toEqual([6.5 * MIN]);
});

test("time passing short of the delay reads nothing", async () => {
  h = await start();
  await h.clock.advance(5 * MIN - 1, h.settle);
  expect(h.helper.fetches()).toHaveLength(1);
});

test("pollMinutes 0 reads nothing in the background, and the chooser reads once", async () => {
  h = await start({ settings: { pollMinutes: 0, readRequests: false } });
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toEqual([]);
  expect(h.clock.waiting()).toEqual([]);
  await module.choices?.("dm", "");
  expect(h.helper.fetches()).toHaveLength(1);
});

test("it polls only while the Helper is connected, and reads as soon as it connects", async () => {
  h = await start({ status: { state: "needs-pairing" } });
  await h.clock.advance(20 * MIN, h.settle);
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toEqual([]);
  h.helper.setStatus({ state: "connected" });
  await h.settle();
  expect(h.helper.fetches()).toHaveLength(1);
  expect(h.instagram.state.threads).toHaveLength(3);
});

test("the Helper is paced once, and every call goes in the one instagram.com lane", async () => {
  h = await start();
  await module.launch?.("dm", ADA, "", { again: false });
  const paces = h.helper.calls.filter((c) => c.method === "pace");
  expect(paces).toEqual([
    {
      method: "pace",
      site: "instagram.com",
      pace: { gapMs: 5000, jitter: 0.5, maxPerHour: 90 },
    },
  ]);
  const others = h.helper.calls.filter((c) => c.method !== "pace");
  expect(others.length).toBeGreaterThan(3);
  for (const call of others) expect(call.options["site"]).toBe("instagram.com");
});

test.each([
  ["rate-limited", "rate-limited"],
  ["an action block (feedback_required)", "feedback-required"],
])("%s stops everything for one hour, then reads again", async (_name, fixture) => {
  h = await start({ before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", fixture) });
  expect(h.instagram.state.pausedUntil).toBe(h.clock.clock.now() + 60 * MIN);
  expect(h.instagram.state.pauseReason).toBe(
    fixture === "rate-limited" ? "rate-limited" : "action-block",
  );
  const asked = h.helper.calls.filter((c) => c.method !== "pace").length;
  await h.clock.advance(59 * MIN, h.settle);
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toHaveLength(asked);
  // Not even the chooser, a tool or a manual read goes out in the pause.
  await module.launch?.("dm", "view:refresh", "", { again: false });
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow(
    "Instagram paused actions for a while",
  );
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toHaveLength(asked);
  // The manual read above started the poll interval again, so the next poll is 5 minutes on.
  await h.clock.advance(6 * MIN, h.settle);
  expect(h.helper.fetches("PolarisDirectInboxQuery")).toHaveLength(2);
  expect(h.instagram.problem()).toBeNull();
  expect(h.api.flags.get("dm")).toBeNull();
});

test("a pause survives a restart", async () => {
  h = await start({
    before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", "rate-limited"),
  });
  const { folder } = h;
  h.stop();
  h = await start({ folder });
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toEqual([]);
  expect(h.instagram.problem()?.key).toBe("setup:paused");
});

test("a checkpoint stops everything, however long it takes, until Read again now", async () => {
  h = await start({
    before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", "checkpoint-required"),
  });
  expect(h.instagram.problem()?.key).toBe("setup:checkpoint");
  const asked = h.helper.calls.filter((c) => c.method !== "pace").length;
  await h.clock.advance(6 * 60 * MIN, h.settle);
  await module.choices?.("dm", "");
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toHaveLength(asked);
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow("confirm it is you");

  const again = await module.launch?.("dm", "view:refresh", "", { again: false });
  expect(again?.message).toBe("Read 3 conversations.");
  expect(h.instagram.problem()).toBeNull();
  expect(h.instagram.state.checkpoint).toBe(false);
  // After a checkpoint the tab is asked again for the tokens: the old ones are not trusted.
  expect(h.helper.runs("tokens")).toHaveLength(2);
});

test("a checkpoint survives a restart and still reads nothing", async () => {
  h = await start({
    before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", "checkpoint-required"),
  });
  const { folder } = h;
  h.stop();
  h = await start({ folder });
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toEqual([]);
  expect(h.instagram.problem()?.key).toBe("setup:checkpoint");
});

test("a checkpoint that is still there after Read again now stops again", async () => {
  h = await start({ page: "checkpoint" });
  expect(h.instagram.state.checkpoint).toBe(true);
  await module.launch?.("dm", "view:refresh", "", { again: false });
  expect(h.instagram.state.checkpoint).toBe(true);
  expect(h.instagram.problem()?.key).toBe("setup:checkpoint");
  expect(h.helper.fetches()).toEqual([]);
});

test("signed out mid-way: the tokens are dropped, and the next polls only look in the tab until the reader is back", async () => {
  h = await start();
  h.helper.replyOnce("PolarisDirectInboxQuery", "signed-out");
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.instagram.problem()?.key).toBe("setup:sign-in");
  expect(h.helper.fetches()).toHaveLength(2);

  h.helper.answerOnce("probe", {
    version: "2026-10-a",
    state: "signed-out",
    username: "",
    userId: "",
  });
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.helper.fetches()).toHaveLength(2);
  expect(h.helper.runs("probe")).toHaveLength(2);

  await h.clock.advance(5 * MIN, h.settle);
  expect(h.instagram.problem()).toBeNull();
  expect(h.helper.runs("tokens")).toHaveLength(2);
  expect(h.helper.fetches()).toHaveLength(3);
});

test("two failed polls in a row back off to 30 minutes; a good one goes back to normal", async () => {
  h = await start({
    before: (helper) => {
      helper.replyOnce("PolarisDirectInboxQuery", FAILED);
      helper.replyOnce("PolarisDirectInboxQuery", FAILED);
    },
  });
  expect(h.clock.waiting()).toEqual([5 * MIN]);
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.clock.waiting()).toEqual([FAIL_BACKOFF_MS]);
  await h.clock.advance(FAIL_BACKOFF_MS, h.settle);
  expect(h.instagram.state.readAt).toBeGreaterThan(0);
  expect(h.clock.waiting()).toEqual([5 * MIN]);
});

test("message requests are read on the first poll and every third one, never otherwise", async () => {
  h = await start({ settings: { pollMinutes: 5, readRequests: true } });
  const requests = () => h?.helper.fetches("IGDThreadListOffMsysPaginationQuery").length;
  expect(requests()).toBe(1);
  await h.clock.advance(5 * MIN, h.settle);
  await h.clock.advance(5 * MIN, h.settle);
  expect(requests()).toBe(1);
  await h.clock.advance(5 * MIN, h.settle);
  expect(requests()).toBe(2);
});
