import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

vi.mock("../src/shared/db.js", () => ({
  prisma: {
    member: { findFirst: vi.fn(), findUnique: vi.fn(), count: vi.fn(), create: vi.fn() },
    wing: { findMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

import { createApp } from "../src/app.js";
import { prisma } from "../src/shared/db.js";
import { HttpError } from "../src/shared/errors.js";
import { submitMember } from "../src/features/members/service.js";
import { renderMemberCardPdf, signCardToken, verifyCardToken } from "../src/features/members/card.js";
import { getPublicMember, nextMemberCardNo } from "../src/features/members/queries.js";
import type { dto } from "@diu-sec/contracts";

type MemberPublicDto = dto.MemberPublicDto;

const validInput = {
  name: "Ada Lovelace",
  studentId: "221-35-123",
  email: "ada@diu.edu.bd",
};

function mockDb() {
  const tx = {
    member: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "m1", ...data })),
      count: vi.fn(async () => 0),
    },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  const db = {
    member: { findFirst: vi.fn(async () => null) },
    $queryRaw: vi.fn(async () => [{ count: 1 }]),
    $executeRaw: vi.fn(async () => 0),
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    tx,
  };
  return db;
}

const publicMember: MemberPublicDto = {
  id: "m1",
  name: "Ada Lovelace",
  studentId: "221-35-123",
  status: "PENDING",
  memberCardNo: "SEC-2026-0001",
  wingPrefId: null,
};

async function listen(app: ReturnType<typeof createApp>) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { server, base };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUTH_SECRET = "secret";
});

describe("submitMember", () => {
  it("creates a PENDING member with a card number reserved inside a transaction", async () => {
    const db = mockDb();
    const result = await submitMember(validInput, "127.0.0.1", db as never);

    expect(result.memberId).toBe("m1");
    expect(result.member?.status).toBe("PENDING");
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
    expect(db.tx.member.create).toHaveBeenCalledOnce();
    const data = (db.tx.member.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data.status).toBe("PENDING");
    expect(data.memberCardNo).toMatch(/^SEC-\d{4}-\d{4}$/);
    expect(String(data.memberCardNo).startsWith("SEC-2026-")).toBe(true);
    expect(db.tx.auditLog.create).toHaveBeenCalledOnce();
    const audit = (db.tx.auditLog.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(audit.actorId).toBeNull();
    expect(audit.actorEmail).toBe("ada@diu.edu.bd");
    expect(audit.action).toBe("CREATE");
    expect(audit.entity).toBe("Member");
  });

  it("returns 409 for a duplicate student ID or email", async () => {
    const db = mockDb();
    db.tx.member.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "6" }),
    );
    await expect(submitMember(validInput, "127.0.0.1", db as never)).rejects.toMatchObject({
      status: 409,
      message: "DUPLICATE_MEMBER",
    });

    const duplicatePrecheck = mockDb();
    duplicatePrecheck.member.findFirst.mockResolvedValue({ id: "other" } as never);
    await expect(submitMember(validInput, "127.0.0.1", duplicatePrecheck as never)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("maps a nonexistent wing preference (P2003) to a 400", async () => {
    const db = mockDb();
    db.tx.member.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("foreign key", { code: "P2003", clientVersion: "6" }),
    );
    await expect(
      submitMember(
        { ...validInput, wingPrefId: "clw0123456789012345678901" },
        "127.0.0.1",
        db as never,
      ),
    ).rejects.toMatchObject({ status: 400, message: "Selected wing does not exist." });
  });

  it("maps P2034 to a 409 retry", async () => {
    const db = mockDb();
    db.tx.member.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("serialization", { code: "P2034", clientVersion: "6" }),
    );
    await expect(submitMember(validInput, "127.0.0.1", db as never)).rejects.toMatchObject({
      status: 409,
      message: "RETRY",
    });
  });

  it("returns 400 with the shared ID/email guidance on bad input", async () => {
    const db = mockDb();
    const error = await submitMember(
      { ...validInput, studentId: "221-35-12", email: "ada@gmail.com" },
      "127.0.0.1",
      db as never,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(400);
    expect((error as HttpError).message).toContain("Use your DIU SWE ID");
    expect((error as HttpError).message).toContain("Email must end with @diu.edu.bd");
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("checks the shared rate limit before parsing", async () => {
    const db = mockDb();
    db.$queryRaw.mockResolvedValue([{ count: 999 }]);
    await expect(submitMember({ bogus: true }, "127.0.0.1", db as never)).rejects.toMatchObject({ status: 429 });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("silently accepts a honeypot bot without writing or auditing", async () => {
    const db = mockDb();
    const result = await submitMember({ ...validInput, website: "https://spam.example" }, "127.0.0.1", db as never);
    expect(result).toEqual({ memberId: "", cardToken: "" });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.tx.auditLog.create).not.toHaveBeenCalled();
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("card tokens", () => {
  it("signs a card token that cannot be replayed for another member", () => {
    expect(verifyCardToken(signCardToken("m1", "s"), "m2", "s")).toBe(false);
    expect(verifyCardToken(signCardToken("m1", "s"), "m1", "s")).toBe(true);
    expect(verifyCardToken(signCardToken("m1", "s"), "m1", "other")).toBe(false);
    expect(verifyCardToken("garbage", "m1", "s")).toBe(false);
  });
});

describe("renderMemberCardPdf", () => {
  it("renders a pdf-lib standard-font PDF for a Latin-1 member", async () => {
    const bytes = await renderMemberCardPdf(publicMember);
    expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  });

  it("returns 422 for a name pdf-lib's standard font cannot encode", async () => {
    const error = await renderMemberCardPdf({ ...publicMember, name: "নাম বাংলা" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(422);
    expect((error as HttpError).message).toMatch(/PNG/i);
  });
});

describe("GET /api/members/:id/card.pdf", () => {
  it("rejects a PDF request when the current member status is REVOKED", async () => {
    vi.mocked(prisma.member.findUnique).mockResolvedValue({
      id: "m1",
      name: "Ada Lovelace",
      studentId: "221-35-123",
      status: "REVOKED",
      memberCardNo: "SEC-2026-0001",
      wingPrefId: null,
    } as never);

    const { server, base } = await listen(createApp());
    try {
      const token = signCardToken("m1", "secret");
      const response = await fetch(`${base}/api/members/m1/card.pdf?token=${encodeURIComponent(token)}`);
      expect(response.status).toBe(403);
    } finally {
      server.close();
    }
  });

  it("rejects a bad token with 403 and an unknown member with 404", async () => {
    const { server, base } = await listen(createApp());
    try {
      const badToken = await fetch(`${base}/api/members/m1/card.pdf?token=nope`);
      expect(badToken.status).toBe(403);
    } finally {
      server.close();
    }

    vi.mocked(prisma.member.findUnique).mockResolvedValue(null);
    const { server: server2, base: base2 } = await listen(createApp());
    try {
      const token = signCardToken("m1", "secret");
      const missing = await fetch(`${base2}/api/members/m1/card.pdf?token=${encodeURIComponent(token)}`);
      expect(missing.status).toBe(404);
    } finally {
      server2.close();
    }
  });

  it("serves application/pdf with a per-student filename", async () => {
    vi.mocked(prisma.member.findUnique).mockResolvedValue({
      id: "m1",
      name: "Ada Lovelace",
      studentId: "221-35-123",
      status: "PENDING",
      memberCardNo: "SEC-2026-0001",
      wingPrefId: null,
    } as never);

    const { server, base } = await listen(createApp());
    try {
      const token = signCardToken("m1", "secret");
      const response = await fetch(`${base}/api/members/m1/card.pdf?token=${encodeURIComponent(token)}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/pdf");
      expect(response.headers.get("content-disposition")).toContain("diu-sec-id-221-35-123.pdf");
      const body = Buffer.from(await response.arrayBuffer());
      expect(body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    } finally {
      server.close();
    }
  });
});

describe("POST /api/members", () => {
  it("returns 201 with memberId, cardToken and the public member", async () => {
    const tx = {
      member: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "m9", ...data })),
        count: vi.fn(async () => 0),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    vi.mocked(prisma.member.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: 1 }] as never);
    vi.mocked(prisma.$executeRaw).mockResolvedValue(0 as never);
    vi.mocked(prisma.$transaction).mockImplementation((async (fn: (t: typeof tx) => unknown) => fn(tx)) as never);

    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validInput),
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as Record<string, unknown>;
      expect(typeof body.memberId).toBe("string");
      expect(typeof body.cardToken).toBe("string");
      expect(body.member).toMatchObject({ studentId: "221-35-123", status: "PENDING" });
      expect(String((body.member as { memberCardNo: string }).memberCardNo).startsWith("SEC-2026-")).toBe(true);
    } finally {
      server.close();
    }
  });

  it("returns 200 { memberId: \"\", cardToken: \"\" } for a honeypot bot without writing", async () => {
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...validInput, website: "spam" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ memberId: "", cardToken: "" });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe("GET /api/wings", () => {
  it("returns all five wings ordered by name as id/slug/name", async () => {
    vi.mocked(prisma.wing.findMany).mockResolvedValue([
      { id: "w1", slug: "ai-ml", name: "AI/ML" },
    ] as never);

    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/wings`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { wings: unknown[] };
      expect(body.wings).toEqual([{ id: "w1", slug: "ai-ml", name: "AI/ML" }]);
      expect(prisma.wing.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { name: "asc" } }),
      );
    } finally {
      server.close();
    }
  });
});

describe("GET /api/members/public/:memberId", () => {
  it("returns the card DTO with email, batch and wing name but no phone", async () => {
    vi.mocked(prisma.member.findUnique).mockResolvedValue({
      id: "m1",
      name: "Ada Lovelace",
      studentId: "221-35-123",
      email: "ada@diu.edu.bd",
      batch: "CSE-22",
      phone: "secret",
      status: "APPROVED",
      memberCardNo: "SEC-2026-0001",
      wingPrefId: "w1",
      wingPref: { name: "Web & Mobile Development" },
    } as never);

    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/members/public/m1`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        id: "m1",
        name: "Ada Lovelace",
        studentId: "221-35-123",
        status: "APPROVED",
        memberCardNo: "SEC-2026-0001",
        wingPrefId: "w1",
        email: "ada@diu.edu.bd",
        batch: "CSE-22",
        wingName: "Web & Mobile Development",
      });
    } finally {
      server.close();
    }
  });

  it("returns 404 for an unknown member", async () => {
    vi.mocked(prisma.member.findUnique).mockResolvedValue(null);
    const { server, base } = await listen(createApp());
    try {
      expect((await fetch(`${base}/api/members/public/missing`)).status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe("public member queries", () => {
  it("getPublicMember returns only public fields", async () => {
    vi.mocked(prisma.member.findUnique).mockResolvedValue({
      id: "m1",
      name: "Ada Lovelace",
      studentId: "221-35-123",
      email: "ada@diu.edu.bd",
      status: "PENDING",
      memberCardNo: "SEC-2026-0001",
      wingPrefId: null,
      phone: "x",
    } as never);
    await expect(getPublicMember("m1")).resolves.toEqual(publicMember);
  });

  it("nextMemberCardNo counts the UTC-year prefix and pads to four digits", async () => {
    const tx = { member: { count: vi.fn(async () => 41) } };
    const no = await nextMemberCardNo(tx as never, new Date("2026-06-01T00:00:00Z"));
    expect(no).toBe("SEC-2026-0042");
    expect(tx.member.count).toHaveBeenCalledWith({
      where: { memberCardNo: { startsWith: "SEC-2026-" } },
    });
  });
});
