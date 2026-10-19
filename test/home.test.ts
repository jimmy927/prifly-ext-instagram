/**
 * The home page as the only source of the tokens and the sign-in state: parsed from saved HTML
 * (hand-built from the shapes in docs/page-notes.md, invented values) and, end to end, through a fake
 * `helper.fetch`. The plugin never uses a tab.
 */

import { afterEach, expect, test } from "bun:test";
import type { Fetched } from "../helper";
import { bundleUrls, findDocIds, jazoestOf, readHome } from "../parse-html";
import { DOC_NAMES, FALLBACK_DOC_IDS } from "../web";
import { loadHtml } from "./fake-helper";
import { type Harness, MIN, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const STOP = "Stop here and tell the reader; do not retry.";

function page(
  name: string,
  url: string,
  cookies: Record<string, string>,
  html: string = loadHtml(name),
): Fetched {
  return {
    status: 200,
    url,
    body: html,
    bodyBase64: "",
    contentType: "text/html",
    headers: {},
    cookies,
  };
}

const IN = page("signed-in", "https://www.instagram.com/", {
  csrftoken: "csrf-from-cookie",
  ds_user_id: "1001",
});

test("a signed-in page gives fb_dtsg, lsd, device id, rollout hash, csrf, user id and name", () => {
  const home = readHome(IN, DOC_NAMES);
  expect(home).toMatchObject({ state: "signed-in", username: "jimmy_dev", userId: "1001" });
  expect(home.tokens).toEqual({
    fbDtsg: "NAcTestDtsgToken",
    lsd: "AVqTestLsd",
    deviceId: "invented-device-id",
    jazoest: jazoestOf("NAcTestDtsgToken"),
    ajax: "1028000000",
    csrf: "csrf-from-cookie",
    userId: "1001",
    docIds: {},
  });
  expect(jazoestOf("NAcTestDtsgToken")).toBe("21573");
  expect(jazoestOf("")).toBe("");
});

test("without the cookies the user id and csrf token come from the page's own JSON", () => {
  const home = readHome(page("signed-in", "https://www.instagram.com/", {}), DOC_NAMES);
  expect(home.state).toBe("signed-in");
  expect(home.userId).toBe("1001");
  expect(home.tokens?.csrf).toBe("csrf-from-page");
});

test("the other token spellings are read: dtsg object, escaped slashes", () => {
  const html =
    '<script type="application/json">{"dtsg":{"token":"NAcOther\\/Dtsg"},"x":["LSD",[],{"token":"AVqOther"}]}</script>';
  const home = readHome(page("x", "https://www.instagram.com/", { ds_user_id: "7" }, html), []);
  expect(home.tokens).toMatchObject({ fbDtsg: "NAcOther/Dtsg", lsd: "AVqOther", userId: "7" });
});

test("a signed-in page without fb_dtsg or lsd has a user but no tokens", () => {
  const home = readHome(
    page("signed-in", "https://www.instagram.com/", { ds_user_id: "1001" }, "<html></html>"),
    [],
  );
  expect(home).toMatchObject({ state: "signed-in", userId: "1001", tokens: null });
});

test("a redirect to the login page, or no user id at all, is signed out", () => {
  const out = readHome(
    page("signed-out", "https://www.instagram.com/accounts/login/", { csrftoken: "c" }),
    DOC_NAMES,
  );
  expect(out).toEqual({ state: "signed-out", username: "", userId: "", tokens: null });
  // Not redirected but no ds_user_id and no viewer: the same.
  const bare = readHome(page("signed-out", "https://www.instagram.com/", {}), DOC_NAMES);
  expect(bare.state).toBe("signed-out");
  // A ds_user_id cookie left over on the login page does not make it signed in.
  const stale = readHome(
    page("signed-out", "https://www.instagram.com/accounts/login/?next=/", { ds_user_id: "1001" }),
    DOC_NAMES,
  );
  expect(stale.state).toBe("signed-out");
});

test("a redirect to /challenge/, /checkpoint/ or /auth_platform/ is a checkpoint, and so is the interstitial", () => {
  for (const path of ["/challenge/?next=%2F", "/checkpoint/block/", "/auth_platform/x"]) {
    const home = readHome(
      page("checkpoint", `https://www.instagram.com${path}`, { ds_user_id: "1001" }),
      DOC_NAMES,
    );
    expect(home).toEqual({ state: "checkpoint", username: "", userId: "", tokens: null });
  }
  // Rendered in place at "/": the words of the interstitial and no fb_dtsg.
  const inPlace = readHome(
    page("checkpoint", "https://www.instagram.com/", { ds_user_id: "1001" }),
    DOC_NAMES,
  );
  expect(inPlace.state).toBe("checkpoint");
  // The same words on a page with fb_dtsg (a config string of the real app) are not one.
  const app = readHome(
    page(
      "signed-in",
      "https://www.instagram.com/",
      { ds_user_id: "1001" },
      `${IN.body}checkpoint_required`,
    ),
    DOC_NAMES,
  );
  expect(app.state).toBe("signed-in");
});

test("doc ids are found in both of the Relay compiler's shapes, only when they look like ids", () => {
  const operation =
    '__d("IGDThreadDetailQuery_instagramRelayOperation",[],(function(a,b,c,d,e){e.exports="37117700834487999"}))';
  const params =
    'params:{id:"27909866362025854",metadata:{},name:"PolarisDirectInboxQuery",operationKind:"query"}';
  expect(findDocIds(`${operation}\n${params}`, DOC_NAMES)).toEqual({
    IGDThreadDetailQuery: "37117700834487999",
    PolarisDirectInboxQuery: "27909866362025854",
  });
  expect(
    findDocIds('params:{id:"12",metadata:{},name:"PolarisDirectInboxQuery"', DOC_NAMES),
  ).toEqual({});
  // A name already known is not overwritten.
  expect(findDocIds(params, DOC_NAMES, { PolarisDirectInboxQuery: "27262915580099999" })).toEqual({
    PolarisDirectInboxQuery: "27262915580099999",
  });
});

test("only Instagram CDN scripts are named as bundles, once each, no more than the limit", () => {
  expect(bundleUrls(IN.body)).toEqual([
    "https://static.cdninstagram.com/rsrc.php/v4/ia/r/aaaa1111.js",
    "https://static.cdninstagram.com/rsrc.php/v4/ia/r/bbbb2222.js?v=2&x=1",
  ]);
  expect(bundleUrls(IN.body, 1)).toHaveLength(1);
  expect(bundleUrls('<script src="https://evil.example/x.js"></script>')).toEqual([]);
});

test("end to end: the tokens, user id and doc ids come from the fetched page and its bundles", async () => {
  h = await start();
  expect(h.helper.tabUse()).toEqual([]);
  expect(h.instagram.web.userId()).toBe("1001");
  const asked = h.helper.fetches("PolarisDirectInboxQuery")[0];
  expect(asked?.form).toMatchObject({
    fb_dtsg: "NAcTestDtsgToken",
    lsd: "AVqTestLsd",
    jazoest: "21573",
    doc_id: "27909866362025854",
  });
  expect(asked?.headers["x-csrftoken"]).toBe("csrf-from-cookie");
  // The inbox query carries the device id the page showed.
  expect(asked?.form["variables"]).toContain("invented-device-id");
  // Nothing in a bundle named the others: the plugin's own constants stand.
  expect(FALLBACK_DOC_IDS.IGDirectTextSendMutation).toBe("26911679871773184");
});

test("end to end, signed out: the login redirect is said, nothing else is asked, no tab", async () => {
  h = await start({ page: "signed-out" });
  expect(h.instagram.problem()?.kind).toBe("sign-in");
  expect(h.instagram.web.access).toBe("signed-out");
  expect(h.instagram.web.hasTokens()).toBe(false);
  expect(h.helper.requests()).toEqual([]);
  expect(h.helper.fetches("home")).toHaveLength(1);
  expect(h.helper.tabUse()).toEqual([]);
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow("Sign in");
});

test("end to end, checkpoint: it is remembered, stops everything and is said", async () => {
  h = await start({ page: "checkpoint" });
  expect(h.instagram.problem()?.kind).toBe("checkpoint");
  expect(h.instagram.state.checkpoint).toBe(true);
  expect(h.helper.requests()).toEqual([]);
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow(STOP);
  // Stopped means stopped: not even the home page is asked again.
  await h.clock.advance(60 * MIN, h.settle);
  expect(h.helper.fetches("home")).toHaveLength(1);
  expect(h.helper.tabUse()).toEqual([]);
});

const HOME_429 = {
  status: 429,
  url: "https://www.instagram.com/",
  headers: { "content-type": "text/html" },
  body: "Too many requests",
};

test("a 429 on the home page, fetched by a tool, pauses for an hour like any other 429", async () => {
  h = await start({ page: "signed-out" });
  h.helper.replyOnce("home", HOME_429);
  await expect(h.api.callTool("instagram_inbox", {})).rejects.toThrow(STOP);
  expect(h.instagram.problem()?.kind).toBe("paused");
  expect(h.helper.requests()).toEqual([]);
});

test("a 429 on the home page, fetched by the status line, pauses nothing", async () => {
  h = await start({ before: (helper) => helper.replyOnce("home", HOME_429) });
  expect(h.instagram.state.pausedUntil).toBe(0);
  expect(h.instagram.problem()).toBeNull();
  expect(h.api.statuses.at(-1)).toContain("status read skipped (HTTP 429), retrying at");
  expect(h.helper.requests()).toEqual([]);
  expect(await h.api.callTool("instagram_inbox", {})).toContain("3 conversations");
});
