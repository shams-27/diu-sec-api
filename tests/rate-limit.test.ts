import { describe, expect, it, vi } from "vitest";
import { clientIp, LIMIT, rateLimited, WINDOW_MS } from "../src/shared/rate-limit.js";
import { HONEYPOT_FIELD, isBot } from "../src/shared/honeypot.js";

vi.mock("../src/shared/db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    auditLog: { findMany: vi.fn(), create: vi.fn() },
  },
}));

import { createApp } from "../src/app.js";
import { prisma } from "../src/shared/db.js";
import { signSession, SESSION_COOKIE } from "../src/shared/session.js";

function mockDb(count: number) {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ count }]),
    $executeRaw: vi.fn().mockResolvedValue(0),
  } as never;
}

describe("rateLimited", () => {
  it("uses a 10-minute window and a limit of 30", () => {
    expect(WINDOW_MS).toBe(600_000);
    expect(LIMIT).toBe(30);
  });

  it("allows 30 requests and blocks the 31st in the same window", async () => {
    // count returned by Postgres RETURNING count
    const db30 = mockDb(30);
    expect(await rateLimited("join", "10.0.0.1", db30)).toBe(false);
    const db31 = mockDb(31);
    expect(await rateLimited("join", "10.0.0.1", db31)).toBe(true);
  });

  it("resets the bucket when windowStart is older than 10 minutes", async () => {
    // Postgres CASE resets count to 1; mocked return models that reset
    const db = mockDb(1);
    expect(await rateLimited("join", "10.0.0.1", db)).toBe(false);
    const queryRaw = (db as { $queryRaw: ReturnType<typeof vi.fn> }).$queryRaw;
    const sql = queryRaw.mock.calls[0].map((part: unknown) => String(part)).join("");
    expect(sql).toContain("ON CONFLICT");
    // reset branch present in SQL
    expect(sql.toUpperCase()).toContain("CASE WHEN");
    expect(sql).toContain("cutoff");
    expect(sql).toContain("RateLimitBucket");
    // reset count to 1 in the SQL
    expect(sql).toMatch(/count[^\n]*THEN 1/i);
  });

  it("keys buckets as bucket:ip", async () => {
    const db = mockDb(1);
    await rateLimited("join", "10.0.0.1", db);
    const queryRaw = (db as { $queryRaw: ReturnType<typeof vi.fn> }).$queryRaw;
    expect(queryRaw.mock.calls[0]).toContain("join:10.0.0.1");
  });

  it("cleans up buckets older than 24 hours", async () => {
    vi.resetModules();
    const { rateLimited: freshRateLimited } = await import("../src/shared/rate-limit.js");
    const db = mockDb(1);
    await freshRateLimited("join", "10.0.0.1", db);
    expect((db as { $executeRaw: ReturnType<typeof vi.fn> }).$executeRaw).toHaveBeenCalled();
  });
});

describe("clientIp", () => {
  it("uses the first forwarded IP", () => {
    expect(clientIp({ headers: { "x-forwarded-for": "10.0.0.1, 10.0.0.2" } } as never)).toBe("10.0.0.1");
  });

  it("falls back to x-real-ip then unknown", () => {
    expect(clientIp({ headers: { "x-real-ip": "10.0.0.9" } } as never)).toBe("10.0.0.9");
    expect(clientIp({ headers: {} } as never)).toBe("unknown");
    expect(clientIp({ headers: { "x-forwarded-for": "" } } as never)).toBe("unknown");
  });
});

describe("honeypot", () => {
  it("flags a filled website field", () => {
    expect(HONEYPOT_FIELD).toBe("website");
    expect(isBot({ website: "  spam  " })).toBe(true);
    expect(isBot({ website: "" })).toBe(false);
    expect(isBot({ website: "   " })).toBe(false);
    expect(isBot({})).toBe(false);
    expect(isBot(null)).toBe(false);
  });
});

describe("audit RBAC", () => {
  it("denies a wing lead access to /api/admin/audit", async () => {
    process.env.AUTH_SECRET = "secret";
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      email: "lead@diu.edu.bd",
      name: "Lead",
      role: "WING_LEAD",
      wingId: "w1",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const token = signSession(
      { sub: "lead@diu.edu.bd", email: "lead@diu.edu.bd", name: "Lead", id: "u1", role: "WING_LEAD", wingId: "w1" },
      "secret",
      new Date(),
    );
    const app = createApp();
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No TCP address");
      const response = await fetch(`http://127.0.0.1:${address.port}/api/admin/audit`, {
        headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` },
      });
      expect(response.status).toBe(403);
      expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
