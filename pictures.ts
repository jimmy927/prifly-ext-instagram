/**
 * Pictures from Instagram's CDN, fetched through the Helper (as base64, no cookies sent) and saved
 * under `<extension folder>/threads/<id>/`. A thread is read slowly and paced, so at most ten of its
 * newest pictures are fetched for one read; the rest stay as their addresses in the transcript.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Launch } from "@prifly/extension-api";
import { INLINE_TYPES, type InlineType, type Saved, safeName } from "./format";
import type { Instagram, PictureBytes, ThreadRead } from "./instagram";
import type { Message } from "./parse";

/** The most pictures one read fetches. */
export const MOST_FETCHED = 10;
/** What one opening message may carry: twenty pictures, 16 MB of them. */
const MOST_CARRIED = 20;
const CARRIED_LIMIT = 16_000_000;

function extensionOf(mediaType: string): string {
  const sub = mediaType.split("/")[1] ?? "bin";
  return (sub === "jpeg" ? "jpg" : sub).replace(/[^a-z0-9]/g, "") || "bin";
}

export async function save(dir: string, name: string, bytes: PictureBytes): Promise<Saved> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${name}.${extensionOf(bytes.mediaType)}`);
  await writeFile(path, Buffer.from(bytes.base64, "base64"));
  return { path, ...bytes };
}

/**
 * Fetches the newest `MOST_FETCHED` pictures of the messages and saves them, numbered in message
 * order; says where each went, by address. A picture that could not be fetched is not in the map.
 */
export async function savePictures(
  ig: Instagram,
  dir: string,
  messages: Message[],
): Promise<Map<string, Saved>> {
  const urls = [...new Set(messages.flatMap((message) => message.pictures))].slice(-MOST_FETCHED);
  const saved = new Map<string, Saved>();
  let count = 0;
  for (const url of urls) {
    count++;
    const bytes = await ig.fetchPicture(url);
    if (bytes !== null) saved.set(url, await save(dir, String(count), bytes));
  }
  return saved;
}

/** A thread read, with its pictures saved under `<folder>/threads/<id>/`. */
export async function readAndSave(ig: Instagram, id: string, max: number) {
  const read: ThreadRead = await ig.readThread(id, max);
  const dir = join(ig.api.folder, "threads", safeName(id));
  const saved = await savePictures(ig, dir, read.messages);
  return { read, dir, saved };
}

function inlineType(mediaType: string): InlineType | null {
  return INLINE_TYPES.find((type) => type === mediaType) ?? null;
}

/** The pictures a first message can carry: the newest of a type a turn takes, within the size. */
export function carried(saved: Iterable<Saved>): NonNullable<Launch["images"]> {
  const out: NonNullable<Launch["images"]> = [];
  let total = 0;
  for (const file of [...saved].reverse()) {
    const mediaType = inlineType(file.mediaType);
    if (mediaType === null || out.length >= MOST_CARRIED) continue;
    total += file.base64.length;
    if (total <= CARRIED_LIMIT) out.unshift({ mediaType, data: file.base64 });
  }
  return out;
}
