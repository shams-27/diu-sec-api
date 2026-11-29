import { Router } from "express";
import { prisma } from "../../shared/db.js";
import { asyncRoute } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { getAdminResources, getResourcesPage } from "./queries.js";
import { upsertResource } from "./service.js";

export const resourcesRouter = Router();

// GET /api/resources?type= — public module 11.
resourcesRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    res.status(200).json(await getResourcesPage(req.query.type as string | undefined));
  }),
);

// ───────── A-11 resources management (mounted at /api/admin/resources) ─────────

export const adminResourcesRouter = Router();

adminResourcesRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "resources", "read");
    res.status(200).json(await getAdminResources());
  }),
);

adminResourcesRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "resources", "write");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { saved, created } = await upsertResource(body, actor.id);
    res.status(created ? 201 : 200).json(saved);
  }),
);
