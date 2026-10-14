/**
 * A local picture for `instagram_post`, checked before the reader is asked: it exists, it is a JPEG or
 * a PNG by its own bytes (not its name), it is not too big, and its shape is one Instagram's feed takes
 * without cropping (from 4:5 tall to 1.91:1 wide). The width and height go into the upload's
 * `x-instagram-rupload-params`.
 */

import { readFile, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

export type PictureType = "image/jpeg" | "image/png";

export type Picture = {
  path: string;
  type: PictureType;
  bytes: Buffer;
  width: number;
  height: number;
};

/** The most bytes a photo may have. */
export const MOST_BYTES = 8 * 1024 * 1024;
/** Instagram's feed takes 4:5 (0.8) up to 1.91:1 without a crop. */
export const NARROWEST = 0.8;
export const WIDEST = 1.91;

function typeOf(bytes: Buffer): PictureType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return png.every((byte, i) => bytes[i] === byte) ? "image/png" : null;
}

/** A PNG's size, from its IHDR chunk. */
export function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24 || bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Start-of-frame markers carry the size: C0 to CF, except C4 (DHT), C8 (JPG) and CC (DAC). */
function isFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** A JPEG's size, from its first start-of-frame segment. */
export function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  let at = 2;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (isFrame(marker)) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

function sizeOf(path: string, bytes: Buffer, type: PictureType) {
  const size = type === "image/png" ? pngSize(bytes) : jpegSize(bytes);
  if (size === null || size.width === 0 || size.height === 0) {
    throw new Error(`${path} is not a readable ${type === "image/png" ? "PNG" : "JPEG"}.`);
  }
  const ratio = size.width / size.height;
  if (ratio < NARROWEST || ratio > WIDEST) {
    throw new Error(
      `${path} is ${size.width}×${size.height}; Instagram's feed takes from 4:5 tall to 1.91:1 wide. Crop it first.`,
    );
  }
  return size;
}

/** Reads and checks the picture; every refusal is an Error that says why, before anything is asked. */
export async function readPicture(path: string): Promise<Picture> {
  if (!isAbsolute(path)) throw new Error("path must be the absolute path of a JPEG or PNG file.");
  const info = await stat(path).catch(() => null);
  if (info === null || !info.isFile()) throw new Error(`There is no file at ${path}.`);
  if (info.size === 0) throw new Error(`${path} is empty.`);
  if (info.size > MOST_BYTES) {
    throw new Error(`${path} is ${(info.size / 1_048_576).toFixed(1)} MB; a photo may be 8 MB.`);
  }
  const bytes = await readFile(path);
  const type = typeOf(bytes);
  if (type === null) throw new Error(`${path} is not a JPEG or a PNG.`);
  return { path, type, bytes, ...sizeOf(path, bytes, type) };
}
