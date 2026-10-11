/**
 * Instagram, in prifly: what prifly imports. Your own Instagram is read in your own signed-in browser
 * through the prifly Helper (`api.helper`), with the same requests instagram.com's web client sends,
 * never through Meta's API. "From an Instagram DM…" lays the DMs out; the tools let a session read
 * them, your posts and comments, and draft replies the reader approves. See README.md and
 * docs/page-notes.md.
 */

import type {
  ActionPicked,
  ExtensionApi,
  Launch,
  LaunchBoard,
  LaunchChoice,
  LaunchItem,
} from "@prifly/extension-api";
import { action as runAction } from "./actions";
import { choices as boardChoices, syncFlag } from "./board";
import { showChips } from "./chips";
import { createHelper } from "./helper";
import { type Clock, Instagram, realClock } from "./instagram";
import { launched as linkLaunched, open as readOpen, launch as startLaunch } from "./launch";
import { loadState } from "./state";
import { instagramTools } from "./tools";

let current: Instagram | null = null;

/** The running plugin, for the tests to look inside. */
export function running(): Instagram | null {
  return current;
}

export async function activate(api: ExtensionApi): Promise<() => void> {
  return await activateWith(api, realClock, Math.random);
}

/** `activate` with the clock and the dice given, which is how the tests move time by hand. */
export async function activateWith(
  api: ExtensionApi,
  clock: Clock,
  random: () => number,
): Promise<() => void> {
  const state = await loadState(api.folder);
  const instagram = new Instagram(api, createHelper(api), state, clock, random, {
    changed: () => {
      showChips(instagram);
      syncFlag(instagram);
    },
  });
  current = instagram;
  api.tools?.register(instagramTools(() => current));
  api.onSettings?.(() => instagram.settingsChanged());
  const stop = instagram.start();
  instagram.changed();
  api.log("activated", { threads: state.threads.length, drafts: state.drafts.length });
  return () => {
    stop();
    current = null;
  };
}

function here(): Instagram {
  if (current === null) throw new Error("The Instagram extension is not running");
  return current;
}

/** The setup row, or the board of DMs narrowed by what the reader typed. */
export async function choices(
  _launchId: string,
  query: string,
): Promise<LaunchChoice[] | LaunchBoard> {
  return await boardChoices(here(), query);
}

/** One conversation, read. */
export async function open(_launchId: string, key: string): Promise<LaunchItem> {
  return await readOpen(here(), key);
}

/** The session a picked conversation starts. */
export async function launch(
  _launchId: string,
  key: string,
  input: string,
  how?: { again: boolean },
): Promise<Launch> {
  return await startLaunch(here(), key, input, how?.again === true);
}

/** The session it became. */
export async function launched(_launchId: string, key: string, sessionId: string): Promise<void> {
  await linkLaunched(here(), key, sessionId);
}

/** A menu item of a board card or a chip. */
export async function action(
  key: string,
  actionId: string,
  _picked?: ActionPicked,
): Promise<string> {
  return await runAction(here(), key, actionId);
}
