import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    notice: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

import { createApp } from "../src/app.js";
import { getAdminNotices, getNoticesPage } from "../src/features/notices/queries.js";
import { upsertNotice } from "../src/features/notices/service.js";
import { prisma } from "../src/shared/db.js";
import { SESSION_COOKIE, signSession } from "../src/shared/session.js";

const NOW = new Date("2026-11-28T12:00:00Z");
const N1 = "not0123456789012345678901";
const N2 = "not0123456789012345678902";

function noticeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: N1,
    title: "General meeting",
    body: "Join the general meeting in the main lab.",
    category: "CAMPUS",
    pinned: false,
    publishAt: new Date("2026-11-20T10:00:00Z"),
    expireAt: null,
    createdAt: new Date("2026-11-19T00:00:00Z"),
    updatedAt: new Date("2026-11-19T00:00:00Z"),
    ...overrides,
  };
}

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    title: "Recruitment is open",
    body: "Apply to join the club this week.",
    category: "RECRUITMENT",
    pinned: true,
    publishAt: "2026-11-28T10:00:00Z",
    expireAt: "2026-12-05T10:00:00Z",
    ...overrides,
  };
}

/** writeAudit maps a null snapshot to Prisma's DB NULL (omitted key); restore the row value here. */
function auditRows(): Record<string, unknown>[] {
  return vi.mocked(prisma.auditLog.create).mock.calls.map((call) => {
    const data = call[0].data as Record<string, unknown>;
    return { ...data, before: data.before ?? null };
  });
}

function upsertArgs(): { create: Record<string, unknown>; update: Record<string, unknown> } {
  return vi.mocked(prisma.notice.upsert).mock.calls[0][0] as {
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  };
}

async function listen() {
  const server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { server, base };
}

function cookie(role: string) {
  const token = signSession({ email: "user@diu.edu.bd", name: "User", id: "u1", role: role as never, wingId: null }, "secret");
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

function mockActor(role: string) {
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "u1",
    email: "user@diu.edu.bd",
    name: "User",
    role,
    wingId: null,
  } as never);
}

async function post(base: string, path: string, body: unknown, role = "SUPER_ADMIN") {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: cookie(role) },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env.AUTH_SECRET = "secret";
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mockActor("SUPER_ADMIN");
  vi.mocked(prisma.notice.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.notice.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.notice.upsert).mockResolvedValue(noticeRow() as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("notice queries", () => {
  it("public list filters future/expired notices and category, pinned first then newest publishAt", async () => {
    vi.mocked(prisma.notice.findMany).mockResolvedValue([
      noticeRow({ id: N2, pinned: true, publishAt: new Date("2026-11-10T10:00:00Z") }),
      noticeRow({ publishAt: new Date("2026-11-25T10:00:00Z") }),
    ] as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/notices`);
      expect(response.status).toBe(200);
      expect(prisma.notice.findMany).toHaveBeenCalledWith({
        where: {
          publishAt: { lte: NOW },
          OR: [{ expireAt: null }, { expireAt: { gt: NOW } }],
        },
        orderBy: [{ pinned: "desc" }, { publishAt: "desc" }],
      });
      const body = await response.json();
      expect(body.notices.map((notice: { id: string }) => notice.id)).toEqual([N2, N1]);
      expect(body.notices[0]).toEqual({
        id: N2,
        title: "General meeting",
        body: "Join the general meeting in the main lab.",
        category: "CAMPUS",
        pinned: true,
        publishAt: "2026-11-10T10:00:00.000Z",
        expireAt: null,
        createdAt: "2026-11-19T00:00:00.000Z",
      });

      await getNoticesPage("CAMPUS");
      expect(prisma.notice.findMany).toHaveBeenLastCalledWith({
        where: {
          publishAt: { lte: NOW },
          OR: [{ expireAt: null }, { expireAt: { gt: NOW } }],
          category: "CAMPUS",
        },
        orderBy: [{ pinned: "desc" }, { publishAt: "desc" }],
      });
    } finally {
      server.close();
    }
  });

  it("rejects an unknown public category with 400 before querying", async () => {
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/notices?category=NOPE`);
      expect(response.status).toBe(400);
      expect(prisma.notice.findMany).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("admin list returns every notice including future and expired ones", async () => {
    vi.mocked(prisma.notice.findMany).mockResolvedValue([
      noticeRow({ id: N1 }),
      noticeRow({ id: N2, publishAt: new Date("2027-01-01T00:00:00Z") }),
      noticeRow({ id: "not3", expireAt: new Date("2026-01-01T00:00:00Z") }),
    ] as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/admin/notices`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.notices.map((notice: { id: string }) => notice.id)).toEqual([N1, N2, "not3"]);
      expect(prisma.notice.findMany).toHaveBeenCalledWith({ orderBy: [{ pinned: "desc" }, { publishAt: "desc" }] });
      expect((await getAdminNotices()).notices).toHaveLength(3);
    } finally {
      server.close();
    }
  });
});

describe("notice mutations", () => {
  it("creates a notice in a transaction and audits CREATE", async () => {
    vi.mocked(prisma.notice.upsert).mockResolvedValue(
      noticeRow({ title: "Recruitment is open", category: "RECRUITMENT", pinned: true }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/notices", validInput());
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ title: "Recruitment is open", category: "RECRUITMENT", pinned: true });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(upsertArgs().create).toMatchObject({
        id: expect.any(String),
        title: "Recruitment is open",
        body: "Apply to join the club this week.",
        category: "RECRUITMENT",
        pinned: true,
        publishAt: new Date("2026-11-28T10:00:00Z"),
        expireAt: new Date("2026-12-05T10:00:00Z"),
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({ action: "CREATE", entity: "Notice", actorId: "u1" }),
      ]);
    } finally {
      server.close();
    }
  });

  it("audits CREATE for an unknown supplied notice id and returns 201", async () => {
    const unknownId = "not9999999999999999999999";
    vi.mocked(prisma.notice.upsert).mockResolvedValue(
      noticeRow({ id: unknownId, title: "Recruitment is open", category: "RECRUITMENT", pinned: true }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/notices", validInput({ id: unknownId }));
      expect(response.status).toBe(201);
      expect((await response.json()).id).toBe(unknownId);
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "Notice",
          entityId: unknownId,
          actorId: "u1",
          before: null,
          after: expect.objectContaining({ id: unknownId, title: "Recruitment is open" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("updates a notice and audits UPDATE while preserving an omitted expireAt", async () => {
    vi.mocked(prisma.notice.findUnique).mockResolvedValue(noticeRow({ expireAt: new Date("2026-12-01T00:00:00Z") }) as never);
    vi.mocked(prisma.notice.upsert).mockResolvedValue(
      noticeRow({ title: "Renamed notice", expireAt: new Date("2026-12-01T00:00:00Z") }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/notices", { id: N1, ...validInput({ title: "Renamed notice", expireAt: "" }) });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: N1, title: "Renamed notice" });
      expect(upsertArgs().update).not.toHaveProperty("expireAt");
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "UPDATE",
          entity: "Notice",
          entityId: N1,
          before: expect.objectContaining({ id: N1, title: "General meeting" }),
          after: expect.objectContaining({ id: N1, title: "Renamed notice" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("rejects an update whose stored expiry becomes earlier than the new publish time", async () => {
    vi.mocked(prisma.notice.findUnique).mockResolvedValue(
      noticeRow({ expireAt: new Date("2026-12-01T00:00:00Z") }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/notices", {
        id: N1,
        ...validInput({ publishAt: "2026-12-15T10:00:00Z", expireAt: "" }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Expiry must be after the publish time" });
      expect(prisma.notice.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("rejects expiry at or before publish time with 400 before any write", async () => {
    await expect(
      upsertNotice(validInput({ expireAt: "2026-11-28T10:00:00Z" }), "u1"),
    ).rejects.toMatchObject({ status: 400 });
    const { server, base } = await listen();
    try {
      expect((await post(base, "/api/admin/notices", validInput({ expireAt: "2026-11-01T10:00:00Z" }))).status).toBe(400);
      expect(prisma.notice.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("rejects a non-UTC datetime with 400 before any write", async () => {
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/notices", validInput({ publishAt: "2026-11-28T17:00:00+05:00" }));
      expect(response.status).toBe(400);
      expect(prisma.notice.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("denies WING_LEAD on admin routes and allows PUBLICATION_EDITOR", async () => {
    mockActor("WING_LEAD");
    const { server, base } = await listen();
    try {
      expect((await fetch(`${base}/api/admin/notices`, { headers: { cookie: cookie("WING_LEAD") } })).status).toBe(403);
      expect((await post(base, "/api/admin/notices", validInput(), "WING_LEAD")).status).toBe(403);
      expect(prisma.notice.findMany).not.toHaveBeenCalled();
      expect(prisma.notice.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();

      mockActor("PUBLICATION_EDITOR");
      expect(
        (await fetch(`${base}/api/admin/notices`, { headers: { cookie: cookie("PUBLICATION_EDITOR") } })).status,
      ).toBe(200);
      expect((await post(base, "/api/admin/notices", validInput(), "PUBLICATION_EDITOR")).status).toBe(201);
      expect(prisma.notice.upsert).toHaveBeenCalledOnce();
    } finally {
      server.close();
    }
  });
});
