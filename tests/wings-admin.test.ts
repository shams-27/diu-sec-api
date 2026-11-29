import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    wing: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    wingMember: { findUnique: vi.fn(), findFirst: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), delete: vi.fn() },
    member: { findUnique: vi.fn(), findMany: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

import { createApp } from "../src/app.js";
import { prisma } from "../src/shared/db.js";
import { signSession, SESSION_COOKIE } from "../src/shared/session.js";

const W1 = "clw0123456789012345678901";
const W2 = "clw0123456789012345678902";
const M1 = "clm0123456789012345678911";
const M2 = "clm0123456789012345678912";
const M3 = "clm0123456789012345678913";

const wingA = {
  id: W1,
  slug: "competitive-programming",
  name: "Competitive Programming",
  description: "Weekly contests and problem-solving sessions for students.",
  responsibilities: ["Run weekly contests", "Mentor freshers"],
  syllabusUrl: "https://example.com/cp-syllabus",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

const wingB = {
  ...wingA,
  id: W2,
  slug: "web-and-mobile",
  name: "Web and Mobile Development",
  description: "Build and ship real web and mobile products together.",
  responsibilities: ["Ship projects"],
  syllabusUrl: null,
};

const lead = {
  id: "cwm0123456789012345678901",
  wingId: W1,
  memberId: M1,
  role: "LEAD",
  member: { name: "Ada Lovelace", batch: "C-22", status: "APPROVED" },
};
const core = {
  id: "cwm0123456789012345678902",
  wingId: W1,
  memberId: M2,
  role: "CORE",
  member: { name: "Grace Hopper", batch: null, status: "APPROVED" },
};
const general = {
  id: "cwm0123456789012345678903",
  wingId: W1,
  memberId: M3,
  role: "MEMBER",
  member: { name: "Linus Torvalds", batch: "C-23", status: "PENDING" },
};

const roster = [core, general, lead]; // deliberately not in LEAD/CORE/MEMBER order
const detailA = {
  id: W1,
  slug: wingA.slug,
  name: wingA.name,
  description: wingA.description,
  responsibilities: wingA.responsibilities,
  syllabusUrl: wingA.syllabusUrl,
  roster: [
    { id: lead.id, memberId: M1, name: "Ada Lovelace", batch: "C-22", status: "APPROVED", role: "LEAD" },
    { id: core.id, memberId: M2, name: "Grace Hopper", batch: null, status: "APPROVED", role: "CORE" },
    { id: general.id, memberId: M3, name: "Linus Torvalds", batch: "C-23", status: "PENDING", role: "MEMBER" },
  ],
};

const updateInput = {
  wingId: W1,
  name: wingA.name,
  description: wingA.description,
  responsibilities: ["Run weekly contests", "Mentor freshers"],
  syllabusUrl: "https://example.com/new-syllabus",
  leadMemberId: M2,
};

function auditRows(): Record<string, unknown>[] {
  return vi.mocked(prisma.auditLog.create).mock.calls.map((call) => call[0].data as Record<string, unknown>);
}

async function listen(app: ReturnType<typeof createApp>) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { server, base };
}

function cookie(role: string | null, wingId: string | null = null) {
  const token = signSession(
    { email: "user@diu.edu.bd", name: "User", id: "u1", role: role as never, wingId },
    "secret",
  );
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

async function post(base: string, path: string, body: unknown, role: string | null = "SUPER_ADMIN", wingId: string | null = null) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: cookie(role, wingId) },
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
  vi.mocked(prisma.member.findUnique).mockResolvedValue({ status: "APPROVED" } as never);
  vi.mocked(prisma.wingMember.findFirst).mockResolvedValue(null);
});

describe("public wing routes", () => {
  it("keeps GET /api/wings as the membership picker option shape", async () => {
    vi.mocked(prisma.wing.findMany).mockResolvedValue([{ id: W1, slug: wingA.slug, name: wingA.name }] as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/wings`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ wings: [{ id: W1, slug: wingA.slug, name: wingA.name }] });
      expect(prisma.wing.findMany).toHaveBeenCalledWith({
        orderBy: { name: "asc" },
        select: { id: true, slug: true, name: true },
      });
    } finally {
      server.close();
    }
  });

  it("GET /api/wings/:slug returns the detail DTO with LEAD/CORE/MEMBER roster, responsibilities and syllabus", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue({ ...wingA, members: roster } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/wings/${wingA.slug}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(detailA);
      expect(prisma.wing.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { slug: wingA.slug } }));
    } finally {
      server.close();
    }
  });

  it("returns 404 for an unknown slug", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(null);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/wings/missing`);
      expect(response.status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe("admin wing reads", () => {
  it("GET /api/admin/wings returns full wing DTOs for an admin", async () => {
    vi.mocked(prisma.wing.findMany).mockResolvedValue([{ ...wingA, members: roster }, { ...wingB, members: [] }] as never);
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      { id: M1, name: "Ada Lovelace", batch: "C-22" },
      { id: M2, name: "Grace Hopper", batch: null },
      { id: M3, name: "Linus Torvalds", batch: "C-23" },
    ] as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/admin/wings`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        wings: typeof detailA[];
        members: { id: string; name: string; batch: string | null }[];
      };
      expect(body.wings).toHaveLength(2);
      expect(body.wings[0]).toEqual(detailA);
      expect(body.wings[1].roster).toEqual([]);
      expect(body.wings[1].syllabusUrl).toBeNull();
      expect(body.members).toEqual([
        { id: M1, name: "Ada Lovelace", batch: "C-22" },
        { id: M2, name: "Grace Hopper", batch: null },
        { id: M3, name: "Linus Torvalds", batch: "C-23" },
      ]);
      expect(prisma.member.findMany).toHaveBeenCalledWith({
        where: { status: "APPROVED" },
        select: { id: true, name: true, batch: true },
        orderBy: { name: "asc" },
        take: 200,
      });
    } finally {
      server.close();
    }
  });

  it("denies unauthenticated and publication-editor reads", async () => {
    const { server, base } = await listen(createApp());
    try {
      expect((await fetch(`${base}/api/admin/wings`)).status).toBe(401);
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        id: "u9",
        email: "editor@diu.edu.bd",
        name: "Editor",
        role: "PUBLICATION_EDITOR",
        wingId: null,
      } as never);
      expect((await fetch(`${base}/api/admin/wings`, { headers: { cookie: cookie("PUBLICATION_EDITOR") } })).status).toBe(403);
      expect(prisma.wing.findMany).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("admin wing update", () => {
  it("audits UPDATE, writes the wing and promotes one LEAD in a serializable transaction", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.wingMember.findUnique).mockResolvedValue({ role: "CORE" } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings", updateInput);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(prisma.wing.update).toHaveBeenCalledWith({
        where: { id: W1 },
        data: {
          name: wingA.name,
          description: wingA.description,
          responsibilities: wingA.responsibilities,
          syllabusUrl: "https://example.com/new-syllabus",
        },
      });
      expect(prisma.wingMember.updateMany).not.toHaveBeenCalled(); // no previous LEAD to demote
      expect(prisma.wingMember.upsert).toHaveBeenCalledWith({
        where: { wingId_memberId: { wingId: W1, memberId: M2 } },
        create: { wingId: W1, memberId: M2, role: "LEAD" },
        update: { role: "LEAD" },
      });
      expect(auditRows()).toHaveLength(2); // new LEAD promotion + wing update
      expect(auditRows()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actorId: "u1",
            action: "UPDATE",
            entity: "WingMember",
            entityId: `${W1}:${M2}`,
            after: { role: "LEAD" },
          }),
          expect.objectContaining({
            actorId: "u1",
            action: "UPDATE",
            entity: "Wing",
            entityId: W1,
            before: expect.objectContaining({ leadMemberId: null }),
            after: expect.objectContaining({ syllabusUrl: "https://example.com/new-syllabus", leadMemberId: M2 }),
          }),
        ]),
      );
    } finally {
      server.close();
    }
  });

  it("rejects invalid input and a missing wing without writing or auditing", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(null);
    const { server, base } = await listen(createApp());
    try {
      expect((await post(base, "/api/admin/wings", { ...updateInput, description: "short" })).status).toBe(400);
      expect((await post(base, "/api/admin/wings", updateInput)).status).toBe(404);
      expect(prisma.wing.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("wing lead clear vs preserve on update", () => {
  it("preserves the existing LEAD when leadMemberId is omitted", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.wingMember.findFirst).mockResolvedValue({ memberId: M1 } as never);
    const { server, base } = await listen(createApp());
    try {
      const withoutLead = { ...updateInput, leadMemberId: undefined };
      const response = await post(base, "/api/admin/wings", withoutLead);
      expect(response.status).toBe(200);
      expect(prisma.wingMember.updateMany).not.toHaveBeenCalled();
      expect(prisma.wingMember.upsert).not.toHaveBeenCalled();
      expect(auditRows()).toEqual([
        expect.objectContaining({
          entity: "Wing",
          before: expect.objectContaining({ leadMemberId: M1 }),
          after: expect.objectContaining({ leadMemberId: M1 }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("clears an explicit blank leadMemberId, demotes the LEAD row and audits both snapshots", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.wingMember.findFirst).mockResolvedValue({ memberId: M1 } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings", { ...updateInput, leadMemberId: "" });
      expect(response.status).toBe(200);
      expect(prisma.wingMember.updateMany).toHaveBeenCalledWith({
        where: { wingId: W1, role: "LEAD" },
        data: { role: "MEMBER" },
      });
      expect(prisma.wingMember.upsert).not.toHaveBeenCalled();
      expect(auditRows()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "UPDATE",
            entity: "WingMember",
            entityId: `${W1}:${M1}`,
            before: { role: "LEAD" },
            after: { role: "MEMBER" },
          }),
          expect.objectContaining({
            entity: "Wing",
            before: expect.objectContaining({ leadMemberId: M1 }),
            after: expect.objectContaining({ leadMemberId: null }),
          }),
        ]),
      );
    } finally {
      server.close();
    }
  });
});

describe("admin roster changes", () => {
  it.each([
    {
      label: "ADD",
      decision: "ADD",
      role: "CORE",
      existing: null,
      auditAction: "CREATE",
    },
    {
      label: "UPDATE",
      decision: "UPDATE",
      role: "LEAD",
      existing: { id: "cwm1", role: "CORE" },
      auditAction: "UPDATE",
    },
    {
      label: "REMOVE",
      decision: "REMOVE",
      role: "MEMBER",
      existing: { id: "cwm1", role: "CORE" },
      auditAction: "DELETE",
    },
  ] as const)("$label is applied to the wing roster and audited", async ({ decision, role, existing, auditAction }) => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.wingMember.findUnique).mockResolvedValue(existing as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings/roster", { wingId: W1, memberId: M1, role, decision });
      expect(response.status).toBe(200);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      if (decision === "REMOVE") {
        expect(prisma.wingMember.delete).toHaveBeenCalledWith({
          where: { wingId_memberId: { wingId: W1, memberId: M1 } },
        });
        expect(prisma.wingMember.upsert).not.toHaveBeenCalled();
      } else {
        expect(prisma.wingMember.upsert).toHaveBeenCalledWith({
          where: { wingId_memberId: { wingId: W1, memberId: M1 } },
          create: { wingId: W1, memberId: M1, role },
          update: { role },
        });
        expect(prisma.wingMember.delete).not.toHaveBeenCalled();
      }
      expect(auditRows()).toEqual([
        expect.objectContaining({ action: auditAction, entity: "WingMember", entityId: `${W1}:${M1}` }),
      ]);
    } finally {
      server.close();
    }
  });

  it("rejects an unknown role without writing or auditing", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings/roster", {
        wingId: W1,
        memberId: M1,
        role: "OWNER",
        decision: "ADD",
      });
      expect(response.status).toBe(400);
      expect(prisma.wingMember.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("wing-lead scoping", () => {
  it("allows own-wing writes and denies another wing on every admin handler", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u2",
      email: "lead@diu.edu.bd",
      name: "Lead",
      role: "WING_LEAD",
      wingId: W1,
    } as never);
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.wing.findMany).mockResolvedValue([{ ...wingA, members: roster }] as never);
    const { server, base } = await listen(createApp());
    try {
      const ownUpdate = await post(base, "/api/admin/wings", updateInput, "WING_LEAD", W1);
      expect(ownUpdate.status).toBe(200);

      const ownRoster = await post(
        base,
        "/api/admin/wings/roster",
        { wingId: W1, memberId: M1, role: "CORE", decision: "ADD" },
        "WING_LEAD",
        W1,
      );
      expect(ownRoster.status).toBe(200);

      const list = await fetch(`${base}/api/admin/wings`, { headers: { cookie: cookie("WING_LEAD", W1) } });
      expect(list.status).toBe(200);
      expect((await list.json()) as { wings: { id: string }[] }).toMatchObject({ wings: [{ id: W1 }] });
      expect(prisma.wing.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: W1 } }));

      const writesBefore = vi.mocked(prisma.wing.update).mock.calls.length;
      const auditsBefore = vi.mocked(prisma.auditLog.create).mock.calls.length;
      const otherUpdate = await post(base, "/api/admin/wings", { ...updateInput, wingId: W2 }, "WING_LEAD", W1);
      expect(otherUpdate.status).toBe(403);
      const otherRoster = await post(
        base,
        "/api/admin/wings/roster",
        { wingId: W2, memberId: M1, role: "CORE", decision: "ADD" },
        "WING_LEAD",
        W1,
      );
      expect(otherRoster.status).toBe(403);
      expect(prisma.wing.update).toHaveBeenCalledTimes(writesBefore);
      expect(prisma.auditLog.create).toHaveBeenCalledTimes(auditsBefore);
    } finally {
      server.close();
    }
  });

  it("denies unauthenticated mutations", async () => {
    const { server, base } = await listen(createApp());
    try {
      for (const path of ["/api/admin/wings", "/api/admin/wings/roster"]) {
        const response = await fetch(`${base}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(updateInput),
        });
        expect(response.status, path).toBe(401);
      }
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("fix round 1 — authorization before validation", () => {
  it("coarse-authorizes a wing lead before Zod: malformed wingId is 400 with no DB write", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u2",
      email: "lead@diu.edu.bd",
      name: "Lead",
      role: "WING_LEAD",
      wingId: W1,
    } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings", { ...updateInput, wingId: "malformed" }, "WING_LEAD", W1);
      expect(response.status).toBe(400);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.wing.findUnique).not.toHaveBeenCalled();
      expect(prisma.wing.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("denies an editor before Zod on a malformed body", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u9",
      email: "editor@diu.edu.bd",
      name: "Editor",
      role: "PUBLICATION_EDITOR",
      wingId: null,
    } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(
        base,
        "/api/admin/wings",
        { ...updateInput, wingId: "malformed" },
        "PUBLICATION_EDITOR",
      );
      expect(response.status).toBe(403);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.wing.findUnique).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("denies a wing lead another wing after Zod and before any DB write", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u2",
      email: "lead@diu.edu.bd",
      name: "Lead",
      role: "WING_LEAD",
      wingId: W1,
    } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings", { ...updateInput, wingId: W2 }, "WING_LEAD", W1);
      expect(response.status).toBe(403);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.wing.findUnique).not.toHaveBeenCalled();
      expect(prisma.wing.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("fix round 1 — LEAD reassignment audit", () => {
  it("audits demotion and promotion and records the previous lead in the wing before snapshot", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.wingMember.findFirst).mockResolvedValue({ memberId: M1 } as never);
    vi.mocked(prisma.wingMember.findUnique).mockResolvedValue({ role: "CORE" } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings", updateInput);
      expect(response.status).toBe(200);
      expect(prisma.wingMember.updateMany).toHaveBeenCalledWith({
        where: { wingId: W1, role: "LEAD" },
        data: { role: "MEMBER" },
      });
      expect(auditRows()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "UPDATE",
            entity: "WingMember",
            entityId: `${W1}:${M1}`,
            before: { role: "LEAD" },
            after: { role: "MEMBER" },
          }),
          expect.objectContaining({
            action: "UPDATE",
            entity: "WingMember",
            entityId: `${W1}:${M2}`,
            before: { role: "CORE" },
            after: { role: "LEAD" },
          }),
          expect.objectContaining({
            entity: "Wing",
            before: expect.objectContaining({ leadMemberId: M1 }),
            after: expect.objectContaining({ leadMemberId: M2 }),
          }),
        ]),
      );
    } finally {
      server.close();
    }
  });

  it("skips demotion, promotion and promotion audit when the LEAD is unchanged on update", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.wingMember.findFirst).mockResolvedValue({ memberId: M2 } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings", updateInput);
      expect(response.status).toBe(200);
      expect(prisma.wingMember.updateMany).not.toHaveBeenCalled();
      expect(prisma.wingMember.upsert).not.toHaveBeenCalled();
      expect(auditRows()).toHaveLength(1);
      expect(auditRows()[0]).toMatchObject({ entity: "Wing", before: expect.objectContaining({ leadMemberId: M2 }) });
    } finally {
      server.close();
    }
  });

  it("audits the previous lead's demotion on a roster LEAD change", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.wingMember.findUnique).mockResolvedValue({ role: "CORE" } as never);
    vi.mocked(prisma.wingMember.findFirst).mockResolvedValue({ memberId: M3 } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings/roster", {
        wingId: W1,
        memberId: M1,
        role: "LEAD",
        decision: "UPDATE",
      });
      expect(response.status).toBe(200);
      expect(auditRows()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            entity: "WingMember",
            entityId: `${W1}:${M3}`,
            before: { role: "LEAD" },
            after: { role: "MEMBER" },
          }),
          expect.objectContaining({
            entity: "WingMember",
            entityId: `${W1}:${M1}`,
            before: { role: "CORE" },
            after: { role: "LEAD" },
          }),
        ]),
      );
    } finally {
      server.close();
    }
  });

  it("skips demotion, promotion and audit when the roster LEAD is unchanged", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.wingMember.findUnique).mockResolvedValue({ role: "LEAD" } as never);
    vi.mocked(prisma.wingMember.findFirst).mockResolvedValue({ memberId: M1 } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings/roster", {
        wingId: W1,
        memberId: M1,
        role: "LEAD",
        decision: "UPDATE",
      });
      expect(response.status).toBe(200);
      expect(prisma.wingMember.updateMany).not.toHaveBeenCalled();
      expect(prisma.wingMember.upsert).not.toHaveBeenCalled();
      expect(auditRows()).toEqual([]);
    } finally {
      server.close();
    }
  });
});

describe("fix round 1 — member approval validation", () => {
  it("rejects an unapproved lead member on wing update with 400 and no writes or audit", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.member.findUnique).mockResolvedValue({ status: "PENDING" } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings", updateInput);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Member not found or not approved" });
      expect(prisma.wing.update).not.toHaveBeenCalled();
      expect(prisma.wingMember.updateMany).not.toHaveBeenCalled();
      expect(prisma.wingMember.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("rejects a missing roster member on ADD with 400 and no writes or audit", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.member.findUnique).mockResolvedValue(null);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings/roster", {
        wingId: W1,
        memberId: M1,
        role: "CORE",
        decision: "ADD",
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Member not found or not approved" });
      expect(prisma.wingMember.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("rejects a revoked roster member with 400 and no writes or audit", async () => {
    vi.mocked(prisma.wing.findUnique).mockResolvedValue(wingA as never);
    vi.mocked(prisma.member.findUnique).mockResolvedValue({ status: "REVOKED" } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/wings/roster", {
        wingId: W1,
        memberId: M1,
        role: "LEAD",
        decision: "UPDATE",
      });
      expect(response.status).toBe(400);
      expect(prisma.wingMember.updateMany).not.toHaveBeenCalled();
      expect(prisma.wingMember.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});
