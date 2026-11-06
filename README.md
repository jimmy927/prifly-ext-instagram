# prifly-ext-instagram

Your own Instagram as tools for any prifly session. Ask a session "what did Ada write me?" or "post this
kitten picture with a caption", and it answers through these tools:

| Tool | What it does | Asks you first |
|---|---|---|
| `instagram_inbox` | Your DMs: thread id, name, unread, last message | no |
| `instagram_thread` | One conversation as a transcript; pictures saved to disk; reactions shown on the message as " · ❤ Name" | no |
| `instagram_export` | A whole conversation back to its first message (or a `since` date, or the newest `max`) as a Markdown file | no |
| `instagram_posts` | Your own newest posts | no |
| `instagram_comments` | A post's comments, with replies | no |
| `instagram_followers` | Follower, following and post counts, yours or another account's by username | no |
| `instagram_send` | Sends a DM in a thread | yes |
| `instagram_comment_reply` | Replies to a comment on a post | yes |
| `instagram_post` | Publishes a photo post from a local JPEG or PNG, with a caption | yes |
| `instagram_api` | Any call under `www.instagram.com/api/`; a GET runs at once | any method but GET |
| `instagram_resume` | Lets prifly use Instagram again after you answered a "confirm it's you" check | yes |

"Asks you first" is a confirm card over the session, showing exactly what goes out: the text, the image
path, the recipient, thread, post or endpoint, and the request. Only Confirm sends it, once, directly.
Cancel sends nothing and the tool answers "Not done: you cancelled". On a prifly with `confirm-edit`, the DM, comment reply
and caption are editable text on the card: what you leave there is what goes out, and the tool's answer says you edited it.
Emptying a DM or reply refuses it (nothing is sent).

Everything happens in your own signed-in browser, through the prifly Helper (`api.helper`): the plugin
sends the same requests instagram.com's web client sends. No Meta app, no OAuth, no official API, no
second login. DMs are not end-to-end encrypted on Instagram (Meta removed the option on 2026-05-08), so
their text is fetched, not scraped out of the page.

The plugin has no screens. Its one line in Settings → Extensions says how it stands: "Connected through
Chrome 154 · 3 unread · checked 14:02" (what the last inbox read by a tool found, and when), "Not checked
yet: asks Instagram only when a session uses an Instagram tool" before any call, or "Not connected: …" with
the reason (the Helper not paired, a checkpoint, a pause, signed out, a read that failed). Drawing the line
sends nothing to Instagram.

## Needs

- prifly with extension-api 0.7 (`api.confirm` with `content`, `api.status`). An older prifly runs the reading tools;
  the writing tools refuse, since they cannot ask you.
- A paired **prifly Helper** (Settings → Browser Helper). User scripts are not needed.
- You signed in to Instagram in that browser.

## Footprint

Reads are person-sized. All calls (fetches only) share one lane, `instagram.com`, paced at
5 s apart (50 % jitter), 90 an hour at most. Writes go out at most one a minute. The plugin never opens,
finds or scripts a browser tab: the page's tokens and your sign-in state come from one fetch of
`https://www.instagram.com/` (with your browser's cookies), read as HTML, plus, while a doc id is still
unknown, up to eight of the script files that page names on Instagram's CDN (fetched without cookies).

It reads nothing in the background: no timer, no read when prifly starts it, none when the Helper connects
or reconnects. With no session calling an Instagram tool, nothing at all goes to instagram.com or
cdninstagram.com. Inbox, threads, posts, comments and pictures are read when a tool asks, and a read under
two minutes old is answered from a cache.

On HTTP 429 or `feedback_required` on a request a tool made it stops for **one hour**; on a checkpoint ("confirm it's you") it
stops **completely** until you answer the check in your browser and confirm `instagram_resume`. Both
survive a restart, and the tools tell the session to stop and tell you, never to retry. A write whose
answer was lost may have gone out, so it is never sent again. It never marks a thread read. Instagram's
terms forbid automated collection without permission; the risk of using this on your own account is
yours.

## Settings

| Setting | Default | |
|---|---|---|
| `readRequests` | off | Also list the Requests folder in `instagram_inbox` |

## UNVERIFIED: what the live check must confirm

This plugin was written from research (mautrix-meta, instaloader, yt-dlp, and Instagram's own web
bundles for the post), and every test runs against invented, scrubbed replies in `test/fixtures/`. So the
tests pass whether or not these guesses are right. The full list, with how to check each, is in
`docs/page-notes.md`.

| Guess | Where it lives |
|---|---|
| The five **doc ids** (they rotate), and that the page's script bundles hold the current ones (`<Name>_instagramRelayOperation` modules, or `{id,metadata,name}` params) | `FALLBACK_DOC_IDS` in `web.ts`, `findDocIds` in `parse-html.ts` |
| The **token reads**: `DTSGInitialData`, `LSD`, the rollout hash, the inline-JSON regexes, `jazoest`, the `csrftoken` / `ds_user_id` cookies a fetch returns | `readHome` in `parse-html.ts` |
| The **sign-in state**: signed in = a user id and a final URL off the login and challenge paths | `readHome` in `parse-html.ts` |
| The **form and variables** each query sends, and the DM send | `web.ts` |
| The **comment reply**, the **photo upload** (`rupload_igphoto`) and **configure** | `web-write.ts` |
| The **response field paths** of the inbox, a thread, a send, the REST replies, the upload and the post | `parse-dm.ts`, `parse-rest.ts`, `web-write.ts` |
| What an **enforcement** answer looks like: 429, `feedback_required`, `checkpoint_required` / `challenge_required`, "confirm it's you", the redirects, a stale doc id | `classify` in `web.ts` |

## Files

| File | What it is |
|---|---|
| `prifly-extension.json` | The manifest: the Helper sites and why, the one setting |
| `index.ts` | What prifly imports: `activate` |
| `instagram.ts` | The core: the status line, cache, reads, and the gate every write goes through |
| `status.ts` | The status line's words |
| `session.ts` | Tokens and doc ids in memory, one request at a time, what each kind of answer does (pause, stop, heal) |
| `web.ts` | The read recipes and the DM send, and `classify` |
| `web-write.ts` | The comment reply, the photo upload and configure, and any API call |
| `image.ts` | Checks a local photo and reads its size |
| `tools.ts`, `write-tools.ts` | The reading tools, and the writing tools with their confirm cards |
| `parse.ts`, `parse-dm.ts`, `parse-rest.ts` | Tolerant zod parsers into small types |
| `parse-html.ts` | Reads the fetched home page and the script bundles as text (tokens, user id, sign-in / checkpoint state, doc ids), and `PAGE_VERSION` |
| `helper.ts` | The only module touching `api.helper` |
| `debug.ts` | The raw answer kept in `<folder>/debug/` when a reply cannot be read |
| `state.ts` | `state.json`: cached conversations, pause, checkpoint, last write. The page's tokens are never written to disk |
| `problem.ts` | What stands in the way, in words for a tool and for the status line |
| `pictures.ts`, `format.ts` | Pictures from the CDN on disk; transcripts |
| `prompt.md` | A paragraph added to every session's system prompt |
| `docs/page-notes.md` | Every unverified piece, and how to check it |
| `test/` | `fake-api.ts` (records confirm cards and status lines), `fake-helper.ts` (answers `fetch` by URL and friendly name from `fixtures/replies/*.json`, the home page from the saved HTML in `fixtures/pages/*.html` and the CDN scripts from `fixtures/bundles/`; it rejects any `tab`, `run` or `screenshot`), `fake-clock.ts`, `harness.ts` and the tests |

An Instagram change is a change to `web.ts`, `web-write.ts` or `parse-*.ts` and, for the page reads, a new
`PAGE_VERSION`: the Helper never changes for it.

## Checks

`bun install`, `bun test`, `bun run typecheck` and `bun run check` (biome: 500 lines per file, 120 per
function, cognitive complexity 15, no `any`, no `!`). Nothing uses a real network or browser.

## Try it in prifly

```sh
ln -s ~/src/prifly-ext-instagram ~/.local/share/prifly/extensions/instagram
```

Enable it in the Extensions dialog, pair the Helper, sign in to Instagram, then ask any session about
your Instagram.

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
