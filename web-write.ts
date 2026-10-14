/**
 * The writes beside the DM send (`send` in `web.ts`), as recipes: a reply to a comment, a photo
 * upload and the configure call that publishes it, and any call under `www.instagram.com/api`
 * (`instagram_api`). Every write is `retry: "never"`: a lost answer is never sent again. Nothing here
 * sends anything, and nothing here asks the reader: the tools do that first (`write-tools.ts`).
 *
 * The configure form is the one `PolarisCreationAPI.prepareConfigureMediaData` builds for a photo in
 * Instagram's web bundles of 2026-10-14; the upload is the web client's `rupload_igphoto` request,
 * which is not in the bundles a signed-out page loads. Both are UNVERIFIED until a live confirmed post:
 * see docs/page-notes.md.
 */

import type { HelperFetchRequest } from "@prifly/extension-api";
import { z } from "zod";
import type { Fetched } from "./helper";
import type { PictureType } from "./image";
import { dig, str } from "./parse";
import { type Creds, ORIGIN, type Recipe, restHeaders, writeHeaders } from "./web";

const FORM = "application/x-www-form-urlencoded";

/** The page's tokens a form that changes something carries, as `PolarisInstajax` adds them. */
function signedForm(fields: Record<string, string>, creds: Creds): string {
  return new URLSearchParams({
    ...fields,
    fb_dtsg: creds.fbDtsg,
    jazoest: creds.jazoest,
  }).toString();
}

function formPost(path: string, fields: Record<string, string>) {
  return (creds: Creds): HelperFetchRequest => ({
    url: `${ORIGIN}${path}`,
    method: "POST",
    headers: { ...writeHeaders(creds), "content-type": FORM },
    body: signedForm(fields, creds),
    origin: `${ORIGIN}/`,
    referer: `${ORIGIN}/`,
  });
}

export type Commented = { id: string };

/** `{status: "ok", id, text, from: {...}}`: the new comment's id. */
export function parseCommented(body: unknown): Commented | null {
  const id = str.parse(dig(body, "id"));
  return id === "" ? null : { id };
}

/** A reply under one comment: `POST /api/v1/web/comments/<media id>/add/`. */
export function commentReply(mediaId: string, commentId: string, text: string): Recipe<Commented> {
  const path = `/api/v1/web/comments/${encodeURIComponent(mediaId)}/add/`;
  return {
    name: "web.comments.add",
    retry: "never",
    parse: parseCommented,
    build: formPost(path, { comment_text: text, replied_to_comment_id: commentId }),
  };
}

export type Uploaded = { uploadId: string };

/** The photo the upload carries: its bytes as base64 and what the rupload headers say of it. */
export type UploadPhoto = {
  base64: string;
  length: number;
  type: PictureType;
  width: number;
  height: number;
};

export function uploadName(uploadId: string): string {
  return `fb_uploader_${uploadId}`;
}

export function uploadUrl(uploadId: string): string {
  return `${ORIGIN}/rupload_igphoto/${uploadName(uploadId)}`;
}

/** `{upload_id, xsharing_nonces, status: "ok"}`: the id configure names. */
export function parseUploaded(body: unknown): Uploaded | null {
  const uploadId = str.parse(dig(body, "upload_id"));
  return uploadId === "" ? null : { uploadId };
}

/**
 * The photo's bytes: `POST /rupload_igphoto/fb_uploader_<upload id>`, the body raw (`bodyBase64`).
 * It publishes nothing by itself; `configure` does.
 */
export function upload(photo: UploadPhoto, uploadId: string): Recipe<Uploaded> {
  const name = uploadName(uploadId);
  return {
    name: "rupload_igphoto",
    retry: "never",
    parse: parseUploaded,
    build: (creds) => ({
      url: uploadUrl(uploadId),
      method: "POST",
      headers: {
        ...writeHeaders(creds),
        "content-type": photo.type,
        offset: "0",
        "x-entity-length": String(photo.length),
        "x-entity-name": name,
        "x-entity-type": photo.type,
        "x-instagram-rupload-params": JSON.stringify({
          media_type: 1,
          upload_id: uploadId,
          upload_media_height: photo.height,
          upload_media_width: photo.width,
        }),
      },
      bodyBase64: photo.base64,
      origin: `${ORIGIN}/`,
      referer: `${ORIGIN}/`,
    }),
  };
}

export type Posted = { id: string; code: string; url: string };

const PostedMedia = z.object({ pk: str, id: str, code: str });

/** `{media: {pk, id, code, ...}, upload_id, status: "ok"}`: the new post. */
export function parsePosted(body: unknown): Posted | null {
  const found = PostedMedia.safeParse(dig(body, "media"));
  if (!found.success) return null;
  const id = found.data.pk || found.data.id.split("_")[0] || "";
  if (id === "") return null;
  const { code } = found.data;
  return { id, code, url: code === "" ? "" : `https://www.instagram.com/p/${code}/` };
}

/** The fields the web client sends to publish one uploaded photo as a feed post. */
export function configureFields(uploadId: string, caption: string): Record<string, string> {
  return {
    archive_only: "false",
    caption,
    clips_share_preview_to_feed: "1",
    disable_comments: "0",
    like_and_view_counts_disabled: "0",
    media_share_flow: "creation_flow",
    source_type: "library",
    upload_id: uploadId,
    video_subtitles_enabled: "0",
  };
}

/** Publishes the uploaded photo with its caption: `POST /api/v1/media/configure/`. */
export function configure(uploadId: string, caption: string): Recipe<Posted> {
  return {
    name: "media.configure",
    retry: "never",
    parse: parsePosted,
    build: formPost("/api/v1/media/configure/", configureFields(uploadId, caption)),
  };
}

/** One call of `instagram_api`, checked by the tool. */
export type RawCall = {
  method: string;
  /** Starts with `/api/`; the query is apart. */
  path: string;
  query: Record<string, string>;
  /** A raw body, or form fields; never both. */
  body?: string;
  form?: Record<string, string>;
};

export type RawAnswer = { status: number; contentType: string; body: string };

export function rawUrl(call: RawCall): string {
  const query = new URLSearchParams(call.query).toString();
  return `${ORIGIN}${call.path}${query === "" ? "" : `?${query}`}`;
}

function rawBody(call: RawCall, creds: Creds): { body?: string; contentType?: string } {
  if (call.form !== undefined) {
    const fields = { ...call.form };
    // GraphQL wants the viewer and the lsd token too; the caller's own values win.
    if (call.path === "/api/graphql") {
      fields["av"] ??= creds.userId;
      fields["lsd"] ??= creds.lsd;
    }
    const filled = { fb_dtsg: creds.fbDtsg, jazoest: creds.jazoest, ...fields };
    return { body: new URLSearchParams(filled).toString(), contentType: FORM };
  }
  if (call.body === undefined) return {};
  const json = /^\s*[[{]/.test(call.body);
  return { body: call.body, contentType: json ? "application/json" : FORM };
}

function rawHeaders(call: RawCall, creds: Creds, contentType: string | undefined) {
  const headers = call.method === "GET" ? restHeaders(creds.csrf) : writeHeaders(creds);
  if (contentType !== undefined) headers["content-type"] = contentType;
  if (call.path === "/api/graphql") {
    headers["x-fb-lsd"] = creds.lsd;
    const friendly = call.form?.["fb_api_req_friendly_name"];
    if (friendly !== undefined) headers["x-fb-friendly-name"] = friendly;
  }
  return headers;
}

/** Any call under `www.instagram.com/api`, with the cookies, csrf and page tokens of every request. */
export function raw(call: RawCall): Recipe<RawAnswer> {
  return {
    name: `${call.method} ${call.path}`,
    retry: call.method === "GET" ? "safe" : "never",
    anyStatus: true,
    parse: () => null,
    parseReply: (reply: Fetched) => ({
      status: reply.status,
      contentType: reply.contentType,
      body: reply.body,
    }),
    build: (creds) => {
      const { body, contentType } = rawBody(call, creds);
      return {
        url: rawUrl(call),
        method: call.method,
        headers: rawHeaders(call, creds, contentType),
        ...(body === undefined ? {} : { body }),
        origin: `${ORIGIN}/`,
        referer: `${ORIGIN}/`,
      };
    },
  };
}
