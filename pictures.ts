/**
 * Pictures from Instagram's CDN, fetched through the Helper (as base64, no cookies sent) and saved
 * under `<extension folder>/threads/<id>/`. A thread is read slowly and paced, so at most ten of its
 * newest pictures are fetched for one read; the rest stay as their addresses in the transcript.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Saved, safeName } from "./format";
import type { Instagram, PictureBytes, ThreadRead } from "./instagram";
import type { Message } from "./parse";

/** The most pictures one read fetches. */
export const MOST_FETCHED = 10;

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
