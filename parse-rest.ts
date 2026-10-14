/**
 * The REST replies of the web client's `/api/v1`: a profile with its counts, the reader's posts,
 * comments and the replies under a comment. Field paths from instaloader and yt-dlp, UNVERIFIED live.
 */

import { z } from "zod";
import {
  type Comment,
  type Comments,
  count,
  dig,
  type Me,
  maybe,
  type Post,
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
});
type RawMedia = z.infer<typeof RestMedia>;

/** A count that may be missing: then null, never 0. */
const maybeCount = z
  .union([z.number(), z.string().regex(/^[0-9]+$/)])
  .transform((value) => Number(value))
  .nullish()
  .catch(undefined);
const RestProfile = RestUser.extend({
  follower_count: maybeCount,
  following_count: maybeCount,
  media_count: maybeCount,
});

/** `GET /api/v1/users/<id>/info/`: `user`. */
export function parseMe(body: unknown): Me | null {
  const found = RestProfile.safeParse(dig(body, "user"));
  if (!found.success) return null;
  const user = found.data;
  const id = user.pk || user.id;
  if (id === "") return null;
  return {
    id,
    username: user.username,
    name: user.full_name,
    followers: user.follower_count ?? null,
    following: user.following_count ?? null,
    posts: user.media_count ?? null,
  };
}

function kindOf(raw: RawMedia): Post["kind"] {
  if (raw.carousel_media.length > 0) return "carousel";
  return raw.media_type === 2 ? "video" : "photo";
}

function mediaOf(raw: RawMedia): Post | null {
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
