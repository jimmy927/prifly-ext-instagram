# prifly-ext-instagram

Your own Instagram in prifly. Pick a DM under **New session → From an Instagram DM…** and the session
starts knowing the thread, its pictures and, for a shared post or a story reply, that post's caption and
picture. Sessions can read your DMs, posts and comments with `mcp__prifly__instagram_inbox`,
`instagram_thread`, `instagram_posts` and `instagram_comments`, and draft a DM reply with
`instagram_reply`.

Everything happens in your own signed-in browser, through the prifly Helper (`api.helper`): the plugin
sends the same requests instagram.com's web client sends. No Meta app, no OAuth, no official API, no
second login. DMs are not end-to-end encrypted on Instagram (Meta removed the option on 2026-05-08), so
their text is fetched, not scraped out of the page.

## Needs

- A paired **prifly Helper** with **user scripts switched on** (Settings → Browser Helper).
- You signed in to Instagram in that browser. The chooser tells you when something is missing: one row
  says "Set up the prifly Helper", "Switch on user scripts for the prifly Helper", "Sign in to Instagram
  in your browser", "Instagram wants you to confirm it is you" or "Instagram paused actions for a while"
  (with the time it tries again), and the launcher's flag lights with the same words. The sign-in and
  confirm rows bring the Instagram tab to the front. The plugin never answers a check.

## What it does

- **The board:** Unread and Primary, plus Requests when `readRequests` is on. A card shows the name, the
  last line, the time, how many pictures it had and whether it was a story reply or a shared post. A card
  opens the thread to read; its menu offers "Open in Instagram" and "Never start a session from this".
  "Read again now" and "Show ignored conversations" are at the end.
- **A session from a DM:** the first prompt names who, gives the thread URL and the last 40 messages
  oldest first. The pictures go in with the prompt (twenty at most, png, jpeg, gif and webp, the newest
  ten fetched per read) and are saved under `<extension folder>/threads/<id>/`. For a shared post or a
  story reply the prompt also has that post's caption and picture (`media/<id>/info/` for a post, the
  DM's own preview for a story). The thread stays on the session as a chip.
- **Replies are never sent by a session.** `instagram_reply({threadId, text})` takes DMs only. It stores
  a draft and puts a chip "Reply to @user" on the calling session, with "Send this reply" (which shows
  the full text first) and "Discard". Only your click on "Send this reply" sends it, once, with
  `IGDirectTextSendMutation` and `retry: "never"`, at most one reply a minute. The session is told by
  `api.prompt` whether it went out. If the browser's answer was lost, the draft is dropped, the session is
  told not to send it again, and you are told to look in Instagram.
- **Posts and comments are read-only.** `instagram_posts` lists your own posts; `instagram_comments`
  reads a post's comments with the replies of the first five that have any. Comment replies are not in
  this version.

## Footprint

Reads are person-sized. All calls (fetches, page code, the tab) share one lane, `instagram.com`, paced at
5 s apart (50 % jitter), 90 an hour at most. One reused background tab of `https://www.instagram.com/`
(matched by origin, never navigated); it is only used to run two small code strings (`tokensCode`,
`probeCode`) and to bring it to the front for the sign-in row. In the background, every `pollMinutes` give
or take 30 % and only while the Helper is connected with user scripts on, it reads the **first page of the
inbox** and nothing else (plus the tokens when the cache is cold; while signed out it only looks in the
tab). Threads, posts, comments and pictures are read on demand only, and a tool's read under two minutes
old is answered from a cache. After two failed polls in a row it waits 30 minutes. On HTTP 429 or
`feedback_required` it stops for **one hour**; on a checkpoint it stops **completely** until you pick
"Read again now". Both survive a restart. It never marks a thread read. Instagram's terms forbid automated
collection without permission; the risk of using this on your own account is yours.

## Settings

| Setting | Default | |
|---|---|---|
| `pollMinutes` | 5 | How often the first inbox page is read in the background. 0: only when the chooser opens or a tool asks |
| `readRequests` | off | Also read the Requests folder (the first poll, every third one after it, and on "Read again now") |

## UNVERIFIED: what the live check must confirm

This plugin was written from research (mautrix-meta, instaloader, yt-dlp), not against a live Instagram,
and every test runs against invented, scrubbed replies in `test/fixtures/`. So the tests pass whether or
not these guesses are right. The first live check should change only the files named here; the full list,
with how to check each, is in `docs/page-notes.md`.

| Guess | Where it lives |
|---|---|
| The five **doc ids** (they rotate), and that `window.require("<Name>$Parameters").params.id` gives the current one | `FALLBACK_DOC_IDS` in `web.ts`, `pageTokens` in `page-fns.ts` |
| The **token reads**: `require("DTSGInitialData").token`, `require("LSD").token`, the inline-JSON regexes, `jazoest` = "2" + sum of `fb_dtsg` char codes, the readable `csrftoken` / `ds_user_id` cookies | `pageTokens` in `page-fns.ts` |
| The **probe**: signed in = a `ds_user_id` cookie off the login and challenge paths; the user's name from `PolarisViewer` or a regex | `pageProbe` in `page-fns.ts` |
| The **form and variables** each query sends (relay providers, pagination variables, the requests folder `"pending"`, the send body and `send_attribution`) | `web.ts` |
| The **headers**, and that `x-ig-www-claim: 0` and the asbd id are enough | `web.ts` |
| The **response field paths** of the inbox, a thread, a message, a shared post (XMA), a send; and the REST ones (feed, media, comments, child comments, profile) | `parse-dm.ts`, `parse-rest.ts` |
| That `thread_fbid` is both the id the tools use and the `ig_thread_igid` a send wants | `parse-dm.ts`, `web.ts` |
| **Unread** (read receipts against the last message), **folders** (`folder` / `system_folder` words), **story-reply** and **shared-post** detection (address shapes, `target_id`) | `parse-dm.ts` |
| What an **enforcement** answer looks like: 429, `feedback_required`, `checkpoint_required` / `challenge_required`, the redirects, a stale doc id's message | `classify` in `web.ts` |
| That the Helper's `fetch` keeps the browser's cookies and Origin / Referer for instagram.com, and `credentials: "omit"` gets a CDN picture | `helper.ts` |

## Files

| File | What it is |
|---|---|
| `prifly-extension.json` | The manifest: the Helper sites and why, the launcher, the settings |
| `index.ts` | What prifly imports: `activate`, `choices`, `open`, `launch`, `launched`, `action` |
| `instagram.ts` | The core: poll loop, cache, reads of threads, posts, comments and pictures, the send |
| `session.ts` | Tokens and doc ids in memory, one request at a time, what each kind of answer does (pause, stop, heal) |
| `web.ts` | The recipes (`me`, `posts`, `media`, `comments`, `childComments`, `inbox`, `thread`, `send`) and `classify` |
| `parse.ts`, `parse-dm.ts`, `parse-rest.ts`, `parse-page.ts` | Tolerant zod parsers into small types |
| `page-fns.ts`, `page.ts` | The code that runs in the tab, as typed functions, and `PAGE_VERSION` with the two code strings built from them with `fn.toString()` |
| `helper.ts` | The only module touching `api.helper` |
| `debug.ts` | The raw answer kept in `<folder>/debug/` when a reply cannot be read |
| `state.ts` | `state.json`: cached conversations, ignored, links to sessions, waiting drafts, pause and checkpoint. The page's tokens are never written to disk |
| `problem.ts`, `board.ts` | The setup rows, the launcher's flag and the board |
| `launch.ts`, `pictures.ts`, `format.ts` | Open, launch and launched; pictures from the CDN on disk; transcripts |
| `drafts.ts`, `chips.ts`, `actions.ts` | The reply drafts and their send, the chips, and what the menus do |
| `tools.ts` | The five MCP tools |
| `prompt.md` | A paragraph added to every session's system prompt |
| `docs/page-notes.md` | Every unverified piece, and how to check it |
| `test/` | `fake-api.ts`, `fake-helper.ts` (answers `fetch` by URL and friendly name from `fixtures/replies/*.json`, `run` by code kind from `fixtures/pages/*.json`), `fake-clock.ts`, `harness.ts` and the tests |

An Instagram change is a change to `web.ts`, `parse-*.ts` or `page-fns.ts` and a new `PAGE_VERSION`: the
code is sent into the tab as data, so the Helper never changes for it.

## Checks

`bun install`, `bun test`, `bun run typecheck` and `bun run check` (biome: 500 lines per file, 120 per
function, cognitive complexity 15, no `any`, no `!`). Nothing uses a real network or browser.

## Try it in prifly

```sh
ln -s ~/src/prifly-ext-instagram ~/.local/share/prifly/extensions/instagram
```

Enable it in the Extensions dialog, pair the Helper, sign in to Instagram, then open the chooser.
Until prifly adds an `instagram` icon the launcher draws a dot and the chips use the `link` icon.

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
