import { describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    auditLog: { findMany: vi.fn(), create: vi.fn() },
  },
}));

import { createApp } from "../src/app.js";
import { toAuditLogDto } from "../src/features/audit/router.js";
import { prisma } from "../src/shared/db.js";
import { signSession, SESSION_COOKIE } from "../src/shared/session.js";

async function listen() {
  const server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return { server, base: `http://127.0.0.1:${address.port}` };
}

describe("GET /api/admin/audit", () => {
  it("returns { rows } newest-first, capped at 100, with auditFilterSchema applied", async () => {
    process.env.AUTH_SECRET = "secret";
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      email: "president@diu.edu.bd",
      name: "President",
      role: "SUPER_ADMIN",
      wingId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const createdAt = new Date("2026-11-27T10:20:30.000Z");
    const rows = [{
      id: "a1",
      actorId: "u1",
      actorEmail: "president@diu.edu.bd",
      action: "LOGIN",
      entity: "User",
      entityId: "u1",
      before: { status: "OLD" },
      after: { status: "NEW" },
      ip: null,
      createdAt,
      internalMarker: "raw",
    }];
    vi.mocked(prisma.auditLog.findMany).mockResolvedValue(rows as never);
    const token = signSession(
      { sub: "president@diu.edu.bd", email: "president@diu.edu.bd", name: "P", id: "u1", role: "SUPER_ADMIN", wingId: null },
      "secret",
      new Date(),
    );
    const { server, base } = await listen();
    try {
      const response = await fetch(
        `${base}/api/admin/audit?action=LOGIN&entity=&email=president%40diu.edu.bd&from=2026-11-01&to=`,
        { headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` } },
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { rows: Record<string, unknown>[] };
      expect(body.rows).toEqual([{
        id: "a1",
        actorId: "u1",
        actorEmail: "president@diu.edu.bd",
        action: "LOGIN",
        entity: "User",
        entityId: "u1",
        before: { status: "OLD" },
        after: { status: "NEW" },
        ip: null,
        createdAt: createdAt.toISOString(),
      }]);
      expect(typeof body.rows[0].createdAt).toBe("string");
      expect(body.rows[0]).not.toHaveProperty("internalMarker");
      const projected = toAuditLogDto(rows[0] as never);
      expect(projected.createdAt).toBe(createdAt.toISOString());
      expect(projected).not.toHaveProperty("internalMarker");
      const call = vi.mocked(prisma.auditLog.findMany).mock.calls[0][0];
      expect(call?.orderBy).toEqual({ createdAt: "desc" });
      expect(call?.take).toBe(100);
      expect(call?.where).toMatchObject({ action: "LOGIN" });
      // empty strings became undefined; entity filter absent
      expect(JSON.stringify(call?.where)).not.toContain('"entity":""');
      expect(JSON.stringify(call?.where)).not.toContain('"to"');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("shows the actor's email when admin mutations stored only actorId", async () => {
    process.env.AUTH_SECRET = "secret";
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      email: "president@diu.edu.bd",
      name: "President",
      role: "SUPER_ADMIN",
      wingId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const createdAt = new Date("2026-11-28T12:00:00.000Z");
    vi.mocked(prisma.auditLog.findMany).mockResolvedValue([{
      id: "a2",
      actorId: "u1",
      actorEmail: null,
      actor: { email: "president@diu.edu.bd" },
      action: "UPDATE",
      entity: "Member",
      entityId: "m1",
      before: { status: "PENDING" },
      after: { status: "APPROVED" },
      ip: null,
      createdAt,
    }] as never);
    const token = signSession(
      { sub: "president@diu.edu.bd", email: "president@diu.edu.bd", name: "P", id: "u1", role: "SUPER_ADMIN", wingId: null },
      "secret",
      new Date(),
    );
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/admin/audit`, {
        headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { rows: Record<string, unknown>[] };
      expect(body.rows[0].actorEmail).toBe("president@diu.edu.bd");
      expect(body.rows[0]).not.toHaveProperty("actor");
      const call = vi.mocked(prisma.auditLog.findMany).mock.calls[0][0];
      expect(call?.include).toEqual({ actor: { select: { email: true } } });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
