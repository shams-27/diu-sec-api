import { Prisma } from "@prisma/client";
import QRCode from "qrcode";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    event: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    registration: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    auditLog: { create: vi.fn(async () => ({})) },
    $queryRaw: vi.fn(async () => [{ count: 1 }]),
    $executeRaw: vi.fn(async () => 0),
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn(async (text: string) => `data:image/png;base64,${text}`) },
}));

import type { dto } from "@diu-sec/contracts";
import { createApp } from "../src/app.js";
import { prisma } from "../src/shared/db.js";
import { SESSION_COOKIE, signSession } from "../src/shared/session.js";

const E1 = "cle0123456789012345678901";
const E2 = "cle0123456789012345678902";
const R1 = "clr0123456789012345678901";
const W1 = "clw0123456789012345678901";
const W2 = "clw0123456789012345678902";

const startsAt = new Date(Date.now() + 86_400_000);
const endsAt = new Date(startsAt.getTime() + 7_200_000);

const eventRow = {
  id: E1,
  type: "HACKATHON",
  slug: "diu-hackathon-2026",
  title: "DIU Hackathon 2026",
  description: "A two-day buildathon for DIU students.",
  syllabus: { day1: "Problem solving" },
  startsAt,
  endsAt,
  capacity: 10,
  seatsTaken: 3,
  status: "PUBLISHED",
  wingId: W1,
  wing: { name: "Web & Mobile Development" },
  createdAt: new Date("2026-11-01T00:00:00Z"),
  updatedAt: new Date("2026-11-01T00:00:00Z"),
};

const registrationRow = {
  id: R1,
  eventId: E1,
  memberId: null,
  name: "Ada Lovelace",
  email: "ada@diu.edu.bd",
  status: "CONFIRMED",
  qrToken: "DIU-SEC-EVT-abcdef",
  checkedInAt: null,
  createdAt: new Date("2026-11-02T00:00:00Z"),
};

const eventDto: dto.EventDto = {
  id: E1,
  type: "HACKATHON",
  slug: eventRow.slug,
  title: eventRow.title,
  description: eventRow.description,
  syllabus: eventRow.syllabus,
  startsAt: startsAt.toISOString(),
  endsAt: endsAt.toISOString(),
  capacity: 10,
  seatsTaken: 3,
  status: "PUBLISHED",
  wingId: W1,
  wingName: "Web & Mobile Development",
};

const eventInput = {
  type: "WORKSHOP",
  title: "React Workshop",
  description: "Learn React with hands-on exercises.",
  startsAt: startsAt.toISOString(),
  endsAt: endsAt.toISOString(),
  capacity: 20,
  status: "DRAFT",
  wingId: W1,
};

function auditRows(): Record<string, unknown>[] {
  return vi.mocked(prisma.auditLog.create).mock.calls.map((call) => call[0].data as Record<string, unknown>);
}

async function listen(app: ReturnType<typeof createApp>) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { server, base };
}

function cookie(role: string | null, wingId: string | null = null) {
  const token = signSession(
    { email: "user@diu.edu.bd", name: "User", id: "u1", role: role as never, wingId },
    "secret",
  );
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

async function post(
  base: string,
  path: string,
  body: unknown,
  role: string | null = "SUPER_ADMIN",
  wingId: string | null = null,
) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: cookie(role, wingId) },
    body: JSON.stringify(body),
  });
}

function asLead(wingId: string | null) {
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "u1",
    email: "user@diu.edu.bd",
    name: "User",
    role: "WING_LEAD",
    wingId,
  } as never);
}

beforeEach(() => {
  process.env.AUTH_SECRET = "secret";
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "u1",
    email: "user@diu.edu.bd",
    name: "User",
    role: "SUPER_ADMIN",
    wingId: null,
  } as never);
  vi.mocked(prisma.event.findUnique).mockResolvedValue(eventRow as never);
  vi.mocked(prisma.event.findFirst).mockResolvedValue(eventRow as never);
  vi.mocked(prisma.event.findMany).mockResolvedValue([eventRow] as never);
  vi.mocked(prisma.event.updateMany).mockResolvedValue({ count: 1 } as never);
  vi.mocked(prisma.event.upsert).mockImplementation((async (args: Parameters<typeof prisma.event.upsert>[0]) => {
    const data = args.create as unknown as Record<string, unknown>;
    return { ...eventRow, ...data };
  }) as never);
  vi.mocked(prisma.registration.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.registration.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.registration.findMany).mockResolvedValue([registrationRow] as never);
  vi.mocked(prisma.registration.create).mockImplementation((async (args: Parameters<typeof prisma.registration.create>[0]) => {
    const data = args.data as unknown as Record<string, unknown>;
    return { ...registrationRow, ...data };
  }) as never);
  vi.mocked(prisma.registration.update).mockResolvedValue(registrationRow as never);
  vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: 1 }] as never);
  vi.mocked(prisma.$executeRaw).mockResolvedValue(0 as never);
  vi.mocked(QRCode.toDataURL).mockImplementation(async (text: string) => `data:image/png;base64,${text}`);
});

describe("public event reads", () => {
  it("GET /api/events filters PUBLISHED upcoming events and projects DTO fields", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/events?tab=upcoming`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ events: [eventDto] });
      expect(prisma.event.findMany).toHaveBeenCalledWith({
        where: {
          status: "PUBLISHED",
          OR: [
            { startsAt: { gte: expect.any(Date) } },
            { startsAt: { lt: expect.any(Date) }, endsAt: null },
            { startsAt: { lt: expect.any(Date) }, endsAt: { gte: expect.any(Date) } },
          ],
        },
        orderBy: { startsAt: "asc" },
        include: { wing: { select: { name: true } } },
      });
    } finally {
      server.close();
    }
  });

  it("GET /api/events?tab=past orders past events newest first", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/events?tab=past`);
      expect(response.status).toBe(200);
      expect(prisma.event.findMany).toHaveBeenCalledWith({
        where: { status: "PUBLISHED", endsAt: { lt: expect.any(Date) } },
        orderBy: { startsAt: "desc" },
        include: { wing: { select: { name: true } } },
      });
    } finally {
      server.close();
    }
  });

  it("keeps started-but-ongoing events in Upcoming and only ended events in Past", async () => {
    const ongoingRow = {
      ...eventRow,
      id: E2,
      slug: "ongoing-workshop",
      startsAt: new Date(Date.now() - 3_600_000),
      endsAt: new Date(Date.now() + 3_600_000),
    };
    vi.mocked(prisma.event.findMany).mockResolvedValue([ongoingRow] as never);
    const { server, base } = await listen(createApp());
    try {
      const upcoming = await fetch(`${base}/api/events?tab=upcoming`);
      expect(upcoming.status).toBe(200);
      expect((await upcoming.json()) as { events: { id: string }[] }).toMatchObject({ events: [{ id: E2 }] });
      const upcomingWhere = vi.mocked(prisma.event.findMany).mock.calls[0][0]?.where;
      expect(upcomingWhere).toMatchObject({
        status: "PUBLISHED",
        OR: [
          { startsAt: { gte: expect.any(Date) } },
          { startsAt: { lt: expect.any(Date) }, endsAt: null },
          { startsAt: { lt: expect.any(Date) }, endsAt: { gte: expect.any(Date) } },
        ],
      });

      const past = await fetch(`${base}/api/events?tab=past`);
      expect(past.status).toBe(200);
      const pastWhere = vi.mocked(prisma.event.findMany).mock.calls[1][0]?.where;
      expect(pastWhere).toMatchObject({ status: "PUBLISHED", endsAt: { lt: expect.any(Date) } });
    } finally {
      server.close();
    }
  });

  it("GET /api/events/:slug returns a published event DTO with syllabus, or 404", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/events/${eventRow.slug}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(eventDto);
      expect(prisma.event.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { slug: eventRow.slug, status: "PUBLISHED" },
          include: { wing: { select: { name: true } } },
        }),
      );

      vi.mocked(prisma.event.findFirst).mockResolvedValueOnce(null);
      expect((await fetch(`${base}/api/events/missing`)).status).toBe(404);
    } finally {
      server.close();
    }
  });

  it("rejects an unknown tab filter", async () => {
    const { server, base } = await listen(createApp());
    try {
      expect((await fetch(`${base}/api/events?tab=other`)).status).toBe(400);
      expect(prisma.event.findMany).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("returns wingName null on every DTO path when the event has no wing", async () => {
    const wingless = { ...eventRow, wingId: null, wing: null };
    vi.mocked(prisma.event.findMany).mockResolvedValue([wingless] as never);
    vi.mocked(prisma.event.findFirst).mockResolvedValue(wingless as never);
    vi.mocked(prisma.event.findUnique).mockResolvedValue(wingless as never);
    const { server, base } = await listen(createApp());
    try {
      const list = (await (await fetch(`${base}/api/events`)).json()) as { events: dto.EventDto[] };
      expect(list.events[0].wingName).toBeNull();
      const detail = (await (await fetch(`${base}/api/events/${eventRow.slug}`)).json()) as dto.EventDto;
      expect(detail.wingName).toBeNull();
      const adminList = (await (await fetch(`${base}/api/admin/events`, { headers: { cookie: cookie("SUPER_ADMIN") } })).json()) as { events: dto.EventDto[] };
      expect(adminList.events[0].wingName).toBeNull();
      const adminDetail = (await (await fetch(`${base}/api/admin/events/${E1}`, { headers: { cookie: cookie("SUPER_ADMIN") } })).json()) as dto.EventDto;
      expect(adminDetail.wingName).toBeNull();
    } finally {
      server.close();
    }
  });
});

describe("public event registration", () => {
  it("claims a seat in a serializable transaction, returns a QR and audits with the applicant email", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/events/${eventRow.slug}/registrations`, {
        name: "Ada Lovelace",
        email: "ADA@DIU.edu.bd",
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as dto.RegistrationResultDto;
      expect(body.registration).toEqual({
        id: R1,
        eventId: E1,
        name: "Ada Lovelace",
        email: "ada@diu.edu.bd",
        status: "CONFIRMED",
        qrToken: expect.any(String),
        checkedInAt: null,
        createdAt: registrationRow.createdAt.toISOString(),
      });
      expect(body.qrDataUrl).toBe(`data:image/png;base64,${body.registration.qrToken}`);
      expect(QRCode.toDataURL).toHaveBeenCalledWith(body.registration.qrToken, { margin: 1, width: 240 });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(prisma.event.updateMany).toHaveBeenCalledWith({
        where: { id: E1, seatsTaken: { lt: 10 } },
        data: { seatsTaken: { increment: 1 } },
      });
      expect(prisma.registration.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ eventId: E1, name: "Ada Lovelace", email: "ada@diu.edu.bd" }),
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({
          actorId: null,
          actorEmail: "ada@diu.edu.bd",
          action: "CREATE",
          entity: "Registration",
          entityId: R1,
          after: expect.objectContaining({ eventSlug: eventRow.slug }),
        }),
      ]);

      const second = await post(base, `/api/events/${eventRow.slug}/registrations`, {
        name: "Grace Hopper",
        email: "grace@diu.edu.bd",
      });
      expect(second.status).toBe(201);
      const secondBody = (await second.json()) as dto.RegistrationResultDto;
      expect(secondBody.registration.qrToken).not.toBe(body.registration.qrToken);
    } finally {
      server.close();
    }
  });

  it("returns 409 and does not claim a seat when the event is full", async () => {
    vi.mocked(prisma.event.updateMany).mockResolvedValueOnce({ count: 0 } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/events/${eventRow.slug}/registrations`, {
        name: "Ada Lovelace",
        email: "ada@diu.edu.bd",
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "This event is full." });
      expect(prisma.registration.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it.each([
    {
      label: "past",
      row: { ...eventRow, startsAt: new Date(Date.now() - 86_400_000), endsAt: new Date(Date.now() - 1_000) },
      error: "Registration for this event has closed.",
    },
    { label: "draft", row: { ...eventRow, status: "DRAFT" }, error: "This event is not open for registration." },
  ])("rejects a $label event with 400 and no seat claim", async ({ row, error }) => {
    vi.mocked(prisma.event.findUnique).mockResolvedValue(row as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/events/${row.slug}/registrations`, {
        name: "Ada Lovelace",
        email: "ada@diu.edu.bd",
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error });
      expect(prisma.event.updateMany).not.toHaveBeenCalled();
      expect(prisma.registration.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("returns 409 for a duplicate email or a P2002 race without incrementing seats twice", async () => {
    vi.mocked(prisma.registration.findFirst).mockResolvedValueOnce(registrationRow as never);
    const { server, base } = await listen(createApp());
    try {
      const duplicate = await post(base, `/api/events/${eventRow.slug}/registrations`, {
        name: "Ada Lovelace",
        email: "ada@diu.edu.bd",
      });
      expect(duplicate.status).toBe(409);
      expect(((await duplicate.json()) as { error: string }).error).toMatch(/already registered/i);
      expect(prisma.event.updateMany).not.toHaveBeenCalled();

      vi.mocked(prisma.registration.create).mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("duplicate", {
          code: "P2002",
          clientVersion: "6",
          meta: { target: ["eventId", "email"] },
        }),
      );
      const race = await post(base, `/api/events/${eventRow.slug}/registrations`, {
        name: "Grace Hopper",
        email: "grace@diu.edu.bd",
      });
      expect(race.status).toBe(409);
      expect(((await race.json()) as { error: string }).error).toMatch(/already registered/i);
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("maps a non-email P2002 to a generic registration conflict", async () => {
    vi.mocked(prisma.registration.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "6",
        meta: { target: ["qrToken"] },
      }),
    );
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/events/${eventRow.slug}/registrations`, {
        name: "Ada Lovelace",
        email: "ada@diu.edu.bd",
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "Could not complete registration — please try again." });
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("maps P2034 to a retry message", async () => {
    vi.mocked(prisma.registration.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("conflict", { code: "P2034", clientVersion: "6" }),
    );
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/events/${eventRow.slug}/registrations`, {
        name: "Ada Lovelace",
        email: "ada@diu.edu.bd",
      });
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: string }).error).toMatch(/try again/i);
    } finally {
      server.close();
    }
  });

  it("rate-limits the registration bucket before validating or touching the DB writes", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: 31 }] as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/events/${eventRow.slug}/registrations`, { bogus: true });
      expect(response.status).toBe(429);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(QRCode.toDataURL).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      const sql = vi.mocked(prisma.$queryRaw).mock.calls[0].map((part: unknown) => String(part)).join("");
      expect(sql).toContain("registration:");
    } finally {
      server.close();
    }
  });

  it("rejects invalid registration input without a transaction", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/events/${eventRow.slug}/registrations`, {
        name: "A",
        email: "not-an-email",
      });
      expect(response.status).toBe(400);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("admin QR check-in", () => {
  it("sets checkedInAt once and audits APPROVE", async () => {
    vi.mocked(prisma.registration.findUnique).mockResolvedValue(registrationRow as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/admin/events/${E1}/checkin`, { qrToken: registrationRow.qrToken });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ checkedIn: registrationRow.name });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(prisma.registration.update).toHaveBeenCalledWith({
        where: { id: R1 },
        data: { checkedInAt: expect.any(Date) },
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({
          actorId: "u1",
          action: "APPROVE",
          entity: "Registration",
          entityId: R1,
          after: expect.objectContaining({ checkedInAt: expect.any(String) }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("rejects a token from another event and a second check-in", async () => {
    vi.mocked(prisma.registration.findUnique)
      .mockResolvedValueOnce({ ...registrationRow, eventId: E2 } as never)
      .mockResolvedValueOnce({ ...registrationRow, checkedInAt: new Date("2026-11-03T00:00:00Z") } as never);
    const { server, base } = await listen(createApp());
    try {
      const other = await post(base, `/api/admin/events/${E1}/checkin`, { qrToken: registrationRow.qrToken });
      expect(other.status).toBe(400);
      expect(((await other.json()) as { error: string }).error).toMatch(/unknown qr token/i);

      const again = await post(base, `/api/admin/events/${E1}/checkin`, { qrToken: registrationRow.qrToken });
      expect(again.status).toBe(409);
      expect(((await again.json()) as { error: string }).error).toMatch(/already checked in/i);
      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("maps a check-in P2034 to a retry message", async () => {
    vi.mocked(prisma.registration.findUnique).mockResolvedValue(registrationRow as never);
    vi.mocked(prisma.registration.update).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("conflict", { code: "P2034", clientVersion: "6" }),
    );
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/admin/events/${E1}/checkin`, { qrToken: registrationRow.qrToken });
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: string }).error).toMatch(/try again/i);
    } finally {
      server.close();
    }
  });

  it("denies a wing lead checking in another wing's event", async () => {
    asLead(W1);
    vi.mocked(prisma.event.findUnique).mockResolvedValue({ ...eventRow, wingId: W2 } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(
        base,
        `/api/admin/events/${E1}/checkin`,
        { qrToken: registrationRow.qrToken },
        "WING_LEAD",
        W1,
      );
      expect(response.status).toBe(403);
      expect(prisma.registration.findUnique).not.toHaveBeenCalled();
      expect(prisma.registration.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("requires authentication and valid input for check-in", async () => {
    const { server, base } = await listen(createApp());
    try {
      expect(
        (await fetch(`${base}/api/admin/events/${E1}/checkin`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ qrToken: registrationRow.qrToken }),
        })).status,
      ).toBe(401);
      expect((await post(base, `/api/admin/events/${E1}/checkin`, { qrToken: "" })).status).toBe(400);
      expect(prisma.registration.update).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("admin event reads", () => {
  it("lists events for an admin and only own-wing events for a wing lead", async () => {
    const { server, base } = await listen(createApp());
    try {
      const admin = await fetch(`${base}/api/admin/events`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(admin.status).toBe(200);
      expect(await admin.json()).toEqual({ events: [eventDto] });
      expect(prisma.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {}, include: { wing: { select: { name: true } } } }),
      );

      asLead(W1);
      const lead = await fetch(`${base}/api/admin/events`, { headers: { cookie: cookie("WING_LEAD", W1) } });
      expect(lead.status).toBe(200);
      expect(prisma.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { wingId: W1 }, include: { wing: { select: { name: true } } } }),
      );
    } finally {
      server.close();
    }
  });

  it("GET /api/admin/events/:id and /registrations return DTOs and deny an editor", async () => {
    const { server, base } = await listen(createApp());
    try {
      const detail = await fetch(`${base}/api/admin/events/${E1}`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(detail.status).toBe(200);
      expect(await detail.json()).toEqual(eventDto);
      expect(prisma.event.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: E1 }, include: { wing: { select: { name: true } } } }),
      );

      const registrations = await fetch(`${base}/api/admin/events/${E1}/registrations`, {
        headers: { cookie: cookie("SUPER_ADMIN") },
      });
      expect(registrations.status).toBe(200);
      expect(await registrations.json()).toEqual({
        registrations: [
          {
            id: R1,
            eventId: E1,
            name: registrationRow.name,
            email: registrationRow.email,
            status: "CONFIRMED",
            qrToken: registrationRow.qrToken,
            checkedInAt: null,
            createdAt: registrationRow.createdAt.toISOString(),
          },
        ],
      });
      expect(prisma.registration.findMany).toHaveBeenCalledWith({
        where: { eventId: E1 },
        orderBy: { createdAt: "desc" },
      });

      expect((await fetch(`${base}/api/admin/events/${E1}`)).status).toBe(401);
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: "u9",
        email: "editor@diu.edu.bd",
        name: "Editor",
        role: "PUBLICATION_EDITOR",
        wingId: null,
      } as never);
      expect(
        (await fetch(`${base}/api/admin/events/${E1}`, { headers: { cookie: cookie("PUBLICATION_EDITOR") } })).status,
      ).toBe(403);
    } finally {
      server.close();
    }
  });

  it("denies a wing lead reading another wing's event and registrations", async () => {
    asLead(W1);
    vi.mocked(prisma.event.findUnique).mockResolvedValue({ ...eventRow, wingId: W2 } as never);
    const { server, base } = await listen(createApp());
    try {
      expect((await fetch(`${base}/api/admin/events/${E1}`, { headers: { cookie: cookie("WING_LEAD", W1) } })).status).toBe(
        403,
      );
      expect(
        (await fetch(`${base}/api/admin/events/${E1}/registrations`, {
          headers: { cookie: cookie("WING_LEAD", W1) },
        })).status,
      ).toBe(403);
      expect(prisma.registration.findMany).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("admin event save", () => {
  it("generates a stable slug on create and audits CREATE", async () => {
    vi.mocked(prisma.event.findUnique).mockResolvedValue(null);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/events", { ...eventInput, title: "React Workshop 2026!" });
      expect(response.status).toBe(200);
      expect(prisma.event.upsert).toHaveBeenCalledWith({
        where: { id: expect.any(String) },
        create: expect.objectContaining({ slug: "react-workshop-2026", wingId: W1, status: "DRAFT" }),
        update: expect.objectContaining({ slug: "react-workshop-2026" }),
      });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(auditRows()).toEqual([
        expect.objectContaining({ actorId: "u1", action: "CREATE", entity: "Event", after: expect.objectContaining({ slug: "react-workshop-2026" }) }),
      ]);
    } finally {
      server.close();
    }
  });

  it("maps a duplicate slug P2002 on create to 409 without auditing", async () => {
    vi.mocked(prisma.event.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.event.upsert).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "6",
        meta: { target: ["slug"] },
      }),
    );
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/events", eventInput);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "An event with that title already exists." });
      expect(auditRows()).toEqual([]);
    } finally {
      server.close();
    }
  });

  it("keeps the existing slug on edit and audits UPDATE", async () => {
    vi.mocked(prisma.event.findUnique).mockResolvedValue(eventRow as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/admin/events`, {
        ...eventInput,
        id: E1,
        title: "A Brand New Title",
        status: "PUBLISHED",
      });
      expect(response.status).toBe(200);
      expect(prisma.event.upsert).toHaveBeenCalledWith({
        where: { id: E1 },
        create: expect.objectContaining({ slug: eventRow.slug }),
        update: expect.objectContaining({ slug: eventRow.slug, status: "PUBLISHED" }),
      });
      expect(auditRows()).toEqual([expect.objectContaining({ action: "UPDATE", entity: "Event", entityId: E1 })]);
    } finally {
      server.close();
    }
  });

  it("rejects invalid input, an unknown event and a wing lead writing another wing", async () => {
    const { server, base } = await listen(createApp());
    try {
      expect((await post(base, `/api/admin/events`, { ...eventInput, title: "x" })).status).toBe(400);
      vi.mocked(prisma.event.findUnique).mockResolvedValueOnce(null);
      expect((await post(base, `/api/admin/events`, { ...eventInput, id: E1 })).status).toBe(404);
      expect(prisma.event.upsert).not.toHaveBeenCalled();

      asLead(W1);
      expect((await post(base, `/api/admin/events`, { ...eventInput, wingId: W2 }, "WING_LEAD", W1)).status).toBe(403);
      expect(prisma.event.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("lets a wing lead save own-wing events and denies one without a wing", async () => {
    asLead(W1);
    const { server, base } = await listen(createApp());
    try {
      expect((await post(base, `/api/admin/events`, eventInput, "WING_LEAD", W1)).status).toBe(200);
      expect(prisma.event.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ create: expect.objectContaining({ wingId: W1 }) }),
      );
      expect(auditRows()[0]).toMatchObject({ actorId: "u1", action: "CREATE" });

      asLead(null);
      expect((await post(base, `/api/admin/events`, eventInput, "WING_LEAD")).status).toBe(403);
    } finally {
      server.close();
    }
  });

  it("denies an editor before Zod and an unauthenticated save", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u9",
      email: "editor@diu.edu.bd",
      name: "Editor",
      role: "PUBLICATION_EDITOR",
      wingId: null,
    } as never);
    const { server, base } = await listen(createApp());
    try {
      expect((await post(base, `/api/admin/events`, { bogus: true }, "PUBLICATION_EDITOR")).status).toBe(403);
      expect(
        (await fetch(`${base}/api/admin/events`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ bogus: true }),
        })).status,
      ).toBe(401);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("admin event actions", () => {
  it.each([
    { decision: "PUBLISH", status: "PUBLISHED", action: "PUBLISH" },
    { decision: "ARCHIVE", status: "ARCHIVED", action: "UPDATE" },
    { decision: "UNARCHIVE", status: "DRAFT", action: "UPDATE" },
  ])("$decision sets $status and audits $action", async ({ decision, status, action }) => {
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/admin/events/${E1}`, { decision });
      expect(response.status).toBe(200);
      expect(prisma.event.update).toHaveBeenCalledWith({ where: { id: E1 }, data: { status } });
      expect(auditRows()).toEqual([
        expect.objectContaining({ action, entity: "Event", entityId: E1, after: { status } }),
      ]);
    } finally {
      server.close();
    }
  });

  it("denies a malformed action and another wing's event for a wing lead", async () => {
    const { server, base } = await listen(createApp());
    try {
      expect((await post(base, `/api/admin/events/${E1}`, { decision: "DELETE" })).status).toBe(400);
      asLead(W1);
      vi.mocked(prisma.event.findUnique).mockResolvedValue({ ...eventRow, wingId: W2 } as never);
      expect((await post(base, `/api/admin/events/${E1}`, { decision: "PUBLISH" }, "WING_LEAD", W1)).status).toBe(403);
      expect(prisma.event.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});
