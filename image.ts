/**
 * A local picture for `instagram_post`, checked before the reader is asked: it exists, it is a JPEG or
 * a PNG by its own bytes (not its name), it is not too big, and its shape is one Instagram's feed takes
 * without cropping (from 4:5 tall to 1.91:1 wide). The width and height, as shown (a JPEG's EXIF
 * orientation turns them), go into the upload's `x-instagram-rupload-params`.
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

/**
 * The EXIF orientation (1 to 8) of an APP1 segment whose data starts at `start`, or 1 when it has
 * none. 5 to 8 mean the picture is shown turned a quarter, so its width and height swap.
 */
export function exifOrientation(bytes: Buffer, start: number, end: number): number {
  if (end > bytes.length || bytes.toString("latin1", start, start + 6) !== "Exif\0\0") return 1;
  const tiff = start + 6;
  const order = bytes.toString("latin1", tiff, tiff + 2);
  if (order !== "II" && order !== "MM") return 1;
  const little = order === "II";
  const u16 = (at: number) => (little ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at));
  const u32 = (at: number) => (little ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at));
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count && ifd + 2 + i * 12 + 12 <= end; i++) {
    const entry = ifd + 2 + i * 12;
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return 1;
}

/** A JPEG's size as shown: its first start-of-frame segment, turned by its EXIF orientation. */
export function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  let at = 2;
  let orientation = 1;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at++;
      continue;
    }
    const length = bytes.readUInt16BE(at + 2);
    if (marker === 0xe1) orientation = exifOrientation(bytes, at + 4, at + 2 + length);
    if (isFrame(marker)) {
      const height = bytes.readUInt16BE(at + 5);
      const width = bytes.readUInt16BE(at + 7);
      return orientation >= 5 && orientation <= 8
        ? { width: height, height: width }
        : { width, height };
    }
    at += 2 + length;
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
