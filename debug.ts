/**
 * The raw answer of a request whose shape the plugin could not read, kept for the next round of work:
 * `<api.folder>/debug/<name>.json`, one file per request name, the last one only. Always on: it fires
 * only on a failure and stays on the reader's own disk (docs/page-notes.md).
 *
 * Never written: the request (its headers, its form), the page's tokens (`fb_dtsg`, `lsd`, `csrftoken`)
 * wherever they appear in the answer, and the answer's `set-cookie`.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Fetched } from "./helper";

/** The body is cut here, in characters. */
export const MAX_BODY = 2 * 1024 * 1024;

export type KeepInput = {
  folder: string;
  at: number;
  /** The recipe's name: the friendly name of a GraphQL call, else the REST route's name. */
  name: string;
  isGraphql: boolean;
  /** The request's URL; for REST its path is the file's name. */
  requestUrl: string;
  docId: string | null;
  pageVersion: string;
  reply: Fetched;
  /** Token values to remove from the body wherever they appear. */
  secrets: string[];
};

/** The file's name without its extension: the friendly name, else the REST path as a slug. */
export function slug(input: { name: string; isGraphql: boolean; requestUrl: string }): string {
  let raw = input.name;
  if (!input.isGraphql) {
    try {
      raw = new URL(input.requestUrl).pathname;
    } catch {
      raw = input.requestUrl;
    }
  }
  const cleaned = raw.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (cleaned || "answer").slice(0, 120);
}

function scrub(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join("[removed]");
  }
  return out;
}

/** Writes the file; returns its path. */
export async function keepRaw(input: KeepInput): Promise<string> {
  const dir = join(input.folder, "debug");
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${slug(input)}.json`);
  const headers = Object.fromEntries(
    Object.entries(input.reply.headers).filter(([key]) => key.toLowerCase() !== "set-cookie"),
  );
  const record = {
    at: input.at,
    url: input.reply.url || input.requestUrl,
    status: input.reply.status,
    friendlyName: input.isGraphql ? input.name : null,
    docId: input.docId,
    pageVersion: input.pageVersion,
    headers,
    body: scrub(input.reply.body.slice(0, MAX_BODY), input.secrets),
  };
  await writeFile(path, JSON.stringify(record, null, 2));
  return path;
}
