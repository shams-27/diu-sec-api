import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

interface HomeEventSource {
  id: string;
  slug: string;
  title: string;
  type: dto.HomeEventDto["type"];
  startsAt: Date;
  capacity: number;
  seatsTaken: number;
}

const EVENT_SELECT = {
  id: true,
  slug: true,
  title: true,
  type: true,
  startsAt: true,
  capacity: true,
  seatsTaken: true,
} as const;

const NEXT_EVENT_SELECT = { ...EVENT_SELECT, endsAt: true } as const;

function toHomeEventDto(event: HomeEventSource): dto.HomeEventDto {
  return {
    id: event.id,
    slug: event.slug,
    title: event.title,
    type: event.type,
    startsAt: event.startsAt.toISOString(),
    capacity: event.capacity,
    seatsTaken: event.seatsTaken,
  };
}

/** Reference home reads: three future events, all wings, and the earliest still-ongoing event. */
export async function getHomeHighlights(now: Date = new Date(), db: Db = prisma): Promise<dto.HomeHighlightsDto> {
  const [upcoming, wings, nextEvent] = await Promise.all([
    db.event.findMany({
      where: { status: "PUBLISHED", startsAt: { gte: now } },
      orderBy: { startsAt: "asc" },
      take: 3,
      select: EVENT_SELECT,
    }),
    db.wing.findMany({
      orderBy: { name: "asc" },
      select: { id: true, slug: true, name: true, description: true },
    }),
    db.event.findFirst({
      where: { status: "PUBLISHED", endsAt: { gte: now } },
      orderBy: { startsAt: "asc" },
      take: 1,
      select: NEXT_EVENT_SELECT,
    }),
  ]);
  return {
    upcoming: upcoming.map(toHomeEventDto),
    wings,
    nextEvent: nextEvent ? toHomeEventDto(nextEvent) : null,
    nowIso: now.toISOString(),
  };
}
