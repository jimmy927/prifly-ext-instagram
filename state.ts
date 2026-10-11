/**
 * What the plugin keeps between runs, in `state.json` in its folder: the conversations last read and
 * when, the ones the reader said never to start a session from, which sessions are linked to which
 * conversation, the replies sessions drafted that wait for the reader, and whether Instagram asked
 * it to stop (a pause until some time, a checkpoint). Read tolerantly: a file that is missing or
 * damaged starts empty, never stops the plugin.
 *
 * The page's tokens are NOT kept here: they live in memory only and are read again after a restart.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type ThreadRow, ThreadRowShape, tolerantList } from "./parse";

export type Draft = {
  id: string;
  /** The full id of the session that wrote it. */
  session: string;
  thread: string;
  name: string;
  text: string;
  at: number;
};

export type PauseReason = "" | "rate-limited" | "action-block";

export type State = {
  threads: ThreadRow[];
  /** When `threads` was read, epoch ms; 0 before the first read. */
  readAt: number;
  ignored: string[];
  /** Conversation id to the ids of the sessions linked to it. */
  links: Record<string, string[]>;
  drafts: Draft[];
  /** Instagram told us to slow down: nothing is asked of it before this time (epoch ms). */
  pausedUntil: number;
  pauseReason: PauseReason;
  /** Instagram asked the reader to confirm it is them: nothing is read until they say so. */
  checkpoint: boolean;
  /** When the last reply was sent, epoch ms. */
  lastSendAt: number;
};

export function emptyState(): State {
  return {
    threads: [],
    readAt: 0,
    ignored: [],
    links: {},
    drafts: [],
    pausedUntil: 0,
    pauseReason: "",
    checkpoint: false,
    lastSendAt: 0,
  };
}

const Drafts = tolerantList(
  z.object({
    id: z.string(),
    session: z.string(),
    thread: z.string(),
    name: z.string().catch(""),
    text: z.string(),
    at: z.number().catch(0),
  }),
);

const Shape = z.object({
  threads: tolerantList(ThreadRowShape),
  readAt: z.number().catch(0),
  ignored: tolerantList(z.string()),
  links: z
    .record(z.string(), tolerantList(z.string()))
    .catch({})
    .transform((links) =>
      Object.fromEntries(Object.entries(links).filter(([, ids]) => ids.length > 0)),
    ),
  drafts: Drafts,
  pausedUntil: z.number().catch(0),
  pauseReason: z.enum(["", "rate-limited", "action-block"]).catch(""),
  checkpoint: z.boolean().catch(false),
  lastSendAt: z.number().catch(0),
});

export function parseState(value: unknown): State {
  const found = Shape.safeParse(value);
  if (!found.success) return emptyState();
  return {
    ...found.data,
    drafts: found.data.drafts.map((d) => ({ ...d, name: d.name === "" ? d.thread : d.name })),
  };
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
