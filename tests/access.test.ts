import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

import { createApp } from "../src/app.js";
import { assignRole } from "../src/features/access/service.js";
import { getAccessUsers } from "../src/features/access/queries.js";
import { prisma } from "../src/shared/db.js";
import type { AdminActor } from "../src/shared/rbac.js";
import { signSession, SESSION_COOKIE } from "../src/shared/session.js";

const U1 = "clu0123456789012345678901";
const U2 = "clu0123456789012345678902";
const W1 = "clw0123456789012345678901";

const president = {
  id: U1,
  email: "president@diu.edu.bd",
  name: "President",
  role: "SUPER_ADMIN",
  wingId: null,
  wing: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
};
const secretary = {
  id: U2,
  email: "secretary@diu.edu.bd",
  name: "Secretary",
  role: "GENERAL_SECRETARY",
  wingId: W1,
  wing: { name: "Web and Mobile Development" },
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
};
const presidentDto = {
  id: U1,
  email: president.email,
  name: president.name,
  role: president.role,
  wingId: null,
  wingName: null,
};
const secretaryDto = {
  id: U2,
  email: secretary.email,
  name: secretary.name,
  role: secretary.role,
  wingId: W1,
  wingName: secretary.wing.name,
};

const actor: AdminActor = { id: U1, role: "SUPER_ADMIN", wingId: null };

function auditRows(): Record<string, unknown>[] {
  return vi.mocked(prisma.auditLog.create).mock.calls.map((call) => call[0].data as Record<string, unknown>);
}

async function listen() {
  const server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  return { server, base: `http://127.0.0.1:${address.port}` };
}

function cookie(role: string | null) {
  const token = signSession(
    { email: "president@diu.edu.bd", name: "President", id: U1, role: role as never, wingId: null },
    "secret",
  );
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

async function patch(base: string, id: string, body: unknown, role: string | null = "SUPER_ADMIN") {
  return fetch(`${base}/api/admin/access/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", cookie: cookie(role) },
    body: JSON.stringify(body),
  });
}

/** The target is loaded by id inside the transaction; the actor is loaded by email for auth. */
function mockActorAndTarget(target: Record<string, unknown> = secretary) {
  vi.mocked(prisma.user.findUnique).mockImplementation((args: unknown) => {
    const where = (args as { where: { id?: string; email?: string } }).where;
    return Promise.resolve(where.email ? president : target) as never;
  });
}

beforeEach(() => {
  process.env.AUTH_SECRET = "secret";
  vi.clearAllMocks();
  mockActorAndTarget();
  vi.mocked(prisma.user.count).mockResolvedValue(2);
  vi.mocked(prisma.user.update).mockImplementation((args: unknown) => {
    const { data } = args as { data: Record<string, unknown> };
    return Promise.resolve({ ...secretary, ...data }) as never;
  });
});

describe("A-12 DTO contracts", () => {
  const source = readFileSync("src/packages/contracts/src/dto.ts", "utf8");
  const declaration = (name: string) => source.match(new RegExp(`export interface ${name}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

  it("declares the three access DTOs with exact fields and no Prisma import", () => {
    expect(source).toMatch(/export interface AccessUserDto\b/);
    expect(source).toMatch(/export interface AccessPageDto\b/);
    expect(source).toMatch(/export interface AuditPageDto\b/);

    const fields = [...declaration("AccessUserDto").matchAll(/^\s*(\w+):/gm)].map((match) => match[1]);
    expect(fields).toEqual(["id", "email", "name", "role", "wingId", "wingName"]);
    expect(declaration("AccessPageDto")).toMatch(/users: AccessUserDto\[\];/);
    expect(declaration("AuditPageDto")).toMatch(/rows: AuditLogDto\[\];/);

    expect(source).not.toMatch(/import[^;]*prisma/i);
    expect(source).not.toMatch(/\bPrismaClient\b/);
  });
});

describe("GET /api/admin/access", () => {
  it("returns all users as six-field DTOs for SUPER_ADMIN", async () => {
    vi.mocked(prisma.user.findMany).mockResolvedValue([president, secretary] as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/admin/access`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ users: [presidentDto, secretaryDto] });
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ include: { wing: { select: { name: true } } } }),
      );
    } finally {
      server.close();
    }
  });

  it("denies GENERAL_SECRETARY before any user read", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...secretary, role: "GENERAL_SECRETARY" } as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/admin/access`, { headers: { cookie: cookie("GENERAL_SECRETARY") } });
      expect(response.status).toBe(403);
      expect(prisma.user.findMany).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("guards the query helper directly", async () => {
    await expect(getAccessUsers({ id: U2, role: "GENERAL_SECRETARY", wingId: null })).rejects.toMatchObject({ status: 403 });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/access/:id", () => {
  it("updates role and wing in a serializable transaction, audits UPDATE and returns the DTO", async () => {
    const { server, base } = await listen();
    try {
      const response = await patch(base, U2, { role: "GENERAL_SECRETARY", wingId: W1 });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(secretaryDto);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: U2 },
          data: { role: "GENERAL_SECRETARY", wingId: W1 },
        }),
      );
      expect(auditRows()).toEqual([
        expect.objectContaining({
          actorId: U1,
          action: "UPDATE",
          entity: "User",
          entityId: U2,
          before: { role: "GENERAL_SECRETARY", wingId: W1 },
          after: { role: "GENERAL_SECRETARY", wingId: W1 },
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it.each([
    { label: "demotes", role: "GENERAL_SECRETARY" },
    { label: "clears", role: "" },
  ])("returns 409 when $label the only SUPER_ADMIN, without write or audit", async ({ role }) => {
    mockActorAndTarget(president);
    vi.mocked(prisma.user.count).mockResolvedValue(1);
    const { server, base } = await listen();
    try {
      const response = await patch(base, U1, { role, wingId: W1 });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "Cannot remove the last SUPER_ADMIN" });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it.each([
    { label: "role", body: { role: "NOPE", wingId: W1 } },
    { label: "wingId", body: { role: "GENERAL_SECRETARY", wingId: 0 } },
    { label: "malformed wingId", body: { role: "GENERAL_SECRETARY", wingId: "not-a-cuid" } },
  ])("rejects an invalid $label with 400 before any DB work", async ({ body }) => {
    const { server, base } = await listen();
    try {
      const response = await patch(base, U2, body);
      expect(response.status).toBe(400);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("maps a serialization conflict to a retryable 409 without auditing", async () => {
    vi.mocked(prisma.user.update).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("serialization", { code: "P2034", clientVersion: "6" }),
    );
    const { server, base } = await listen();
    try {
      const response = await patch(base, U2, { role: "GENERAL_SECRETARY", wingId: W1 });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "Role change conflicted with another request; please retry." });
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("denies GENERAL_SECRETARY before validating a malformed body", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...secretary, role: "GENERAL_SECRETARY" } as never);
    const { server, base } = await listen();
    try {
      const response = await patch(base, U2, { role: "NOPE" }, "GENERAL_SECRETARY");
      expect(response.status).toBe(403);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("assignRole input semantics", () => {
  it("clears the role and wing on an explicitly empty role", async () => {
    vi.mocked(prisma.user.update).mockResolvedValue({ ...secretary, role: null, wingId: null, wing: null } as never);
    const saved = await assignRole(actor, U2, { role: "", wingId: W1 }, prisma);
    expect(saved).toMatchObject({ role: null, wingId: null, wingName: null });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: U2 }, data: { role: null, wingId: null } }),
    );
    expect(auditRows()[0]).toMatchObject({
      before: { role: "GENERAL_SECRETARY", wingId: W1 },
      after: { role: null, wingId: null },
    });
  });

  it("preserves the existing wing when wingId is omitted or empty", async () => {
    await assignRole(actor, U2, { role: "GENERAL_SECRETARY" }, prisma);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: U2 }, data: { role: "GENERAL_SECRETARY", wingId: W1 } }),
    );
    await assignRole(actor, U2, { role: "GENERAL_SECRETARY", wingId: "" }, prisma);
    expect(prisma.user.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { id: U2 }, data: { role: "GENERAL_SECRETARY", wingId: W1 } }),
    );
  });
});
