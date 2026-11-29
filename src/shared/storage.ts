import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { IMAGE_MIME, MAX_IMAGE_BYTES, MAX_PDF_BYTES } from "@diu-sec/contracts";
import { HttpError } from "./errors.js";

/** Local upload root, resolved from the compiled or source module so cwd cannot change it. */
export const uploadsDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "uploads");

const DATA_URL = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]*={0,2})$/i;
const SAFE_PREFIX = /^[A-Za-z0-9_-]{1,64}$/;
const UPLOAD_NAME = /^[A-Za-z0-9_-]+\.(png|jpe?g|webp|pdf)$/i;

function uploadTarget(url: string): string | null {
  if (!url.startsWith("/uploads/")) return null;
  const name = url.slice("/uploads/".length);
  if (!UPLOAD_NAME.test(name)) return null;
  const target = resolve(uploadsDir, name);
  return dirname(target) === uploadsDir ? target : null;
}

/** Writes a validated base64 image to uploads/; returns its public URL. */
export async function saveImageUpload(dataUrl: string, prefix: string): Promise<string> {
  if (!SAFE_PREFIX.test(prefix)) throw new HttpError(400, "Invalid upload prefix");
  const match = DATA_URL.exec(dataUrl);
  if (!match) throw new HttpError(400, "Expected a base64 image data URL");

  const mime = match[1].toLowerCase();
  if (!(IMAGE_MIME as readonly string[]).includes(mime)) throw new HttpError(415, "Unsupported image type");

  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length === 0 || bytes.toString("base64") !== match[2]) throw new HttpError(400, "Invalid base64 data");
  if (bytes.length > MAX_IMAGE_BYTES) throw new HttpError(400, "Image exceeds 5 MB");

  const filename = `${prefix}-${randomBytes(12).toString("hex")}.${mime.slice(mime.indexOf("/") + 1)}`;
  await mkdir(uploadsDir, { recursive: true });
  await writeFile(join(uploadsDir, filename), bytes);
  return `/uploads/${filename}`;
}

/** Stores generated PDF bytes under uploads/; returns its public URL. */
export async function savePdf(bytes: Uint8Array, prefix = "cert"): Promise<string> {
  if (!SAFE_PREFIX.test(prefix)) throw new HttpError(400, "Invalid upload prefix");
  const filename = `${prefix}-${randomBytes(12).toString("hex")}.pdf`;
  await mkdir(uploadsDir, { recursive: true });
  await writeFile(join(uploadsDir, filename), bytes);
  return `/uploads/${filename}`;
}

/** Writes a validated base64 PDF to uploads/; returns its public URL. */
export async function savePdfUpload(dataUrl: string, prefix: string): Promise<string> {
  if (!SAFE_PREFIX.test(prefix)) throw new HttpError(400, "Invalid upload prefix");
  const match = DATA_URL.exec(dataUrl);
  if (!match) throw new HttpError(400, "Expected a base64 PDF data URL");

  const mime = match[1].toLowerCase();
  if (mime !== "application/pdf") throw new HttpError(415, "Unsupported PDF type");

  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length === 0 || bytes.toString("base64") !== match[2]) throw new HttpError(400, "Invalid base64 data");
  if (bytes.length > MAX_PDF_BYTES) throw new HttpError(400, "PDF exceeds 25 MB");

  return savePdf(bytes, prefix);
}

/** Removes a file directly under uploads/; ignores anything outside it or already gone. */
export async function removeUpload(url: string): Promise<void> {
  const target = uploadTarget(url);
  if (!target) return;
  await unlink(target).catch(() => {});
}

export const removeImageUpload = removeUpload;
