import { Router } from "express";
import { prisma } from "../../shared/db.js";
import { asyncRoute } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { removeUpload, saveImageUpload } from "../../shared/storage.js";
import { getAdminHallOfFame, getHallOfFamePage } from "./queries.js";
import { upsertHallOfFameEntry } from "./service.js";

export const hallOfFameRouter = Router();

// GET /api/hall-of-fame?category= — public module 07.
hallOfFameRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    res.status(200).json(await getHallOfFamePage(req.query.category as string | undefined));
  }),
);

// ───────── A-09 hall of fame management (mounted at /api/admin/hall-of-fame) ─────────

export const adminHallOfFameRouter = Router();

adminHallOfFameRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "hallOfFame", "read");
    res.status(200).json(await getAdminHallOfFame());
  }),
);

adminHallOfFameRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "hallOfFame", "write");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uploaded: string[] = [];
    try {
      const image = typeof body.image === "string" ? body.image : "";
      if (image.startsWith("data:")) {
        const url = await saveImageUpload(image, "hall-of-fame");
        body.imageUrl = url;
        uploaded.push(url);
      } else if (image && body.imageUrl === undefined) {
        body.imageUrl = image;
      }
      const { saved, created } = await upsertHallOfFameEntry(body, actor.id);
      res.status(created ? 201 : 200).json(saved);
    } catch (error) {
      await Promise.all(uploaded.map((url) => removeUpload(url)));
      throw error;
    }
  }),
);
