import { Router } from "express";
import { roleAssignmentSchema } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { getAccessUsers } from "./queries.js";
import { assignRole } from "./service.js";

export const accessRouter = Router();

// GET /api/admin/access — A-12 user list; `access` read (SUPER_ADMIN only).
accessRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    res.status(200).json(await getAccessUsers(actor));
  }),
);

// PATCH /api/admin/access/:id { role, wingId } — authorize before parsing the body.
accessRouter.patch(
  "/:id",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "access", "write");
    const parsed = roleAssignmentSchema.safeParse({ ...((req.body ?? {}) as object), userId: req.params.id });
    if (!parsed.success) throw new HttpError(400, "Invalid role assignment");
    res.status(200).json(await assignRole(actor, parsed.data.userId, parsed.data));
  }),
);
