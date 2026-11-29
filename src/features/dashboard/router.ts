import { Router } from "express";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { asyncRoute } from "../../shared/errors.js";
import { requireUser } from "../../shared/require-user.js";
import { dashboardData } from "./queries.js";

export const dashboardRouter = Router();

// GET /api/admin/dashboard — read-only A-01; `dashboard` read; wing leads force-scoped. No audit.
dashboardRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    const body: dto.DashboardDto = await dashboardData(actor, prisma);
    res.status(200).json(body);
  }),
);
