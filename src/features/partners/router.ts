import { Router } from "express";
import { sponsorSchema } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { removeUpload, saveImageUpload } from "../../shared/storage.js";
import { getAdminSponsors, getSponsorsPage } from "./queries.js";
import { upsertSponsor } from "./service.js";

export const partnersRouter = Router();

// GET /api/partners — public module 12.
partnersRouter.get(
  "/",
  asyncRoute(async (_req, res) => {
    res.status(200).json(await getSponsorsPage());
  }),
);

// ───────── A-11 sponsor management (mounted at /api/admin/sponsors) ─────────

export const adminSponsorsRouter = Router();

adminSponsorsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "sponsors", "read");
    res.status(200).json(await getAdminSponsors());
  }),
);

adminSponsorsRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "sponsors", "write");
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!sponsorSchema.safeParse(body).success) throw new HttpError(400, "Invalid sponsor");
    const uploaded: string[] = [];
    try {
      const logo = typeof body.logo === "string" ? body.logo : "";
      if (logo.startsWith("data:")) {
        const url = await saveImageUpload(logo, "sponsor-logo");
        body.logoUrl = url;
        uploaded.push(url);
      } else if (logo && body.logoUrl === undefined) {
        body.logoUrl = logo;
      }
      const { saved, created } = await upsertSponsor(body, actor.id);
      res.status(created ? 201 : 200).json(saved);
    } catch (error) {
      await Promise.all(uploaded.map((url) => removeUpload(url)));
      throw error;
    }
  }),
);
