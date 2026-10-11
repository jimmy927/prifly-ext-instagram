/** The chips: a conversation on each session linked to it, and a reply waiting on the session that wrote it. */

import type { Decoration } from "@prifly/extension-api";
import { CHIP_ICON, draftChip } from "./drafts";
import { short, stamp, threadUrl } from "./format";
import type { Instagram } from "./instagram";

export const CONV_PREFIX = "conv:";
export const UNLINK_PREFIX = "unlink:";

function linkChip(ig: Instagram, id: string, sessionId: string): Decoration {
  const row = ig.row(id);
  const name = row?.name ?? id;
  const url = threadUrl(id);
  return {
    key: `${CONV_PREFIX}${id}`,
    icon: CHIP_ICON,
    label: short(name, 30),
    tone: row?.unread === true ? "info" : "muted",
    details: [
      `Instagram: ${name}`,
      row === undefined ? "" : [row.snippet, stamp(row.atMs)].filter((p) => p !== "").join(" · "),
      url,
    ].filter((line) => line !== ""),
    url,
    actions: [
      { id: "open", label: "Open in Instagram" },
      { id: `${UNLINK_PREFIX}${sessionId}`, label: "Unlink" },
    ],
  };
}

/** Replaces everything the plugin shows: one chip per linked conversation, one per waiting reply. */
export function showChips(ig: Instagram): void {
  const bySession: Record<string, Decoration[]> = {};
  const add = (sessionId: string, chip: Decoration) => {
    bySession[sessionId] = [...(bySession[sessionId] ?? []), chip];
  };
  for (const id of Object.keys(ig.state.links)) {
    for (const sessionId of ig.sessionsOf(id)) add(sessionId, linkChip(ig, id, sessionId));
  }
  for (const draft of ig.state.drafts) add(draft.session, draftChip(draft));
  ig.api.show(bySession, []);
}
