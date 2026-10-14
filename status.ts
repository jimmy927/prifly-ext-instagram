/**
 * The one line Settings → Extensions shows for this plugin (`api.status`): connected with the counts,
 * or not connected and why, in a few words.
 */

const MOST_REASON = 120;

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Connected through Chrome 154 · 1234 followers · 2 unread DMs". */
export function connectedLine(browser: string, followers: number | null, unread: number): string {
  return [
    browser === "" ? "Connected" : `Connected through ${browser}`,
    followers === null ? "followers unknown" : plural(followers, "follower", "followers"),
    plural(unread, "unread DM", "unread DMs"),
  ].join(" · ");
}

/** "Not connected: <the first sentence of why>", short. */
export function notConnectedLine(why: string): string {
  const first = why.split(/(?<=\.)\s/)[0]?.trim() ?? "";
  const reason = first.replace(/\.$/, "") || "no answer from Instagram";
  return `Not connected: ${reason.length > MOST_REASON ? `${reason.slice(0, MOST_REASON - 1)}…` : reason}`;
}
