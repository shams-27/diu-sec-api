import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

interface EventSource {
  id: string;
  type: dto.EventDto["type"];
  slug: string;
  title: string;
  description: string;
  syllabus: Prisma.JsonValue;
  startsAt: Date;
  endsAt: Date | null;
  capacity: number;
  seatsTaken: number;
  status: dto.EventDto["status"];
  wingId: string | null;
  wing: { name: string } | null;
}

interface RegistrationSource {
  id: string;
  eventId: string;
  name: string;
  email: string;
  status: dto.RegistrationDto["status"];
  qrToken: string;
  checkedInAt: Date | null;
  createdAt: Date;
}

/** Explicit DTO projections; no raw Prisma rows or timestamps leave the API. */
export function toEventDto(event: EventSource): dto.EventDto {
  const syllabus =
    event.syllabus && typeof event.syllabus === "object" && !Array.isArray(event.syllabus)
      ? (event.syllabus as Record<string, unknown>)
      : null;
  return {
    id: event.id,
    type: event.type,
    slug: event.slug,
    title: event.title,
    description: event.description,
    syllabus,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt ? event.endsAt.toISOString() : null,
    capacity: event.capacity,
    seatsTaken: event.seatsTaken,
    status: event.status,
    wingId: event.wingId,
    wingName: event.wing?.name ?? null,
  };
}

export function toRegistrationDto(registration: RegistrationSource): dto.RegistrationDto {
  return {
    id: registration.id,
    eventId: registration.eventId,
    name: registration.name,
    email: registration.email,
    status: registration.status,
    qrToken: registration.qrToken,
    checkedInAt: registration.checkedInAt ? registration.checkedInAt.toISOString() : null,
    createdAt: registration.createdAt.toISOString(),
  };
}

export async function getEvents(tab: "upcoming" | "past" = "upcoming", db: Db = prisma): Promise<dto.EventsPageDto> {
  const now = new Date();
  // Ongoing events (started, not yet ended) stay Upcoming; Past requires a completed end time.
  const where = tab === "past"
    ? { status: "PUBLISHED" as const, endsAt: { lt: now } }
    : {
        status: "PUBLISHED" as const,
        OR: [
          { startsAt: { gte: now } },
          { startsAt: { lt: now }, endsAt: null },
          { startsAt: { lt: now }, endsAt: { gte: now } },
        ],
      };
  const events = await db.event.findMany({
    where,
    orderBy: { startsAt: tab === "past" ? "desc" : "asc" },
    include: { wing: { select: { name: true } } },
  });
  return { events: events.map(toEventDto) };
}

export async function getEventBySlug(slug: string, db: Db = prisma): Promise<dto.EventDto | null> {
  const event = await db.event.findFirst({
    where: { slug, status: "PUBLISHED" },
    include: { wing: { select: { name: true } } },
  });
  return event ? toEventDto(event) : null;
}

/** `wingId` narrows the list for a wing lead; admins pass null. */
export async function getAdminEvents(wingId: string | null = null, db: Db = prisma): Promise<dto.EventsPageDto> {
  const events = await db.event.findMany({
    where: wingId ? { wingId } : {},
    orderBy: { startsAt: "desc" },
    include: { wing: { select: { name: true } } },
  });
  return { events: events.map(toEventDto) };
}

export async function getAdminEventById(id: string, db: Db = prisma): Promise<dto.EventDto | null> {
  const event = await db.event.findUnique({
    where: { id },
    include: { wing: { select: { name: true } } },
  });
  return event ? toEventDto(event) : null;
}

export async function getEventRegistrations(eventId: string, db: Db = prisma) {
  const registrations = await db.registration.findMany({
    where: { eventId },
    orderBy: { createdAt: "desc" },
  });
  return { registrations: registrations.map(toRegistrationDto) };
}
