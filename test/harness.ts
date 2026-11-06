/** The plugin running against the fakes: a fake api, a fake Helper, a fake clock, a folder of its own. */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionModule, ExtensionSession, SettingValues } from "@prifly/extension-api";
import * as extension from "../index";
import type { Instagram } from "../instagram";
import { type FakeApi, fakeApi } from "./fake-api";
import { type FakeClock, fakeClock } from "./fake-clock";
import { type FakeHelper, fakeHelper } from "./fake-helper";

// The module is what prifly imports: it must fit the contract as a whole.
export const module: ExtensionModule = extension;

export const SESSION: ExtensionSession = {
  id: "sess-1111",
  title: "Work on booking",
  cwd: "/work",
  state: "running",
};

/** The recorded threads, by their long ids. */
export const ADA = "340282366841710300949128000000001";
export const CREW = "340282366841710300949128000000002";
export const GRACE = "340282366841710300949128000000003";
export const STRANGER = "340282366841710300949128000000009";
export const MIN = 60_000;

export type Harness = {
  api: FakeApi;
  helper: FakeHelper;
  clock: FakeClock;
  folder: string;
  instagram: Instagram;
  stop: () => void;
  /** Lets the reads that are running end. */
  settle: () => Promise<void>;
  /** What a session's tool call does: the inbox read (when the cache is old); a failure is not thrown. */
  touch: () => Promise<void>;
  cleanup: () => Promise<void>;
};

export type Options = {
  page?: string;
  status?: Parameters<typeof fakeHelper>[1];
  settings?: SettingValues;
  sessions?: ExtensionSession[];
  folder?: string;
  /** No Helper at all on the api, as on a prifly that predates it. */
  noHelper?: boolean;
  /** No confirm card and no status line, as on a prifly older than extension-api 0.6. */
  old?: boolean;
  /** A prifly with "confirm-edit": the DM, reply and caption cards can be edited. */
  editable?: boolean;
  /** What the dice give, 0 to 1 (the random bits of a DM's offline id). */
  random?: number;
  /**
   * Whether one tool call (the inbox read) is made right after activation, as a session's first would;
   * most tests want the plugin warm. `false` leaves it as activation leaves it: nothing asked.
   */
  warm?: boolean;
  /** Runs after the fakes exist and before the plugin starts: set up replies there. */
  before?: (helper: FakeHelper) => void;
};

export async function start(options: Options = {}): Promise<Harness> {
  const folder = options.folder ?? (await mkdtemp(join(tmpdir(), "instagram-test-")));
  const helper = fakeHelper(options.page ?? "signed-in", options.status);
  options.before?.(helper);
  const clock = fakeClock();
  const api = fakeApi({
    folder,
    settings: options.settings ?? { readRequests: false },
    sessions: options.sessions ?? [SESSION],
    ...(options.noHelper === true ? {} : { helper: helper.helper }),
    ...(options.old === true ? { old: true } : {}),
    ...(options.editable === true ? { editable: true } : {}),
  });
  const stop = await extension.activateWith(api.api, clock.clock, () => options.random ?? 0.5);
  const instagram = extension.running();
  if (instagram === null) throw new Error("not running");
  const settle = () => instagram.settled();
  await settle();
  // A failed read is a result for the test to look at, not an error here.
  const touch = async () => {
    await instagram.list().catch(() => undefined);
    await settle();
  };
  if (options.warm !== false) await touch();
  return {
    api,
    helper,
    clock,
    folder,
    instagram,
    stop,
    settle,
    touch,
    cleanup: async () => {
      stop();
      await rm(folder, { recursive: true, force: true });
    },
  };
}
