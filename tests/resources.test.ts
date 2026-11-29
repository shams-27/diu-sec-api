import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    resource: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

import { createApp } from "../src/app.js";
import { getAdminResources, getResourcesPage, toResource } from "../src/features/resources/queries.js";
import { prisma } from "../src/shared/db.js";
import { SESSION_COOKIE, signSession } from "../src/shared/session.js";

const R1 = "res0123456789012345678901";
const R2 = "res0123456789012345678902";

function resourceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: R1,
    type: "CP_SHEET",
    title: "Competitive programming sheet",
    url: "https://github.com/diu-sec/cp-sheet",
    tags: ["dp", "graphs"],
    createdAt: new Date("2026-11-20T10:00:00Z"),
    updatedAt: new Date("2026-11-20T10:00:00Z"),
    ...overrides,
  };
}

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    type: "GITHUB_REPO",
    title: "Club repository",
    url: "https://github.com/diu-sec/resources",
    tags: ["github", "starter"],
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
  return vi.mocked(prisma.resource.upsert).mock.calls[0][0] as {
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

async function post(base: string, body: unknown, role: string | null = "SUPER_ADMIN") {
  return fetch(`${base}/api/admin/resources`, {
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
  vi.mocked(prisma.resource.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.resource.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.resource.upsert).mockResolvedValue(resourceRow() as never);
});

describe("resource queries", () => {
  it("public list returns newest first and a valid type filter", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([
      resourceRow({ id: R2, type: "GITHUB_REPO", title: "Repository", createdAt: new Date("2026-11-26T10:00:00Z") }),
      resourceRow({ createdAt: new Date("2026-11-20T10:00:00Z") }),
    ] as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/resources`);
      expect(response.status).toBe(200);
      expect(prisma.resource.findMany).toHaveBeenCalledWith({ orderBy: [{ createdAt: "desc" }] });
      const body = await response.json();
      expect(body.resources.map((resource: { id: string }) => resource.id)).toEqual([R2, R1]);
      expect(body.resources[0]).toEqual({
        id: R2,
        type: "GITHUB_REPO",
        title: "Repository",
        url: "https://github.com/diu-sec/cp-sheet",
        tags: ["dp", "graphs"],
        createdAt: "2026-11-26T10:00:00.000Z",
      });

      const filtered = await fetch(`${base}/api/resources?type=GITHUB_REPO`);
      expect(filtered.status).toBe(200);
      expect(prisma.resource.findMany).toHaveBeenLastCalledWith({
        where: { type: "GITHUB_REPO" },
        orderBy: [{ createdAt: "desc" }],
      });
      expect((await getResourcesPage("ROADMAP")).resources).toHaveLength(2);
      expect(prisma.resource.findMany).toHaveBeenLastCalledWith({
        where: { type: "ROADMAP" },
        orderBy: [{ createdAt: "desc" }],
      });
    } finally {
      server.close();
    }
  });

  it("ignores a missing or invalid public type and returns all resources", async () => {
    const { server, base } = await listen();
    try {
      for (const query of ["", "?type=", "?type=NOPE"]) {
        const response = await fetch(`${base}/api/resources${query}`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ resources: [] });
        expect(prisma.resource.findMany).toHaveBeenLastCalledWith({ orderBy: [{ createdAt: "desc" }] });
      }
    } finally {
      server.close();
    }
  });

  it("admin list returns all resources without a filter", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([
      resourceRow({ id: R1 }),
      resourceRow({ id: R2, type: "ROADMAP", createdAt: new Date("2026-11-26T10:00:00Z") }),
    ] as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/admin/resources`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.resources.map((resource: { id: string }) => resource.id)).toEqual([R1, R2]);
      expect(prisma.resource.findMany).toHaveBeenCalledWith({ orderBy: [{ createdAt: "desc" }] });
      expect((await fetch(`${base}/api/admin/resources?type=ROADMAP`, { headers: { cookie: cookie("SUPER_ADMIN") } })).status).toBe(200);
      expect(prisma.resource.findMany).toHaveBeenLastCalledWith({ orderBy: [{ createdAt: "desc" }] });
      expect((await getAdminResources()).resources).toHaveLength(2);
    } finally {
      server.close();
    }
  });

  it("maps a complete database row to a DTO without leaking extra fields", () => {
    expect(toResource(resourceRow() as never)).toEqual({
      id: R1,
      type: "CP_SHEET",
      title: "Competitive programming sheet",
      url: "https://github.com/diu-sec/cp-sheet",
      tags: ["dp", "graphs"],
      createdAt: "2026-11-20T10:00:00.000Z",
    });
  });
});

describe("resource mutations", () => {
  it("creates a resource without an id and audits CREATE with a null before snapshot", async () => {
    vi.mocked(prisma.resource.upsert).mockResolvedValue(
      resourceRow({
        id: R1,
        type: "GITHUB_REPO",
        title: "Club repository",
        url: "https://github.com/diu-sec/resources",
        tags: ["github", "starter"],
      }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, validInput());
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({
        id: R1,
        type: "GITHUB_REPO",
        title: "Club repository",
        url: "https://github.com/diu-sec/resources",
        tags: ["github", "starter"],
        createdAt: "2026-11-20T10:00:00.000Z",
      });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(upsertArgs().create).toMatchObject({
        id: expect.any(String),
        type: "GITHUB_REPO",
        title: "Club repository",
        url: "https://github.com/diu-sec/resources",
        tags: ["github", "starter"],
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "Resource",
          actorId: "u1",
          before: null,
          after: expect.objectContaining({ id: R1, title: "Club repository" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("audits CREATE for an unknown supplied id and returns 201", async () => {
    const unknownId = "res9999999999999999999999";
    vi.mocked(prisma.resource.upsert).mockResolvedValue(
      resourceRow({ id: unknownId, type: "GITHUB_REPO", title: "Club repository" }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, validInput({ id: unknownId }));
      expect(response.status).toBe(201);
      expect((await response.json()).id).toBe(unknownId);
      expect(prisma.resource.findUnique).toHaveBeenCalledWith({ where: { id: unknownId } });
      expect(upsertArgs().create.id).toBe(unknownId);
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "Resource",
          entityId: unknownId,
          actorId: "u1",
          before: null,
          after: expect.objectContaining({ id: unknownId, title: "Club repository" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("updates a known resource and audits UPDATE with both snapshots", async () => {
    vi.mocked(prisma.resource.findUnique).mockResolvedValue(resourceRow() as never);
    vi.mocked(prisma.resource.upsert).mockResolvedValue(
      resourceRow({ type: "GITHUB_REPO", title: "Renamed resource" }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, { id: R1, ...validInput({ title: "Renamed resource" }) });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: R1, title: "Renamed resource" });
      expect(prisma.resource.findUnique).toHaveBeenCalledWith({ where: { id: R1 } });
      expect(upsertArgs().update).toMatchObject({
        type: "GITHUB_REPO",
        title: "Renamed resource",
        url: "https://github.com/diu-sec/resources",
        tags: ["github", "starter"],
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "UPDATE",
          entity: "Resource",
          entityId: R1,
          actorId: "u1",
          before: expect.objectContaining({ id: R1, title: "Competitive programming sheet" }),
          after: expect.objectContaining({ id: R1, title: "Renamed resource" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it.each([
    ["invalid URL", { url: "ftp://example.com/sheet" }],
    ["empty tags", { tags: [] }],
    ["unknown type", { type: "NOPE" }],
  ])("rejects %s with 400 before any write", async (_name, override) => {
    const { server, base } = await listen();
    try {
      const response = await post(base, validInput(override));
      expect(response.status).toBe(400);
      expect(prisma.resource.findUnique).not.toHaveBeenCalled();
      expect(prisma.resource.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("rejects an unauthenticated POST with 401 before any write", async () => {
    const { server, base } = await listen();
    try {
      const response = await post(base, validInput(), null);
      expect(response.status).toBe(401);
      expect(prisma.resource.findUnique).not.toHaveBeenCalled();
      expect(prisma.resource.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("allows WING_LEAD to write resources", async () => {
    mockActor("WING_LEAD");
    const { server, base } = await listen();
    try {
      expect((await post(base, validInput(), "WING_LEAD")).status).toBe(201);
      expect(prisma.resource.upsert).toHaveBeenCalledOnce();
      expect(prisma.auditLog.create).toHaveBeenCalledOnce();
    } finally {
      server.close();
    }
  });

  it("denies PUBLICATION_EDITOR reads and writes without any write or audit", async () => {
    mockActor("PUBLICATION_EDITOR");
    const { server, base } = await listen();
    try {
      const read = await fetch(`${base}/api/admin/resources`, { headers: { cookie: cookie("PUBLICATION_EDITOR") } });
      expect(read.status).toBe(403);
      expect((await post(base, validInput(), "PUBLICATION_EDITOR")).status).toBe(403);
      expect(prisma.resource.findMany).not.toHaveBeenCalled();
      expect(prisma.resource.findUnique).not.toHaveBeenCalled();
      expect(prisma.resource.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});
