/**
 * Replies a session drafted. `instagram_reply` only stores one and puts a chip on the calling session;
 * nothing reaches Instagram until the reader clicks "Send this reply", which shows the full text first.
 * The click sends it once (`IGDirectTextSendMutation`, never sent again when the answer is lost) and
 * the session is told by `api.prompt` how it went.
 */

import type { Decoration } from "@prifly/extension-api";
import { threadUrl } from "./format";
import type { Instagram } from "./instagram";
import type { ThreadRow } from "./parse";
import type { Draft } from "./state";

/** Chip icons: `instagram` is not one of prifly's yet, so the chip uses `link` until it is. */
export const CHIP_ICON = "instagram";

export const DRAFT_PREFIX = "draft:";
const MOST_DRAFTS = 20;
export const MAX_TEXT = 1000;

/** "@ada" for a one-to-one, the group's title for a group. */
export function nameOf(row: ThreadRow | undefined, fallback: string): string {
  if (row === undefined) return fallback;
  const handle = row.usernames[0];
  return !row.isGroup && handle !== undefined ? `@${handle}` : row.name;
}

export function draftChip(draft: Draft): Decoration {
  return {
    key: `${DRAFT_PREFIX}${draft.id}`,
    icon: CHIP_ICON,
    label: `Reply to ${draft.name}`,
    tone: "warning",
    details: [
      `A reply a session wrote to ${draft.name}; nothing is sent until you do it.`,
      draft.text,
    ],
    url: threadUrl(draft.thread),
    actions: [
      {
        id: "send",
        label: "Send this reply",
        confirm: `${draft.text}\n\nThis is sent to ${draft.name} from your own Instagram, as you.`,
      },
      { id: "discard", label: "Discard", destructive: true },
    ],
  };
}

/** Stores a reply for the reader to approve; the same text twice from a session is one draft. */
export async function createDraft(
  ig: Instagram,
  session: string,
  thread: string,
  text: string,
): Promise<Draft> {
  const same = ig.state.drafts.find(
    (d) => d.session === session && d.thread === thread && d.text === text,
  );
  if (same !== undefined) return same;
  const draft: Draft = {
    id: crypto.randomUUID().slice(0, 8),
    session,
    thread,
    name: nameOf(ig.row(thread), thread),
    text,
    at: ig.now(),
  };
  ig.state.drafts = [...ig.state.drafts, draft].slice(-MOST_DRAFTS);
  await ig.save();
  ig.changed();
  return draft;
}

function find(ig: Instagram, id: string): Draft {
  const draft = ig.state.drafts.find((d) => d.id === id);
  if (draft === undefined) {
    throw new Error("That reply is no longer waiting: it was already used or discarded.");
  }
  return draft;
}

async function drop(ig: Instagram, draft: Draft): Promise<void> {
  ig.state.drafts = ig.state.drafts.filter((d) => d.id !== draft.id);
  await ig.save();
  ig.changed();
}

/** The reader approved: the text is sent, once, and the session hears how it went. */
export async function sendDraft(ig: Instagram, id: string): Promise<string> {
  const draft = find(ig, id);
  const outcome = await ig.sendText(draft.thread, draft.text);
  if (outcome.state === "not-sent") {
    await ig.api.prompt(
      draft.session,
      `The reader approved your reply to ${draft.name}, but it was not sent (${outcome.reason}). Nothing went out. The reply is still waiting on your chip.`,
    );
    throw new Error(`The reply was not sent: ${outcome.reason}.`);
  }
  await drop(ig, draft);
  if (outcome.state === "unknown") {
    await ig.api.prompt(
      draft.session,
      `The reader approved your reply to ${draft.name}, but Instagram's answer was lost, so it may or may not have been sent. Do NOT send it again; ask the reader to look in Instagram.`,
    );
    throw new Error(
      `Instagram's answer was lost, so the reply to ${draft.name} may or may not have been sent. Look in Instagram before sending it again; prifly will not.`,
    );
  }
  await ig.api.prompt(
    draft.session,
    `Your reply to ${draft.name} was sent from the reader's Instagram. Do not send it again.`,
  );
  return `Sent the reply to ${draft.name}.`;
}

export async function discardDraft(ig: Instagram, id: string): Promise<string> {
  const draft = find(ig, id);
  await drop(ig, draft);
  await ig.api.prompt(
    draft.session,
    `The reader discarded your draft reply to ${draft.name}. Nothing was sent.`,
  );
  return `Discarded the reply to ${draft.name}.`;
}
