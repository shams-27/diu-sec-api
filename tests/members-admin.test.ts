import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

vi.mock("../src/shared/db.js", () => ({
  prisma: {
    member: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), count: vi.fn() },
    auditLog: { create: vi.fn() },
    user: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "../src/shared/db.js";
import { HttpError } from "../src/shared/errors.js";
import type { AdminActor } from "../src/shared/rbac.js";
import { getMemberQueue } from "../src/features/members/queries.js";
import { membersToCsv, reviewMember, type MemberCsvRow } from "../src/features/members/admin.js";

const admin: AdminActor = { id: "u1", role: "SUPER_ADMIN", wingId: null };
const wingLead: AdminActor = { id: "u1", email: "lead@diu.edu.bd", role: "WING_LEAD", wingId: "w1" } as AdminActor;

const pendingMember = {
  id: "m1",
  studentId: "221-35-123",
  name: "Ada Lovelace",
  email: "ada@diu.edu.bd",
  batch: "CSE-22",
  phone: null,
  wingPrefId: null,
  status: "PENDING",
  memberCardNo: "SEC-2026-0001",
  cardIssuedAt: null,
  createdAt: new Date("2026-11-01T00:00:00Z"),
  updatedAt: new Date("2026-11-01T00:00:00Z"),
};

function mockReviewDb(before: Record<string, unknown>) {
  const tx = {
    member: {
      findUnique: vi.fn(async () => before),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...before, ...data })),
      count: vi.fn(async () => 0),
    },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  const db = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    tx,
  };
  return db;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getMemberQueue", () => {
  it("forces a wing lead's queue to their own wing", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([]);
    const actor = { id: "u1", email: "lead@diu.edu.bd", role: "WING_LEAD", wingId: "w1" } as AdminActor;
    await getMemberQueue({ status: undefined, wingPrefId: "w2" }, actor);
    expect(prisma.member.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ wingPrefId: "w1" }) }),
    );
  });

  it("uses take:100, createdAt desc ordering, and passes status through", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([pendingMember] as never);
    const members = await getMemberQueue({ status: "PENDING", wingPrefId: "w9" }, admin);
    expect(prisma.member.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: "desc" }, take: 100, where: { status: "PENDING", wingPrefId: "w9" } }),
    );
    expect(members).toEqual([
      expect.objectContaining({
        id: "m1",
        email: "ada@diu.edu.bd",
        batch: "CSE-22",
        phone: null,
        createdAt: pendingMember.createdAt,
      }),
    ]);
  });

  it("denies roles without members read", async () => {
    await expect(getMemberQueue({}, { id: "u9", role: "PUBLICATION_EDITOR", wingId: null })).rejects.toMatchObject({ status: 403 });
    expect(prisma.member.findMany).not.toHaveBeenCalled();
  });
});

describe("reviewMember", () => {
  it("denies a wing lead reviewing another wing's member: 403, no update, no audit", async () => {
    const db = mockReviewDb({ ...pendingMember, wingPrefId: "w2" });
    await expect(reviewMember(wingLead, "m1", "APPROVE", db as never)).rejects.toMatchObject({ status: 403 });
    expect(db.tx.member.update).not.toHaveBeenCalled();
    expect(db.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("reuses the existing card number on REISSUE (unchanged, status APPROVED)", async () => {
    const db = mockReviewDb({ ...pendingMember, status: "REVOKED", memberCardNo: "SEC-2026-0001", cardIssuedAt: new Date("2026-01-01T00:00:00Z") });
    const result = await reviewMember(admin, "m1", "REISSUE", db as never);
    expect(db.tx.member.count).not.toHaveBeenCalled(); // no allocation
    const data = (db.tx.member.update.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data.status).toBe("APPROVED");
    expect(data.memberCardNo).toBe("SEC-2026-0001");
    expect(result.status).toBe("APPROVED");
    expect(result.memberCardNo).toBe("SEC-2026-0001");
  });

  it("reuses the existing card number on APPROVE and allocates only when missing", async () => {
    const withNumber = mockReviewDb(pendingMember);
    await reviewMember(admin, "m1", "APPROVE", withNumber as never);
    expect(withNumber.tx.member.count).not.toHaveBeenCalled();

    const withoutNumber = mockReviewDb({ ...pendingMember, memberCardNo: null });
    const result = await reviewMember(admin, "m1", "APPROVE", withoutNumber as never);
    expect(withoutNumber.tx.member.count).toHaveBeenCalledOnce(); // allocator used
    expect(result.memberCardNo).toMatch(/^SEC-\d{4}-\d{4}$/);
  });

  it("does not allocate a number for REJECT and keeps memberCardNo", async () => {
    const db = mockReviewDb(pendingMember);
    const result = await reviewMember(admin, "m1", "REJECT", db as never);
    expect(db.tx.member.count).not.toHaveBeenCalled();
    const data = (db.tx.member.update.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data.memberCardNo).toBeUndefined();
    expect(data.status).toBe("REJECTED");
    expect(result.memberCardNo).toBe("SEC-2026-0001");
  });

  it("keeps the number on REVOKE and maps decisions to APPROVED|REJECTED|REVOKED", async () => {
    const db = mockReviewDb(pendingMember);
    const result = await reviewMember(admin, "m1", "REVOKE", db as never);
    expect(result.status).toBe("REVOKED");
    expect(result.memberCardNo).toBe("SEC-2026-0001");
    expect(db.tx.member.count).not.toHaveBeenCalled();
  });

  it("no-ops when the target status already matches", async () => {
    const db = mockReviewDb({ ...pendingMember, status: "REVOKED" });
    const result = await reviewMember(admin, "m1", "REVOKE", db as never);
    expect(db.tx.member.update).not.toHaveBeenCalled();
    expect(result.status).toBe("REVOKED");
    expect(db.tx.auditLog.create).toHaveBeenCalledOnce(); // decision still audited
  });

  it("audits the decision with before/after snapshots in one serializable transaction", async () => {
    const db = mockReviewDb(pendingMember);
    await reviewMember(admin, "m1", "APPROVE", db as never);
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
    expect(db.tx.auditLog.create).toHaveBeenCalledOnce();
    const audit = (db.tx.auditLog.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(audit.action).toBe("APPROVE");
    expect(audit.entity).toBe("Member");
    expect(audit.entityId).toBe("m1");
    expect(audit.actorId).toBe("u1");
    expect(audit.before).toMatchObject({ status: "PENDING", memberCardNo: "SEC-2026-0001", cardIssuedAt: null, wingPrefId: null });
    expect(audit.after).toMatchObject({ status: "APPROVED", memberCardNo: "SEC-2026-0001" });
  });

  it.each([
    ["APPROVE", "APPROVE"],
    ["REJECT", "REJECT"],
    ["REVOKE", "REVOKE"],
    ["REISSUE", "REISSUE"],
  ])("audits action %s as %s", async (decision, action) => {
    const db = mockReviewDb(pendingMember);
    await reviewMember(admin, "m1", decision as never, db as never);
    const audit = (db.tx.auditLog.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(audit.action).toBe(action);
  });

  it("rejects an invalid decision with 400", async () => {
    const db = mockReviewDb(pendingMember);
    await expect(reviewMember(admin, "m1", "NOPE" as never, db as never)).rejects.toMatchObject({ status: 400 });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("maps P2034 to HttpError(409, RETRY)", async () => {
    const db = mockReviewDb(pendingMember);
    db.tx.member.update.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("serialization", { code: "P2034", clientVersion: "6" }),
    );
    await expect(reviewMember(admin, "m1", "APPROVE", db as never)).rejects.toMatchObject({ status: 409, message: "RETRY" });
    await expect(reviewMember(admin, "m1", "APPROVE", db as never)).rejects.toBeInstanceOf(HttpError);
  });

  it("throws 404 when the member does not exist", async () => {
    const db = mockReviewDb(pendingMember);
    db.tx.member.findUnique.mockResolvedValue(null as never);
    await expect(reviewMember(admin, "m1", "APPROVE", db as never)).rejects.toMatchObject({ status: 404 });
    expect(db.tx.member.update).not.toHaveBeenCalled();
  });
});

describe("membersToCsv", () => {
  const row: MemberCsvRow = {
    studentId: "221-35-123",
    name: "Ada Lovelace",
    email: "ada@diu.edu.bd",
    batch: "CSE-22",
    wing: "AI/ML",
    status: "APPROVED",
    memberCardNo: "SEC-2026-0001",
  };

  it("emits the required header and one line per member", () => {
    const csv = membersToCsv([row]);
    const [header, first] = csv.split("\n");
    expect(header).toBe("Student ID,Name,Email,Batch,Wing,Status,Member Card No");
    expect(first).toBe("221-35-123,Ada Lovelace,ada@diu.edu.bd,CSE-22,AI/ML,APPROVED,SEC-2026-0001");
  });

  it("escapes quotes by doubling", () => {
    expect(membersToCsv([{ ...row, name: 'Ada "Countess" Lovelace' }])).toContain('"Ada ""Countess"" Lovelace"');
  });

  it("prefixes CSV formula values with a single quote", () => {
    expect(membersToCsv([{ ...row, name: "=SUM(A1)" }])).toContain("'=SUM(A1)");
    expect(membersToCsv([{ ...row, name: "+123" }])).toContain("'+123");
    expect(membersToCsv([{ ...row, name: "-123" }])).toContain("'-123");
    expect(membersToCsv([{ ...row, name: "@cmd" }])).toContain("'@cmd");
  });

  it("renders empty cells for nulls", () => {
    const csv = membersToCsv([{ ...row, batch: null, memberCardNo: null, wing: null }]);
    expect(csv.split("\n")[1]).toBe("221-35-123,Ada Lovelace,ada@diu.edu.bd,,,APPROVED,");
  });
});

// ───────── Router wiring ─────────

import { createApp } from "../src/app.js";
import { signSession, SESSION_COOKIE } from "../src/shared/session.js";

async function listen(app: ReturnType<typeof createApp>) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { server, base };
}

function adminCookie() {
  const token = signSession({ email: "president@diu.edu.bd", name: "President", id: "u1", role: "SUPER_ADMIN", wingId: null }, "secret");
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

const CUID = "clx0123456789012345678901";

describe("admin routes", () => {
  beforeEach(() => {
    process.env.AUTH_SECRET = "secret";
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      email: "president@diu.edu.bd",
      name: "President",
      role: "SUPER_ADMIN",
      wingId: null,
    } as never);
    vi.mocked(prisma.member.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.auditLog.create).mockResolvedValue({} as never);
  });

  it("GET /api/admin/members returns { members } and requires auth", async () => {
    const { server, base } = await listen(createApp());
    try {
      const noAuth = await fetch(`${base}/api/admin/members`);
      expect(noAuth.status).toBe(401);

      const response = await fetch(`${base}/api/admin/members?status=PENDING`, { headers: { cookie: adminCookie() } });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ members: [] });
      expect(prisma.member.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { status: "PENDING" }, orderBy: { createdAt: "desc" }, take: 100 }),
      );

      const bad = await fetch(`${base}/api/admin/members?status=NOPE`, { headers: { cookie: adminCookie() } });
      expect(bad.status).toBe(400);
    } finally {
      server.close();
    }
  });

  it("GET /api/admin/members/export.csv responds text/csv attachment and audits EXPORT { rows, status, wingId }", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      { ...pendingMember, wingPref: { name: "AI/ML" } },
    ] as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/admin/members/export.csv?status=APPROVED`, { headers: { cookie: adminCookie() } });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/csv; charset=utf-8");
      expect(response.headers.get("content-disposition")).toBe('attachment; filename="diu-sec-members.csv"');
      const body = await response.text();
      expect(body.split("\n")[0]).toBe("Student ID,Name,Email,Batch,Wing,Status,Member Card No");
      expect(prisma.member.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { createdAt: "desc" }, take: 100 }));
      const audit = vi.mocked(prisma.auditLog.create).mock.calls[0]?.[0]?.data as Record<string, unknown>;
      expect(audit.action).toBe("EXPORT");
      expect(audit.entity).toBe("Member");
      expect(audit.after).toEqual({ rows: 1, status: "APPROVED", wingId: null });
    } finally {
      server.close();
    }
  });

  it("GET /api/admin/members/export aliases the audited CSV handler", async () => {
    vi.mocked(prisma.member.findMany).mockResolvedValue([
      { ...pendingMember, wingPref: { name: "AI/ML" } },
    ] as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/admin/members/export?status=APPROVED`, { headers: { cookie: adminCookie() } });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/csv; charset=utf-8");
      expect((await response.text()).split("\n")[0]).toBe("Student ID,Name,Email,Batch,Wing,Status,Member Card No");
      const audit = vi.mocked(prisma.auditLog.create).mock.calls[0]?.[0]?.data as Record<string, unknown>;
      expect(audit.action).toBe("EXPORT");
      expect(audit.after).toEqual({ rows: 1, status: "APPROVED", wingId: null });
    } finally {
      server.close();
    }
  });

  it("POST /api/admin/members/:id/review rejects an invalid decision with 400", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/admin/members/${CUID}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie() },
        body: JSON.stringify({ decision: "NOPE" }),
      });
      expect(response.status).toBe(400);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("POST /api/admin/members/:id/review denies a role without members-write with 403 even when the review body is invalid", async () => {
    // requireUser re-reads role from the DB; PUBLICATION_EDITOR has no `members` access.
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u9",
      email: "editor@diu.edu.bd",
      name: "Editor",
      role: "PUBLICATION_EDITOR",
      wingId: null,
    } as never);

    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/admin/members/${CUID}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie() },
        body: JSON.stringify({ decision: "NOPE" }), // invalid body must not mask the 403
      });
      expect(response.status).toBe(403);
      expect(prisma.$transaction).not.toHaveBeenCalled(); // no write, no audit
      expect(prisma.member.update).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});
