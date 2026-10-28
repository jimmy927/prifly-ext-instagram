# What the plugin assumes about Instagram

Page version `2026-10-d` (`PAGE_VERSION` in `parse-html.ts`). **From `-d` the plugin never opens, finds or
scripts a browser tab** (no `helper.tab`, `helper.run` or `helper.screenshot`, and so no user-scripts
requirement): the page's tokens, the signed-in user and the sign-in / checkpoint state are read from one
`helper.fetch` of `https://www.instagram.com/` and parsed as HTML. **That route is UNVERIFIED against live
Instagram**: it replaces `-a` to `-c`, which ran code in a tab, and the sections below that describe a
live capture (next) were made with the tab route. Every pattern of the HTML route is a guess from the page
shapes that route read (`DTSGInitialData`, `LSD`, ...) and from the bundles read for section 9.

Everything below is **UNVERIFIED** except what the live-capture section next says: it was
written from research (mautrix-meta `pkg/instameow` and `pkg/messagix`, instaloader, yt-dlp, read at their
2026-10 heads), not from a live page. The replies in `test/fixtures/replies/` and the HTML in
`test/fixtures/pages/` and `test/fixtures/bundles/` are invented to match these guesses, so the unit tests
pass whether or not the guesses are right. A live check with the Helper paired and the reader signed in is
the first thing to do; it should change `web.ts`, the `parse-*.ts` files and nothing else.

Suggested live check, in this order, each recorded as a scrubbed fixture:

1. One `helper.fetch` of `https://www.instagram.com/` (`readHome` in `parse-html.ts`) on a signed-in
   browser, then signed out, then (if it can be seen) in a checkpoint: does it return what sections 1 and 2
   assume? Keep the HTML scrubbed as a fixture. Check that no tab opens.
2. One `inbox()` (`PolarisDirectInboxQuery`) page: does `instagram_inbox` fill? Do unread, names and the last line
   look right?
3. One `thread(id)` the reader names, with a picture and a shared post, and its older page.
4. `me` (with its counts), `posts`, `comments`, `childComments`.
5. No live write unless the reader names the target and the text and confirms it on the card; the
   writes are section 9.

## Live capture of 2026-10-13 (page code `2026-10-a`, read in a tab; the tab route is gone)

The first live read on a signed-in tab kept Instagram's raw answer to `PolarisDirectInboxQuery`
(`debug.ts`). What it showed:

- **Verified (with the old tab route): a doc id read from the page works.** The request used
  `27909866362025854`, not the fallback above, so `require("<Name>$Parameters").params.id` gave a current
  id and Instagram accepted it as a query (it was not `doc-stale`). The HTML route (section 2) must find the
  same id in the page's bundles; that is **not yet verified**.
- **Verified: the answer was HTTP 200, `content-type: text/javascript`, a GraphQL error, not a new
  success shape.** `data.get_slide_mailbox_for_iris_subscription` was `null` and `errors[0]` was a
  `CRITICAL` "A server error field_exception occured", `summary: "Query Error"`, `code: 1675030`,
  `api_error_code: -1`, `requires_reauth: false`, `is_transient: false`, `path:
  ["get_slide_mailbox_for_iris_subscription"]`, beside `extensions.server_metadata`.
- **Likely cause (not yet confirmed): the empty `device_id_for_iris_subscription`.** The request sent
  `""`; mautrix-meta (`GetMailbox`, `MakeMailboxRequest`) sends the page's `IGDMqttWebDeviceID.clientId`
  (falling back to `MqttWebDeviceID.clientId`; `pkg/messagix/configs.go`, `types/configs.go`). The relay
  provider variables already matched mautrix.

What changed in page code `2026-10-b`:

- The tokens also include `deviceId`: the inline JSON `"IGDMqttWebDeviceID",[],{"clientId":"…"`, then the
  same for `MqttWebDeviceID` (the `require(...)` reads of the tab route are gone); `""` when none is found.
  It is kept with the tokens and sent as `device_id_for_iris_subscription`.
- A GraphQL answer with an `errors` array and no usable `data` is `server-error` in `classify`, said as
  "Instagram refused <Name>: <summary> (<code> at <path>)" with the raw answer kept like an unreadable
  one. `requires_reauth: true` is `signed-out`; a persisted-query / doc-not-found message is still
  `doc-stale` (checked first).
- When `PolarisDirectInboxQuery` is refused that way, the first page is read once through
  `IGDThreadListOffMsysPaginationQuery` (primary, no cursor, the viewer's fbid if a past read showed it,
  else `""`). One fallback per read, never a loop.

Still **unverified**:

- That the device id (all four ways of reading it) exists on a real page, and that sending it makes
  `PolarisDirectInboxQuery` answer with the mailbox. Read `debug/` and the tokens after the next run.
- That `IGDThreadListOffMsysPaginationQuery` with an empty `id` (the viewer's fbid is unknown on a first
  read that never succeeded) and `folder: ""` returns the primary inbox.
- Everything in sections 1, 2 (other than the doc id), 4 to 8 that is not listed above, including every
  parser of a success reply, which has never met a real one.

## 1. The sign-in state (`readHome` in `parse-html.ts`) - UNVERIFIED against live Instagram

One `helper.fetch` of `GET https://www.instagram.com/` (the browser's cookies, `cookies: ["csrftoken",
"ds_user_id"]` back by name, redirects followed, `url` of the answer = the final URL). Nothing is run in a
tab.

| Assumption | How to check |
|---|---|
| `ds_user_id` is a cookie the Helper can return by name, and exists exactly when signed in | Fetch signed in and signed out; read `cookies` |
| A signed-out browser is redirected to `/accounts/login/` (final URL), or the page shows no viewer id | Fetch while signed out; read `url` and the body |
| A doubted session is on a path starting `/challenge/`, `/checkpoint/` or `/auth_platform/` (final URL), or the page is the interstitial rendered in place: the words `checkpoint_required` / `challenge_required` and **no** `fb_dtsg` | Read the answer when it happens; a checkpoint is not something to trigger on purpose |
| The same words on a page that has `fb_dtsg` are only config strings, not a checkpoint | Look for them on a signed-in page |
| Without the cookie the page's own JSON gives the user id: `"viewer":{…"id":"…"`, `"viewerId":"…"` or `"USER_ID":"…"` | Print them signed in |
| The user's name is `"viewer":{…"username":"…"` in the inline JSON (`""` is fine, but then `instagram_followers` without a username says so and sends nothing; it is the `username` of `web_profile_info`) | Print it |
| HTTP 429 on the home page is a rate limit (one hour's pause when a tool's request met it; the status line's own background read only skips and tries again); any other status of 400 or more is "answered N" | Not something to trigger |

Order of the rules: checkpoint (path, or words without `fb_dtsg`), then signed out (login path or no user
id), else signed in. A signed-in page missing `fb_dtsg` or `lsd` is an unreadable answer ("cannot read"),
not signed out.

## 2. The tokens and doc ids (`readHome`, `findDocIds`, `bundleUrls`) - UNVERIFIED against live Instagram

| Assumption | How to check |
|---|---|
| `"DTSGInitialData",[],{"token":"…"}` or `"dtsg":{"token":"…"}` (or `"DTSGInitData"`) is in the page's inline `script[type="application/json"]` and is `fb_dtsg` | Compare with the `fb_dtsg` field of a request the page itself sends (Network tab) |
| `"LSD",[],{"token":"…"}` (else `"lsd":"…"`) is `lsd` | Same, `lsd` field and `x-fb-lsd` header |
| `jazoest` is `"2"` followed by the sum of the char codes of `fb_dtsg` | Same, `jazoest` field |
| `"IGDMqttWebDeviceID",[],{"clientId":"…"}` (else `"MqttWebDeviceID"`) is `deviceId`, sent as `device_id_for_iris_subscription` | Compare with the same field of the page's own `PolarisDirectInboxQuery` request |
| `"rollout_hash":"…"` is the `x-instagram-ajax` value of a write | Same, the header of a page write |
| `csrftoken` and `ds_user_id` come back as cookies; the plugin keeps the newest from every fetch; the page's `"csrf_token":"…"` is the fallback | The fetch's `cookies` |
| The home page's HTML names doc ids itself, or the CDN scripts it references (`<script src>` / `<link href>` on `*.cdninstagram.com`, `.js`) hold them as `__d("<Name>_instagramRelayOperation",…exports="<id>")` or `{id:"<id>",metadata:{…},name:"<Name>"` | Fetch the page's bundles and search them for each name in `DOC_NAMES` (`web.ts`) |
| Fetching those scripts without cookies (`credentials: "omit"`) is fine and stays inside `helper.sites` (`*.cdninstagram.com`) | Section 9 read such bundles, signed out, in the same way |

Bundles are fetched only while a doc id is still missing, in page order, at most eight per read of the page
(`MOST_BUNDLES`), each as one paced command; a bundle that fails is skipped. A name not found falls back to
`FALLBACK_DOC_IDS` (section 3). The page may name its bundles in some other way (a manifest, a dynamic
import), in which case the fallbacks are used until this is fixed.

The tokens and doc ids are kept **in memory only** (never in `state.json`) until a `signed-out` or
`doc-stale` answer; a restart reads them again.

## 3. Doc ids (`FALLBACK_DOC_IDS` in `web.ts`; as of 2026-10, they rotate)

| Query | doc_id |
|---|---|
| `PolarisDirectInboxQuery` | 27262915580045003 |
| `IGDThreadListOffMsysPaginationQuery` | 27712934271665380 |
| `IGDThreadDetailQuery` | 37117700834487428 (verified live 2026-10-24) |
| `IGDMessageListOffMsysQuery` | 27502152406082940 (verified live 2026-10-24) |
| `IGDirectTextSendMutation` | 26911679871773184 |

A stale one is a GraphQL error whose text names a persisted query or a missing doc id, or error code
1357004 ("please reload"); `classify` calls that `doc-stale` (`STALE` in `web.ts`: check the real wording),
the plugin reads the page again once and asks again.

## 4. The requests (`web.ts`)

| Assumption | How to check |
|---|---|
| GraphQL is `POST https://www.instagram.com/api/graphql`, form-urlencoded, with `av`, `fb_api_caller_class=RelayModern`, `fb_api_req_friendly_name`, `server_timestamps=true`, `variables`, `doc_id`, `fb_dtsg`, `jazoest`, `lsd` | Compare with the page's own request. The web client also sends `__a`, `__d`, `__user`, `__comet_req`, `dpr`, `__rev`, `__s`, `__hsi`, `__spin_*`, `__crn`...: this plugin omits them; if Instagram wants any, add them in `graphql()` |
| Headers `x-csrftoken`, `x-ig-app-id: 936619743392459`, `x-fb-lsd`, `x-fb-friendly-name`, `x-asbd-id: 359341`, `content-type`; Origin and Referer `https://www.instagram.com/` | Same |
| Inbox variables: `device_id_for_iris_subscription: ""` and the four `__relay_internal__pv__…` providers (mautrix passes the MQTT web device id as the first; `""` may be refused) | If `""` is refused, the page read must find the device id (`IGDMqttWebDeviceID`) |
| Later inbox pages and the **requests folder**: `IGDThreadListOffMsysPaginationQuery` with `count`, `cursor`, `folder` (`""` for primary, `"pending"` for requests), `newer_than_timestamp_ms`, `id` = the viewer's messaging id (`interop_messaging_user_fbid`) | The `folder` words are a guess; mautrix has a separate `IGListMessageRequests…` payload with `enable_pending_threads_list` |
| Thread paging, **verified live 2026-10-24** (a live thread, via `POST /api/graphql`). First page, `IGDThreadDetailQuery`: `min_uq_seq_id: null`, `thread_fbid`, the three `__relay_internal__pv__…` providers (`IGDInitialMessagePageCount` 20 gives 20 edges). Older pages, `IGDMessageListOffMsysQuery`: `after: <end_cursor of the page before>`, `first: 20`, `before: null`, `last: null`, `newer_than_message_id: null`, `older_than_message_id: null`, `id: <thread_fbid>`, `__relay_internal__pv__IGDInitialMessagePageCountrelayprovider: 20`. Edges come **newest first**; the older messages are the **next** page. `before` / `last` on an older page would ask for newer messages (`has_previous_page` is true there) | Reading a whole thread: `history.ts` follows `end_cursor` while `has_next_page` (500 pages at most), through the Helper's pace |
| Send variables: `ig_thread_igid` (the thread's long id) when there is one, else `recipient_igids`; `offline_threading_id` (`now_ms << 22 \| random22`); `text.sensitive_string_value`; `send_attribution: "igd_web_chat_tab:in_thread"` | Compare with the page sending one message, **then** send one to a thread the reader names |
| REST: `GET /api/v1/users/web_profile_info/?username=<name>` (**UNVERIFIED**: the profile page's own call; the username is the home page's `viewer.username`, followers from `data.user.edge_followed_by.count`, following `edge_follow.count`, posts `edge_owner_to_timeline_media.count`; the old `users/<id>/info/` is no longer used because it answered 429 every time the status line asked), `/api/v1/feed/user/<id>/?count=12&max_id=`, `/api/v1/media/<id>/info/`, `/api/v1/media/<id>/comments/?min_id=`, `…/comments/<pk>/child_comments/`, with `x-ig-app-id`, `x-csrftoken`, `x-ig-www-claim: 0`, `x-asbd-id`, `x-requested-with: XMLHttpRequest` | Whether the web app id still works on `/api/v1`; instaloader uses GraphQL doc `7898261790222653` for posts instead |
| The Helper's `fetch` sends the browser's cookies (`credentials: "include"` by default) with the right Origin / Referer, and follows a redirect to `/accounts/login/` inside `helper.sites` | `helper.sites` has only `www.instagram.com`, `*.cdninstagram.com` and `*.fbcdn.net`: a redirect to another host would be refused (`refused`) rather than classified |

## 5. The replies (`parse-dm.ts`, `parse-rest.ts`)

Field paths, from mautrix `slidetypes` and instaloader / yt-dlp. A wrong path reads as an empty value, or
a reply the plugin calls unreadable ("not in a shape this plugin can read"), never a crash.

| Reply | Assumed path |
|---|---|
| Inbox, first page | `data.get_slide_mailbox_for_iris_subscription.threads_by_folder.edges[].node.as_ig_direct_thread` (+ `pinned_threads_v2[]`), `…page_info.{has_next_page,end_cursor}` |
| Inbox, later page | `data.fetch__SlideMailbox.threads_by_folder…` |
| Thread, first page (**verified 2026-10-24**) | `data.get_slide_thread_nullable.as_ig_direct_thread`, messages in `slide_messages.edges[].node`, newest first; `page_info.{has_next_page,end_cursor}` is the cursor of the older messages (`has_previous_page` is false and `start_cursor` equals `end_cursor` here: neither is read). Reaction logs (`SlideMessageAdminText`, `content_type` `REACTION_LOG_XMAT`, "Liked a message") are dropped |
| Thread, older page (**verified 2026-10-24**) | `data.fetch__SlideThread.as_ig_direct_thread.slide_messages` (messages only: the viewer comes from the inbox); strictly older than the previous page's last edge; `has_previous_page` is true, `has_next_page` / `end_cursor` carry on |
| A thread | `thread_fbid` (our id), `thread_id`, `thread_title`, `thread_subtype` (`IGD_GROUP` for a group), `is_group`, `users[]` (`id`, `pk`, `username`, `full_name`, `interop_messaging_user_fbid`), `viewer`, `marked_as_unread`, `slide_read_receipts[]` (`participant_fbid`, `watermark_timestamp_ms`), `folder`, `system_folder`, `last_activity_timestamp_ms` |
| A message | `message_id`, `sender_fbid`, `timestamp_ms` (a string of ms), `text_body`, `sender.{name,igid}`, `content.__typename` and its fields |
| Reactions on a message (**verified 2026-10-24**) | `reactions[].{reaction, sender_fbid}` (the emoji and who gave it) beside `content`, on every message type; `msg_reactions[].{sender_fbid, sender_igid}` is the same people without the emoji and is read only when `reactions` is empty (shown as "reacted"). The "Liked a message" admin log stays dropped: the reaction is shown on the message it was given to |
| Content types read | `SlideMessageText`, `SlideMessageImageContent.attachments[]`, `SlideMessageMultiMediaContent.ordered_photo_video_attachments[]`, `SlideMessageVideosContent.videos[]` (preview frame only), `SlideMessageAnimatedMediaContent.animated_media[]`, stickers (`preview_url`), `SlideMessageXMAContent.xma` (a shared post, reel, story or link), `SlideMessageAdminText` (dropped). Raven (view-once) images, audio and the AI types are not read |
| A picture | `attachment_cdn_url` (else the fallback, else `preview_cdn_url`) |
| A shared item (`xma`) | `target_url`, `target_id`, `title_text` / `header_title_text` / `xmaTitle`, `caption_body_text` / `subtitle_text`, `preview_image.url` / `xmaPreviewImage.url` |
| Send | `data.xig_direct_text_send_with_slide_messaging_response.{message_id,timestamp_ms,id}` |
| Profile | `user.{pk,username,full_name}` |
| Feed | `items[]` (`pk`, `code`, `taken_at` in seconds, `media_type` 1 photo / 2 video / 8 carousel, `caption.text`, `like_count`, `comment_count`, `image_versions2.candidates[0].url`, `carousel_media[]`), `more_available`, `next_max_id` |
| Media info | `items[0]`, same shape |
| Comments | `comments[]` (`pk`, `text`, `created_at`, `user.username`, `comment_like_count`, `child_comment_count`), `next_min_id` (else `next_max_id`) |
| Child comments | `child_comments[]` |

Derived, and so also guesses:

- **Unread** = `marked_as_unread`, or the last message is not the reader's and is newer than the reader's
  read-receipt watermark.
- **Requests** = `folder` / `system_folder` naming `pending`, `request`, `spam` or `hidden`, or the row came
  from the requests query.
- **Shared item kind** = the path of `target_url`: `/p/` or `/tv/` post, `/reel/` or `/reels/` reel,
  `/stories/` story, anything else a link. A **story reply** is a message whose shared item is a story.
- **Media id of a post or reel** = `target_id` when it is all digits, else decoded from the shortcode in
  the address (base64 over `A–Z a–z 0–9 - _`). A story's id is the number at the end of its address; it is
  not read through `media/<id>/info/` (only the DM's own preview of a story is used).
- Messages in `slide_messages` may come in any order: they are sorted by `timestamp_ms`.

## 6. What an enforcement answer looks like (`classify` in `web.ts`)

| Class | Rule | Check |
|---|---|---|
| `rate-limited` | HTTP 429 | |
| `checkpoint` | `checkpoint_required` or `challenge_required` in the body, or `/challenge/`, `/checkpoint/` or `/auth_platform/` in the final URL | |
| `signed-out` | `/accounts/login` in the final URL, or `login_required` in the body | Note a redirect to `/accounts/login/` must stay inside `helper.sites` |
| `action-block` | `feedback_required` in the body | |
| `doc-stale` | an `errors` / `error` key plus words about a persisted query or a doc id not found, or 1357004 | Check the real wording |
| `server-error` | a JSON body with a non-empty `errors` array and no non-null value in `data` (live: the inbox's `field_exception`); `requires_reauth: true` in the first error makes it `signed-out` instead | Seen live once (2026-10-13); the message carries the first error's `summary`, `code` and `path` |
| `failed` | any other status 400 or above | |

The rules are checked in that order, so a 429 whose body also says `feedback_required` is a rate limit.
Either of the first two stops reading (one hour; completely, until the reader confirms
`instagram_resume`); `signed-out` makes tools and the status line say to sign in. A JSON answer whose
own top-level `message` says "confirm it's you" is a `checkpoint` too (not a DM that says the words).
Every one of these tells the session to stop and tell the reader, never to retry.

## 7. Plugin-level assumptions about the Helper

- The plugin calls **only** `helper.fetch` (and `helper.pace`, `status`, `onStatus`). It never calls `tab`,
  `run` or `screenshot`, so it opens no tab, even in the background, and needs no user scripts
  (`ExtensionHelperStatus.userScripts` is ignored). The tests fail if any of the three is called.
- The home page is fetched with `retry: "safe"` and the same `cookies`; script bundles with
  `credentials: "omit"` and no `cookies`.
- `fetch` is called with `cookies: ["csrftoken", "ds_user_id"]` and returns them by name; the jar is
  never read in bulk. Pictures are fetched with `credentials: "omit"` and no `cookies`, and come back as
  `bodyBase64` with a `content-type` header.
- Pace: 5 s between commands, 50 % jitter, 90 commands an hour, all in the `instagram.com` lane. A cold
  start is the home page, up to eight script bundles while doc ids are missing (usually fewer), then the
  inbox for the status line; the status line is read again at most every 15 minutes (one
  command, the home page only when the tokens were lost or the account is signed out). A thread read is one or two (older page), and up to ten more for
  pictures.
- Every write is `retry: "never"` and goes out at most once a minute (`WRITE_GAP_MS`): when the answer is
  lost the plugin does not send it again, and refuses the same write (same target, same text) for the
  rest of the run.
- A request with bytes (the photo upload) sends them as `bodyBase64`.

## 8. What the live check should record here

1. Which entries above held, which changed (and the new values).
2. The real doc-stale wording, and what a real 429, `feedback_required` and checkpoint look like.
3. Whether Instagram refuses the omitted form fields (`__a`, `__d`, `__user`, ...), or the empty
   `device_id_for_iris_subscription`.
4. Whether the folder words and the requests query are right.
5. What a real send answer looks like (a successful send the plugin cannot parse is treated as possibly
   sent, and is never sent again).
6. Whether a story reply and a shared reel look as assumed.
7. The writes of section 9, after the first confirmed post and comment reply.

## 9. The writes (`web-write.ts`, `write-tools.ts`), captured 2026-10-14

Every write is asked of the reader on a confirm card (`api.confirm`) showing the exact text, image path,
target and request first; Cancel sends nothing and the tool answers "Not done: you cancelled".

**How they were captured.** The Helper could not be reached from the worker that wrote this (no live
`helper.fetch` was available to it), so **no live request was made**: no `rupload_igphoto` upload and,
as required, no `media/configure` call. Instead Instagram's web bundles were fetched read-only, without
cookies, from the signed-out `https://www.instagram.com/` page (six `static.cdninstagram.com/rsrc.php`
bundles of 2026-10-14) and read:

- `PolarisCreationAPI` (`configure`, `prepareConfigureMediaData`): a photo goes to
  `PolarisInstapi.apiPost("/api/v1/media/configure/", {body})`, and a video to `configure_to_clips`. The
  photo body is `archive_only`, `caption`, `clips_share_preview_to_feed: "1"`, `disable_comments: "0"`,
  `like_and_view_counts_disabled: "0"`, `media_share_flow: "creation_flow"`, `source_type: "library"`,
  `upload_id`, `video_subtitles_enabled: "0"`; every other field is only set for options this plugin does
  not use (location, user tags, collaborators, cross-posting, scheduling) and undefined fields are
  dropped (`PolarisAPIHelpers.buildAPIBody`). `upload_id` is what links configure to the upload. The
  answer is read as `media` (`pk`, `code`) with `status: "ok"`.
- `PolarisInstajax`: a non-GET to an Instagram API URL carries `X-CSRFToken`, `X-Instagram-AJAX`
  (`InstagramWebPushInfo.rollout_hash`), `X-IG-App-ID`, `X-ASBD-ID`, `X-IG-WWW-Claim`, and the form gets
  `jazoest` (the sprinkle token) and `fb_dtsg` added; the body is form-urlencoded. The page
  read (`2026-10-c`, now `parse-html.ts`) reads `rollout_hash` as `ajax` (the inline `"rollout_hash":"…"`);
  when it is missing the plugin sends `x-instagram-ajax: 1`.
- The upload code (`rupload_igphoto`) is **not** in the bundles a signed-out page loads, so the upload
  request is the web client's long-known shape: `POST https://www.instagram.com/rupload_igphoto/fb_uploader_<upload_id>`
  with the raw bytes (`bodyBase64`), `content-type` and `x-entity-type` the image type, `x-entity-name:
  fb_uploader_<upload_id>`, `x-entity-length` the byte count, `offset: 0`, and `x-instagram-rupload-params:
  {"media_type":1,"upload_id":"<id>","upload_media_height":H,"upload_media_width":W}`. `upload_id` is the
  time in ms. The answer is read as `{upload_id, status: "ok"}` and that `upload_id` goes to configure.
- The comment reply (`POST /api/v1/web/comments/<media id>/add/`, form `comment_text`,
  `replied_to_comment_id`) is also not in those bundles: it is the web client's known route. The answer is
  read as `{id, status: "ok"}`.

All of section 9 is **UNVERIFIED** until a live confirmed post and comment reply. To check, in this order,
each with the reader watching: one upload alone (it publishes nothing) to see the rupload answer; then one
post the reader confirms on the card; then one comment reply on their own post. Things to look at: whether
Instagram takes a PNG upload (the web client may re-encode to JPEG before uploading), whether the upload
wants `i.instagram.com` instead of `www` (that host is not in `helper.sites`), and whether configure wants
fields the photo path above leaves out.

`instagram_api` sends any method to a path under `www.instagram.com/api/` with the same headers (the
write ones for a non-GET), and a `form` gets `fb_dtsg` and `jazoest` (and `av`, `lsd` for
`/api/graphql`, plus the `x-fb-lsd` header) unless the caller gave them. Its answer goes back as the HTTP
status and body, with the page's tokens removed, whatever the status; a checkpoint, a pause or signed-out
still stops it as it stops every other request.

## Raw answers kept on a failure (`debug.ts`)

When an answer cannot be read (`unreadable`: not JSON, or not the shape the parser knows) or is a
GraphQL error with no data (`server-error`), the plugin
writes it to `<api.folder>/debug/<name>.json`, where `<name>` is the GraphQL friendly name or, for REST,
the request path as a slug (`api-v1-feed-user-1001`). Only the last failure per name is kept. The file
holds `{ at, url, status, friendlyName, docId, pageVersion, headers, body }`: the response headers
(without `set-cookie`) and the body text cut at 2 MB. The request, its headers and the page's tokens
(`fb_dtsg`, `lsd`, `csrftoken`, also where the answer echoes them) are never written. The tool's error
ends with " The raw answer is in <path>." and `raw_kept` is logged with `{ query, path }`.

It is always on, with no setting: it fires only on a failure and stays on the reader's own disk. Use the
file to fix the parser to the real shape, then record it as a scrubbed fixture.
