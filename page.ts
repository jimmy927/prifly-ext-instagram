/**
 * The code strings sent into the reader's instagram.com tab (`api.helper.run`, MAIN world). They are
 * data: an Instagram change is a new release of this plugin, never a change to the Helper.
 *
 * Each string is a self-contained `(async () => { ... })()`. The functions of `page-fns.ts` are put in
 * with `fn.toString()`, the inputs are embedded as JSON, and the value it ends in is plain JSON
 * stamped with `version`. The first line is a comment naming the kind, which the tests' fake Helper
 * answers by.
 *
 * Reading in the tab is only for what fetch cannot see: the page's tokens, the doc ids its bundles
 * use, and whether the reader is signed in. The tab is never navigated.
 */

import { pageCookie, pageNeed, pageProbe, pageScripts, pageTokens } from "./page-fns";
import { DOC_NAMES } from "./web";

export const PAGE_VERSION = "2026-10-c";

export type CodeKind = "probe" | "tokens";

type PageFn = (...args: never[]) => unknown;

/** The string for one kind: the helper functions it needs, then the main one called with the inputs. */
function build(kind: CodeKind, main: PageFn, helpers: PageFn[], args: unknown): string {
  const source = [...helpers, main].map((fn) => fn.toString()).join("\n");
  const call = `${main.name}(window, document, ${JSON.stringify(args)})`;
  return `/* instagram:${kind} ${PAGE_VERSION} */\n(async () => {\n${source}\nreturn await ${call};\n})()`;
}

/** `{state: "signed-in" | "signed-out" | "checkpoint", username, userId}`. */
export function probeCode(): string {
  const helpers = [pageCookie, pageNeed, pageScripts];
  return build("probe", pageProbe, helpers, { version: PAGE_VERSION });
}

/** `{fb_dtsg, lsd, deviceId, jazoest, ajax, csrf, userId, docIds: {friendlyName: id}}`. */
export function tokensCode(): string {
  const helpers = [pageCookie, pageNeed, pageScripts];
  return build("tokens", pageTokens, helpers, { version: PAGE_VERSION, docNames: DOC_NAMES });
}
