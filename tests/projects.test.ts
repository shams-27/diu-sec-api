import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    project: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

import { createApp } from "../src/app.js";
import { prisma } from "../src/shared/db.js";
import { SESSION_COOKIE, signSession } from "../src/shared/session.js";

const P1 = "prj0123456789012345678901";
const P2 = "prj0123456789012345678902";

function projectRow(overrides: Record<string, unknown> = {}) {
  return {
    id: P1,
    title: "DIU SEC Solver",
    description: "A competitive programming practice tracker for students.",
    githubUrl: "https://github.com/diu-sec/solver",
    demoUrl: null,
    techStack: ["React", "TypeScript"],
    contributors: ["Ada Lovelace", "Grace Hopper"],
    tags: ["web", "cp"],
    status: "APPROVED",
    featured: true,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    updatedAt: new Date("2026-10-02T00:00:00Z"),
    ...overrides,
  };
}

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    title: "DIU SEC Solver",
    description: "A competitive programming practice tracker for students.",
    githubUrl: "https://github.com/diu-sec/solver",
    demoUrl: "https://solver.example.com",
    techStack: "React\nTypeScript",
    contributors: "Ada Lovelace\nGrace Hopper",
    tags: "web\ncp",
    status: "SUBMITTED",
    featured: false,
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
  return vi.mocked(prisma.project.upsert).mock.calls[0][0] as {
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

async function post(base: string, path: string, body: unknown, role = "SUPER_ADMIN") {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: cookie(role) },
    body: JSON.stringify(body),
  });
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

beforeEach(() => {
  process.env.AUTH_SECRET = "secret";
  vi.clearAllMocks();
  mockActor("SUPER_ADMIN");
  vi.mocked(prisma.project.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.project.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.project.upsert).mockResolvedValue(projectRow() as never);
  vi.mocked(prisma.project.update).mockResolvedValue(projectRow() as never);
});

describe("public projects", () => {
  it("lists only APPROVED projects, featured first then newest, as DTOs", async () => {
    vi.mocked(prisma.project.findMany).mockResolvedValue([
      projectRow({ createdAt: new Date("2026-10-01T00:00:00Z") }),
      projectRow({
        id: P2,
        title: "Older project",
        featured: false,
        createdAt: new Date("2026-09-01T00:00:00Z"),
      }),
    ] as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/projects`);
      expect(response.status).toBe(200);
      expect(prisma.project.findMany).toHaveBeenCalledWith({
        where: { status: "APPROVED" },
        orderBy: [{ featured: "desc" }, { createdAt: "desc" }],
      });
      const body = await response.json();
      expect(body.projects.map((project: { id: string }) => project.id)).toEqual([P1, P2]);
      expect(body.projects[0]).toEqual({
        id: P1,
        title: "DIU SEC Solver",
        description: "A competitive programming practice tracker for students.",
        githubUrl: "https://github.com/diu-sec/solver",
        demoUrl: null,
        techStack: ["React", "TypeScript"],
        contributors: ["Ada Lovelace", "Grace Hopper"],
        tags: ["web", "cp"],
        status: "APPROVED",
        featured: true,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
    } finally {
      server.close();
    }
  });

  it("matches one tag against both tags and techStack", async () => {
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/projects?tag=React`);
      expect(response.status).toBe(200);
      expect(prisma.project.findMany).toHaveBeenCalledWith({
        where: {
          status: "APPROVED",
          OR: [{ tags: { has: "React" } }, { techStack: { has: "React" } }],
        },
        orderBy: [{ featured: "desc" }, { createdAt: "desc" }],
      });
    } finally {
      server.close();
    }
  });
});

describe("admin project reads", () => {
  it("requires an authenticated admin and returns all projects as DTOs", async () => {
    vi.mocked(prisma.project.findMany).mockResolvedValue([
      projectRow({ status: "SUBMITTED", featured: false }),
    ] as never);
    const { server, base } = await listen();
    try {
      expect((await fetch(`${base}/api/admin/projects`)).status).toBe(401);
      const response = await fetch(`${base}/api/admin/projects`, {
        headers: { cookie: cookie("SUPER_ADMIN") },
      });
      expect(response.status).toBe(200);
      expect(prisma.project.findMany).toHaveBeenCalledWith({ orderBy: { createdAt: "desc" } });
      const body = await response.json();
      expect(body.projects).toHaveLength(1);
      expect(body.projects[0]).toMatchObject({
        id: P1,
        status: "SUBMITTED",
        createdAt: "2026-10-01T00:00:00.000Z",
      });
    } finally {
      server.close();
    }
  });
});

describe("admin project mutations", () => {
  it("rejects javascript: and non-GitHub URLs without fetching GitHub or writing", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { server, base } = await listen();
    try {
      const script = await post(base, "/api/admin/projects", {
        ...validInput(),
        githubUrl: "javascript:alert(1)",
      });
      expect(script.status).toBe(400);

      const otherHost = await post(base, "/api/admin/projects", {
        ...validInput(),
        githubUrl: "https://example.com/diu-sec/solver",
      });
      expect(otherHost.status).toBe(400);

      expect(prisma.project.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      expect(fetchSpy.mock.calls.map(([input]) => String(input))).not.toContain("https://github.com/diu-sec/solver");
    } finally {
      server.close();
      fetchSpy.mockRestore();
    }
  });

  it("creates a project in a transaction and audits CREATE", async () => {
    vi.mocked(prisma.project.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.project.upsert).mockResolvedValue(
      projectRow({ status: "SUBMITTED", featured: false }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/projects", validInput());
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ id: P1, status: "SUBMITTED", featured: false });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(upsertArgs().create).toMatchObject({
        title: "DIU SEC Solver",
        githubUrl: "https://github.com/diu-sec/solver",
        demoUrl: "https://solver.example.com",
        techStack: ["React", "TypeScript"],
        contributors: ["Ada Lovelace", "Grace Hopper"],
        tags: ["web", "cp"],
        status: "SUBMITTED",
        featured: false,
      });
      expect(auditRows()).toEqual([expect.objectContaining({ action: "CREATE", entity: "Project", entityId: P1, actorId: "u1" })]);
    } finally {
      server.close();
    }
  });

  it("audits CREATE for an unknown supplied project id and returns 201", async () => {
    const unknownId = "prj9999999999999999999999";
    vi.mocked(prisma.project.upsert).mockResolvedValue(
      projectRow({ id: unknownId, status: "SUBMITTED", featured: false }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/projects", validInput({ id: unknownId }));
      expect(response.status).toBe(201);
      expect((await response.json()).id).toBe(unknownId);
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "Project",
          entityId: unknownId,
          actorId: "u1",
          before: null,
          after: expect.objectContaining({ id: unknownId, title: "DIU SEC Solver" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("updates an existing project and audits UPDATE", async () => {
    vi.mocked(prisma.project.findUnique).mockResolvedValue(projectRow() as never);
    vi.mocked(prisma.project.upsert).mockResolvedValue(projectRow({ title: "Renamed solver" }) as never);
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/projects", {
        ...validInput(),
        id: P1,
        title: "Renamed solver",
      });
      expect(response.status).toBe(200);
      expect((await response.json()).title).toBe("Renamed solver");
      expect(upsertArgs().update).toMatchObject({ title: "Renamed solver", githubUrl: "https://github.com/diu-sec/solver" });
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "UPDATE",
          entity: "Project",
          entityId: P1,
          actorId: "u1",
          before: expect.objectContaining({ id: P1, title: "DIU SEC Solver" }),
          after: expect.objectContaining({ id: P1, title: "Renamed solver" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("approves a review with the requested featured flag and audits APPROVE", async () => {
    vi.mocked(prisma.project.findUnique).mockResolvedValue(projectRow({ status: "SUBMITTED", featured: false }) as never);
    vi.mocked(prisma.project.update).mockResolvedValue(projectRow({ status: "APPROVED", featured: true }) as never);
    const { server, base } = await listen();
    try {
      const response = await post(base, `/api/admin/projects/${P1}/review`, { decision: "APPROVE", featured: true });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: P1, status: "APPROVED", featured: true });
      expect(prisma.project.update).toHaveBeenCalledWith({
        where: { id: P1 },
        data: { status: "APPROVED", featured: true },
      });
      expect(auditRows()).toEqual([expect.objectContaining({ action: "APPROVE", entity: "Project", entityId: P1, actorId: "u1" })]);
    } finally {
      server.close();
    }
  });

  it("rejects a review without featuring it and audits REJECT", async () => {
    vi.mocked(prisma.project.findUnique).mockResolvedValue(projectRow({ status: "SUBMITTED", featured: false }) as never);
    vi.mocked(prisma.project.update).mockResolvedValue(projectRow({ status: "REJECTED", featured: false }) as never);
    const { server, base } = await listen();
    try {
      const response = await post(base, `/api/admin/projects/${P1}/review`, { decision: "REJECT", featured: true });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: P1, status: "REJECTED", featured: false });
      expect(prisma.project.update).toHaveBeenCalledWith({
        where: { id: P1 },
        data: { status: "REJECTED", featured: false },
      });
      expect(auditRows()).toEqual([expect.objectContaining({ action: "REJECT", entity: "Project", entityId: P1, actorId: "u1" })]);
    } finally {
      server.close();
    }
  });

  it("allows WING_LEAD and PUBLICATION_EDITOR writes", async () => {
    const { server, base } = await listen();
    try {
      for (const role of ["WING_LEAD", "PUBLICATION_EDITOR"]) {
        mockActor(role);
        const response = await post(base, "/api/admin/projects", validInput(), role);
        expect(response.status).toBe(201);
      }
      expect(prisma.project.upsert).toHaveBeenCalledTimes(2);
      expect(auditRows()).toHaveLength(2);
    } finally {
      server.close();
    }
  });
});
