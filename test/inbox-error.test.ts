/** Instagram refuses the inbox query with a GraphQL error: it is said, kept, and the read falls back once. */

import { afterEach, expect, test } from "bun:test";
import { type Harness, MIN, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const INBOX = "PolarisDirectInboxQuery";
const LIST = "IGDThreadListOffMsysPaginationQuery";

test("the device id the page showed reaches the inbox request", async () => {
  h = await start();
  const form = h.helper.fetches(INBOX)[0]?.form ?? {};
  expect(JSON.parse(form["variables"] ?? "")).toMatchObject({
    device_id_for_iris_subscription: "invented-device-id",
  });
});

test("a refused inbox query is read once through the thread list and fills the inbox", async () => {
  h = await start({
    before: (helper) => {
      helper.replyOnce(INBOX, "inbox-server-error");
      helper.replyOnce(LIST, "inbox");
    },
  });
  expect(h.helper.fetches(INBOX)).toHaveLength(1);
  const fallback = h.helper.fetches(LIST);
  expect(fallback).toHaveLength(1);
  expect(JSON.parse(fallback[0]?.form["variables"] ?? "")).toMatchObject({
    cursor: "",
    folder: "",
    count: 20,
  });
  expect(h.instagram.state.readAt).toBeGreaterThan(0);
  expect(h.instagram.state.threads.length).toBeGreaterThan(0);
  expect(h.instagram.lastError).toBe("");
  expect(h.api.logs.some((l) => l.event === "inbox_fallback")).toBe(true);
});

test("when the fallback fails too the refusal is the error, with the raw answer kept, and nothing loops", async () => {
  h = await start({
    before: (helper) => {
      helper.replyOnce(INBOX, "inbox-server-error");
      helper.replyOnce(LIST, "inbox-server-error");
    },
  });
  expect(h.helper.fetches(INBOX)).toHaveLength(1);
  expect(h.helper.fetches(LIST)).toHaveLength(1);
  expect(h.instagram.state.readAt).toBe(0);
  expect(h.instagram.lastError).toContain(
    "Instagram refused PolarisDirectInboxQuery: Query Error (1675030 at get_slide_mailbox_for_iris_subscription).",
  );
  expect(h.instagram.lastError).toContain("The raw answer is in");
  // The next status read asks the inbox query again, once more.
  await h.clock.advance(15 * MIN, h.settle);
  expect(h.helper.fetches(INBOX)).toHaveLength(2);
});
