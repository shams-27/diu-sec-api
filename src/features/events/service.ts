import { Prisma, type PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import {
  checkInSchema,
  eventActionSchema,
  eventSchema,
  registrationSchema,
  slugify,
  type dto,
} from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { rateLimited } from "../../shared/rate-limit.js";
import type { AdminActor } from "../../shared/rbac.js";
import { requireModule } from "../../shared/require-user.js";
import { toRegistrationDto } from "./queries.js";
import { newQrToken, qrDataUrl } from "./qr.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
// The event id comes from the slug path, not the request body.
const publicRegistrationSchema = registrationSchema.omit({ eventId: true });
const RATE_LIMIT_MESSAGE = "Too many submissions. Please try again in a few minutes.";
const DUPLICATE_MESSAGE = "You are already registered for this event.";
const GENERIC_REGISTRATION_MESSAGE = "Could not complete registration — please try again.";
const DUPLICATE_SLUG_MESSAGE = "An event with that title already exists.";

function uniqueTargetIncludes(error: Prisma.PrismaClientKnownRequestError, ...fields: string[]): boolean {
  const target = error.meta?.target;
  const parts = Array.isArray(target) ? target.map(String) : typeof target === "string" ? [target] : [];
  return fields.every((field) => parts.some((part) => part.includes(field)));
}

export async function registerForEvent(
  slug: string,
  input: unknown,
  ip: string,
  db: PrismaClient = prisma,
): Promise<dto.RegistrationResultDto> {
  if (await rateLimited("registration", ip, db)) throw new HttpError(429, RATE_LIMIT_MESSAGE);
  const parsed = publicRegistrationSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Check your name and email, then try again.");

  const qrToken = newQrToken();
  try {
    const qrImage = await qrDataUrl(qrToken);
    const registration = await db.$transaction(
      async (tx) => {
        const event = await tx.event.findUnique({
          where: { slug },
          select: { id: true, slug: true, status: true, capacity: true, seatsTaken: true, endsAt: true },
        });
        if (!event) throw new HttpError(404, "Event not found");
        if (event.status !== "PUBLISHED") throw new HttpError(400, "This event is not open for registration.");
        if (event.endsAt && event.endsAt < new Date()) {
          throw new HttpError(400, "Registration for this event has closed.");
        }
        const duplicate = await tx.registration.findFirst({
          where: { eventId: event.id, email: parsed.data.email },
        });
        if (duplicate) throw new HttpError(409, DUPLICATE_MESSAGE);

        // Serializable isolation plus a conditional increment prevents overbooking.
        const claimed = await tx.event.updateMany({
          where: { id: event.id, seatsTaken: { lt: event.capacity } },
          data: { seatsTaken: { increment: 1 } },
        });
        if (claimed.count === 0) throw new HttpError(409, "This event is full.");

        const created = await tx.registration.create({
          data: { eventId: event.id, name: parsed.data.name, email: parsed.data.email, qrToken },
        });
        await writeAudit(
          {
            actorId: null,
            actorEmail: parsed.data.email,
            action: "CREATE",
            entity: "Registration",
            entityId: created.id,
            after: { ...parsed.data, eventSlug: event.slug },
          },
          tx,
        );
        return toRegistrationDto(created);
      },
      SERIALIZABLE,
    );
    return { registration, qrDataUrl: qrImage };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        const duplicateEmail = uniqueTargetIncludes(error, "eventId", "email");
        throw new HttpError(409, duplicateEmail ? DUPLICATE_MESSAGE : GENERIC_REGISTRATION_MESSAGE);
      }
      if (error.code === "P2034") throw new HttpError(409, "Seats just changed — please try again.");
    }
    throw error;
  }
}

export async function checkIn(
  eventId: string,
  input: unknown,
  actor: AdminActor,
  db: PrismaClient = prisma,
): Promise<{ checkedIn: string }> {
  requireModule(actor, "events", "write", actor.wingId);
  const raw = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const parsed = checkInSchema.safeParse({ eventId, qrToken: raw.qrToken });
  if (!parsed.success) throw new HttpError(400, "Invalid check-in token");

  try {
    return await db.$transaction(
      async (tx) => {
        const event = await tx.event.findUnique({ where: { id: eventId }, select: { wingId: true } });
        if (!event) throw new HttpError(404, "Event not found");
        requireModule(actor, "events", "write", event.wingId);

        const registration = await tx.registration.findUnique({ where: { qrToken: parsed.data.qrToken } });
        if (!registration || registration.eventId !== eventId) {
          throw new HttpError(400, "Unknown QR token for this event.");
        }
        if (registration.checkedInAt) throw new HttpError(409, "Already checked in.");

        const checkedInAt = new Date();
        await tx.registration.update({ where: { id: registration.id }, data: { checkedInAt } });
        await writeAudit(
          {
            actorId: actor.id,
            action: "APPROVE",
            entity: "Registration",
            entityId: registration.id,
            after: { checkedInAt: checkedInAt.toISOString() },
          },
          tx,
        );
        return { checkedIn: registration.name };
      },
      SERIALIZABLE,
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new HttpError(409, "Check-in just changed — please try again.");
    }
    throw error;
  }
}

export async function saveEvent(input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<void> {
  requireModule(actor, "events", "write", actor.wingId);
  const parsed = eventSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid event");
  const value = parsed.data;
  if (actor.role === "WING_LEAD" && value.wingId && value.wingId !== actor.wingId) {
    throw new HttpError(403, "Forbidden");
  }
  const wingId = actor.role === "WING_LEAD" ? actor.wingId : value.wingId ?? null;
  const slug = slugify(value.title);

  try {
    await db.$transaction(
      async (tx) => {
        let existingSlug: string | undefined;
        if (value.id) {
          const before = await tx.event.findUnique({
            where: { id: value.id },
            select: { wingId: true, slug: true },
          });
          if (!before) throw new HttpError(404, "Event not found");
          requireModule(actor, "events", "write", before.wingId);
          existingSlug = before.slug;
        }

        const data = {
          type: value.type,
          slug: existingSlug ?? slug,
          title: value.title,
          description: value.description,
          syllabus: value.syllabus ? (value.syllabus as Prisma.InputJsonValue) : Prisma.DbNull,
          startsAt: value.startsAt,
          endsAt: value.endsAt ?? null,
          capacity: value.capacity,
          status: value.status,
          wingId,
        };
        const saved = await tx.event.upsert({
          where: { id: value.id ?? randomUUID() },
          create: data,
          update: data,
        });
        await writeAudit(
          {
            actorId: actor.id,
            action: value.id ? "UPDATE" : "CREATE",
            entity: "Event",
            entityId: saved.id,
            after: {
              type: value.type,
              slug: data.slug,
              title: value.title,
              description: value.description,
              syllabus: (value.syllabus ?? null) as Prisma.InputJsonValue | null,
              startsAt: value.startsAt.toISOString(),
              endsAt: value.endsAt ? value.endsAt.toISOString() : null,
              capacity: value.capacity,
              status: value.status,
              wingId,
            },
          },
          tx,
        );
      },
      SERIALIZABLE,
    );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002" &&
      uniqueTargetIncludes(error, "slug")
    ) {
      throw new HttpError(409, DUPLICATE_SLUG_MESSAGE, { cause: error });
    }
    throw error;
  }
}

export async function actOnEvent(input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<void> {
  requireModule(actor, "events", "write", actor.wingId);
  const parsed = eventActionSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid event action");
  const { eventId, decision } = parsed.data;

  await db.$transaction(
    async (tx) => {
      const before = await tx.event.findUnique({
        where: { id: eventId },
        select: { wingId: true, status: true },
      });
      if (!before) throw new HttpError(404, "Event not found");
      requireModule(actor, "events", "write", before.wingId);

      const status = decision === "PUBLISH" ? "PUBLISHED" : decision === "ARCHIVE" ? "ARCHIVED" : "DRAFT";
      await tx.event.update({ where: { id: eventId }, data: { status } });
      await writeAudit(
        {
          actorId: actor.id,
          action: decision === "PUBLISH" ? "PUBLISH" : "UPDATE",
          entity: "Event",
          entityId: eventId,
          before: { status: before.status },
          after: { status },
        },
        tx,
      );
    },
    SERIALIZABLE,
  );
}
