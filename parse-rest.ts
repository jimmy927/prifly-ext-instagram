/**
 * The REST replies of the web client's `/api/v1`: the reader's profile, their posts, one media item,
 * comments and the replies under a comment. Field paths from instaloader and yt-dlp, UNVERIFIED live.
 */

import { z } from "zod";
import {
  type Comment,
  type Comments,
  count,
  dig,
  type Me,
  type Media,
  maybe,
  type Posts,
  str,
  tolerantList,
} from "./parse";

const RestUser = z.object({ pk: str, id: str, username: str, full_name: str });
const Candidates = maybe(z.object({ candidates: tolerantList(z.object({ url: str })) }));
const RestMedia = z.object({
  pk: str,
  id: str,
  code: str,
  taken_at: count,
  media_type: count,
  caption: maybe(z.object({ text: str })),
  like_count: count,
  comment_count: count,
  image_versions2: Candidates,
  carousel_media: tolerantList(z.object({ image_versions2: Candidates })),
  user: maybe(RestUser),
});
type RawMedia = z.infer<typeof RestMedia>;

export function parseMe(body: unknown): Me | null {
  const found = RestUser.safeParse(dig(body, "user"));
  if (!found.success) return null;
  const id = found.data.pk || found.data.id;
  return id === "" ? null : { id, username: found.data.username, name: found.data.full_name };
}

function kindOf(raw: RawMedia): Media["kind"] {
  if (raw.carousel_media.length > 0) return "carousel";
  return raw.media_type === 2 ? "video" : "photo";
}

function mediaOf(raw: RawMedia): Media | null {
  const id = raw.pk || raw.id.split("_")[0] || "";
  if (id === "") return null;
  return {
    id,
    code: raw.code,
    url: raw.code === "" ? "" : `https://www.instagram.com/p/${raw.code}/`,
    atMs: raw.taken_at * 1000,
    kind: kindOf(raw),
    caption: raw.caption?.text ?? "",
    likes: raw.like_count,
    comments: raw.comment_count,
    image: raw.image_versions2?.candidates[0]?.url ?? "",
    parts: raw.carousel_media.length,
    by: raw.user?.username ?? "",
  };
}

/** `GET /api/v1/feed/user/<id>/`: `items`, `more_available`, `next_max_id`. */
export function parsePosts(body: unknown): Posts | null {
  const items = dig(body, "items");
  if (!Array.isArray(items)) return null;
  const posts = tolerantList(RestMedia)
    .parse(items)
    .flatMap((raw) => mediaOf(raw) ?? []);
  const next = str.parse(dig(body, "next_max_id"));
  return { posts, next: dig(body, "more_available") === true && next !== "" ? next : null };
}

/** `GET /api/v1/media/<id>/info/`: `items[0]`. */
export function parseMedia(body: unknown): Media | null {
  const first = tolerantList(RestMedia).parse(dig(body, "items") ?? [])[0];
  return first === undefined ? null : mediaOf(first);
}

const RestComment = z.object({
  pk: str,
  id: str,
  text: str,
  created_at: count,
  created_at_utc: count,
  user: maybe(RestUser),
  comment_like_count: count,
  child_comment_count: count,
});

function commentOf(raw: z.infer<typeof RestComment>): Comment | null {
  const id = raw.pk || raw.id;
  if (id === "") return null;
  return {
    id,
    by: raw.user?.username ?? "",
    text: raw.text,
    atMs: (raw.created_at || raw.created_at_utc) * 1000,
    likes: raw.comment_like_count,
    childCount: raw.child_comment_count,
    replies: [],
  };
}

/** `GET /api/v1/media/<id>/comments/`: `comments`, `next_min_id`. */
export function parseComments(body: unknown): Comments | null {
  const items = dig(body, "comments");
  if (!Array.isArray(items)) return null;
  const comments = tolerantList(RestComment)
    .parse(items)
    .flatMap((raw) => commentOf(raw) ?? []);
  const next = str.parse(dig(body, "next_min_id") ?? dig(body, "next_max_id"));
  return { comments, next: next === "" ? null : next };
}

/** `GET /api/v1/media/<id>/comments/<pk>/child_comments/`: `child_comments`. */
export function parseChildComments(body: unknown): Comment[] | null {
  const items = dig(body, "child_comments");
  if (!Array.isArray(items)) return null;
  return tolerantList(RestComment)
    .parse(items)
    .flatMap((raw) => commentOf(raw) ?? []);
}
