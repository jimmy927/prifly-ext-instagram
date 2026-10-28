/** Small pictures for the write tests: just enough bytes for their size to be read. */

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Harness } from "./harness";

/** A JPEG's first bytes, enough for its size to be read. */
export function jpeg(width: number, height: number): Buffer {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0)];
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255];
  return Buffer.from([0xff, 0xd8, ...app0, ...sof, 0x03, ...new Array(9).fill(0), 0xff, 0xd9]);
}

export async function picture(harness: Harness, name: string, bytes: Buffer): Promise<string> {
  const path = join(harness.folder, name);
  await writeFile(path, bytes);
  return path;
}

export async function kitten(harness: Harness): Promise<string> {
  return await picture(harness, "kitten.jpg", jpeg(1080, 1350));
}
