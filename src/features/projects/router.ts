import { Router } from "express";
import { projectFilterSchema } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { getAdminProjects, getProjectsPage } from "./queries.js";
import { reviewProject, upsertProject } from "./service.js";

export const projectsRouter = Router();

// GET /api/projects?tag= — public module 08.
projectsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const parsed = projectFilterSchema.safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, "Invalid project filter");
    res.status(200).json(await getProjectsPage(parsed.data.tag));
  }),
);

// ───────── A-08 project management (mounted at /api/admin/projects) ─────────

export const adminProjectsRouter = Router();

adminProjectsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "projects", "read");
    res.status(200).json(await getAdminProjects());
  }),
);

adminProjectsRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "projects", "write");
    const { saved, created } = await upsertProject(req.body, actor.id);
    res.status(created ? 201 : 200).json(saved);
  }),
);

adminProjectsRouter.post(
  "/:id/review",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "projects", "write");
    const id = typeof req.params.id === "string" ? req.params.id : "";
    const input = { ...((req.body ?? {}) as Record<string, unknown>), id };
    res.status(200).json(await reviewProject(input, actor.id));
  }),
);
