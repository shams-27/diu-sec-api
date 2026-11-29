import { Router } from "express";
import { sessionFilterSchema, type dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { getCommittee } from "./queries.js";
import {
  actOnSession,
  createSession,
  deleteCommitteeMember,
  reorderCommittee,
  saveCommitteeMember,
  uploadPortrait,
} from "./service.js";

export const committeeRouter = Router();

// GET /api/committee?year= — public module 02.
committeeRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const parsed = sessionFilterSchema.safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, "Invalid session filter");
    const body: dto.CommitteeDto = await getCommittee(parsed.data.year, undefined, prisma);
    res.status(200).json(body);
  }),
);

// ───────── A-03 committee management (mounted at /api/admin/committee) ─────────

export const adminCommitteeRouter = Router();

function parseFilter(req: { query: unknown }) {
  const parsed = sessionFilterSchema.safeParse(req.query);
  if (!parsed.success) throw new HttpError(400, "Invalid session filter");
  return parsed.data;
}

adminCommitteeRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "committee", "read");
    const filter = parseFilter(req);
    const body: dto.CommitteeDto = await getCommittee(filter.year, filter.sessionId, prisma);
    res.status(200).json(body);
  }),
);

adminCommitteeRouter.get(
  "/sessions",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "committee", "read");
    const filter = parseFilter(req);
    const body: { sessions: dto.SessionDto[] } = await getCommittee(filter.year, filter.sessionId, prisma);
    res.status(200).json(body);
  }),
);

adminCommitteeRouter.post(
  "/sessions",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "committee", "write");
    res.status(201).json(await createSession(req.body, actor));
  }),
);

adminCommitteeRouter.post(
  "/sessions/:id",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "committee", "write");
    const id = typeof req.params.id === "string" ? req.params.id : "";
    const decision = (req.body as { decision?: unknown } | undefined)?.decision;
    res.status(200).json(await actOnSession({ sessionId: id, decision }, actor));
  }),
);

adminCommitteeRouter.post(
  "/reorder",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "committee", "write");
    await reorderCommittee(req.body, actor);
    res.status(200).json({ ok: true });
  }),
);

adminCommitteeRouter.post(
  "/photo",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "committee", "write");
    const dataUrl = (req.body as { dataUrl?: unknown } | undefined)?.dataUrl;
    res.status(200).json(await uploadPortrait(dataUrl, actor));
  }),
);

adminCommitteeRouter.post(
  "/:id/delete",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "committee", "write");
    const id = typeof req.params.id === "string" ? req.params.id : "";
    await deleteCommitteeMember(id, actor);
    res.status(200).json({ ok: true });
  }),
);

adminCommitteeRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "committee", "write");
    res.status(200).json(await saveCommitteeMember(req.body, actor));
  }),
);
