import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    hallOfFameEntry: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

vi.mock("../src/shared/storage.js", () => ({
  uploadsDir: "/tmp/uploads",
  saveImageUpload: vi.fn(async () => "/uploads/hof-new.png"),
  removeUpload: vi.fn(async () => {}),
}));

import { createApp } from "../src/app.js";
import { getAdminHallOfFame, getHallOfFamePage } from "../src/features/hall-of-fame/queries.js";
import { upsertHallOfFameEntry } from "../src/features/hall-of-fame/service.js";
import { prisma } from "../src/shared/db.js";
import { SESSION_COOKIE, signSession } from "../src/shared/session.js";
import { removeUpload, saveImageUpload } from "../src/shared/storage.js";

const E1 = "hof0123456789012345678901";
const E2 = "hof0123456789012345678902";
const createdAt = new Date("2026-10-01T00:00:00Z");
const IMAGE_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

function entryRow(overrides: Record<string, unknown> = {}) {
  return {
    id: E1,
    category: "ICPC",
    title: "ICPC World Finalist",
    personName: "Ada Lovelace",
    year: 2025,
    description: null,
    imageUrl: null,
    verified: true,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    category: "GSOC",
    title: "Google Summer of Code",
    personName: "Grace Hopper",
    year: 2024,
    description: "Selected contributor",
    verified: true,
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
  return vi.mocked(prisma.hallOfFameEntry.upsert).mock.calls[0][0] as {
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
  vi.clearAllMocks();
  mockActor("SUPER_ADMIN");
  vi.mocked(prisma.hallOfFameEntry.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.hallOfFameEntry.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.hallOfFameEntry.upsert).mockResolvedValue(entryRow() as never);
});

describe("hall of fame queries", () => {
  it("lists only verified entries, filters by category and orders year desc then person name asc", async () => {
    vi.mocked(prisma.hallOfFameEntry.findMany).mockResolvedValue([
      entryRow(),
      entryRow({ id: E2, personName: "Zama", year: 2025 }),
      entryRow({ id: "hof3", personName: "Alan Turing", year: 2024 }),
    ] as never);

    const page = await getHallOfFamePage();

    expect(prisma.hallOfFameEntry.findMany).toHaveBeenCalledWith({
      where: { verified: true },
      orderBy: [{ year: "desc" }, { personName: "asc" }],
    });
    expect(page.entries.map((entry) => entry.id)).toEqual([E1, E2, "hof3"]);
    expect(page.entries[0]).toEqual({
      id: E1,
      category: "ICPC",
      title: "ICPC World Finalist",
      personName: "Ada Lovelace",
      year: 2025,
      description: "",
      imageUrl: null,
      verified: true,
      createdAt: createdAt.toISOString(),
    });

    await getHallOfFamePage("ICPC");
    expect(prisma.hallOfFameEntry.findMany).toHaveBeenLastCalledWith({
      where: { verified: true, category: "ICPC" },
      orderBy: [{ year: "desc" }, { personName: "asc" }],
    });
  });

  it("rejects an unknown category with 400 before querying", async () => {
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/hall-of-fame?category=NOPE`);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Invalid hall of fame filter" });
      expect(prisma.hallOfFameEntry.findMany).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("admin list returns every entry including unverified rows", async () => {
    vi.mocked(prisma.hallOfFameEntry.findMany).mockResolvedValue([
      entryRow(),
      entryRow({ id: E2, verified: false }),
    ] as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/admin/hall-of-fame`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.entries.map((entry: { id: string; verified: boolean }) => [entry.id, entry.verified])).toEqual([
        [E1, true],
        [E2, false],
      ]);
      expect((await getAdminHallOfFame()).entries).toHaveLength(2);
    } finally {
      server.close();
    }
  });
});

describe("hall of fame mutations", () => {
  it("creates an entry in a transaction, saves a new image and audits CREATE", async () => {
    vi.mocked(prisma.hallOfFameEntry.upsert).mockResolvedValue(
      entryRow({ category: "GSOC", imageUrl: "/uploads/hof-new.png" }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/hall-of-fame", {
        ...validInput(),
        image: IMAGE_DATA_URL,
      });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ category: "GSOC", imageUrl: "/uploads/hof-new.png" });
      expect(saveImageUpload).toHaveBeenCalledWith(IMAGE_DATA_URL, "hall-of-fame");
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(upsertArgs().create).toMatchObject({
        id: expect.any(String),
        category: "GSOC",
        personName: "Grace Hopper",
        year: 2024,
        description: "Selected contributor",
        imageUrl: "/uploads/hof-new.png",
        verified: true,
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({ action: "CREATE", entity: "HallOfFameEntry", actorId: "u1" }),
      ]);
    } finally {
      server.close();
    }
  });

  it("audits CREATE for an unknown supplied entry id and returns 201", async () => {
    const unknownId = "hof9999999999999999999999";
    vi.mocked(prisma.hallOfFameEntry.upsert).mockResolvedValue(
      entryRow({
        id: unknownId,
        category: "GSOC",
        title: "Google Summer of Code",
        personName: "Grace Hopper",
      }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/hall-of-fame", validInput({ id: unknownId }));
      expect(response.status).toBe(201);
      expect((await response.json()).id).toBe(unknownId);
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "HallOfFameEntry",
          entityId: unknownId,
          before: null,
          after: expect.objectContaining({ id: unknownId, title: "Google Summer of Code" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("keeps a verified entry verified when an update omits verified", async () => {
    vi.mocked(prisma.hallOfFameEntry.findUnique).mockResolvedValue(entryRow({ verified: true }) as never);
    vi.mocked(prisma.hallOfFameEntry.upsert).mockResolvedValue(entryRow({ verified: true }) as never);
    const withoutVerified: Record<string, unknown> = { ...validInput({ id: E1 }) };
    delete withoutVerified.verified;
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/hall-of-fame", withoutVerified);
      expect(response.status).toBe(200);
      expect((await response.json()).verified).toBe(true);
      expect(upsertArgs().update).toMatchObject({ verified: true, description: "Selected contributor" });
    } finally {
      server.close();
    }
  });

  it("clears a description when an update sends an empty string", async () => {
    vi.mocked(prisma.hallOfFameEntry.findUnique).mockResolvedValue(
      entryRow({ verified: true, description: "Old description" }) as never,
    );
    vi.mocked(prisma.hallOfFameEntry.upsert).mockResolvedValue(
      entryRow({ verified: true, description: null }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/hall-of-fame", validInput({ id: E1, description: "" }));
      expect(response.status).toBe(200);
      expect((await response.json()).description).toBe("");
      expect(upsertArgs().update).toMatchObject({ description: null, verified: true });
    } finally {
      server.close();
    }
  });

  it("updates an entry, preserves the stored image when no new upload is sent and audits UPDATE", async () => {
    vi.mocked(prisma.hallOfFameEntry.findUnique).mockResolvedValue(
      entryRow({ imageUrl: "/uploads/old.png" }) as never,
    );
    vi.mocked(prisma.hallOfFameEntry.upsert).mockResolvedValue(
      entryRow({ title: "Renamed entry", imageUrl: "/uploads/old.png" }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/hall-of-fame", {
        id: E1,
        ...validInput({ category: "ICPC" }),
        title: "Renamed entry",
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: E1, title: "Renamed entry", imageUrl: "/uploads/old.png" });
      expect(upsertArgs().update).not.toHaveProperty("imageUrl");
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "UPDATE",
          entity: "HallOfFameEntry",
          entityId: E1,
          before: expect.objectContaining({ id: E1, title: "ICPC World Finalist" }),
          after: expect.objectContaining({ id: E1, title: "Renamed entry" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("removes only the new image when the DB write fails, and does not audit", async () => {
    vi.mocked(prisma.hallOfFameEntry.upsert).mockRejectedValueOnce(new Error("db down"));
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/hall-of-fame", {
        ...validInput(),
        imageUrl: "/uploads/old.png",
        image: IMAGE_DATA_URL,
      });
      expect(response.status).toBe(500);
      expect(removeUpload).toHaveBeenCalledExactlyOnceWith("/uploads/hof-new.png");
      expect(removeUpload).not.toHaveBeenCalledWith("/uploads/old.png");
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("writes nothing when the image upload itself fails", async () => {
    vi.mocked(saveImageUpload).mockRejectedValueOnce(new Error("bad image"));
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/hall-of-fame", { ...validInput(), image: "data:image/gif;base64,R0" });
      expect(response.status).toBe(500);
      expect(prisma.hallOfFameEntry.upsert).not.toHaveBeenCalled();
      expect(removeUpload).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("denies WING_LEAD on admin routes and allows PUBLICATION_EDITOR", async () => {
    mockActor("WING_LEAD");
    const { server, base } = await listen();
    try {
      expect((await fetch(`${base}/api/admin/hall-of-fame`, { headers: { cookie: cookie("WING_LEAD") } })).status).toBe(403);
      expect((await post(base, "/api/admin/hall-of-fame", validInput(), "WING_LEAD")).status).toBe(403);
      expect(prisma.hallOfFameEntry.findMany).not.toHaveBeenCalled();
      expect(prisma.hallOfFameEntry.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();

      mockActor("PUBLICATION_EDITOR");
      expect(
        (await fetch(`${base}/api/admin/hall-of-fame`, { headers: { cookie: cookie("PUBLICATION_EDITOR") } })).status,
      ).toBe(200);
      expect((await post(base, "/api/admin/hall-of-fame", validInput(), "PUBLICATION_EDITOR")).status).toBe(201);
      expect(prisma.hallOfFameEntry.upsert).toHaveBeenCalledOnce();
    } finally {
      server.close();
    }
  });

  it("rejects an invalid entry in the service before any write", async () => {
    await expect(upsertHallOfFameEntry({ title: "Too short" }, "u1")).rejects.toMatchObject({ status: 400 });
    expect(prisma.hallOfFameEntry.upsert).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});
