import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    execSession: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    committeeMember: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), delete: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

vi.mock("../src/shared/storage.js", () => ({
  uploadsDir: "/tmp/uploads",
  saveImageUpload: vi.fn(async () => "/uploads/portrait.png"),
  removeImageUpload: vi.fn(async () => {}),
}));

import { Prisma } from "@prisma/client";
import { committeeMemberSchema } from "@diu-sec/contracts";
import { createApp } from "../src/app.js";
import { getCommittee } from "../src/features/committee/queries.js";
import { prisma } from "../src/shared/db.js";
import { signSession, SESSION_COOKIE } from "../src/shared/session.js";
import { removeImageUpload, saveImageUpload } from "../src/shared/storage.js";

const S1 = "clx0123456789012345678901";
const S2 = "clx0123456789012345678902";
const M1 = "clx0123456789012345678911";
const M2 = "clx0123456789012345678912";

const session2026 = {
  id: S1,
  year: 2026,
  label: "2026 Executive Panel",
  isCurrent: true,
  archived: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

const session2025 = {
  id: S2,
  year: 2025,
  label: "2025 Executive Panel",
  isCurrent: false,
  archived: true,
  createdAt: new Date("2025-01-01T00:00:00Z"),
  updatedAt: new Date("2025-01-01T00:00:00Z"),
};

const memberA = {
  id: M1,
  sessionId: S1,
  name: "Ada Lovelace",
  title: "President",
  batch: "C-22",
  photoUrl: null,
  socialLinks: { GitHub: "https://github.com/ada" },
  order: 2,
  createdAt: new Date("2026-01-02T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
};

const memberB = { ...memberA, id: M2, name: "Grace Hopper", title: "Secretary", order: 1, socialLinks: null };

const memberInput = {
  sessionId: S1,
  name: "Ada Lovelace",
  title: "President",
  batch: "C-22",
  photoUrl: "/uploads/portrait.png",
  socialLinks: { GitHub: "https://github.com/ada" },
  order: 2,
};

const DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

function auditRows(): Record<string, unknown>[] {
  return vi.mocked(prisma.auditLog.create).mock.calls.map((call) => call[0].data as Record<string, unknown>);
}

function upsertUpdate(): Record<string, unknown> {
  const args = vi.mocked(prisma.committeeMember.upsert).mock.calls[0]?.[0] as { update: Record<string, unknown> };
  return args.update;
}

async function listen(app: ReturnType<typeof createApp>) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { server, base };
}

function cookie(role: string | null, wingId: string | null = null) {
  const token = signSession({ email: "user@diu.edu.bd", name: "User", id: "u1", role: role as never, wingId }, "secret");
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

async function post(base: string, path: string, body: unknown, role: string | null = "SUPER_ADMIN") {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: cookie(role) },
    body: JSON.stringify(body),
  });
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
});

describe("getCommittee", () => {
  it("filters by year and returns sessions with their members ordered by `order`", async () => {
    vi.mocked(prisma.execSession.findMany).mockResolvedValue([
      { ...session2026, members: [memberB, memberA] },
      { ...session2025, members: [] },
    ] as never);

    const data = await getCommittee(2026);

    expect(prisma.execSession.findMany).toHaveBeenCalledWith({
      where: { year: 2026 },
      orderBy: { year: "desc" },
      include: { members: { orderBy: { order: "asc" } } },
    });
    expect(data.sessions).toEqual([
      { id: S1, year: 2026, label: session2026.label, isCurrent: true, archived: false },
      { id: S2, year: 2025, label: session2025.label, isCurrent: false, archived: true },
    ]);
    expect(data.members.map((member) => [member.id, member.order])).toEqual([
      [M2, 1],
      [M1, 2],
    ]);
    expect(data.members[1].socialLinks).toEqual({ GitHub: "https://github.com/ada" });
  });

  it("returns every session with no filter and supports an admin sessionId filter", async () => {
    vi.mocked(prisma.execSession.findMany).mockResolvedValue([] as never);
    await getCommittee();
    expect(prisma.execSession.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {}, orderBy: { year: "desc" } }),
    );
    await getCommittee(undefined, S1);
    expect(prisma.execSession.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { id: S1 } }),
    );
  });
});

describe("committee schema", () => {
  it("rejects non-http social links", () => {
    expect(committeeMemberSchema.safeParse({ ...memberInput, socialLinks: { site: "javascript:alert(1)" } }).success).toBe(false);
    expect(committeeMemberSchema.safeParse({ ...memberInput, socialLinks: { site: "https://example.com" } }).success).toBe(true);
  });
});

describe("public committee route", () => {
  it("GET /api/committee returns the DTO without authentication", async () => {
    vi.mocked(prisma.execSession.findMany).mockResolvedValue([{ ...session2026, members: [memberA] }] as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/committee?year=2026`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        sessions: [{ id: S1, year: 2026 }],
        members: [{ id: M1, order: 2, socialLinks: { GitHub: "https://github.com/ada" } }],
      });
      expect(prisma.execSession.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { year: 2026 } }));
    } finally {
      server.close();
    }
  });
});

const deniedRoutes: { name: string; method: "GET" | "POST"; path: string; body?: unknown }[] = [
  { name: "sessions list", method: "GET", path: "/api/admin/committee/sessions" },
  { name: "session create", method: "POST", path: "/api/admin/committee/sessions", body: { year: 2027, label: "2027 Panel" } },
  { name: "session action", method: "POST", path: `/api/admin/committee/sessions/${S1}`, body: { sessionId: S1, decision: "ARCHIVE" } },
  { name: "committee list", method: "GET", path: "/api/admin/committee" },
  { name: "member save", method: "POST", path: "/api/admin/committee", body: memberInput },
  { name: "member delete", method: "POST", path: `/api/admin/committee/${M1}/delete`, body: {} },
  { name: "reorder", method: "POST", path: "/api/admin/committee/reorder", body: { sessionId: S1, ids: [M1, M2] } },
  { name: "portrait", method: "POST", path: "/api/admin/committee/photo", body: { dataUrl: DATA_URL } },
];

describe("committee RBAC", () => {
  it.each(["WING_LEAD", "PUBLICATION_EDITOR"] as const)("denies %s on every admin handler without a write", async (role) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u9",
      email: "user@diu.edu.bd",
      name: "User",
      role,
      wingId: "w1",
    } as never);
    const { server, base } = await listen(createApp());
    try {
      for (const route of deniedRoutes) {
        const response =
          route.method === "GET"
            ? await fetch(`${base}${route.path}`, { headers: { cookie: cookie(role, "w1") } })
            : await post(base, route.path, route.body, role);
        expect(response.status, `${role} ${route.name}`).toBe(403);
      }
      expect(prisma.execSession.findMany).not.toHaveBeenCalled();
      expect(prisma.committeeMember.findMany).not.toHaveBeenCalled();
      expect(prisma.execSession.create).not.toHaveBeenCalled();
      expect(prisma.committeeMember.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("admin committee mutations", () => {
  it("creates a session in a transaction and audits CREATE", async () => {
    vi.mocked(prisma.execSession.create).mockResolvedValue({ ...session2026, year: 2027, label: "2027 Panel" } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee/sessions", { year: 2027, label: "2027 Panel" });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ year: 2027, label: "2027 Panel" });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(auditRows()).toEqual([expect.objectContaining({ action: "CREATE", entity: "ExecSession", actorId: "u1" })]);
    } finally {
      server.close();
    }
  });

  it("returns 409 with no audit row when a duplicate session year raises P2002", async () => {
    vi.mocked(prisma.execSession.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed on year", {
        code: "P2002",
        clientVersion: "6",
        meta: { target: ["year"] },
      }),
    );
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee/sessions", { year: 2026, label: "2026 Panel" });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "A session for that year already exists" });
      expect(prisma.execSession.create).toHaveBeenCalledOnce();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("archives a session and audits UPDATE with before/after", async () => {
    vi.mocked(prisma.execSession.findUnique).mockResolvedValue(session2026 as never);
    vi.mocked(prisma.execSession.update).mockResolvedValue({ ...session2026, archived: true } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/admin/committee/sessions/${S1}`, { sessionId: S1, decision: "ARCHIVE" });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ archived: true });
      expect(prisma.execSession.update).toHaveBeenCalledWith({
        where: { id: S1 },
        data: { archived: true, isCurrent: false },
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({ action: "UPDATE", entity: "ExecSession", entityId: S1 }),
      ]);
    } finally {
      server.close();
    }
  });

  it("makes SET_CURRENT exclusive and audits it", async () => {
    vi.mocked(prisma.execSession.findUnique).mockResolvedValue(session2025 as never);
    vi.mocked(prisma.execSession.update).mockResolvedValue({ ...session2025, isCurrent: true } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/admin/committee/sessions/${S2}`, { sessionId: S2, decision: "SET_CURRENT" });
      expect(response.status).toBe(200);
      expect(prisma.execSession.updateMany).toHaveBeenCalledWith({ data: { isCurrent: false } });
      expect(auditRows()).toEqual([expect.objectContaining({ action: "UPDATE", entity: "ExecSession" })]);
    } finally {
      server.close();
    }
  });

  it.each([
    [undefined, "CREATE"],
    [M1, "UPDATE"],
  ] as const)("saves a member (id=%s) and audits %s", async (id, action) => {
    vi.mocked(prisma.committeeMember.findUnique).mockResolvedValue(id ? memberA as never : null);
    vi.mocked(prisma.committeeMember.upsert).mockResolvedValue({ ...memberA, ...memberInput, id: id ?? M1 } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee", { ...memberInput, id });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        id: id ?? M1,
        sessionId: S1,
        socialLinks: { GitHub: "https://github.com/ada" },
      });
      expect(auditRows()).toEqual([expect.objectContaining({ action, entity: "CommitteeMember", entityId: id ?? M1 })]);
    } finally {
      server.close();
    }
  });

  it("preserves batch, photoUrl and socialLinks when an edit only changes name", async () => {
    const stored = {
      ...memberA,
      batch: "C-22",
      photoUrl: "/uploads/ada.png",
      socialLinks: { GitHub: "https://github.com/ada" },
    };
    vi.mocked(prisma.committeeMember.findUnique).mockResolvedValue(stored as never);
    vi.mocked(prisma.committeeMember.upsert).mockResolvedValue({ ...stored, name: "Renamed Ada" } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee", {
        sessionId: S1,
        name: "Renamed Ada",
        title: stored.title,
        order: stored.order,
      });
      expect(response.status).toBe(200);
      expect(upsertUpdate()).toEqual({
        sessionId: S1,
        name: "Renamed Ada",
        title: stored.title,
        order: stored.order,
      });
      expect(await response.json()).toMatchObject({
        batch: "C-22",
        photoUrl: "/uploads/ada.png",
        socialLinks: { GitHub: "https://github.com/ada" },
      });
      expect(auditRows()[0].after).toMatchObject({
        batch: "C-22",
        photoUrl: "/uploads/ada.png",
        socialLinks: { GitHub: "https://github.com/ada" },
      });
    } finally {
      server.close();
    }
  });

  it.each([
    ["empty strings", "", "", ""],
    ["nulls", null, null, null],
  ] as const)("clears batch, photoUrl and socialLinks sent as %s", async (_label, batch, photoUrl, socialLinks) => {
    const stored = {
      ...memberA,
      batch: "C-22",
      photoUrl: "/uploads/ada.png",
      socialLinks: { GitHub: "https://github.com/ada" },
    };
    vi.mocked(prisma.committeeMember.findUnique).mockResolvedValue(stored as never);
    vi.mocked(prisma.committeeMember.upsert).mockResolvedValue({
      ...stored,
      batch: null,
      photoUrl: null,
      socialLinks: null,
    } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee", {
        sessionId: S1,
        name: stored.name,
        title: stored.title,
        order: stored.order,
        batch,
        photoUrl,
        socialLinks,
      });
      expect(response.status).toBe(200);
      expect(upsertUpdate()).toMatchObject({ batch: null, photoUrl: null });
      expect(upsertUpdate().socialLinks).toBe(Prisma.DbNull);
      expect(await response.json()).toMatchObject({ batch: null, photoUrl: null, socialLinks: {} });
      expect(auditRows()[0].after).toMatchObject({ batch: null, photoUrl: null, socialLinks: null });
    } finally {
      server.close();
    }
  });

  it("rejects a javascript: social link with 400 and writes nothing", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee", {
        ...memberInput,
        socialLinks: { site: "javascript:alert(1)" },
      });
      expect(response.status).toBe(400);
      expect(prisma.committeeMember.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("deletes a member and audits DELETE with a before snapshot", async () => {
    vi.mocked(prisma.committeeMember.findUnique).mockResolvedValue(memberA as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/admin/committee/${M1}/delete`, {});
      expect(response.status).toBe(200);
      expect(prisma.committeeMember.delete).toHaveBeenCalledWith({ where: { id: M1 } });
      expect(auditRows()).toEqual([
        expect.objectContaining({ action: "DELETE", entity: "CommitteeMember", entityId: M1, before: expect.any(Object) }),
      ]);
    } finally {
      server.close();
    }
  });

  it("replaces all order values for a session in one transaction and audits UPDATE", async () => {
    vi.mocked(prisma.committeeMember.findMany).mockResolvedValue([
      { id: M1, sessionId: S1 },
      { id: M2, sessionId: S1 },
    ] as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee/reorder", { sessionId: S1, ids: [M2, M1] });
      expect(response.status).toBe(200);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(prisma.committeeMember.update).toHaveBeenNthCalledWith(1, { where: { id: M2 }, data: { order: 0 } });
      expect(prisma.committeeMember.update).toHaveBeenNthCalledWith(2, { where: { id: M1 }, data: { order: 1 } });
      expect(auditRows()).toEqual([
        expect.objectContaining({ action: "UPDATE", entity: "CommitteeOrder", entityId: S1, after: { ids: [M2, M1] } }),
      ]);
    } finally {
      server.close();
    }
  });

  it("rejects a reorder list from another session", async () => {
    vi.mocked(prisma.committeeMember.findMany).mockResolvedValue([{ id: M1, sessionId: S2 }] as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee/reorder", { sessionId: S1, ids: [M1] });
      expect(response.status).toBe(400);
      expect(prisma.committeeMember.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("uploads a portrait and audits the new photoUrl", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee/photo", { dataUrl: DATA_URL });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ photoUrl: "/uploads/portrait.png" });
      expect(saveImageUpload).toHaveBeenCalledWith(DATA_URL, "portrait");
      expect(auditRows()).toEqual([
        expect.objectContaining({ action: "UPDATE", entity: "CommitteeMember", after: { photoUrl: "/uploads/portrait.png" } }),
      ]);
    } finally {
      server.close();
    }
  });

  it("removes the uploaded portrait when the audit write fails", async () => {
    vi.mocked(prisma.auditLog.create).mockRejectedValueOnce(new Error("audit DB unavailable"));
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/committee/photo", { dataUrl: DATA_URL });
      expect(response.status).toBe(500);
      expect(saveImageUpload).toHaveBeenCalledWith(DATA_URL, "portrait");
      expect(removeImageUpload).toHaveBeenCalledWith("/uploads/portrait.png");
    } finally {
      server.close();
    }
  });

  it("GET /api/admin/committee?sessionId= filters to that session", async () => {
    vi.mocked(prisma.execSession.findMany).mockResolvedValue([{ ...session2026, members: [memberA] }] as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/admin/committee?sessionId=${S1}`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ sessions: [{ id: S1 }], members: [{ id: M1 }] });
      expect(prisma.execSession.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: S1 } }));
    } finally {
      server.close();
    }
  });
});
