import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { galleryAlbumSchema, galleryPhotoSchema, type dto } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { toAlbum, toPhoto, type GalleryAlbumRow } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

function albumSnapshot(row: GalleryAlbumRow): Prisma.InputJsonValue {
  const { id, title, category, coverUrl, createdAt } = toAlbum(row, []);
  return { id, title, category, coverUrl, createdAt };
}

function photoSnapshot(photo: dto.GalleryPhotoDto): Prisma.InputJsonValue {
  const { id, albumId, url, caption, order } = photo;
  return { id, albumId, url, caption, order };
}

/** The router resolves a base64 cover to a URL first; an omitted URL preserves the stored one. */
export async function upsertAlbum(
  input: unknown,
  actorId: string,
  db: PrismaClient = prisma,
): Promise<{ saved: dto.GalleryAlbumDto; created: boolean }> {
  const parsed = galleryAlbumSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid gallery album");
  const value = parsed.data;
  const id = value.id ?? randomUUID();

  const create = { id, title: value.title, category: value.category, coverUrl: value.coverUrl ?? null };
  const update: Prisma.GalleryAlbumUncheckedUpdateInput = { title: value.title, category: value.category };
  if (value.coverUrl !== undefined) update.coverUrl = value.coverUrl;

  return db.$transaction(async (tx) => {
    const before = await tx.galleryAlbum.findUnique({ where: { id } });
    const created = !before;
    const saved = await tx.galleryAlbum.upsert({ where: { id }, create, update });
    await writeAudit(
      {
        actorId,
        action: created ? "CREATE" : "UPDATE",
        entity: "GalleryAlbum",
        entityId: saved.id,
        before: before ? albumSnapshot(before) : null,
        after: albumSnapshot(saved),
      },
      tx,
    );
    return { saved: toAlbum(saved, []), created };
  }, SERIALIZABLE);
}

/** Photo creation only. The router resolves a base64 photo to a URL; the album must exist. */
export async function addPhoto(
  input: unknown,
  actorId: string,
  db: PrismaClient = prisma,
): Promise<{ saved: dto.GalleryPhotoDto; created: boolean }> {
  const parsed = galleryPhotoSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid gallery photo");
  const value = parsed.data;
  const url = value.url;
  if (!url) throw new HttpError(400, "A photo URL is required");

  return db.$transaction(async (tx) => {
    const album = await tx.galleryAlbum.findUnique({ where: { id: value.albumId }, select: { id: true } });
    if (!album) throw new HttpError(400, "Album not found");
    const saved = await tx.galleryPhoto.create({
      data: {
        albumId: value.albumId,
        url,
        caption: value.caption ?? null,
        order: value.order,
      },
    });
    await writeAudit(
      {
        actorId,
        action: "CREATE",
        entity: "GalleryPhoto",
        entityId: saved.id,
        before: null,
        after: photoSnapshot(saved),
      },
      tx,
    );
    return { saved: toPhoto(saved), created: true };
  }, SERIALIZABLE);
}
