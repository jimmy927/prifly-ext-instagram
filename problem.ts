/**
 * What stands between the reader and their DMs right now, as the one setup row the chooser shows and
 * the hint on the launcher's glow. The plugin never answers a checkpoint itself: the row only brings
 * the tab to the front.
 */

import { stamp } from "./format";
import type { Readiness } from "./helper";

export type SetupKey =
  | "setup:helper"
  | "setup:user-scripts"
  | "setup:sign-in"
  | "setup:checkpoint"
  | "setup:paused"
  | "setup:retry";

export type Problem = {
  key: SetupKey;
  title: string;
  detail: string;
  /** Picking the row brings the Instagram tab to the front. */
  opensTab: boolean;
};

export const SETUP_KEYS: readonly string[] = [
  "setup:helper",
  "setup:user-scripts",
  "setup:sign-in",
  "setup:checkpoint",
  "setup:paused",
  "setup:retry",
];

/** What the plugin knows of the account: never read yet, or one of the answers Instagram gave. */
export type Access = "unknown" | "signed-in" | "signed-out" | "checkpoint";

const HELPER: Problem = {
  key: "setup:helper",
  title: "Set up the prifly Helper",
  detail:
    "Instagram is read in your own browser through the prifly Helper: install it in Chrome or Edge and pair it in Settings → Browser Helper.",
  opensTab: false,
};

const SCRIPTS: Problem = {
  key: "setup:user-scripts",
  title: "Switch on user scripts for the prifly Helper",
  detail:
    "In your browser, open the Helper on the extensions page and switch on Allow user scripts, then open this again.",
  opensTab: false,
};

const SIGN_IN: Problem = {
  key: "setup:sign-in",
  title: "Sign in to Instagram in your browser",
  detail: "Picking this opens Instagram in your browser; sign in there however you normally do.",
  opensTab: true,
};

const CHECKPOINT: Problem = {
  key: "setup:checkpoint",
  title: "Instagram wants you to confirm it is you",
  detail:
    "Picking this opens the tab; answer Instagram's check yourself, then pick Read again now. prifly reads nothing until you do, and never answers the check.",
  opensTab: true,
};

export function pausedProblem(until: number): Problem {
  return {
    key: "setup:paused",
    title: "Instagram paused actions for a while",
    detail: `Instagram asked this account to slow down, so prifly stops reading for an hour. It tries again at ${stamp(until)}.`,
    opensTab: false,
  };
}

/** The one thing in the way, in the order that matters, or null when DMs can be read. */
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

/** A line saying why Instagram cannot be read, for a tool's error. */
export function whyNot(problem: Problem): string {
  return `${problem.title}. ${problem.detail}`;
}
