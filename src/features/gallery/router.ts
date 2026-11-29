import { Router } from "express";
import { galleryAlbumSchema, galleryPhotoSchema } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { removeUpload, saveImageUpload } from "../../shared/storage.js";
import { getAdminGallery, getGalleryPage } from "./queries.js";
import { addPhoto, upsertAlbum } from "./service.js";

export const galleryRouter = Router();

// GET /api/gallery?category= — public module 13.
galleryRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    res.status(200).json(await getGalleryPage(req.query.category as string | undefined));
  }),
);

// ───────── A-11 gallery management (mounted at /api/admin/gallery) ─────────

export const adminGalleryRouter = Router();

adminGalleryRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "gallery", "read");
    res.status(200).json(await getAdminGallery());
  }),
);

adminGalleryRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "gallery", "write");
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!galleryAlbumSchema.safeParse(body).success) throw new HttpError(400, "Invalid gallery album");
    const uploaded: string[] = [];
    try {
      const cover = typeof body.cover === "string" ? body.cover : "";
      if (cover.startsWith("data:")) {
        const url = await saveImageUpload(cover, "album-cover");
        body.coverUrl = url;
        uploaded.push(url);
      } else if (cover && body.coverUrl === undefined) {
        body.coverUrl = cover;
      }
      const { saved, created } = await upsertAlbum(body, actor.id);
      res.status(created ? 201 : 200).json(saved);
    } catch (error) {
      await Promise.all(uploaded.map((url) => removeUpload(url)));
      throw error;
    }
  }),
);

adminGalleryRouter.post(
  "/photos",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "gallery", "write");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const photo = typeof body.photo === "string" ? body.photo : "";
    if (!photo.startsWith("data:")) throw new HttpError(400, "A base64 photo is required");
    if (!galleryPhotoSchema.safeParse(body).success) throw new HttpError(400, "Invalid gallery photo");
    const uploaded: string[] = [];
    try {
      const url = await saveImageUpload(photo, "gallery-photo");
      body.url = url;
      uploaded.push(url);
      const { saved } = await addPhoto(body, actor.id);
      res.status(201).json(saved);
    } catch (error) {
      await Promise.all(uploaded.map((url) => removeUpload(url)));
      throw error;
    }
  }),
);
