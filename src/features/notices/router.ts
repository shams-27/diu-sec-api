import { Router } from "express";
import { prisma } from "../../shared/db.js";
import { asyncRoute } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { getAdminNotices, getNoticesPage } from "./queries.js";
import { upsertNotice } from "./service.js";

export const noticesRouter = Router();

// GET /api/notices?category= — public module 10.
noticesRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    res.status(200).json(await getNoticesPage(req.query.category as string | undefined));
  }),
);

// ───────── A-10 notice board management (mounted at /api/admin/notices) ─────────

export const adminNoticesRouter = Router();

adminNoticesRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "notices", "read");
    res.status(200).json(await getAdminNotices());
  }),
);

adminNoticesRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "notices", "write");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { saved, created } = await upsertNotice(body, actor.id);
    res.status(created ? 201 : 200).json(saved);
  }),
);
