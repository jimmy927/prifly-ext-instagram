/**
 * What stands between a session and the reader's Instagram right now: the words a tool's error and
 * the status line use. The plugin never answers a checkpoint itself: it stops and says so.
 */

import { stamp } from "./format";
import type { Readiness } from "./helper";

export type ProblemKind = "helper" | "user-scripts" | "sign-in" | "checkpoint" | "paused";

export type Problem = {
  kind: ProblemKind;
  title: string;
  detail: string;
  /** The status line while this is in the way. */
  status: string;
};

/** What the plugin knows of the account: never read yet, or one of the answers Instagram gave. */
export type Access = "unknown" | "signed-in" | "signed-out" | "checkpoint";

/** Said to a session whenever Instagram pushed back: it must not try again by itself. */
export const STOP = "Stop here and tell the reader; do not retry.";

const HELPER: Problem = {
  kind: "helper",
  title: "Set up the prifly Helper",
  detail:
    "Instagram is read in the reader's own browser through the prifly Helper: they install it in Chrome or Edge and pair it in Settings → Browser Helper.",
  status: "Not connected: the prifly Helper is not paired or not running",
};

const SCRIPTS: Problem = {
  kind: "user-scripts",
  title: "Switch on user scripts for the prifly Helper",
  detail:
    "In the browser, the reader opens the Helper on the extensions page and switches on Allow user scripts.",
  status: "Not connected: user scripts are off in the prifly Helper",
};

const SIGN_IN: Problem = {
  kind: "sign-in",
  title: "Sign in to Instagram in your browser",
  detail: "The reader signs in to instagram.com in the browser the Helper is paired with.",
  status: "Not connected: signed out of Instagram",
};

const CHECKPOINT: Problem = {
  kind: "checkpoint",
  title: "Instagram wants you to confirm it is you",
  detail: `The reader answers Instagram's check in their browser themselves; prifly reads and writes nothing until they say they did (instagram_resume). ${STOP}`,
  status: "Not connected: Instagram wants you to confirm it is you",
};

export function pausedProblem(until: number): Problem {
  return {
    kind: "paused",
    title: "Instagram paused actions for a while",
    detail: `Instagram asked this account to slow down, so prifly sends nothing until ${stamp(until)}. ${STOP}`,
    status: `Not connected: Instagram paused actions until ${stamp(until)}`,
  };
}

/** The one thing in the way, in the order that matters, or null when Instagram can be reached. */
export function problemOf(
  readiness: Readiness,
  access: Access,
  checkpoint: boolean,
  pausedUntil: number,
  now: number,
): Problem | null {
  if (readiness === "no-user-scripts") return SCRIPTS;
  if (readiness !== "ready") return HELPER;
  if (checkpoint || access === "checkpoint") return CHECKPOINT;
  if (pausedUntil > now) return pausedProblem(pausedUntil);
  return access === "signed-out" ? SIGN_IN : null;
}

/** A line saying why Instagram cannot be reached, for a tool's error. */
export function whyNot(problem: Problem): string {
  return `${problem.title}. ${problem.detail}`;
}
