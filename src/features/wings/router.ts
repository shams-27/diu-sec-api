import { Router } from "express";
import type { dto } from "@diu-sec/contracts";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { prisma } from "../../shared/db.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { getAdminWings, getWingBySlug } from "./queries.js";
import { updateRoster, updateWing } from "./service.js";

export const wingsRouter = Router();

// GET /api/wings — all wings ordered by name; used by the membership form picker.
wingsRouter.get(
  "/",
  asyncRoute(async (_req, res) => {
    const wings = await prisma.wing.findMany({
      orderBy: { name: "asc" },
      select: { id: true, slug: true, name: true },
    });
    const body: { wings: dto.WingOptionDto[] } = { wings };
    res.status(200).json(body);
  }),
);

// GET /api/wings/:slug — public module 03 detail with the ordered roster.
wingsRouter.get(
  "/:slug",
  asyncRoute(async (req, res) => {
    const slug = typeof req.params.slug === "string" ? req.params.slug : "";
    const wing = await getWingBySlug(slug);
    if (!wing) throw new HttpError(404, "Wing not found");
    res.status(200).json(wing);
  }),
);

// ───────── A-04 wing management (mounted at /api/admin/wings) ─────────

export const adminWingsRouter = Router();

adminWingsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    const wingId = actor.role === "WING_LEAD" ? actor.wingId ?? null : null;
    requireModule(actor, "wings", "read", wingId);
    const body: dto.WingsPageDto = await getAdminWings(wingId);
    res.status(200).json(body);
  }),
);

adminWingsRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    await updateWing(req.body, actor);
    res.status(200).json({ ok: true });
  }),
);

adminWingsRouter.post(
  "/roster",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    await updateRoster(req.body, actor);
    res.status(200).json({ ok: true });
  }),
);
