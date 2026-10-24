import { expect, test } from "bun:test";
import * as recipes from "../web";
import {
  type Classification,
  type Creds,
  classify,
  FALLBACK_DOC_IDS,
  type GraphqlError,
  graphqlError,
  refusedMessage,
} from "../web";
import { loadReply } from "./fake-helper";

function fromFixture(name: string): Classification {
  const recorded = loadReply(name);
  const body = typeof recorded.body === "string" ? recorded.body : JSON.stringify(recorded.body);
  return classify({ status: recorded.status, url: recorded.url, body });
}

const CREDS: Creds = {
  csrf: "csrf-1",
  userId: "1001",
  username: "jimmy_dev",
  fbDtsg: "dtsg-1",
  lsd: "lsd-1",
  deviceId: "device-1",
  jazoest: "2999",
  ajax: "1028000000",
  docIds: {},
};

test("classify tells every kind of answer apart", () => {
  expect(fromFixture("inbox")).toBe("ok");
  expect(fromFixture("posts")).toBe("ok");
  expect(fromFixture("rate-limited")).toBe("rate-limited");
  expect(fromFixture("feedback-required")).toBe("action-block");
  expect(fromFixture("checkpoint-required")).toBe("checkpoint");
  expect(fromFixture("stale-doc")).toBe("doc-stale");
  expect(fromFixture("signed-out")).toBe("signed-out");
  expect(fromFixture("inbox-server-error")).toBe("server-error");
});

test("a GraphQL error with no data is said as what Instagram said", () => {
  const body = JSON.stringify(loadReply("inbox-server-error").body);
  const error = graphqlError(body);
  expect(error).toMatchObject({
    summary: "Query Error",
    code: "1675030",
    path: "get_slide_mailbox_for_iris_subscription",
    requiresReauth: false,
  });
  expect(refusedMessage("PolarisDirectInboxQuery", error as GraphqlError)).toBe(
    "Instagram refused PolarisDirectInboxQuery: Query Error (1675030 at get_slide_mailbox_for_iris_subscription)",
  );
  const api = "https://www.instagram.com/api/graphql";
  const reauth = body.replace('"requires_reauth":false', '"requires_reauth":true');
  expect(classify({ status: 200, url: api, body: reauth })).toBe("signed-out");
  // Errors beside usable data are not a refusal; a doc-not-found stays doc-stale.
  const partial = '{"data":{"x":{"id":"1"}},"errors":[{"summary":"Partial"}]}';
  expect(classify({ status: 200, url: api, body: partial })).toBe("ok");
  const stale = JSON.stringify(loadReply("stale-doc").body);
  expect(classify({ status: 200, url: api, body: stale })).toBe("doc-stale");
});

test("the inbox query sends the page's device id", () => {
  const variables = (deviceId: string) =>
    JSON.parse(
      new URLSearchParams(recipes.inbox().build({ ...CREDS, deviceId }).body).get("variables") ??
        "",
    );
  expect(variables("device-1")).toMatchObject({ device_id_for_iris_subscription: "device-1" });
  expect(variables("")).toMatchObject({ device_id_for_iris_subscription: "" });
});

test("classify reads the address and the body, not only the status", () => {
  const ok = { status: 200, body: "{}" };
  const at = (url: string, extra = {}) => classify({ ...ok, url, ...extra });
  const api = "https://www.instagram.com/api/graphql";
  expect(at("https://www.instagram.com/accounts/login/?next=/")).toBe("signed-out");
  expect(at(api, { status: 403, body: '{"message":"login_required","status":"fail"}' })).toBe(
    "signed-out",
  );
  for (const path of ["/challenge/", "/checkpoint/", "/auth_platform/", "/challenge/action/x"]) {
    expect(at(`https://www.instagram.com${path}`)).toBe("checkpoint");
  }
  expect(at(api, { status: 400, body: '{"message":"challenge_required"}' })).toBe("checkpoint");
  expect(
    at(api, { status: 400, body: '{"message":"Please confirm it\'s you","status":"fail"}' }),
  ).toBe("checkpoint");
  // Only the answer's own message counts: a DM saying the words is not a checkpoint.
  expect(at(api, { body: '{"data":{"text":"please confirm it is you"}}' })).toBe("ok");
  expect(at(api, { status: 429, body: "" })).toBe("rate-limited");
  expect(at(api, { body: '{"errors":[{"message":"PersistedQueryNotFound"}]}' })).toBe("doc-stale");
  expect(at(api, { body: '{"error":1357004,"errorSummary":"Please reload"}' })).toBe("doc-stale");
  expect(at(api, { status: 500, body: "oops" })).toBe("failed");
  // A DM that merely says these words is not an error.
  expect(at(api, { body: '{"data":{"text":"my persisted query was not found"}}' })).toBe("ok");
});

test("a GraphQL recipe is the form the web client posts", () => {
  const request = recipes.inbox().build({ ...CREDS, docIds: {} });
  expect(request.method).toBe("POST");
  expect(request.url).toBe("https://www.instagram.com/api/graphql");
  const form = new URLSearchParams(request.body);
  expect(Object.fromEntries(form)).toMatchObject({
    doc_id: FALLBACK_DOC_IDS.PolarisDirectInboxQuery,
    fb_api_req_friendly_name: "PolarisDirectInboxQuery",
    fb_api_caller_class: "RelayModern",
    server_timestamps: "true",
    fb_dtsg: "dtsg-1",
    lsd: "lsd-1",
    jazoest: "2999",
    av: "1001",
  });
  expect(JSON.parse(form.get("variables") ?? "")).toMatchObject({
    __relay_internal__pv__IGDMaxUnreadMessagesCountrelayprovider: 5,
  });
  expect(request.headers).toEqual({
    accept: "*/*",
    "content-type": "application/x-www-form-urlencoded",
    "x-csrftoken": "csrf-1",
    "x-ig-app-id": "936619743392459",
    "x-fb-lsd": "lsd-1",
    "x-fb-friendly-name": "PolarisDirectInboxQuery",
    "x-asbd-id": "359341",
  });
  expect(request.origin).toBe("https://www.instagram.com/");
  expect(request.referer).toBe("https://www.instagram.com/");
});

test("the page's doc ids win over the constants; the constants are the fallback", () => {
  const docIds = { IGDThreadDetailQuery: "5555555555" };
  const detail = new URLSearchParams(recipes.thread("t1").build({ ...CREDS, docIds }).body);
  expect(detail.get("doc_id")).toBe("5555555555");
  const inbox = new URLSearchParams(recipes.inbox().build({ ...CREDS, docIds }).body);
  expect(inbox.get("doc_id")).toBe("27262915580045003");
  expect(FALLBACK_DOC_IDS).toEqual({
    PolarisDirectInboxQuery: "27262915580045003",
    IGDThreadListOffMsysPaginationQuery: "27712934271665380",
    IGDThreadDetailQuery: "37117700834487428",
    IGDMessageListOffMsysQuery: "27502152406082940",
    IGDirectTextSendMutation: "26911679871773184",
  });
});

test("inbox, pagination and older messages use their own queries", () => {
  const friendly = (recipe: { build(c: Creds): { body?: string | undefined } }) =>
    new URLSearchParams(recipe.build(CREDS).body).get("fb_api_req_friendly_name");
  expect(friendly(recipes.inbox())).toBe("PolarisDirectInboxQuery");
  expect(friendly(recipes.inbox("cursor-2"))).toBe("IGDThreadListOffMsysPaginationQuery");
  expect(friendly(recipes.inbox("", { folder: "requests", viewerFbid: "9" }))).toBe(
    "IGDThreadListOffMsysPaginationQuery",
  );
  expect(friendly(recipes.thread("t1"))).toBe("IGDThreadDetailQuery");
  expect(friendly(recipes.thread("t1", "older"))).toBe("IGDMessageListOffMsysQuery");
  const page = new URLSearchParams(
    recipes.inbox("", { folder: "requests", viewerFbid: "9" }).build(CREDS).body,
  );
  expect(JSON.parse(page.get("variables") ?? "")).toMatchObject({
    folder: "pending",
    id: "9",
    cursor: "",
  });
  const older = new URLSearchParams(recipes.thread("t1", "older").build(CREDS).body);
  expect(JSON.parse(older.get("variables") ?? "")).toMatchObject({
    after: "older",
    first: 20,
    before: null,
    last: null,
    id: "t1",
  });
});

test("a send names the thread, carries the text in a sensitive string and is never sent again", () => {
  const recipe = recipes.send("T1", ["2002"], "Hello there", "7000000000000001");
  expect(recipe.retry).toBe("never");
  const form = new URLSearchParams(recipe.build(CREDS).body);
  expect(form.get("fb_api_req_friendly_name")).toBe("IGDirectTextSendMutation");
  expect(form.get("doc_id")).toBe("26911679871773184");
  expect(JSON.parse(form.get("variables") ?? "")).toMatchObject({
    ig_thread_igid: "T1",
    offline_threading_id: "7000000000000001",
    recipient_igids: null,
    text: { sensitive_string_value: "Hello there" },
  });
  const byUser = new URLSearchParams(recipes.send("", ["2002"], "Hi", "1").build(CREDS).body);
  expect(JSON.parse(byUser.get("variables") ?? "")).toMatchObject({
    ig_thread_igid: null,
    recipient_igids: ["2002"],
  });
});

test("the REST recipes ask for the web client's routes with its headers", () => {
  const get = (recipe: { build(c: Creds): { url: string } }) => recipe.build(CREDS).url;
  const base = "https://www.instagram.com/api/v1";
  expect(get(recipes.profile("jimmy_dev"))).toBe(
    `${base}/users/web_profile_info/?username=jimmy_dev`,
  );
  expect(get(recipes.posts("1001"))).toBe(`${base}/feed/user/1001/?count=12&max_id=`);
  expect(get(recipes.posts("1001", "abc"))).toBe(`${base}/feed/user/1001/?count=12&max_id=abc`);
  expect(get(recipes.comments("55"))).toBe(`${base}/media/55/comments/?min_id=`);
  expect(get(recipes.comments("55", "m1"))).toBe(`${base}/media/55/comments/?min_id=m1`);
  expect(get(recipes.childComments("55", "66"))).toBe(
    `${base}/media/55/comments/66/child_comments/`,
  );
  const request = recipes.posts("1001").build(CREDS);
  expect(request.method).toBe("GET");
  expect(request.headers).toMatchObject({
    "x-ig-app-id": "936619743392459",
    "x-csrftoken": "csrf-1",
    "x-ig-www-claim": "0",
    "x-asbd-id": "359341",
    "x-requested-with": "XMLHttpRequest",
  });
  expect(request.referer).toBe("https://www.instagram.com/");
  expect(recipes.posts("1001").retry).toBe("safe");
});
