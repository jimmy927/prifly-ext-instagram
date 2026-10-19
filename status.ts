/**
 * The one line Settings → Extensions shows for this plugin (`api.status`): connected with the counts,
 * or not connected and why, in a few words.
 */

const MOST_REASON = 120;

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Connected through Chrome 154 · 2 unread DMs". */
export function connectedLine(browser: string, unread: number): string {
  return [
    browser === "" ? "Connected" : `Connected through ${browser}`,
    plural(unread, "unread DM", "unread DMs"),
  ].join(" · ");
}

/** "Connected through Chrome 154 · status read skipped (HTTP 429), retrying at 14:05": tools still work. */
export function skippedLine(browser: string, why: string, retryAt: number): string {
  const said = why.includes("429")
    ? " (HTTP 429)"
    : why.includes("feedback_required")
      ? " (feedback_required)"
      : "";
  const at = new Date(retryAt).toLocaleTimeString("sv-SE", { timeStyle: "short" });
  return [
    browser === "" ? "Connected" : `Connected through ${browser}`,
    `status read skipped${said}, retrying at ${at}`,
  ].join(" · ");
}

/** "Not connected: <the first sentence of why>", short. */
export function notConnectedLine(why: string): string {
  const first = why.split(/(?<=\.)\s/)[0]?.trim() ?? "";
  const reason = first.replace(/\.$/, "") || "no answer from Instagram";
  return `Not connected: ${reason.length > MOST_REASON ? `${reason.slice(0, MOST_REASON - 1)}…` : reason}`;
}
