import { Router } from "express";
import { eventFilterSchema, type dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { clientIp } from "../../shared/rate-limit.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { getAdminEventById, getAdminEvents, getEventBySlug, getEventRegistrations, getEvents } from "./queries.js";
import { actOnEvent, checkIn, registerForEvent, saveEvent } from "./service.js";

function param(req: { params: Record<string, string | string[] | undefined> }, key: string): string {
  const value = req.params[key];
  return typeof value === "string" ? value : "";
}

function ownWing(actor: { role: string | null | undefined; wingId?: string | null }): string | null {
  return actor.role === "WING_LEAD" ? actor.wingId ?? null : null;
}

export const eventsRouter = Router();

// GET /api/events?tab= — public module 05 upcoming/past lists.
eventsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const parsed = eventFilterSchema.safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, "Invalid event filter");
    const body: dto.EventsPageDto = await getEvents(parsed.data.tab ?? "upcoming");
    res.status(200).json(body);
  }),
);

// GET /api/events/:slug — published event detail with its syllabus.
eventsRouter.get(
  "/:slug",
  asyncRoute(async (req, res) => {
    const event = await getEventBySlug(param(req, "slug"));
    if (!event) throw new HttpError(404, "Event not found");
    res.status(200).json(event);
  }),
);

// POST /api/events/:slug/registrations — public seat reservation with a QR code.
eventsRouter.post(
  "/:slug/registrations",
  asyncRoute(async (req, res) => {
    const result = await registerForEvent(param(req, "slug"), req.body, clientIp(req));
    res.status(201).json(result);
  }),
);

// ───────── A-05 event management (mounted at /api/admin/events) ─────────

export const adminEventsRouter = Router();

adminEventsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "events", "read", ownWing(actor));
    const body: dto.EventsPageDto = await getAdminEvents(ownWing(actor));
    res.status(200).json(body);
  }),
);

adminEventsRouter.get(
  "/:id",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "events", "read", ownWing(actor));
    const event = await getAdminEventById(param(req, "id"));
    if (!event) throw new HttpError(404, "Event not found");
    requireModule(actor, "events", "read", event.wingId);
    res.status(200).json(event);
  }),
);

adminEventsRouter.get(
  "/:id/registrations",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "events", "read", ownWing(actor));
    const event = await getAdminEventById(param(req, "id"));
    if (!event) throw new HttpError(404, "Event not found");
    requireModule(actor, "events", "read", event.wingId);
    res.status(200).json(await getEventRegistrations(event.id));
  }),
);

adminEventsRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "events", "write", ownWing(actor));
    await saveEvent(req.body, actor);
    res.status(200).json({ ok: true });
  }),
);

adminEventsRouter.post(
  "/:id/checkin",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "events", "write", ownWing(actor));
    res.status(200).json(await checkIn(param(req, "id"), req.body, actor));
  }),
);

adminEventsRouter.post(
  "/:id",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "events", "write", ownWing(actor));
    const body = (req.body ?? {}) as Record<string, unknown>;
    await actOnEvent({ eventId: param(req, "id"), decision: body.decision }, actor);
    res.status(200).json({ ok: true });
  }),
);
