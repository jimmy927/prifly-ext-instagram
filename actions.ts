/** What the menus do, on a board card, on a linked conversation's chip and on a waiting reply's chip. */

import { CONV_PREFIX, UNLINK_PREFIX } from "./chips";
import { DRAFT_PREFIX, discardDraft, sendDraft } from "./drafts";
import type { Instagram } from "./instagram";

async function ignore(ig: Instagram, id: string, on: boolean): Promise<string> {
  const name = ig.row(id)?.name ?? "The conversation";
  const rest = ig.state.ignored.filter((each) => each !== id);
  ig.state.ignored = on ? [...rest, id] : rest;
  await ig.save();
  ig.changed();
  return on
    ? `“${name}” is off the board. “Show ignored conversations” at the end brings it back.`
    : `“${name}” is back on the board.`;
}

async function unlink(ig: Instagram, id: string, sessionId: string): Promise<string> {
  const rest = (ig.state.links[id] ?? []).filter((each) => each !== sessionId);
  if (rest.length > 0) ig.state.links[id] = rest;
  else delete ig.state.links[id];
  await ig.save();
  ig.changed();
  return `Unlinked “${ig.row(id)?.name ?? "the conversation"}” from the session.`;
}

/** The menu item `actionId` of the item `key`; what it returns is said to the reader. */
export async function action(ig: Instagram, key: string, actionId: string): Promise<string> {
  if (key.startsWith(DRAFT_PREFIX)) {
    const id = key.slice(DRAFT_PREFIX.length);
    if (actionId === "send") return await sendDraft(ig, id);
    if (actionId === "discard") return await discardDraft(ig, id);
    throw new Error(`Nothing to do for ${actionId}`);
  }
  const id = key.startsWith(CONV_PREFIX) ? key.slice(CONV_PREFIX.length) : key;
  if (actionId === "open") return await ig.openTab();
  if (actionId === "ignore" || actionId === "unignore") {
    return await ignore(ig, id, actionId === "ignore");
  }
  if (actionId.startsWith(UNLINK_PREFIX)) {
    return await unlink(ig, id, actionId.slice(UNLINK_PREFIX.length));
  }
  throw new Error(`Nothing to do for ${actionId}`);
}
