import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    member: { count: vi.fn(), groupBy: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    registration: { count: vi.fn() },
    certificate: { count: vi.fn() },
    wing: { findMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "../src/shared/db.js";
import type { Actor } from "../src/shared/rbac.js";
import { dashboardData, dashboardScopes } from "../src/features/dashboard/queries.js";
import { createApp } from "../src/app.js";
import { signSession, SESSION_COOKIE } from "../src/shared/session.js";

const admin: Actor = { role: "SUPER_ADMIN", wingId: null };
const actorWingLead: Actor = { role: "WING_LEAD", wingId: "w1" };

function mockDashboardDb() {
  return {
    member: {
      count: vi.fn(async () => 0),
      groupBy: vi.fn(async () => [] as { wingPrefId: string | null; _count: { _all: number } }[]),
    },
    registration: { count: vi.fn(async () => 0) },
    certificate: { count: vi.fn(async () => 0) },
    wing: { findMany: vi.fn(async () => [] as { id: string; name: string }[]) },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("dashboardScopes", () => {
  it("limits a wing lead's counts and chart to their own wing", () => {
    expect(dashboardScopes({ role: "WING_LEAD", wingId: "wing-web" })).toEqual({
      member: { wingPrefId: "wing-web" },
      event: { event: { wingId: "wing-web" } },
      wing: { id: "wing-web" },
    });
  });

  it.each(["SUPER_ADMIN", "GENERAL_SECRETARY", "PUBLICATION_EDITOR"] as const)(
    "leaves %s counts unscoped even when they have a wing",
    (role) => {
      expect(dashboardScopes({ role, wingId: "wing-web" })).toEqual({ member: {}, event: {}, wing: {} });
    },
  );

  it("fails closed for a wing lead with no wing", () => {
    expect(dashboardScopes({ role: "WING_LEAD" })).toEqual({
      member: { wingPrefId: "" },
      event: { event: { wingId: "" } },
      wing: { id: "" },
    });
  });
});

describe("dashboardData", () => {
  it("counts approved, pending, confirmed registrations and all certificates", async () => {
    const db = mockDashboardDb();
    db.member.count.mockResolvedValueOnce(11).mockResolvedValueOnce(3);
    db.registration.count.mockResolvedValue(7);
    db.certificate.count.mockResolvedValue(9);

    const data = await dashboardData(admin, db as never);

    // assert four count calls with exact where clauses
    expect(db.member.count).toHaveBeenNthCalledWith(1, { where: { status: "APPROVED" } });
    expect(db.member.count).toHaveBeenNthCalledWith(2, { where: { status: "PENDING" } });
    expect(db.registration.count).toHaveBeenCalledWith({ where: { status: "CONFIRMED" } });
    expect(db.certificate.count).toHaveBeenCalledWith({ where: {} }); // no certificate status filter
    expect(db.member.groupBy).toHaveBeenCalledWith({
      by: ["wingPrefId"],
      where: { status: "APPROVED", wingPrefId: { not: null } },
      _count: { _all: true },
    });
    expect(db.wing.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    });
    expect(data.cards).toEqual([
      { label: "Active members", value: 11 },
      { label: "Pending applications", value: 3 },
      { label: "Event registrations", value: 7 },
      { label: "Issued certificates", value: 9 },
    ]);
  });

  it("scopes every count to a wing lead's wing", async () => {
    const db = mockDashboardDb();
    db.member.count.mockResolvedValue(2);
    db.member.groupBy.mockResolvedValue([{ wingPrefId: "w1", _count: { _all: 2 } }]);
    db.wing.findMany.mockResolvedValue([{ id: "w1", name: "Web & Mobile Development" }]);

    const data = await dashboardData(actorWingLead, db as never);

    expect(data.cards[0].value).toBe(2);
    expect(data.chart).toEqual([{ name: "Web & Mobile Development", members: 2 }]);

    expect(db.member.count).toHaveBeenNthCalledWith(1, { where: { status: "APPROVED", wingPrefId: "w1" } });
    expect(db.member.count).toHaveBeenNthCalledWith(2, { where: { status: "PENDING", wingPrefId: "w1" } });
    expect(db.registration.count).toHaveBeenCalledWith({ where: { status: "CONFIRMED", event: { wingId: "w1" } } });
    expect(db.certificate.count).toHaveBeenCalledWith({ where: { event: { wingId: "w1" } } });
    expect(db.member.groupBy).toHaveBeenCalledWith({
      by: ["wingPrefId"],
      where: { status: "APPROVED", wingPrefId: "w1" },
      _count: { _all: true },
    });
    expect(db.wing.findMany).toHaveBeenCalledWith({
      where: { id: "w1" },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    });
  });

  it("returns a zero-value chart entry for a wing with no members", async () => {
    const db = mockDashboardDb();
    db.member.groupBy.mockResolvedValue([{ wingPrefId: "w1", _count: { _all: 3 } }]);
    db.wing.findMany.mockResolvedValue([
      { id: "w1", name: "AI/ML" },
      { id: "w2", name: "Cyber Security & DevOps" },
    ]);

    const data = await dashboardData(admin, db as never);

    expect(data.chart).toEqual([
      { name: "AI/ML", members: 3 },
      { name: "Cyber Security & DevOps", members: 0 },
    ]);
  });

  it("denies a roleless user", async () => {
    const db = mockDashboardDb();
    await expect(dashboardData({ role: null, wingId: null }, db as never)).rejects.toMatchObject({ status: 403 });
    expect(db.member.count).not.toHaveBeenCalled();
  });
});

// ───────── Router wiring ─────────

async function listen(app: ReturnType<typeof createApp>) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { server, base };
}

function sessionCookie(role: string | null) {
  const token = signSession(
    { email: "user@diu.edu.bd", name: "User", id: "u9", role: role as never, wingId: null },
    "secret",
  );
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

describe("GET /api/admin/dashboard", () => {
  it("denies a roleless user", async () => {
    process.env.AUTH_SECRET = "secret";
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u9",
      email: "user@diu.edu.bd",
      name: "User",
      role: null,
      wingId: null,
    } as never);

    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/admin/dashboard`, { headers: { cookie: sessionCookie(null) } });
      expect(response.status).toBe(403);
      expect(prisma.member.count).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("requires authentication", async () => {
    process.env.AUTH_SECRET = "secret";
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/admin/dashboard`);
      expect(response.status).toBe(401);
    } finally {
      server.close();
    }
  });

  it("returns the dashboard DTO for an admin", async () => {
    process.env.AUTH_SECRET = "secret";
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      email: "president@diu.edu.bd",
      name: "President",
      role: "SUPER_ADMIN",
      wingId: null,
    } as never);
    vi.mocked(prisma.member.count).mockResolvedValue(5);
    vi.mocked(prisma.registration.count).mockResolvedValue(2);
    vi.mocked(prisma.certificate.count).mockResolvedValue(4);
    vi.mocked(prisma.member.groupBy).mockResolvedValue([] as never);
    vi.mocked(prisma.wing.findMany).mockResolvedValue([] as never);

    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/admin/dashboard`, {
        headers: { cookie: sessionCookie("SUPER_ADMIN") },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        cards: [
          { label: "Active members", value: 5 },
          { label: "Pending applications", value: 5 },
          { label: "Event registrations", value: 2 },
          { label: "Issued certificates", value: 4 },
        ],
        chart: [],
      });
    } finally {
      server.close();
    }
  });
});
