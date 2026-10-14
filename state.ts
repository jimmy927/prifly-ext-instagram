/**
 * What the plugin keeps between runs, in `state.json` in its folder: the conversations last read and
 * when, whether Instagram asked it to stop (a pause until some time, a checkpoint), and when the last
 * write went out. Read tolerantly: a file that is missing or damaged starts empty, never stops the
 * plugin; fields an older version kept are dropped.
 *
 * The page's tokens are NOT kept here: they live in memory only and are read again after a restart.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type ThreadRow, ThreadRowShape, tolerantList } from "./parse";

export type PauseReason = "" | "rate-limited" | "action-block";

export type State = {
  threads: ThreadRow[];
  /** When `threads` was read, epoch ms; 0 before the first read. */
  readAt: number;
  /** Instagram told us to slow down: nothing is asked of it before this time (epoch ms). */
  pausedUntil: number;
  pauseReason: PauseReason;
  /** Instagram asked the reader to confirm it is them: nothing is read until they say so. */
  checkpoint: boolean;
  /** When the last write (a DM, a comment, a post, an API call that changes something) went out. */
  lastWriteAt: number;
};

export function emptyState(): State {
  return {
    threads: [],
    readAt: 0,
    pausedUntil: 0,
    pauseReason: "",
    checkpoint: false,
    lastWriteAt: 0,
  };
}

const Shape = z.object({
  threads: tolerantList(ThreadRowShape),
  readAt: z.number().catch(0),
  pausedUntil: z.number().catch(0),
  pauseReason: z.enum(["", "rate-limited", "action-block"]).catch(""),
  checkpoint: z.boolean().catch(false),
  lastWriteAt: z.number().catch(0),
});

export function parseState(value: unknown): State {
  const found = Shape.safeParse(value);
  return found.success ? found.data : emptyState();
}

export async function loadState(folder: string): Promise<State> {
  try {
    return parseState(JSON.parse(await readFile(join(folder, "state.json"), "utf8")));
  } catch {
    return emptyState();
  }
}

/** Written beside the file and moved over it, so a crash never leaves half a file. */
export async function saveState(folder: string, state: State): Promise<void> {
  await mkdir(folder, { recursive: true });
  const target = join(folder, "state.json");
  const temp = `${target}.tmp`;
  await writeFile(temp, JSON.stringify(state, null, 2));
  await rename(temp, target);
}
