/**
 * The one line Settings → Extensions shows for this plugin (`api.status`): not asked yet, connected
 * with what the last tool read found, or not connected and why, in a few words.
 */

const MOST_REASON = 120;

/** What the line says before any tool has read Instagram. */
export const NOT_CHECKED =
  "Not checked yet: asks Instagram only when a session uses an Instagram tool";

/** "Connected through Chrome 154 · 3 unread · checked 14:02", from the last inbox read a tool made. */
export function connectedLine(browser: string, unread: number, checkedAt: number): string {
  const at = new Date(checkedAt).toLocaleTimeString("sv-SE", { timeStyle: "short" });
  return [
    browser === "" ? "Connected" : `Connected through ${browser}`,
    `${unread} unread`,
    `checked ${at}`,
  ].join(" · ");
}

/** "Not connected: <the first sentence of why>", short. */
export function notConnectedLine(why: string): string {
  const first = why.split(/(?<=\.)\s/)[0]?.trim() ?? "";
  const reason = first.replace(/\.$/, "") || "no answer from Instagram";
  return `Not connected: ${reason.length > MOST_REASON ? `${reason.slice(0, MOST_REASON - 1)}…` : reason}`;
}
