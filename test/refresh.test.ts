/** The page's tokens and doc ids: read once, kept, used, and read again after a stale answer. */

import { afterEach, expect, test } from "bun:test";
import { PAGE_VERSION } from "../parse-html";
import { loadHtml } from "./fake-helper";
import { ADA, type Harness, MIN, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

/** The signed-in page as it is after a deploy: new tokens and a new inbox doc id, inline in the page. */
function freshPage(): string {
  return loadHtml("signed-in")
    .replace("NAcTestDtsgToken", "NAcFreshDtsg")
    .replace("AVqTestLsd", "AVqFreshLsd")
    .replace(
      "</body>",
      '<script>var q={params:{id:"27262915580099999",metadata:{},name:"PolarisDirectInboxQuery",operationKind:"query",text:null}}</script></body>',
    );
}

function form(call: { form: Record<string, string> } | undefined): Record<string, string> {
  if (call === undefined) throw new Error("no call");
  return call.form;
}

test("the tokens are read once and kept across reads", async () => {
  h = await start();
  await h.clock.advance(15 * MIN, h.settle);
  await h.api.callTool("instagram_thread", { id: ADA });
  await h.api.callTool("instagram_posts", {});
  expect(h.helper.fetches("home")).toHaveLength(1);
  expect(h.helper.tabUse()).toEqual([]);
});

test("a request carries the page's tokens and the cookie's csrf token", async () => {
  h = await start();
  const sent = form(h.helper.fetches("PolarisDirectInboxQuery")[0]);
  expect(sent).toMatchObject({
    fb_dtsg: "NAcTestDtsgToken",
    lsd: "AVqTestLsd",
    jazoest: "21573",
    av: "1001",
    doc_id: "27909866362025854",
  });
  const call = h.helper.requests()[0];
  expect(call?.headers["x-csrftoken"]).toBe("csrf-from-cookie");
  expect(call?.headers["x-fb-lsd"]).toBe("AVqTestLsd");
  // The cookies come back with the fetch, by name; the jar is never read in bulk.
  expect(call?.options["cookies"]).toEqual(["csrftoken", "ds_user_id"]);
  // The csrf token is the cookie's, which comes back with every fetch.
  await h.api.callTool("instagram_posts", {});
  expect(h.helper.fetches("feed.user")[0]?.headers["x-csrftoken"]).toBe("csrf-from-cookie");
});

test("doc ids the page's bundles hold are used; the others fall back to the constants", async () => {
  h = await start();
  expect(form(h.helper.fetches("PolarisDirectInboxQuery")[0])["doc_id"]).toBe("27909866362025854");
  await h.api.callTool("instagram_thread", { id: ADA });
  expect(form(h.helper.fetches("IGDThreadDetailQuery")[0])["doc_id"]).toBe("37117700834487999");
  // No bundle names this one: the constant is used.
  const older = h.helper.fetches("IGDMessageListOffMsysQuery")[0];
  if (older !== undefined) expect(older.form["doc_id"]).toBe("27502152406082940");
});

test("a bundle that cannot be fetched leaves the fallbacks, and the read goes on", async () => {
  h = await start({
    before: (helper) =>
      helper.replyOnce("bundle:aaaa1111.js", { status: 404, url: "", headers: {}, body: "" }),
  });
  expect(h.instagram.problem()).toBeNull();
  expect(h.instagram.state.readAt).toBeGreaterThan(0);
  await h.api.callTool("instagram_thread", { id: ADA });
  expect(form(h.helper.fetches("IGDThreadDetailQuery")[0])["doc_id"]).toBe("37117700834487428");
});

test("a stale doc id reads the page again once and asks again with the new ones", async () => {
  h = await start({
    before: (helper) => {
      helper.replyOnce("PolarisDirectInboxQuery", "stale-doc");
      helper.htmlOnce(loadHtml("signed-in"));
      helper.htmlOnce(freshPage());
    },
  });
  const asked = h.helper.fetches("PolarisDirectInboxQuery");
  expect(asked.map((c) => c.form["doc_id"])).toEqual(["27909866362025854", "27262915580099999"]);
  expect(asked[1]?.form["fb_dtsg"]).toBe("NAcFreshDtsg");
  expect(h.helper.fetches("home")).toHaveLength(2);
  expect(h.instagram.state.threads).toHaveLength(3);
  expect(h.instagram.problem()).toBeNull();
  expect(h.api.logs.some((l) => l.event === "doc_stale")).toBe(true);
  // Healed: the new ones are kept for the next reads.
  await h.clock.advance(15 * MIN, h.settle);
  expect(h.helper.fetches("home")).toHaveLength(2);
  expect(h.helper.fetches("PolarisDirectInboxQuery")[2]?.form["doc_id"]).toBe("27262915580099999");
});

test("if the doc id is still stale after the refresh it says so and does not loop", async () => {
  h = await start({
    before: (helper) => {
      helper.replyOnce("PolarisDirectInboxQuery", "stale-doc");
      helper.replyOnce("PolarisDirectInboxQuery", "stale-doc");
    },
  });
  expect(h.helper.fetches("PolarisDirectInboxQuery")).toHaveLength(2);
  expect(h.instagram.lastError).toContain("doc-stale");
  expect(h.instagram.state.readAt).toBe(0);
  // The next status read starts from the page again.
  await h.clock.advance(15 * MIN, h.settle);
  expect(h.helper.fetches("home")).toHaveLength(3);
  expect(h.instagram.state.readAt).toBeGreaterThan(0);
});

test("tokens the page cannot give are an unreadable answer, not a crash", async () => {
  h = await start({
    before: (helper) => helper.html(loadHtml("signed-in").replace("DTSGInitialData", "Gone")),
  });
  expect(h.helper.requests()).toEqual([]);
  expect(h.instagram.lastError).toContain("tokens this plugin cannot read");
  expect(h.instagram.state.readAt).toBe(0);
});

test("a reply that is not in a shape the plugin knows is unreadable, and names the page version", async () => {
  h = await start({
    before: (helper) =>
      helper.replyOnce("PolarisDirectInboxQuery", {
        status: 200,
        url: "https://www.instagram.com/api/graphql",
        headers: { "content-type": "application/json" },
        body: { data: { something_new: {} } },
      }),
  });
  expect(h.instagram.lastError).toContain("not in a shape this plugin can read");
  expect(h.instagram.lastError).toContain(PAGE_VERSION);
  expect(h.instagram.state.readAt).toBe(0);
});

test("a lost answer to a read is sent again by the Helper, not by the plugin", async () => {
  h = await start();
  const call = h.helper.fetches("PolarisDirectInboxQuery")[0];
  expect(call?.options["retry"]).toBe("safe");
});
