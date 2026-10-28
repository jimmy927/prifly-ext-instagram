/**
 * The requests instagram.com's own web client sends, as recipes: what to ask for, how to read the
 * answer, and how to tell what a reply means (`classify`). Nothing here sends anything: `session.ts`
 * does that through `helper.ts`.
 *
 * GraphQL (the DMs) is `POST /api/graphql`, form-urlencoded, with the page's `fb_dtsg`, `lsd` and
 * `jazoest`; REST (posts, comments, profiles) is `GET /api/v1/...`. The writes other than the DM send
 * (comment reply, photo upload and configure, any API call) are in `web-write.ts`. The doc ids below
 * are only the fallback for when the page and its bundles gave no current ones (`parse-html.ts`). Most of it is UNVERIFIED against a live Instagram: see docs/page-notes.md.
 */

import type { HelperFetchRequest } from "@prifly/extension-api";
import type { Fetched } from "./helper";
import type {
  Comment,
  Comments,
  Folder,
  Inbox,
  Me,
  Person,
  Posts,
  Sent,
  ThreadPage,
} from "./parse";
import { parseBody } from "./parse";
import { parseInbox, parseSent, parseThread } from "./parse-dm";
import { parseChildComments, parseComments, parsePosts, parseProfile } from "./parse-rest";

export const ORIGIN = "https://www.instagram.com";
export const APP_ID = "936619743392459";
export const ASBD_ID = "359341";

export type DocName =
  | "PolarisDirectInboxQuery"
  | "IGDThreadListOffMsysPaginationQuery"
  | "IGDThreadDetailQuery"
  | "IGDMessageListOffMsysQuery"
  | "IGDirectTextSendMutation";

/** The doc ids of 2026-10, which rotate; the fetched page and its bundles give the current ones. */
export const FALLBACK_DOC_IDS: Record<DocName, string> = {
  PolarisDirectInboxQuery: "27262915580045003",
  IGDThreadListOffMsysPaginationQuery: "27712934271665380",
  IGDThreadDetailQuery: "37117700834487428",
  IGDMessageListOffMsysQuery: "27502152406082940",
  IGDirectTextSendMutation: "26911679871773184",
};

export const DOC_NAMES = Object.keys(FALLBACK_DOC_IDS) as DocName[];

/** What a request needs of the page and the cookies. */
export type Creds = {
  csrf: string;
  userId: string;
  /** The signed-in user's name, as the home page showed it; "" when it did not. */
  username: string;
  fbDtsg: string;
  lsd: string;
  /** The page's MQTT web device id; "" when the page did not show one. */
  deviceId: string;
  jazoest: string;
  /** The page's `InstagramWebPushInfo.rollout_hash`, sent as `x-instagram-ajax`; "" when unread. */
  ajax: string;
  docIds: Record<string, string>;
};

export type Recipe<T> = {
  /** For logs and the fake Helper: the friendly name of a GraphQL call, else the REST route. */
  name: string;
  /** A read can be sent again when the browser's answer is lost; a write never is. */
  retry: "safe" | "never";
  build(creds: Creds): HelperFetchRequest;
  parse(body: unknown): T | null;
  /** Reads the whole answer instead of `parse`: for `instagram_api`, which hands back any body. */
  parseReply?(reply: Fetched): T | null;
  /** An HTTP error or a GraphQL error is an answer to hand back, not a failure (`instagram_api`). */
  anyStatus?: boolean;
};

export function restHeaders(csrf: string): Record<string, string> {
  return {
    accept: "*/*",
    "x-ig-app-id": APP_ID,
    "x-csrftoken": csrf,
    "x-ig-www-claim": "0",
    "x-asbd-id": ASBD_ID,
    "x-requested-with": "XMLHttpRequest",
  };
}

/** What the web client adds to a REST call that changes something (`PolarisInstajax.getHeaders`). */
export function writeHeaders(creds: Creds): Record<string, string> {
  return { ...restHeaders(creds.csrf), "x-instagram-ajax": creds.ajax || "1" };
}

function rest<T>(name: string, path: string, parse: (body: unknown) => T | null): Recipe<T> {
  return {
    name,
    retry: "safe",
    parse,
    build: (creds) => ({
      url: `${ORIGIN}${path}`,
      method: "GET",
      headers: restHeaders(creds.csrf),
      origin: `${ORIGIN}/`,
      referer: `${ORIGIN}/`,
    }),
  };
}

function graphql<T>(
  name: DocName,
  variables: Record<string, unknown> | ((creds: Creds) => Record<string, unknown>),
  parse: (body: unknown) => T | null,
  retry: "safe" | "never",
): Recipe<T> {
  return {
    name,
    retry,
    parse,
    build: (creds) => {
      const form = new URLSearchParams({
        av: creds.userId,
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: name,
        server_timestamps: "true",
        variables: JSON.stringify(typeof variables === "function" ? variables(creds) : variables),
        doc_id: creds.docIds[name] ?? FALLBACK_DOC_IDS[name],
        fb_dtsg: creds.fbDtsg,
        jazoest: creds.jazoest,
        lsd: creds.lsd,
      });
      return {
        url: `${ORIGIN}/api/graphql`,
        method: "POST",
        headers: {
          accept: "*/*",
          "content-type": "application/x-www-form-urlencoded",
          "x-csrftoken": creds.csrf,
          "x-ig-app-id": APP_ID,
          "x-fb-lsd": creds.lsd,
          "x-fb-friendly-name": name,
          "x-asbd-id": ASBD_ID,
        },
        body: form.toString(),
        origin: `${ORIGIN}/`,
        referer: `${ORIGIN}/`,
      };
    },
  };
}

/**
 * A profile with its follower, following and post counts, by username:
 * `GET /api/v1/users/web_profile_info/?username=<name>` (what the web client asks for a profile page).
 */
export function profile(username: string): Recipe<Me> {
  return rest(
    "users.web_profile_info",
    `/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
    parseProfile,
  );
}

/** One page of the user's posts: `GET /api/v1/feed/user/<id>/?count=12&max_id=`. */
export function posts(userId: string, maxId = ""): Recipe<Posts> {
  const query = `count=12&max_id=${encodeURIComponent(maxId)}`;
  return rest("feed.user", `/api/v1/feed/user/${encodeURIComponent(userId)}/?${query}`, parsePosts);
}

/** One page of a media item's comments: `GET /api/v1/media/<id>/comments/?min_id=`. */
export function comments(mediaId: string, minId = ""): Recipe<Comments> {
  const path = `/api/v1/media/${encodeURIComponent(mediaId)}/comments/?min_id=${encodeURIComponent(minId)}`;
  return rest("media.comments", path, parseComments);
}

/** The replies under one comment: `GET /api/v1/media/<id>/comments/<pk>/child_comments/`. */
export function childComments(mediaId: string, pk: string): Recipe<Comment[]> {
  const path = `/api/v1/media/${encodeURIComponent(mediaId)}/comments/${encodeURIComponent(pk)}/child_comments/`;
  return rest("media.child_comments", path, parseChildComments);
}

const RELAY_PROVIDERS = {
  __relay_internal__pv__IGDPinnedThreadsRenderEnabledGKrelayprovider: true,
  __relay_internal__pv__IGDMaxUnreadMessagesCountrelayprovider: 5,
  __relay_internal__pv__PolarisAIGMAccountLabelEnabledrelayprovider: false,
  __relay_internal__pv__IGDThreadListActionsEnabledGKrelayprovider: true,
};

/**
 * The inbox. No cursor: the first page (`PolarisDirectInboxQuery`). With one, or for the requests
 * folder, `IGDThreadListOffMsysPaginationQuery`, which needs the viewer's messaging id.
 */
export function inbox(
  cursor?: string,
  options: { folder?: Folder; viewerFbid?: string } = {},
): Recipe<Inbox> {
  const folder = options.folder ?? "primary";
  if (cursor === undefined && folder === "primary") {
    return graphql(
      "PolarisDirectInboxQuery",
      (creds) => ({
        device_id_for_iris_subscription: creds.deviceId,
        __relay_internal__pv__IGDIsProfessionalAccountGKrelayprovider: false,
        ...RELAY_PROVIDERS,
      }),
      (body) => parseInbox(body, "primary"),
      "safe",
    );
  }
  return graphql(
    "IGDThreadListOffMsysPaginationQuery",
    {
      count: 20,
      cursor: cursor ?? "",
      folder: folder === "requests" ? "pending" : "",
      newer_than_timestamp_ms: null,
      id: options.viewerFbid ?? "",
      ...RELAY_PROVIDERS,
    },
    (body) => parseInbox(body, folder),
    "safe",
  );
}

/**
 * A thread. No cursor: its newest messages (`IGDThreadDetailQuery`). With one (the last reply's
 * `end_cursor`): the next 20 older ones (`IGDMessageListOffMsysQuery`, `after` / `first`; `before` /
 * `last` would ask for newer messages).
 */
export function thread(
  id: string,
  cursor?: string,
  viewerFbid = "",
  people?: Record<string, Person>,
): Recipe<ThreadPage> {
  if (cursor === undefined) {
    return graphql(
      "IGDThreadDetailQuery",
      {
        min_uq_seq_id: null,
        thread_fbid: id,
        __relay_internal__pv__IGDEnableOffMsysChatThemesQErelayprovider: false,
        __relay_internal__pv__IGDInitialMessagePageCountrelayprovider: 20,
        __relay_internal__pv__PolarisAIGMAccountLabelEnabledrelayprovider: false,
      },
      (body) => parseThread(body, viewerFbid, people),
      "safe",
    );
  }
  return graphql(
    "IGDMessageListOffMsysQuery",
    {
      after: cursor,
      before: null,
      first: 20,
      last: null,
      newer_than_message_id: null,
      older_than_message_id: null,
      id,
      __relay_internal__pv__IGDInitialMessagePageCountrelayprovider: 20,
    },
    (body) => parseThread(body, viewerFbid, people),
    "safe",
  );
}

/**
 * Sends a text. As the web client does: the thread's long id when there is one, else the recipients.
 * Never sent again when the answer is lost.
 */
export function send(
  threadId: string,
  recipientIds: string[],
  text: string,
  offlineId: string,
): Recipe<Sent> {
  const variables = {
    ig_thread_igid: threadId === "" ? null : threadId,
    offline_threading_id: offlineId,
    recipient_igids: threadId === "" ? recipientIds : null,
    replied_to_client_context: null,
    replied_to_item_id: null,
    reply_to_message_id: null,
    sampled: null,
    text: { sensitive_string_value: text },
    mentions: [],
    mentioned_user_ids: [],
    commands: [],
    send_attribution: "igd_web_chat_tab:in_thread",
  };
  return graphql("IGDirectTextSendMutation", variables, parseSent, "never");
}

// ---------------------------------------------------------------------------------------------
// What a reply means.

export type Classification =
  | "ok"
  | "signed-out"
  | "checkpoint"
  | "action-block"
  | "rate-limited"
  | "doc-stale"
  | "server-error"
  | "failed";

export type Reply = { status: number; url: string; body: string };

export const CHECKPOINT_PATH = /\/(challenge|checkpoint|auth_platform)(\/|$|\?)/;
export const LOGIN_PATH = /\/accounts\/login/;
/** "Please confirm it's you", said as the answer's own message (never matched in a DM's text). */
const CONFIRM_YOU = /confirm (that )?it(['’]s| is) you/i;
const STALE =
  /persisted[ _]?query|PersistedQueryNotFound|doc[ _]?id[^"]{0,60}(not found|invalid|unknown)|document[^"]{0,40}not found|1357004/i;

export function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** The `message` at the top of a JSON answer, where Instagram says what it refused; "" otherwise. */
function topMessage(body: string): string {
  const message = plain(parseBody(body))?.["message"];
  return typeof message === "string" ? message : "";
}

/** Says what a reply means, from its status, final URL and body. */
export function classify(reply: Reply): Classification {
  if (reply.status === 429) return "rate-limited";
  const path = pathOf(reply.url);
  const body = reply.body;
  if (
    CHECKPOINT_PATH.test(path) ||
    /checkpoint_required|challenge_required/.test(body) ||
    CONFIRM_YOU.test(topMessage(body))
  ) {
    return "checkpoint";
  }
  if (LOGIN_PATH.test(path) || /login_required/.test(body)) return "signed-out";
  if (/feedback_required/.test(body)) return "action-block";
  if (/"errors?"/.test(body) && STALE.test(body)) return "doc-stale";
  const refused = graphqlError(body);
  if (refused !== null) return refused.requiresReauth ? "signed-out" : "server-error";
  return reply.status >= 400 ? "failed" : "ok";
}

/** The first error of a GraphQL answer that has `errors` and nothing usable in `data`. */
export type GraphqlError = {
  summary: string;
  code: string;
  path: string;
  message: string;
  requiresReauth: boolean;
};

function plain(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** Null unless the body is a GraphQL answer with an `errors` array and no usable data. */
export function graphqlError(body: string): GraphqlError | null {
  const json = plain(parseBody(body));
  const errors = json?.["errors"];
  if (json === null || !Array.isArray(errors) || errors.length === 0) return null;
  const data = plain(json["data"]);
  if (data !== null && Object.values(data).some((value) => value !== null && value !== undefined)) {
    return null;
  }
  const first = plain(errors[0]) ?? {};
  const path = Array.isArray(first["path"]) ? first["path"].map(text).join(".") : "";
  return {
    summary: text(first["summary"]),
    code: text(first["code"]),
    path,
    message: text(first["message"]),
    requiresReauth: first["requires_reauth"] === true,
  };
}

/** "Instagram refused PolarisDirectInboxQuery: Query Error (1675030 at get_slide_mailbox_...)". */
export function refusedMessage(name: string, error: GraphqlError): string {
  const what = error.summary || error.message.slice(0, 80) || "an error";
  const where = [error.code, error.path === "" ? "" : `at ${error.path}`].filter(Boolean).join(" ");
  return `Instagram refused ${name}: ${what}${where === "" ? "" : ` (${where})`}`;
}
