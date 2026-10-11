/**
 * What the chooser "From an Instagram DM…" shows: one setup row when something stands between the
 * reader and their DMs, otherwise a board of Unread, Primary and (when the setting is on) Requests.
 * The launcher's glow carries the same words while a setup row applies.
 */

import type { LaunchBoard, LaunchChoice } from "@prifly/extension-api";
import { stamp, threadUrl } from "./format";
import type { Instagram } from "./instagram";
import type { LastKind, ThreadRow } from "./parse";
import type { Problem } from "./problem";

export const LAUNCH_ID = "dm";
export const SHOW_IGNORED = "view:ignored";
export const REFRESH = "view:refresh";

/** The glow on the launcher: warning while a setup row applies, off otherwise. */
export function syncFlag(ig: Instagram): void {
  const problem = ig.problem();
  ig.api.flag(LAUNCH_ID, problem === null ? null : { tone: "warning", hint: problem.title });
}

const REFRESH_ROW: LaunchChoice = {
  key: REFRESH,
  title: "Read again now",
  group: "prifly",
  detail: "Looks at your DMs again.",
  tone: "muted",
};

function setupRows(problem: Problem): LaunchChoice[] {
  const row: LaunchChoice = {
    key: problem.key,
    title: problem.title,
    detail: problem.detail,
    tone: "warning",
  };
  // After a sign-in or a check the reader says when they are done; nothing else reads before then.
  const again = problem.key === "setup:sign-in" || problem.key === "setup:checkpoint";
  return again ? [row, REFRESH_ROW] : [row];
}

function matches(row: ThreadRow, words: string): boolean {
  const haystack = `${row.name} ${row.usernames.join(" ")} ${row.snippet}`.toLowerCase();
  return words.split(/\s+/).every((word) => haystack.includes(word));
}

const KIND_WORDS: Partial<Record<LastKind, string>> = {
  story: "story reply",
  post: "shared post",
  reel: "shared reel",
  link: "shared link",
  video: "video",
};

/** What the last message was, in a few words, beyond its text. */
function aboutLast(row: ThreadRow): string {
  if (row.pictures > 0) return `${row.pictures} picture${row.pictures === 1 ? "" : "s"}`;
  return KIND_WORDS[row.lastKind] ?? "";
}

function card(ig: Instagram, row: ThreadRow, ignored: boolean): LaunchChoice {
  const sessions = ig.sessionsOf(row.id);
  const detail = [row.snippet, aboutLast(row), stamp(row.atMs)]
    .filter((part) => part !== "")
    .join(" · ");
  const choice: LaunchChoice = {
    key: row.id,
    title: row.name,
    group: row.folder === "requests" ? "requests" : row.unread ? "unread" : "primary",
    people: [row.name],
    tone: row.unread ? "info" : "muted",
    url: threadUrl(row.id),
    actions: [
      { id: "open", label: "Open in Instagram" },
      ignored
        ? { id: "unignore", label: "Show on the board again" }
        : { id: "ignore", label: "Never start a session from this" },
    ],
  };
  if (detail !== "") choice.detail = detail;
  if (sessions.length === 0) return choice;
  return {
    ...choice,
    started: true,
    input: {
      title: "Already a session. Type “again” to start another one anyway.",
      placeholder: "again",
    },
  };
}

function viewRows(ig: Instagram): LaunchChoice[] {
  const count = ig.state.ignored.filter((id) => ig.row(id) !== undefined).length;
  const toggle: LaunchChoice = ig.showIgnored
    ? { key: SHOW_IGNORED, title: "Back to the board", group: "prifly", tone: "muted" }
    : {
        key: SHOW_IGNORED,
        title: `Show ignored conversations (${count})`,
        group: "prifly",
        detail: "Conversations you said never to start a session from.",
        tone: "muted",
      };
  return [REFRESH_ROW, toggle];
}

/** The board, or the setup row; reads once first when the cache has gone cold. */
export async function choices(ig: Instagram, query: string): Promise<LaunchChoice[] | LaunchBoard> {
  await ig.ensureFresh().catch(() => undefined);
  syncFlag(ig);
  const problem = ig.problem();
  if (problem !== null) return setupRows(problem);
  if (ig.state.readAt === 0) {
    return setupRows({
      key: "setup:retry",
      title: "Could not read your Instagram yet",
      detail: `${ig.lastError || "No answer from the browser yet."} Picking this tries again.`,
      opensTab: false,
    });
  }
  const words = query.trim().toLowerCase();
  const ignored = new Set(ig.state.ignored);
  const requests = ig.readRequests();
  const rows = ig.state.threads
    .filter((row) => ignored.has(row.id) === ig.showIgnored)
    .filter((row) => row.folder === "primary" || requests)
    .filter((row) => matches(row, words));
  return {
    columns: [
      { id: "unread", name: "Unread" },
      { id: "primary", name: "Primary" },
      ...(requests ? [{ id: "requests", name: "Requests" }] : []),
    ],
    items: rows.map((row) => card(ig, row, ignored.has(row.id))),
    actions: viewRows(ig),
  };
}
