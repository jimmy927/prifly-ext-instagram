import { afterEach, expect, test } from "bun:test";
import type { LaunchBoard, LaunchChoice } from "@prifly/extension-api";
import { stamp } from "../format";
import { loadPages } from "./fake-helper";
import { ADA, CREW, GRACE, type Harness, MIN, module, STRANGER, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

async function choices(query = ""): Promise<LaunchChoice[] | LaunchBoard> {
  const answer = await module.choices?.("dm", query);
  if (answer === undefined) throw new Error("no choices");
  return answer;
}

async function board(query = ""): Promise<LaunchBoard> {
  const answer = await choices(query);
  if (Array.isArray(answer)) {
    throw new Error(`a setup row, not a board: ${answer.map((a) => a.title).join()}`);
  }
  return answer;
}

async function setupRows(): Promise<LaunchChoice[]> {
  const answer = await choices();
  if (!Array.isArray(answer)) throw new Error("a board, not a setup row");
  return answer;
}

async function setupRow(): Promise<LaunchChoice> {
  const [row, ...rest] = await setupRows();
  expect(rest).toEqual([]);
  if (row === undefined) throw new Error("no row");
  return row;
}

const HELPER_TITLE = "Set up the prifly Helper";

test("without api.helper there is one row that sends the reader to Settings → Browser Helper", async () => {
  h = await start({ noHelper: true });
  const row = await setupRow();
  expect(row.title).toBe(HELPER_TITLE);
  expect(row.detail).toContain("Settings → Browser Helper");
  expect(h.api.flags.get("dm")).toEqual({ tone: "warning", hint: HELPER_TITLE });
  expect(h.helper.calls).toEqual([]);
});

test.each(["not-installed", "needs-pairing", "offline"] as const)(
  "a Helper that is %s gets the same setup row and nothing is asked of the browser",
  async (state) => {
    h = await start({ status: { state } });
    expect((await setupRow()).title).toBe(HELPER_TITLE);
    expect(h.api.flags.get("dm")).toMatchObject({ tone: "warning", hint: HELPER_TITLE });
    expect(h.helper.runs()).toEqual([]);
    expect(h.helper.fetches()).toEqual([]);
  },
);

test("user scripts off is its own row", async () => {
  h = await start({ status: { userScripts: false } });
  const row = await setupRow();
  expect(row.title).toBe("Switch on user scripts for the prifly Helper");
  expect(h.api.flags.get("dm")?.hint).toBe(row.title);
  expect(h.helper.runs()).toEqual([]);
});

test("signed out: one row that opens the Instagram tab in front, and Read again now", async () => {
  h = await start({ page: "signed-out" });
  const [row, again] = await setupRows();
  expect(row?.title).toBe("Sign in to Instagram in your browser");
  expect(row?.tone).toBe("warning");
  expect(again?.title).toBe("Read again now");
  expect(h.api.flags.get("dm")).toEqual({
    tone: "warning",
    hint: "Sign in to Instagram in your browser",
  });
  // Only the tab was asked, never Instagram itself.
  expect(h.helper.fetches()).toEqual([]);
  const launched = await module.launch?.("dm", "setup:sign-in", "", { again: false });
  expect(launched).toMatchObject({ prompt: "", message: "Instagram is open in your browser." });
  expect(h.helper.tabs().at(-1)).toMatchObject({ url: "https://www.instagram.com/", active: true });
});

test("after the reader signs in, Read again now brings the board and clears the glow", async () => {
  h = await start({ page: "signed-out" });
  await setupRows();
  h.helper.answer("probe", {
    version: "2026-10-a",
    state: "signed-in",
    username: "jimmy_dev",
    userId: "1001",
  });
  h.helper.answer("tokens", loadPages("signed-in")["tokens"]);
  const done = await module.launch?.("dm", "view:refresh", "", { again: false });
  expect(done?.message).toBe("Read 3 conversations.");
  const shown = await board();
  expect(shown.items).toHaveLength(3);
  expect(h.api.flags.get("dm")).toBeNull();
});

test("a checkpoint is its own row, stops all reading and names the Read again now row", async () => {
  h = await start({ page: "checkpoint" });
  const [row, again] = await setupRows();
  expect(row?.title).toBe("Instagram wants you to confirm it is you");
  expect(row?.detail).toContain("never answers the check");
  expect(again?.key).toBe("view:refresh");
  expect(h.helper.fetches()).toEqual([]);
  const opened = await module.launch?.("dm", "setup:checkpoint", "", { again: false });
  expect(opened?.message).toBe("Instagram is open in your browser.");
  expect(h.helper.tabs().at(-1)?.active).toBe(true);
});

test("a rate limit shows the pause row, with the time it tries again, and lights the flag", async () => {
  h = await start({
    before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", "rate-limited"),
  });
  const row = await setupRow();
  expect(row.title).toBe("Instagram paused actions for a while");
  expect(row.detail).toContain(`tries again at ${stamp(h.clock.clock.now() + 60 * MIN)}`);
  expect(h.api.flags.get("dm")).toEqual({
    tone: "warning",
    hint: "Instagram paused actions for a while",
  });
});

test("the board has Unread and Primary, with the people, the last line, the time and what it was", async () => {
  h = await start();
  const shown = await board();
  expect(shown.columns).toEqual([
    { id: "unread", name: "Unread" },
    { id: "primary", name: "Primary" },
  ]);
  const byKey = new Map(shown.items.map((item) => [item.key, item]));
  const ada = byKey.get(ADA);
  expect(ada).toMatchObject({
    title: "Ada Lovelace",
    group: "unread",
    tone: "info",
    people: ["Ada Lovelace"],
    url: `https://www.instagram.com/direct/t/${ADA}/`,
  });
  expect(ada?.detail).toMatch(
    /^Can you look at the booking page\? · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
  );
  expect(ada?.actions?.map((a) => a.label)).toEqual([
    "Open in Instagram",
    "Never start a session from this",
  ]);
  expect(byKey.get(GRACE)).toMatchObject({ group: "primary", tone: "muted" });
  expect(byKey.get(GRACE)?.detail).toContain("story reply");
  expect(byKey.get(CREW)).toMatchObject({ title: "Weekend crew", group: "primary" });
  expect(byKey.get(CREW)?.detail).toContain("2 pictures");
  expect(h.api.flags.get("dm")).toBeNull();
  expect(shown.actions?.map((a) => a.title)).toEqual([
    "Read again now",
    "Show ignored conversations (0)",
  ]);
});

test("Requests are on the board only with readRequests on, and are not even read otherwise", async () => {
  h = await start();
  expect((await board()).columns.map((c) => c.id)).toEqual(["unread", "primary"]);
  expect(h.helper.fetches("IGDThreadListOffMsysPaginationQuery")).toEqual([]);
  await h.cleanup();
  h = await start({ settings: { pollMinutes: 5, readRequests: true } });
  const shown = await board();
  expect(shown.columns.map((c) => c.name)).toEqual(["Unread", "Primary", "Requests"]);
  expect(shown.items.find((i) => i.key === STRANGER)).toMatchObject({
    title: "Sam Stranger",
    group: "requests",
  });
  expect(h.helper.fetches("IGDThreadListOffMsysPaginationQuery")).toHaveLength(1);
});

test("typing narrows the board by name, handle or last line", async () => {
  h = await start();
  // Members of a group count: Ada is in the crew too.
  expect((await board("ada")).items.map((i) => i.key)).toEqual([ADA, CREW]);
  expect((await board("BOOKING page")).items.map((i) => i.key)).toEqual([ADA]);
  expect((await board("grace_h")).items.map((i) => i.key)).toEqual([GRACE, CREW]);
  expect((await board("weekend")).items.map((i) => i.key)).toEqual([CREW]);
  expect((await board("nobody")).items).toEqual([]);
});

test("never start a session from a conversation hides it until it is shown again", async () => {
  h = await start();
  await module.action?.(ADA, "ignore");
  expect((await board()).items.map((i) => i.key)).not.toContain(ADA);
  const toggle = (await board()).actions?.find((a) => a.key === "view:ignored");
  expect(toggle?.title).toBe("Show ignored conversations (1)");
  await module.launch?.("dm", "view:ignored", "", { again: false });
  expect((await board()).items.map((i) => i.key)).toEqual([ADA]);
  await module.action?.(ADA, "unignore");
  await module.launch?.("dm", "view:ignored", "", { again: false });
  expect((await board()).items).toHaveLength(3);
});

test("a conversation that already has a session is tinted and asks for 'again'", async () => {
  h = await start();
  await module.launched?.("dm", ADA, "sess-1111");
  const ada = (await board()).items.find((i) => i.key === ADA);
  expect(ada).toMatchObject({ started: true, input: { placeholder: "again" } });
  const chips = h.api.shown.at(-1)?.bySession["sess-1111"] ?? [];
  expect(chips.map((c) => c.label)).toEqual(["Ada Lovelace"]);
  expect(chips[0]?.actions?.map((a) => a.label)).toEqual(["Open in Instagram", "Unlink"]);
});

test("when the first read failed, one row says why and picking it tries again", async () => {
  h = await start({
    before: (helper) =>
      helper.replyOnce("PolarisDirectInboxQuery", {
        status: 500,
        url: "https://www.instagram.com/api/graphql",
        headers: { "content-type": "text/plain" },
        body: "oops",
      }),
  });
  const row = await setupRow();
  expect(row.title).toBe("Could not read your Instagram yet");
  expect(row.detail).toContain("Instagram answered 500 to PolarisDirectInboxQuery");
  const again = await module.launch?.("dm", "setup:retry", "", { again: false });
  expect(again?.message).toBe("Read 3 conversations.");
  expect((await board()).items).toHaveLength(3);
});
