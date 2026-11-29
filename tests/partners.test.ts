import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    sponsor: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

vi.mock("../src/shared/storage.js", () => ({
  uploadsDir: "/tmp/uploads",
  saveImageUpload: vi.fn(async () => "/uploads/sponsor-new.png"),
  removeUpload: vi.fn(async () => {}),
}));

import { createApp } from "../src/app.js";
import { getAdminSponsors, getSponsorsPage, toSponsor } from "../src/features/partners/queries.js";
import { upsertSponsor } from "../src/features/partners/service.js";
import { prisma } from "../src/shared/db.js";
import { SESSION_COOKIE, signSession } from "../src/shared/session.js";
import { removeUpload, saveImageUpload } from "../src/shared/storage.js";

const S1 = "spo0123456789012345678901";
const S2 = "spo0123456789012345678902";
const createdAt = new Date("2026-10-01T00:00:00Z");
const IMAGE_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

function sponsorRow(overrides: Record<string, unknown> = {}) {
  return {
    id: S1,
    kind: "PARTNER",
    name: "DIU",
    logoUrl: "/uploads/old-logo.png",
    websiteUrl: "https://diu.edu.bd",
    tier: "Gold",
    bio: "Partner since 2020",
    order: 2,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    kind: "SPONSOR",
    name: "New sponsor",
    websiteUrl: "https://example.com",
    tier: "Silver",
    bio: "Supports the club",
    order: 1,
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
  return vi.mocked(prisma.sponsor.upsert).mock.calls[0][0] as {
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

async function post(base: string, path: string, body: unknown, role: string | null = "SUPER_ADMIN") {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(role ? { cookie: cookie(role) } : {}),
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env.AUTH_SECRET = "secret";
  vi.clearAllMocks();
  mockActor("SUPER_ADMIN");
  vi.mocked(prisma.sponsor.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.sponsor.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.sponsor.upsert).mockResolvedValue(sponsorRow() as never);
});

describe("partner queries", () => {
  it("orders public and admin lists by order then name and returns DTOs", async () => {
    vi.mocked(prisma.sponsor.findMany).mockResolvedValue([
      sponsorRow({ id: "spo3", name: "First", order: 0 }),
      sponsorRow({ id: S1, name: "Alpha", order: 1 }),
      sponsorRow({ id: S2, name: "Zeta", order: 1 }),
    ] as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/partners`);
      expect(response.status).toBe(200);
      expect(prisma.sponsor.findMany).toHaveBeenCalledWith({ orderBy: [{ order: "asc" }, { name: "asc" }] });
      const body = await response.json();
      expect(body.sponsors.map((sponsor: { id: string }) => sponsor.id)).toEqual(["spo3", S1, S2]);
      expect(body.sponsors[0]).toEqual({
        id: "spo3",
        kind: "PARTNER",
        name: "First",
        logoUrl: "/uploads/old-logo.png",
        websiteUrl: "https://diu.edu.bd",
        tier: "Gold",
        bio: "Partner since 2020",
        order: 0,
        createdAt: createdAt.toISOString(),
      });

      const adminResponse = await fetch(`${base}/api/admin/sponsors`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(adminResponse.status).toBe(200);
      expect((await adminResponse.json()).sponsors).toHaveLength(3);
      expect((await getAdminSponsors()).sponsors).toHaveLength(3);
      expect((await getSponsorsPage()).sponsors).toHaveLength(3);
    } finally {
      server.close();
    }
  });

  it("maps a sponsor row with null optional fields to a typed DTO", () => {
    expect(toSponsor(sponsorRow({ logoUrl: null, websiteUrl: null, tier: null, bio: null }) as never)).toEqual({
      id: S1,
      kind: "PARTNER",
      name: "DIU",
      logoUrl: null,
      websiteUrl: null,
      tier: null,
      bio: null,
      order: 2,
      createdAt: createdAt.toISOString(),
    });
  });
});

describe("sponsor mutations", () => {
  it("saves a base64 logo before the write, stores only its URL and audits CREATE", async () => {
    vi.mocked(prisma.sponsor.upsert).mockResolvedValue(
      sponsorRow({ kind: "SPONSOR", name: "New sponsor", logoUrl: "/uploads/sponsor-new.png" }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/sponsors", { ...validInput(), logo: IMAGE_DATA_URL });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ logoUrl: "/uploads/sponsor-new.png" });
      expect(saveImageUpload).toHaveBeenCalledExactlyOnceWith(IMAGE_DATA_URL, "sponsor-logo");
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(upsertArgs().create).toMatchObject({
        id: expect.any(String),
        kind: "SPONSOR",
        name: "New sponsor",
        logoUrl: "/uploads/sponsor-new.png",
        tier: "Silver",
        order: 1,
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({ action: "CREATE", entity: "Sponsor", actorId: "u1", before: null }),
      ]);
    } finally {
      server.close();
    }
  });

  it("audits CREATE with before: null for an unknown supplied id and returns 201", async () => {
    const unknownId = "spo9999999999999999999999";
    vi.mocked(prisma.sponsor.upsert).mockResolvedValue(sponsorRow({ id: unknownId }) as never);
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/sponsors", validInput({ id: unknownId }));
      expect(response.status).toBe(201);
      expect((await response.json()).id).toBe(unknownId);
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "Sponsor",
          entityId: unknownId,
          actorId: "u1",
          before: null,
          after: expect.objectContaining({ id: unknownId, name: "DIU" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("updates a known id, preserves an omitted logo and audits UPDATE with both snapshots", async () => {
    vi.mocked(prisma.sponsor.findUnique).mockResolvedValue(sponsorRow({ name: "Old name" }) as never);
    vi.mocked(prisma.sponsor.upsert).mockResolvedValue(sponsorRow({ name: "Renamed sponsor" }) as never);
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/sponsors", { id: S1, ...validInput({ name: "Renamed sponsor" }) });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: S1, name: "Renamed sponsor", logoUrl: "/uploads/old-logo.png" });
      expect(upsertArgs().update).not.toHaveProperty("logoUrl");
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "UPDATE",
          entity: "Sponsor",
          entityId: S1,
          actorId: "u1",
          before: expect.objectContaining({ id: S1, name: "Old name" }),
          after: expect.objectContaining({ id: S1, name: "Renamed sponsor" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("removes only the new logo when the DB write fails, and does not audit", async () => {
    vi.mocked(prisma.sponsor.upsert).mockRejectedValueOnce(new Error("db down"));
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/sponsors", { ...validInput(), logoUrl: "/uploads/old-logo.png", logo: IMAGE_DATA_URL });
      expect(response.status).toBe(500);
      expect(removeUpload).toHaveBeenCalledExactlyOnceWith("/uploads/sponsor-new.png");
      expect(removeUpload).not.toHaveBeenCalledWith("/uploads/old-logo.png");
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("rejects an invalid kind or website before any upload or write", async () => {
    await expect(upsertSponsor({ ...validInput(), kind: "NOPE" }, "u1")).rejects.toMatchObject({ status: 400 });
    const { server, base } = await listen();
    try {
      expect((await post(base, "/api/admin/sponsors", { ...validInput(), kind: "NOPE", logo: IMAGE_DATA_URL })).status).toBe(400);
      expect((await post(base, "/api/admin/sponsors", { ...validInput(), websiteUrl: "not-a-url", logo: IMAGE_DATA_URL })).status).toBe(400);
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(prisma.sponsor.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("requires authentication for admin reads and writes", async () => {
    const { server, base } = await listen();
    try {
      expect((await fetch(`${base}/api/admin/sponsors`)).status).toBe(401);
      expect((await post(base, "/api/admin/sponsors", validInput(), null)).status).toBe(401);
      expect(prisma.sponsor.findMany).not.toHaveBeenCalled();
      expect(prisma.sponsor.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("denies WING_LEAD and PUBLICATION_EDITOR reads and writes but allows GENERAL_SECRETARY", async () => {
    const { server, base } = await listen();
    try {
      for (const role of ["WING_LEAD", "PUBLICATION_EDITOR"]) {
        mockActor(role);
        expect((await fetch(`${base}/api/admin/sponsors`, { headers: { cookie: cookie(role) } })).status).toBe(403);
        expect((await post(base, "/api/admin/sponsors", validInput(), role)).status).toBe(403);
      }
      expect(prisma.sponsor.findMany).not.toHaveBeenCalled();
      expect(prisma.sponsor.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();

      mockActor("GENERAL_SECRETARY");
      expect((await fetch(`${base}/api/admin/sponsors`, { headers: { cookie: cookie("GENERAL_SECRETARY") } })).status).toBe(200);
      expect((await post(base, "/api/admin/sponsors", validInput(), "GENERAL_SECRETARY")).status).toBe(201);
      expect(prisma.sponsor.upsert).toHaveBeenCalledOnce();
    } finally {
      server.close();
    }
  });
});
