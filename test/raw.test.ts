/** A reply the plugin cannot read is kept on disk for the next round of work; nothing else is. */

import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Harness, MIN, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const API = "https://www.instagram.com/api/graphql";

function odd(body: unknown, headers: Record<string, string> = {}) {
  return {
    status: 200,
    url: API,
    headers: { "content-type": "application/json", ...headers },
    body,
  };
}

async function kept(folder: string, name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(folder, "debug", `${name}.json`), "utf8"));
}

test("a reply in an unknown shape is kept with what is needed to fix the parser", async () => {
  h = await start({
    before: (helper) =>
      helper.replyOnce(
        "PolarisDirectInboxQuery",
        odd({ data: { something_new: {} } }, { "x-test": "yes", "set-cookie": "csrftoken=abc" }),
      ),
  });
  const path = join(h.folder, "debug", "PolarisDirectInboxQuery.json");
  const file = await kept(h.folder, "PolarisDirectInboxQuery");
  expect(file["status"]).toBe(200);
  expect(file["url"]).toBe(API);
  expect(file["friendlyName"]).toBe("PolarisDirectInboxQuery");
  expect(file["docId"]).toBe("27262915580045003");
  expect(file["pageVersion"]).toBe("2026-10-b");
  expect(typeof file["at"]).toBe("number");
  expect(file["headers"]).toEqual({ "content-type": "application/json", "x-test": "yes" });
  expect(JSON.parse(String(file["body"]))).toEqual({ data: { something_new: {} } });
  expect(h.instagram.lastError).toContain(`The raw answer is in ${path}.`);
  const log = h.api.logs.find((each) => each.event === "raw_kept");
  expect(log?.fields).toEqual({ query: "PolarisDirectInboxQuery", path });
});

test("a second failure replaces the file, and a success leaves it alone", async () => {
  h = await start({
    before: (helper) => helper.replyOnce("PolarisDirectInboxQuery", odd({ first: 1 })),
  });
  expect(JSON.parse(String((await kept(h.folder, "PolarisDirectInboxQuery"))["body"]))).toEqual({
    first: 1,
  });
  h.helper.replyOnce("PolarisDirectInboxQuery", odd({ second: 2 }));
  await h.clock.advance(5 * MIN, h.settle);
  expect(await readdir(join(h.folder, "debug"))).toEqual(["PolarisDirectInboxQuery.json"]);
  expect(JSON.parse(String((await kept(h.folder, "PolarisDirectInboxQuery"))["body"]))).toEqual({
    second: 2,
  });
  // The next read is the recorded inbox: it reads, and the file stays as it was.
  await h.clock.advance(60 * MIN, h.settle);
  expect(h.instagram.state.readAt).toBeGreaterThan(0);
  expect(JSON.parse(String((await kept(h.folder, "PolarisDirectInboxQuery"))["body"]))).toEqual({
    second: 2,
  });
  expect(h.api.logs.filter((each) => each.event === "raw_kept")).toHaveLength(2);
});

test("a read that works leaves no debug folder", async () => {
  h = await start();
  expect(h.instagram.state.readAt).toBeGreaterThan(0);
  expect(existsSync(join(h.folder, "debug"))).toBe(false);
});

test("a REST answer is kept under its path", async () => {
  h = await start();
  h.helper.replyOnce("feed.user", {
    status: 200,
    url: "https://www.instagram.com/api/v1/feed/user/1001/",
    headers: { "content-type": "application/json" },
    body: { nothing: "like posts" },
  });
  await expect(h.api.callTool("instagram_posts", {})).rejects.toThrow("The raw answer is in");
  const file = await kept(h.folder, "api-v1-feed-user-1001");
  expect(file["friendlyName"]).toBeNull();
  expect(file["docId"]).toBeNull();
});

test("no token is written, not even one the answer echoes", async () => {
  h = await start({
    before: (helper) =>
      helper.replyOnce(
        "PolarisDirectInboxQuery",
        odd({ echo: "NAcTestDtsgToken AVqTestLsd csrf-from-page", fine: "kept" }),
      ),
  });
  const text = await readFile(join(h.folder, "debug", "PolarisDirectInboxQuery.json"), "utf8");
  for (const secret of ["NAcTestDtsgToken", "AVqTestLsd", "csrf-from-page"]) {
    expect(text).not.toContain(secret);
  }
  expect(text).toContain("fine");
  expect(text).not.toContain("fb_dtsg");
});

test("a body is cut at 2 MB", async () => {
  h = await start({
    before: (helper) =>
      helper.replyOnce("PolarisDirectInboxQuery", {
        status: 200,
        url: API,
        headers: { "content-type": "text/plain" },
        body: "x".repeat(3 * 1024 * 1024),
      }),
  });
  const file = await kept(h.folder, "PolarisDirectInboxQuery");
  expect(String(file["body"])).toHaveLength(2 * 1024 * 1024);
});

test("every show leaves the status bar empty", async () => {
  h = await start();
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.api.shown.length).toBeGreaterThan(0);
  for (const shown of h.api.shown) expect(shown.statusBar).toEqual([]);
});
