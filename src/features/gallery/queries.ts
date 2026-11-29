import type { Prisma, PrismaClient } from "@prisma/client";
import { galleryFilterSchema, type dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

export type GalleryPhotoRow = dto.GalleryPhotoDto;
export type GalleryAlbumRow = Omit<dto.GalleryAlbumDto, "createdAt" | "photos"> & { createdAt: Date };

export function toPhoto(photo: GalleryPhotoRow): dto.GalleryPhotoDto {
  return {
    id: photo.id,
    albumId: photo.albumId,
    url: photo.url,
    caption: photo.caption,
    order: photo.order,
  };
}

export function toAlbum(album: GalleryAlbumRow, photos: GalleryPhotoRow[]): dto.GalleryAlbumDto {
  return {
    id: album.id,
    title: album.title,
    category: album.category,
    coverUrl: album.coverUrl,
    photos: photos.map(toPhoto),
    createdAt: album.createdAt.toISOString(),
  };
}

/** Newest albums first, with photos ordered by display order. Invalid filters return everything. */
export async function getGalleryPage(category?: string, db: Db = prisma): Promise<dto.GalleryPageDto> {
  const parsed = galleryFilterSchema.safeParse({ category });
  const albums = await db.galleryAlbum.findMany({
    ...(parsed.success && parsed.data.category ? { where: { category: parsed.data.category } } : {}),
    orderBy: [{ createdAt: "desc" }],
    include: { photos: { orderBy: { order: "asc" } } },
  });
  return { albums: albums.map((album) => toAlbum(album, album.photos)) };
}

/** Admin list: every album with every photo, same stable ordering. */
export async function getAdminGallery(db: Db = prisma): Promise<dto.GalleryPageDto> {
  const albums = await db.galleryAlbum.findMany({
    orderBy: [{ createdAt: "desc" }],
    include: { photos: { orderBy: { order: "asc" } } },
  });
  return { albums: albums.map((album) => toAlbum(album, album.photos)) };
}
