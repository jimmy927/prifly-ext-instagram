/**
 * Instagram, in prifly: what prifly imports. A toolbox for sessions: your own Instagram is read and
 * written in your own signed-in browser through the prifly Helper (`api.helper`), with the same
 * requests instagram.com's web client sends, never through Meta's API. Reads run at once; every write
 * is shown on a confirm card first and sent only on Confirm. The plugin shows nothing but its status
 * line in Settings → Extensions. See README.md and docs/page-notes.md.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { createHelper } from "./helper";
import { type Clock, Instagram, realClock } from "./instagram";
import { loadState } from "./state";
import { readTools } from "./tools";
import { writeTools } from "./write-tools";

let current: Instagram | null = null;

/** The running plugin, for the tests to look inside. */
export function running(): Instagram | null {
  return current;
}

function need(): Instagram {
  if (current === null) throw new Error("The Instagram plugin is not running.");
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
  const instagram = new Instagram(api, createHelper(api), state, clock, random);
  current = instagram;
  api.tools?.register([...readTools(need), ...writeTools(need)]);
  const stop = instagram.start();
  api.log("activated", { threads: state.threads.length });
  return () => {
    stop();
    current = null;
  };
}
