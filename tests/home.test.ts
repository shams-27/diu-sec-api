import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => ({
  prisma: {
    event: { findMany: vi.fn(), findFirst: vi.fn() },
    wing: { findMany: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));

import type { dto } from "@diu-sec/contracts";
import { createApp } from "../src/app.js";
import { prisma } from "../src/shared/db.js";
import { getHomeHighlights } from "../src/features/home/queries.js";

const NOW = new Date("2026-11-29T00:00:00Z");
const EVENT_SELECT = {
  id: true,
  slug: true,
  title: true,
  type: true,
  startsAt: true,
  capacity: true,
  seatsTaken: true,
};
const NEXT_EVENT_SELECT = { ...EVENT_SELECT, endsAt: true };

interface EventRow {
  id: string;
  slug: string;
  title: string;
  type: "HACKATHON" | "WORKSHOP" | "COURSE";
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  seatsTaken: number;
}

function eventRow(index: number, startsAt: Date): EventRow {
  return {
    id: `e${index}`,
    slug: `event-${index}`,
    title: `Event ${index}`,
    type: "WORKSHOP",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 3_600_000),
    capacity: 20,
    seatsTaken: index,
  };
}

const UPCOMING = [
  eventRow(1, new Date("2026-12-01T00:00:00Z")),
  eventRow(2, new Date("2026-12-02T00:00:00Z")),
  eventRow(3, new Date("2026-12-03T00:00:00Z")),
];
const ONGOING = eventRow(4, new Date("2026-11-28T23:00:00Z"));
const WINGS = [
  { id: "w2", slug: "web", name: "Web & Mobile", description: "Build products" },
  { id: "w1", slug: "ai", name: "AI/ML", description: "Models" },
];

function mockDb() {
  return {
    event: { findMany: vi.fn(async () => UPCOMING), findFirst: vi.fn(async () => ONGOING) },
    wing: { findMany: vi.fn(async () => WINGS) },
  };
}

function toEventDto(row: EventRow): dto.HomeEventDto {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    type: row.type,
    startsAt: row.startsAt.toISOString(),
    capacity: row.capacity,
    seatsTaken: row.seatsTaken,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getHomeHighlights", () => {
  it("takes three published upcoming events ordered by startsAt with the reference select", async () => {
    const db = mockDb();
    const data = await getHomeHighlights(NOW, db as never);

    expect(db.event.findMany).toHaveBeenCalledWith({
      where: { status: "PUBLISHED", startsAt: { gte: NOW } },
      orderBy: { startsAt: "asc" },
      take: 3,
      select: EVENT_SELECT,
    });
    expect(data.upcoming).toEqual(UPCOMING.map(toEventDto));
  });

  it("orders wings by name", async () => {
    const db = mockDb();
    const data = await getHomeHighlights(NOW, db as never);

    expect(db.wing.findMany).toHaveBeenCalledWith({
      orderBy: { name: "asc" },
      select: { id: true, slug: true, name: true, description: true },
    });
    expect(data.wings).toEqual(WINGS);
  });

  it("picks the earliest published event still ongoing and excludes ended events", async () => {
    const db = mockDb();
    const data = await getHomeHighlights(NOW, db as never);

    expect(db.event.findFirst).toHaveBeenCalledWith({
      where: { status: "PUBLISHED", endsAt: { gte: NOW } },
      orderBy: { startsAt: "asc" },
      take: 1,
      select: NEXT_EVENT_SELECT,
    });
    expect(data.nextEvent).toEqual(toEventDto(ONGOING));
    expect(data.nextEvent?.startsAt).toBe(ONGOING.startsAt.toISOString());
  });

  it("returns nowIso as an ISO string", async () => {
    const data = await getHomeHighlights(NOW, mockDb() as never);
    expect(data.nowIso).toBe(NOW.toISOString());
    expect(typeof data.nowIso).toBe("string");
  });
});

async function listen(app: ReturnType<typeof createApp>) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return { server, base: `http://127.0.0.1:${address.port}` };
}

describe("GET /api/home/highlights", () => {
  it("serves the public highlights DTO without auth or audit writes", async () => {
    vi.mocked(prisma.event.findMany).mockResolvedValue(UPCOMING as never);
    vi.mocked(prisma.event.findFirst).mockResolvedValue(ONGOING as never);
    vi.mocked(prisma.wing.findMany).mockResolvedValue(WINGS as never);

    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/home/highlights`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as dto.HomeHighlightsDto;
      expect(body).toEqual({
        upcoming: UPCOMING.map(toEventDto),
        wings: WINGS,
        nextEvent: toEventDto(ONGOING),
        nowIso: expect.any(String),
      });
      expect(Date.parse(body.nowIso)).not.toBeNaN();
      expect(Object.keys(body)).not.toContain("featuredProjects");
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      expect(vi.mocked(prisma.event.findMany).mock.calls[0][0]).toMatchObject({
        where: { status: "PUBLISHED" },
        select: EVENT_SELECT,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
