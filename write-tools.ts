/**
 * The tools that change something on the reader's Instagram: a DM, a reply to a comment, a photo post
 * and any internal API call that is not a GET. Each one checks its arguments, then asks the reader on
 * a confirm card (`api.confirm`) showing exactly what goes out and where, and only on Confirm sends it,
 * once, directly. Where prifly has "confirm-edit" the DM, reply and caption sit on the card as text the
 * reader may edit, and what they confirmed is what goes out. Cancel answers "Not done: you cancelled" and sends nothing. At most one write a
 * minute; a write whose answer was lost is never sent again (`Instagram.write`).
 */

import { basename } from "node:path";
import type { ConfirmSpec, ExtensionApi, ExtensionTool } from "@prifly/extension-api";
import { nameOf, threadUrl } from "./format";
import { type Picture, readPicture } from "./image";
import type { Instagram, WriteOutcome } from "./instagram";
import { whyNot } from "./problem";
import type { Read } from "./session";
import { digits, type Need, text } from "./tools";
import { send as sendRecipe } from "./web";
import {
  commentReply,
  configure,
  type Posted,
  type RawAnswer,
  type RawCall,
  raw,
  rawUrl,
  upload,
  uploadUrl,
} from "./web-write";

/** What a write tool answers when the reader cancelled the card: exactly this. */
export const CANCELLED = "Not done: you cancelled";
export const MAX_DM = 1000;
export const MAX_CAPTION = 2200;
const MAX_ANSWER = 30_000;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** The reader's answer on the card; a prifly without cards gets no writes at all. */
async function confirmed(ig: Instagram, spec: ConfirmSpec): Promise<boolean> {
  const api = ig.api;
  if (api.confirm === undefined) {
    throw new Error(
      "Not done: this prifly cannot show a confirm card (api.confirm), so the Instagram plugin writes nothing. Update prifly.",
    );
  }
  return await api.confirm(spec);
}

/** `api.confirmEdit`, advertised as "confirm-edit": not yet in the published extension-api package. */
type EditableApi = ExtensionApi & {
  confirmEdit?: (spec: ConfirmSpec & { content: string }) => Promise<string | null>;
};

/** What the reader confirmed on a card showing `text`: `null` on Cancel. Where prifly lets them edit it (`edit`, its `content` the text alone), the text as they left it; else the plain `confirm` card (`plain`) and `text` unchanged. */
async function confirmedText(
  ig: Instagram,
  plain: ConfirmSpec,
  edit: ConfirmSpec & { content: string },
  text: string,
): Promise<string | null> {
  const api: EditableApi = ig.api;
  if (api.features?.includes("confirm-edit") === true && api.confirmEdit !== undefined) {
    return await api.confirmEdit(edit);
  }
  return (await confirmed(ig, plain)) ? text : null;
}

/** What goes out after the reader's edit: refused if emptied (unless `emptyOk`) or over `max`; its write key checked again. */
function afterEdit(
  ig: Instagram,
  before: string,
  answer: string,
  what: string,
  max: number,
  key: (text: string) => string,
  emptyOk = false,
): { text: string; key: string; note: string } {
  if (answer === before) return { text: before, key: key(before), note: "" };
  if (!emptyOk && answer.trim() === "") {
    throw new Error(`Not done: the reader emptied the ${what} on the card. Nothing was sent.`);
  }
  if (answer.length > max) {
    throw new Error(
      `Not done: the reader's edited ${what} is longer than ${max} characters. Nothing was sent.`,
    );
  }
  const edited = key(answer);
  ig.mustBeWritable(edited);
  const note = `\nThe reader edited the ${what} on the card before confirming. What went out: ${JSON.stringify(answer)}`;
  return { text: answer, key: edited, note };
}

/** The tool's answer to a write that was confirmed and sent (or not). */
function said<T>(outcome: WriteOutcome<T>, what: string, done: (value: T) => string): string {
  if (outcome.state === "done") return done(outcome.value);
  if (outcome.state === "not-done") {
    const reason = outcome.reason;
    throw new Error(
      reason.startsWith("Not done") ? reason : `Not done: ${reason} Nothing went out.`,
    );
  }
  throw new Error(
    `Instagram's answer was lost, so ${what} may or may not have gone out. Do NOT try it again; ask the reader to look in Instagram. prifly refuses this exact write from now on.`,
  );
}

function optionalText(args: Record<string, unknown>, key: string, max: number): string {
  const value = args[key];
  if (value === undefined) return "";
  if (typeof value !== "string") throw new Error(`${key} must be a string.`);
  if (value.length > max) throw new Error(`${key} is longer than ${max} characters.`);
  return value;
}

function bounded(args: Record<string, unknown>, key: string, max: number): string {
  const value = text(args, key).trim();
  if (value.length > max) throw new Error(`${key} is longer than ${max} characters.`);
  return value;
}

async function sendDm(ig: Instagram, args: Record<string, unknown>): Promise<string> {
  const threadId = text(args, "threadId");
  const body = bounded(args, "text", MAX_DM);
  const row = ig.row(threadId);
  const name = nameOf(row, threadId);
  await ig.beReady();
  ig.mustBeWritable(`send\n${threadId}\n${body}`);
  const head = [
    `Thread: ${threadId} (${threadUrl(threadId)})`,
    "Request: POST https://www.instagram.com/api/graphql (IGDirectTextSendMutation)",
  ];
  const card = {
    title: "Send an Instagram DM",
    summary: `Send this message to ${name} on Instagram.`,
  };
  const answer = await confirmedText(
    ig,
    { ...card, content: `To ${name}:\n\n${body}`, details: [...head, "", body].join("\n") },
    { ...card, content: body, details: head.join("\n") },
    body,
  );
  if (answer === null) return CANCELLED;
  const final = afterEdit(ig, body, answer, "message", MAX_DM, (t) => `send\n${threadId}\n${t}`);
  const outcome = await ig.write(final.key, () =>
    ig.web.call(sendRecipe(threadId, row?.userIds ?? [], final.text, ig.offlineId())),
  );
  return said(outcome, `the DM to ${name}`, (sent) => {
    const id = sent.messageId === "" ? "" : ` (message id ${sent.messageId})`;
    return `Sent to ${name}${id}. Do not send it again.${final.note}`;
  });
}

/** "Your reply mentions @ada.codes." when the reply opens with a mention, as Instagram's own reply does. The plugin does not know who wrote the comment, so it says only what the text shows. */
function mentioned(body: string): string {
  const handle = /^@([A-Za-z0-9._]+)/.exec(body)?.[1];
  return handle === undefined ? "" : `Your reply mentions @${handle}.\n\n`;
}

async function replyToComment(ig: Instagram, args: Record<string, unknown>): Promise<string> {
  const mediaId = digits(args, "mediaId");
  const commentId = digits(args, "commentId");
  const body = bounded(args, "text", MAX_CAPTION);
  const keyOf = (t: string) => `comment\n${mediaId}\n${commentId}\n${t}`;
  await ig.beReady();
  ig.mustBeWritable(keyOf(body));
  const head = [
    `Post: media id ${mediaId}`,
    `Replying to: comment ${commentId}`,
    `Request: POST https://www.instagram.com/api/v1/web/comments/${mediaId}/add/`,
  ];
  const card = {
    title: "Reply to an Instagram comment",
    summary: "Reply publicly to this comment on your Instagram post.",
  };
  const answer = await confirmedText(
    ig,
    {
      ...card,
      content: `${mentioned(body)}Your public reply:\n\n${body}`,
      details: [...head, "", body].join("\n"),
    },
    { ...card, content: body, details: head.join("\n") },
    body,
  );
  if (answer === null) return CANCELLED;
  const final = afterEdit(ig, body, answer, "reply", MAX_CAPTION, keyOf);
  const recipe = commentReply(mediaId, commentId, final.text);
  const outcome = await ig.write(final.key, () => ig.web.call(recipe));
  return said(
    outcome,
    `the reply to comment ${commentId}`,
    (posted) =>
      `Replied to comment ${commentId} on post ${mediaId} (comment id ${posted.id}).${final.note}`,
  );
}

/** Upload, then configure. The upload publishes nothing, so its failure always means no post. */
async function postSteps(
  ig: Instagram,
  picture: Picture,
  uploadId: string,
  caption: string,
): Promise<Read<Posted>> {
  const photo = {
    base64: picture.bytes.toString("base64"),
    length: picture.bytes.length,
    type: picture.type,
    width: picture.width,
    height: picture.height,
  };
  const uploaded = await ig.web.call(upload(photo, uploadId));
  if (!uploaded.ok) {
    const kind =
      uploaded.kind === "checkpoint" || uploaded.kind === "paused" ? uploaded.kind : "failed";
    return {
      ok: false,
      kind,
      message: `The photo upload failed, so nothing was posted: ${uploaded.message}`,
    };
  }
  return await ig.web.call(configure(uploaded.value.uploadId, caption));
}

async function post(ig: Instagram, args: Record<string, unknown>): Promise<string> {
  const path = text(args, "path");
  const caption = optionalText(args, "caption", MAX_CAPTION);
  const picture = await readPicture(path);
  const keyOf = (t: string) => `post\n${path}\n${picture.bytes.length}\n${t}`;
  await ig.beReady();
  ig.mustBeWritable(keyOf(caption));
  const uploadId = String(ig.now());
  const kind = picture.type === "image/png" ? "PNG" : "JPEG";
  const shown = (text: string) => (text === "" ? "(no caption)" : text);
  const tail = [
    "",
    "Requests:",
    `1. POST ${uploadUrl(uploadId)} (the image; publishes nothing)`,
    "2. POST https://www.instagram.com/api/v1/media/configure/ (publishes it with the caption)",
    "",
    "Both requests are unverified against a live Instagram until a first confirmed post.",
  ];
  const head = [
    `Image: ${path}`,
    `  ${kind}, ${picture.width}×${picture.height}, ${Math.ceil(picture.bytes.length / 1024)} KB`,
  ];
  const card = {
    title: "Post a photo on Instagram",
    summary: "Publish this photo as a new post on your Instagram, for your followers to see.",
  };
  const answer = await confirmedText(
    ig,
    {
      ...card,
      content: `Image: ${basename(path)}\n\nCaption:\n${shown(caption)}`,
      details: [...head, "Caption:", shown(caption), ...tail].join("\n"),
    },
    {
      ...card,
      content: caption,
      details: [`Caption: the text on the card, for ${basename(path)}.`, ...head, ...tail].join(
        "\n",
      ),
    },
    caption,
  );
  if (answer === null) return CANCELLED;
  const final = afterEdit(ig, caption, answer, "caption", MAX_CAPTION, keyOf, true);
  const outcome = await ig.write(final.key, () => postSteps(ig, picture, uploadId, final.text));
  return said(outcome, `the post of ${basename(path)}`, (posted) => {
    const where = posted.url === "" ? "" : `${posted.url} `;
    return `Posted: ${where}(media id ${posted.id}). Do not post it again.${final.note}`;
  });
}

function fields(args: Record<string, unknown>, key: string): Record<string, string> | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${key} must be an object of names to values.`);
  }
  const out: Record<string, string> = {};
  for (const [name, each] of Object.entries(value)) {
    if (typeof each !== "string" && typeof each !== "number" && typeof each !== "boolean") {
      throw new Error(`${key}.${name} must be a string, a number or a boolean.`);
    }
    out[name] = String(each);
  }
  return out;
}

/** The arguments of `instagram_api`, checked: a known method and a plain path under `/api/`. */
export function rawCall(args: Record<string, unknown>): RawCall {
  const method = typeof args["method"] === "string" ? args["method"].toUpperCase() : "GET";
  if (!METHODS.includes(method)) throw new Error(`method must be one of ${METHODS.join(", ")}.`);
  const path = text(args, "path");
  // The URL parser resolves `..` and `%2e%2e` segments, so the path it sends is what is checked.
  const sent = new URL(rawUrl({ method, path, query: {} })).pathname;
  const plain = /^\/api\/[A-Za-z0-9_\-./:,%@]*$/.test(path);
  if (!plain || path.includes("..") || path.includes("//") || sent !== path) {
    throw new Error(
      "path must start with /api/ (www.instagram.com/api/...), with no `..` segment, plain or encoded, and the query in `query`, not in the path.",
    );
  }
  const body = args["body"] === undefined ? undefined : text(args, "body");
  const form = fields(args, "form");
  if (body !== undefined && form !== undefined) throw new Error("Give body or form, not both.");
  if (method === "GET" && (body !== undefined || form !== undefined)) {
    throw new Error("A GET carries no body or form; use query.");
  }
  return {
    method,
    path,
    query: fields(args, "query") ?? {},
    ...(body === undefined ? {} : { body }),
    ...(form === undefined ? {} : { form }),
  };
}

function answerText(ig: Instagram, answer: RawAnswer): string {
  let body = answer.body;
  for (const secret of ig.web.secrets()) body = body.split(secret).join("[removed]");
  const cut = body.length > MAX_ANSWER;
  const type = answer.contentType === "" ? "" : ` (${answer.contentType})`;
  return `HTTP ${answer.status}${type}\n${cut ? body.slice(0, MAX_ANSWER) : body}${cut ? `\n… (cut at ${MAX_ANSWER} characters)` : ""}`;
}

function requestLines(call: RawCall): string[] {
  const head = `${call.method} ${rawUrl(call)}`;
  if (call.form !== undefined) {
    const lines = Object.entries(call.form).map(([name, value]) => `${name}=${value}`);
    return [head, "Form (the page's fb_dtsg and jazoest are added):", ...lines];
  }
  return call.body === undefined ? [head, "(no body)"] : [head, "Body:", call.body];
}

/** What the call does, in words: no URL, no JSON. */
function describeCall(call: RawCall): string {
  const verb = { POST: "Send", PUT: "Replace", PATCH: "Change", DELETE: "Delete" }[call.method];
  const names = Object.keys(call.form ?? {});
  const sends =
    names.length > 0
      ? `It sends ${names.length} form field${names.length === 1 ? "" : "s"}: ${names.join(", ")}.`
      : call.body === undefined
        ? "It sends no body."
        : "It sends a request body (shown under Details).";
  return `${verb === undefined ? call.method : verb} request to Instagram's internal web API, as you, signed in on instagram.com.\nEndpoint: ${call.method} ${call.path}\n${sends}\nThe exact request is under Details.`;
}

async function api(ig: Instagram, args: Record<string, unknown>): Promise<string> {
  const call = rawCall(args);
  const recipe = raw(call);
  await ig.beReady();
  if (call.method === "GET") {
    const read = await ig.web.call(recipe);
    if (!read.ok) throw new Error(`GET ${call.path}: ${read.message}`);
    return answerText(ig, read.value);
  }
  const key = `api\n${call.method}\n${rawUrl(call)}\n${call.body ?? JSON.stringify(call.form ?? {})}`;
  ig.mustBeWritable(key);
  const ok = await confirmed(ig, {
    title: "Call Instagram's internal API",
    summary: "Make a change to your Instagram account through its web API.",
    content: describeCall(call),
    details: requestLines(call).join("\n"),
  });
  if (!ok) return CANCELLED;
  const outcome = await ig.write(key, () => ig.web.call(recipe));
  return said(outcome, `${call.method} ${call.path}`, (answer) => answerText(ig, answer));
}

async function resume(ig: Instagram): Promise<string> {
  if (!ig.state.checkpoint && ig.web.access !== "checkpoint") {
    return "Instagram has not asked for a check; there is nothing to resume.";
  }
  const ok = await confirmed(ig, {
    title: "Let prifly use Instagram again",
    summary: "Have you answered Instagram's “confirm it's you” check in your browser?",
    content:
      "Instagram stopped this account with a checkpoint, so prifly has read and sent nothing since.\nConfirm only after you answered the check yourself on instagram.com.",
    details:
      "After Confirm, prifly reads your inbox once to see whether the check is cleared.\nIf it is not, writes stay stopped.",
  });
  if (!ok) return CANCELLED;
  await ig.resume();
  const problem = ig.problem();
  return problem === null ? "Instagram can be used again." : `Still in the way: ${whyNot(problem)}`;
}

const CONFIRMED =
  "The reader is asked on a confirm card first; once they confirm it is sent directly. If the answer is “Not done: you cancelled”, nothing was sent: do not try again unless the reader asks.";

/** For the tools whose text the reader may edit on the card. */
const EDITABLE = `${CONFIRMED} Where prifly allows it the reader may edit the text on the card: what they confirm is what is sent, and the answer says if they changed it.`;

export function writeTools(need: Need): ExtensionTool[] {
  return [
    {
      name: "instagram_send",
      description: `Sends a DM in an Instagram thread (thread id from instagram_inbox), from the reader's account. ${EDITABLE}`,
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            minLength: 1,
            description: "The thread id from instagram_inbox.",
          },
          text: {
            type: "string",
            minLength: 1,
            maxLength: MAX_DM,
            description: "The message, as the reader would write it.",
          },
        },
        required: ["threadId", "text"],
        additionalProperties: false,
      },
      call: (args) => sendDm(need(), args),
    },
    {
      name: "instagram_comment_reply",
      description: `Replies publicly to a comment on a post (ids from instagram_comments). Start the text with @username to mention the commenter, as Instagram's own reply does. ${EDITABLE}`,
      inputSchema: {
        type: "object",
        properties: {
          mediaId: {
            type: "string",
            pattern: "^[0-9]+$",
            description: "The post's numeric media id.",
          },
          commentId: {
            type: "string",
            pattern: "^[0-9]+$",
            description: "The comment's numeric id.",
          },
          text: { type: "string", minLength: 1, maxLength: MAX_CAPTION, description: "The reply." },
        },
        required: ["mediaId", "commentId", "text"],
        additionalProperties: false,
      },
      call: (args) => replyToComment(need(), args),
    },
    {
      name: "instagram_post",
      description: `Publishes a photo post on the reader's Instagram from a local JPEG or PNG (8 MB at most, from 4:5 tall to 1.91:1 wide) with a caption. ${EDITABLE}`,
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            minLength: 1,
            description: "The absolute path of the image file.",
          },
          caption: {
            type: "string",
            maxLength: MAX_CAPTION,
            description: "The caption; left out, none.",
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
      call: (args) => post(need(), args),
    },
    {
      name: "instagram_api",
      description: `Calls any endpoint of Instagram's internal web API (www.instagram.com/api/...) as the reader, with their cookies and the page's tokens, and returns the HTTP status and body. A GET runs at once; any other method changes something, so it is a write: ${CONFIRMED}`,
      inputSchema: {
        type: "object",
        properties: {
          method: { type: "string", enum: METHODS, description: "Default GET." },
          path: {
            type: "string",
            pattern: "^/api/",
            description: "Starts with /api/, e.g. /api/v1/users/web_profile_info/.",
          },
          query: {
            type: "object",
            description: "Query parameters, by name.",
            additionalProperties: { type: ["string", "number", "boolean"] },
          },
          body: {
            type: "string",
            description:
              "A raw body: sent as JSON when it starts with { or [, else form-urlencoded.",
          },
          form: {
            type: "object",
            description: "Form fields, sent urlencoded with the page's fb_dtsg and jazoest added.",
            additionalProperties: { type: ["string", "number", "boolean"] },
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
      call: (args) => api(need(), args),
    },
    {
      name: "instagram_resume",
      description:
        "Only after the reader says they answered Instagram's “confirm it's you” check in their browser: asks them on a card, then lets prifly read and write again. Never call it on your own.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      call: () => resume(need()),
    },
  ];
}
