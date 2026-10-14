/**
 * The code strings `page.ts` makes, run against a plain-object stand-in for the tab: the string sees
 * `window` and `document` as its globals. Nothing here is a browser.
 */

import { expect, test } from "bun:test";
import { PAGE_VERSION, probeCode, tokensCode } from "../page";
import type { PageDocument, PageWindow } from "../page-fns";

type Page = {
  path?: string;
  cookie?: string;
  scripts?: string[];
  modules?: Record<string, unknown>;
  noRequire?: boolean;
};

function env(page: Page): { win: PageWindow; doc: PageDocument } {
  const modules = page.modules ?? {};
  const win: PageWindow = {
    location: { pathname: page.path ?? "/" },
    ...(page.noRequire === true
      ? {}
      : {
          require: (name: string) => {
            if (!(name in modules)) throw new Error(`Requiring unknown module "${name}"`);
            return modules[name];
          },
        }),
  };
  const scripts = (page.scripts ?? []).map((textContent) => ({ textContent }));
  const doc: PageDocument = { cookie: page.cookie ?? "", querySelectorAll: () => scripts };
  return { win, doc };
}

async function run(code: string, page: Page): Promise<Record<string, unknown>> {
  const { win, doc } = env(page);
  const evaluate = new Function("window", "document", `return (${code});`);
  return (await evaluate(win, doc)) as Record<string, unknown>;
}

const SIGNED_IN = "csrftoken=csrf%2Fone; mid=x; ds_user_id=1001";

test("every string starts with a comment naming its kind and the page version", () => {
  expect(probeCode().startsWith(`/* instagram:probe ${PAGE_VERSION} */`)).toBe(true);
  expect(tokensCode().startsWith(`/* instagram:tokens ${PAGE_VERSION} */`)).toBe(true);
});

test("the probe says signed-in when ds_user_id is there, and reads the user's name when it can", async () => {
  const named = await run(probeCode(), {
    cookie: SIGNED_IN,
    modules: { PolarisViewer: { getViewer: () => ({ username: "jimmy_dev" }) } },
  });
  expect(named).toEqual({
    version: PAGE_VERSION,
    state: "signed-in",
    username: "jimmy_dev",
    userId: "1001",
  });
  const scanned = await run(probeCode(), {
    cookie: SIGNED_IN,
    noRequire: true,
    scripts: ['{"viewer":{"id":"1001","username":"jimmy_dev","x":1}}'],
  });
  expect(scanned).toMatchObject({ state: "signed-in", username: "jimmy_dev" });
  const nameless = await run(probeCode(), { cookie: SIGNED_IN, noRequire: true });
  expect(nameless).toMatchObject({ state: "signed-in", username: "" });
});

test("the probe says signed-out on the login page or without ds_user_id, checkpoint on a challenge", async () => {
  expect(await run(probeCode(), { path: "/accounts/login/", cookie: SIGNED_IN })).toMatchObject({
    state: "signed-out",
  });
  expect(await run(probeCode(), { cookie: "csrftoken=x" })).toMatchObject({ state: "signed-out" });
  for (const path of ["/challenge/", "/checkpoint/x", "/auth_platform/codeentry/"]) {
    expect(await run(probeCode(), { path, cookie: SIGNED_IN })).toMatchObject({
      state: "checkpoint",
    });
  }
});

test("the tokens come from the page's modules, with jazoest computed from fb_dtsg", async () => {
  const out = await run(tokensCode(), {
    cookie: SIGNED_IN,
    modules: {
      DTSGInitialData: { token: "ab" },
      LSD: { token: "lsd-token" },
      PolarisDirectInboxQuery$Parameters: { params: { id: "27262915580099999" } },
      IGDThreadDetailQuery$Parameters: { params: { id: 37117700834400000 } },
    },
  });
  // "a" is 97 and "b" is 98: jazoest is "2" followed by the sum, 195.
  expect(out).toMatchObject({
    version: PAGE_VERSION,
    fb_dtsg: "ab",
    lsd: "lsd-token",
    jazoest: "2195",
    csrf: "csrf/one",
    userId: "1001",
  });
  expect(out["docIds"]).toEqual({
    PolarisDirectInboxQuery: "27262915580099999",
    IGDThreadDetailQuery: "37117700834400000",
  });
});

test("without window.require the tokens are found in the page's inline JSON", async () => {
  const out = await run(tokensCode(), {
    cookie: SIGNED_IN,
    noRequire: true,
    scripts: [
      '{"define":[["DTSGInitialData",[],{"token":"scanned-dtsg"},258],["LSD",[],{"token":"scanned-lsd"},323]]}',
    ],
  });
  expect(out).toMatchObject({ fb_dtsg: "scanned-dtsg", lsd: "scanned-lsd", docIds: {} });
  expect(String(out["jazoest"]).startsWith("2")).toBe(true);
});

const DEVICE =
  '{"define":[["MqttWebDeviceID",[],{"clientId":"mqtt-device"},1],["IGDMqttWebDeviceID",[],{"clientId":"igd-device"},2]]}';

test("the device id comes from the page's modules, the Instagram one first", async () => {
  const both = await run(tokensCode(), {
    cookie: SIGNED_IN,
    modules: { IGDMqttWebDeviceID: { clientId: "igd-device" }, MqttWebDeviceID: { clientId: "m" } },
  });
  expect(both).toMatchObject({ deviceId: "igd-device" });
  const plain = await run(tokensCode(), {
    cookie: SIGNED_IN,
    modules: { MqttWebDeviceID: { clientId: "mqtt-device" } },
  });
  expect(plain).toMatchObject({ deviceId: "mqtt-device" });
});

test("without window.require the device id is found in the inline config, the Instagram one first", async () => {
  const both = await run(tokensCode(), { cookie: SIGNED_IN, noRequire: true, scripts: [DEVICE] });
  expect(both).toMatchObject({ deviceId: "igd-device" });
  const plain = await run(tokensCode(), {
    cookie: SIGNED_IN,
    noRequire: true,
    scripts: ['{"define":[["MqttWebDeviceID",[],{"clientId":"mqtt-device"},1]]}'],
  });
  expect(plain).toMatchObject({ deviceId: "mqtt-device" });
});

test("the rollout hash for x-instagram-ajax comes from the module, else the inline config", async () => {
  const module = await run(tokensCode(), {
    cookie: SIGNED_IN,
    modules: { InstagramWebPushInfo: { rollout_hash: "1028123456" } },
  });
  expect(module).toMatchObject({ ajax: "1028123456" });
  const scanned = await run(tokensCode(), {
    cookie: SIGNED_IN,
    noRequire: true,
    scripts: ['{"define":[["InstagramWebPushInfo",[],{"rollout_hash":"1028999999"},1]]}'],
  });
  expect(scanned).toMatchObject({ ajax: "1028999999" });
});

test("tokens that cannot be found come back empty rather than throwing", async () => {
  const out = await run(tokensCode(), { noRequire: true });
  expect(out).toMatchObject({
    fb_dtsg: "",
    lsd: "",
    deviceId: "",
    jazoest: "",
    ajax: "",
    csrf: "",
    userId: "",
    docIds: {},
  });
});
