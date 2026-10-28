/**
 * A fake of prifly's `api`, for this extension's own tests: everything it is asked to show, log,
 * flag, confirm, say on the status line or register is kept to look at, and the Helper is the one the
 * test gives it. The confirm card answers what `confirms` says (Confirm unless told otherwise).
 *
 *     const fake = fakeApi({ helper: fakeHelper().helper });
 *     await activate(fake.api);
 *     expect(await fake.callTool("instagram_inbox", {})).toContain("…");
 */

import type {
  ConfirmSpec,
  Decoration,
  ExtensionApi,
  ExtensionHelperApi,
  ExtensionPickAnswer,
  ExtensionSession,
  ExtensionTool,
  LauncherFlag,
  SettingValues,
} from "@prifly/extension-api";

/** What the extension did with the fake api, to look at in a test. */
export type FakeApi = {
  api: ExtensionApi;
  /** The tools of the last `tools.register`. */
  tools: () => ExtensionTool[];
  /** Calls one registered tool the way a session would; the pick card answers `pick`. */
  callTool: (
    name: string,
    args: Record<string, unknown>,
    pick?: ExtensionPickAnswer,
    session?: string,
  ) => Promise<string>;
  shown: { bySession: Record<string, Decoration[]>; statusBar: Decoration[] }[];
  flags: Map<string, LauncherFlag | null>;
  notices: { text: string; tone: string | undefined; session: string | undefined }[];
  logs: { event: string; fields: Record<string, unknown> | undefined }[];
  /** What the extension handed sessions through `api.prompt`. */
  prompts: { session: string; text: string }[];
  /** Every confirm card asked, in order. */
  confirms: ConfirmSpec[];
  /** What the next cards answer: true is Confirm, false is Cancel. */
  answer: { confirm: boolean };
  /** Every editable card asked (`confirmEdit`), in order. */
  edits: (ConfirmSpec & { content: string })[];
  /** What the next editable cards answer: the text as the reader left it, null for Cancel; unset, the text unedited. */
  edited: { text: string | null | undefined };
  /** Every status line said, in order. */
  statuses: string[];
};

/** A fake `api`; parts left out of `options` are prifly's quiet defaults. */
export function fakeApi(
  options: {
    settings?: SettingValues;
    folder?: string;
    sessions?: ExtensionSession[];
    helper?: ExtensionHelperApi;
    /** No `confirm` and no `status`, as on a prifly older than extension-api 0.6. */
    old?: boolean;
    /** A prifly with "confirm-edit": `confirmEdit` and the feature, answering `edited`. */
    editable?: boolean;
  } = {},
): FakeApi {
  let tools: ExtensionTool[] = [];
  const fake: Omit<FakeApi, "api" | "tools" | "callTool"> = {
    shown: [],
    flags: new Map(),
    notices: [],
    logs: [],
    prompts: [],
    confirms: [],
    answer: { confirm: true },
    edits: [],
    edited: { text: undefined },
    statuses: [],
  };
  const known = options.sessions ?? [];
  const api: ExtensionApi = {
    features: [
      "settings",
      "start-session",
      "session-lookup",
      "helper",
      "confirm",
      "status",
      ...(options.editable === true ? ["confirm-edit"] : []),
    ],
    ...(options.helper === undefined ? {} : { helper: options.helper }),
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    tools: {
      register: (given) => {
        tools = given;
      },
    },
    show: (bySession, statusBar) => void fake.shown.push({ bySession, statusBar }),
    snoozeOptions: () => undefined,
    flag: (launchId, flag) => void fake.flags.set(launchId, flag),
    notify: (text, notifyOptions) =>
      void fake.notices.push({ text, tone: notifyOptions?.tone, session: notifyOptions?.session }),
    machines: { report: () => undefined },
    onAction: () => undefined,
    sessions: () => known,
    session: (id) => known.find((each) => each.id === id) ?? null,
    log: (event, fields) => void fake.logs.push({ event, fields }),
    folder: options.folder ?? process.cwd(),
    paths: [],
    cloud: { sessions: async () => [], transcript: async () => [] },
    accounts: () => [],
    prompt: async (session, text) => {
      fake.prompts.push({ session, text });
      return { delivered: true };
    },
    start: async () => ({ started: false, reason: "A fake api starts no session." }),
    snooze: () => undefined,
    dialog: async () => null,
    openUrl: async () => true,
    ...(options.editable === true
      ? {
          confirmEdit: async (spec: ConfirmSpec & { content: string }) => {
            fake.edits.push(spec);
            return fake.edited.text === undefined ? spec.content : fake.edited.text;
          },
        }
      : {}),
    ...(options.old === true
      ? {}
      : {
          confirm: async (spec: ConfirmSpec) => {
            fake.confirms.push(spec);
            return fake.answer.confirm;
          },
          status: (text: string) => void fake.statuses.push(text),
        }),
  };
  const callTool: FakeApi["callTool"] = (name, args, pick = null, session = "fake-session") => {
    const tool = tools.find((each) => each.name === name);
    if (tool === undefined) throw new Error(`No tool ${name} registered`);
    const ctx = {
      session,
      scratchpad: options.folder ?? process.cwd(),
      pick: async () => pick,
      signal: new AbortController().signal,
    };
    return tool.call(args, ctx);
  };
  return { api, tools: () => tools, callTool, ...fake };
}
