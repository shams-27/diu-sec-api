import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    magazineIssue: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), upsert: vi.fn() },
    article: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

vi.mock("../src/shared/storage.js", () => ({
  uploadsDir: "/tmp/uploads",
  savePdfUpload: vi.fn(async () => "/uploads/magazine-new.pdf"),
  saveImageUpload: vi.fn(async () => "/uploads/magazine-new.png"),
  removeUpload: vi.fn(async () => {}),
}));

import { createApp } from "../src/app.js";
import { HttpError } from "../src/shared/errors.js";
import { getMagazineAdminData, getMagazineIssueDetail, getMagazinePage } from "../src/features/magazine/queries.js";
import { moderateArticle, upsertMagazineIssue } from "../src/features/magazine/service.js";
import { prisma } from "../src/shared/db.js";
import { SESSION_COOKIE, signSession } from "../src/shared/session.js";
import { removeUpload, saveImageUpload, savePdfUpload } from "../src/shared/storage.js";

const I1 = "clm0123456789012345678901";
const I2 = "clm0123456789012345678902";
const A1 = "cla0123456789012345678901";
const A2 = "cla0123456789012345678902";
const publishedAt = new Date("2026-10-01T00:00:00Z");
const PDF_DATA_URL = "data:application/pdf;base64,JVBERi0xLjQ=";
const COVER_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

function issueRow(overrides: Record<string, unknown> = {}) {
  return {
    id: I1,
    number: 12,
    title: "DIU SEC Magazine 12",
    pdfUrl: "/uploads/issue-12.pdf",
    coverUrl: "/uploads/cover-12.png",
    featured: true,
    publishedAt,
    createdAt: new Date("2026-09-01T00:00:00Z"),
    updatedAt: new Date("2026-09-02T00:00:00Z"),
    ...overrides,
  };
}

function articleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: A1,
    title: "A student article",
    body: "First paragraph.\n\nSecond paragraph.",
    authorName: "Ada Lovelace",
    authorEmail: "ada@diu.edu.bd",
    status: "SUBMITTED",
    issueId: null,
    createdAt: new Date("2026-09-10T00:00:00Z"),
    updatedAt: new Date("2026-09-11T00:00:00Z"),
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
  return vi.mocked(prisma.magazineIssue.upsert).mock.calls[0][0] as {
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

function cookie(role: string | null) {
  const token = signSession({ email: "user@diu.edu.bd", name: "User", id: "u1", role: role as never, wingId: null }, "secret");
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
  vi.mocked(prisma.magazineIssue.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.magazineIssue.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.magazineIssue.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.magazineIssue.upsert).mockResolvedValue(issueRow() as never);
  vi.mocked(prisma.article.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.article.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.article.update).mockResolvedValue(articleRow() as never);
});

describe("magazine queries", () => {
  it("lists only published issues, featured first then number descending", async () => {
    vi.mocked(prisma.magazineIssue.findMany).mockResolvedValue([
      issueRow(),
      issueRow({ id: I2, number: 11, featured: false, publishedAt }),
    ] as never);

    const page = await getMagazinePage();

    expect(prisma.magazineIssue.findMany).toHaveBeenCalledWith({
      where: { publishedAt: { not: null } },
      orderBy: [{ featured: "desc" }, { number: "desc" }],
    });
    expect(page.issues).toEqual([
      {
        id: I1,
        number: 12,
        title: "DIU SEC Magazine 12",
        pdfUrl: "/uploads/issue-12.pdf",
        coverUrl: "/uploads/cover-12.png",
        featured: true,
        publishedAt: publishedAt.toISOString(),
      },
      {
        id: I2,
        number: 11,
        title: "DIU SEC Magazine 12",
        pdfUrl: "/uploads/issue-12.pdf",
        coverUrl: "/uploads/cover-12.png",
        featured: false,
        publishedAt: publishedAt.toISOString(),
      },
    ]);
  });

  it("returns issue detail with only APPROVED articles newest first", async () => {
    vi.mocked(prisma.magazineIssue.findFirst).mockResolvedValue({
      ...issueRow(),
      articles: [articleRow({ id: A2, status: "APPROVED", createdAt: new Date("2026-09-20T00:00:00Z") })],
    } as never);

    const detail = await getMagazineIssueDetail(I1);

    expect(prisma.magazineIssue.findFirst).toHaveBeenCalledWith({
      where: { id: I1, publishedAt: { not: null } },
      include: { articles: { where: { status: "APPROVED" }, orderBy: { createdAt: "desc" } } },
    });
    expect(detail).toMatchObject({ id: I1, publishedAt: publishedAt.toISOString() });
    expect(detail?.articles.map((article) => article.id)).toEqual([A2]);
    expect(detail?.articles[0]).not.toHaveProperty("authorEmail");
  });

  it("hides unpublished issues from public detail while admin reads still see them", async () => {
    vi.mocked(prisma.magazineIssue.findFirst).mockResolvedValue(null);
    const { server, base } = await listen();
    try {
      expect(await getMagazineIssueDetail(I2)).toBeNull();
      expect((await fetch(`${base}/api/magazine/${I2}`)).status).toBe(404);
    } finally {
      server.close();
    }

    vi.mocked(prisma.magazineIssue.findMany).mockResolvedValue([
      { ...issueRow({ id: I2, publishedAt: null }), _count: { articles: 0 } },
    ] as never);
    expect((await getMagazineAdminData()).issues).toHaveLength(1);
  });

  it("admin data has every issue with article counts and only SUBMITTED articles", async () => {
    vi.mocked(prisma.magazineIssue.findMany).mockResolvedValue([
      { ...issueRow(), _count: { articles: 3 } },
      { ...issueRow({ id: I2, number: 11, publishedAt: null }), _count: { articles: 0 } },
    ] as never);
    vi.mocked(prisma.article.findMany).mockResolvedValue([articleRow()] as never);

    const data = await getMagazineAdminData();

    expect(prisma.magazineIssue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ include: { _count: { select: { articles: true } } } }),
    );
    expect(prisma.article.findMany).toHaveBeenCalledWith({
      where: { status: "SUBMITTED" },
      orderBy: { createdAt: "desc" },
    });
    expect(data.issues.map((issue) => [issue.number, issue.articleCount])).toEqual([
      [12, 3],
      [11, 0],
    ]);
    expect(data.articles.map((article) => article.id)).toEqual([A1]);
  });
});

describe("public magazine routes", () => {
  it("serves the list and detail DTOs without authentication", async () => {
    vi.mocked(prisma.magazineIssue.findMany).mockResolvedValue([issueRow()] as never);
    vi.mocked(prisma.magazineIssue.findFirst).mockResolvedValue({ ...issueRow(), articles: [] } as never);
    const { server, base } = await listen();
    try {
      const list = await fetch(`${base}/api/magazine`);
      expect(list.status).toBe(200);
      expect((await list.json()).issues[0]).toMatchObject({ id: I1, publishedAt: publishedAt.toISOString() });

      const detail = await fetch(`${base}/api/magazine/${I1}`);
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({ id: I1, articles: [] });

      vi.mocked(prisma.magazineIssue.findFirst).mockResolvedValue(null);
      expect((await fetch(`${base}/api/magazine/missing`)).status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe("magazine mutations", () => {
  it("creates an issue in a transaction, resolves uploads and audits CREATE", async () => {
    vi.mocked(prisma.magazineIssue.upsert).mockResolvedValue(
      issueRow({ pdfUrl: "/uploads/magazine-new.pdf", coverUrl: "/uploads/magazine-new.png" }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/magazine", {
        number: 12,
        title: "DIU SEC Magazine 12",
        pdf: PDF_DATA_URL,
        cover: COVER_DATA_URL,
        featured: true,
        publishedAt: "2026-10-01T00:00:00Z",
      });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        pdfUrl: "/uploads/magazine-new.pdf",
        coverUrl: "/uploads/magazine-new.png",
        publishedAt: publishedAt.toISOString(),
      });
      expect(savePdfUpload).toHaveBeenCalledWith(PDF_DATA_URL, "magazine-pdf");
      expect(saveImageUpload).toHaveBeenCalledWith(COVER_DATA_URL, "magazine-cover");
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(upsertArgs().create).toMatchObject({
        number: 12,
        pdfUrl: "/uploads/magazine-new.pdf",
        coverUrl: "/uploads/magazine-new.png",
        featured: true,
      });
      expect(auditRows()).toEqual([expect.objectContaining({ action: "CREATE", entity: "MagazineIssue", actorId: "u1" })]);
    } finally {
      server.close();
    }
  });

  it("audits CREATE for an unknown supplied issue id and returns 201", async () => {
    const unknownId = "clm9999999999999999999999";
    vi.mocked(prisma.magazineIssue.upsert).mockResolvedValue(
      issueRow({ id: unknownId, number: 21, title: "Fresh issue", pdfUrl: "/uploads/issue-21.pdf" }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/magazine", {
        id: unknownId,
        number: 21,
        title: "Fresh issue",
        pdfUrl: "/uploads/issue-21.pdf",
        featured: false,
      });
      expect(response.status).toBe(201);
      expect((await response.json()).id).toBe(unknownId);
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "MagazineIssue",
          entityId: unknownId,
          before: null,
          after: expect.objectContaining({ id: unknownId, title: "Fresh issue" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("preserves existing PDF/cover URLs when an edit sends no uploads", async () => {
    vi.mocked(prisma.magazineIssue.findUnique).mockResolvedValue(issueRow() as never);
    vi.mocked(prisma.magazineIssue.upsert).mockResolvedValue(issueRow({ title: "Renamed issue" }) as never);
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/magazine", {
        id: I1,
        number: 12,
        title: "Renamed issue",
        featured: true,
      });
      expect(response.status).toBe(200);
      expect(upsertArgs().update).toEqual({ number: 12, title: "Renamed issue", featured: true });
      expect(savePdfUpload).not.toHaveBeenCalled();
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "UPDATE",
          entity: "MagazineIssue",
          entityId: I1,
          before: expect.objectContaining({ id: I1, title: "DIU SEC Magazine 12" }),
          after: expect.objectContaining({ id: I1, title: "Renamed issue" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("maps a duplicate issue number to 409 and removes only the new upload", async () => {
    vi.mocked(prisma.magazineIssue.upsert).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed on number", {
        code: "P2002",
        clientVersion: "6",
        meta: { target: ["number"] },
      }),
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/magazine", {
        id: I1,
        number: 12,
        title: "DIU SEC Magazine 12",
        pdfUrl: "/uploads/issue-12.pdf",
        coverUrl: "/uploads/cover-12.png",
        pdf: PDF_DATA_URL,
        featured: true,
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "Magazine issue number 12 already exists" });
      expect(savePdfUpload).toHaveBeenCalledOnce();
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(removeUpload).toHaveBeenCalledExactlyOnceWith("/uploads/magazine-new.pdf");
      expect(removeUpload).not.toHaveBeenCalledWith("/uploads/issue-12.pdf");
      expect(removeUpload).not.toHaveBeenCalledWith("/uploads/cover-12.png");
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("removes the new PDF when a later cover upload fails before the write", async () => {
    vi.mocked(saveImageUpload).mockRejectedValueOnce(new HttpError(415, "Unsupported image type"));
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/magazine", {
        id: I1,
        number: 12,
        title: "DIU SEC Magazine 12",
        pdfUrl: "/uploads/issue-12.pdf",
        coverUrl: "/uploads/cover-12.png",
        pdf: PDF_DATA_URL,
        cover: "data:image/gif;base64,R0lGOD",
        featured: true,
      });
      expect(response.status).toBe(415);
      expect(savePdfUpload).toHaveBeenCalledOnce();
      expect(prisma.magazineIssue.upsert).not.toHaveBeenCalled();
      expect(removeUpload).toHaveBeenCalledExactlyOnceWith("/uploads/magazine-new.pdf");
      expect(removeUpload).not.toHaveBeenCalledWith("/uploads/issue-12.pdf");
      expect(removeUpload).not.toHaveBeenCalledWith("/uploads/cover-12.png");
    } finally {
      server.close();
    }
  });

  it("approves an article with a required issue and optional title/body edits", async () => {
    vi.mocked(prisma.article.findUnique).mockResolvedValue(articleRow() as never);
    vi.mocked(prisma.article.update).mockResolvedValue(
      articleRow({ status: "APPROVED", issueId: I1, title: "Edited title", body: "Edited body for approval." }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, `/api/admin/magazine/articles/${A1}/moderate`, {
        decision: "APPROVE",
        issueId: I1,
        title: "Edited title",
        body: "Edited body for approval.",
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: A1, status: "APPROVED", issueId: I1 });
      expect(prisma.article.update).toHaveBeenCalledWith({
        where: { id: A1 },
        data: {
          status: "APPROVED",
          issue: { connect: { id: I1 } },
          title: "Edited title",
          body: "Edited body for approval.",
        },
      });
      expect(auditRows()).toEqual([expect.objectContaining({ action: "APPROVE", entity: "Article", entityId: A1 })]);
    } finally {
      server.close();
    }
  });

  it("rejects an approval without an issue ID and an unknown article", async () => {
    const { server, base } = await listen();
    try {
      const invalid = await post(base, `/api/admin/magazine/articles/${A1}/moderate`, { decision: "APPROVE" });
      expect(invalid.status).toBe(400);
      expect(prisma.article.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();

      const missing = await post(base, `/api/admin/magazine/articles/${A1}/moderate`, {
        decision: "APPROVE",
        issueId: I1,
      });
      expect(missing.status).toBe(404);
      expect(prisma.article.update).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("maps an unknown approval issue to 400 without auditing", async () => {
    vi.mocked(prisma.article.findUnique).mockResolvedValue(articleRow() as never);
    vi.mocked(prisma.article.update).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Record not found", { code: "P2025", clientVersion: "6" }),
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, `/api/admin/magazine/articles/${A1}/moderate`, {
        decision: "APPROVE",
        issueId: "issue-does-not-exist",
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Issue not found" });
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("ignores a supplied issue and preserves the stored issue on REJECT", async () => {
    vi.mocked(prisma.article.findUnique).mockResolvedValue(articleRow({ issueId: I2 }) as never);
    vi.mocked(prisma.article.update).mockResolvedValue(articleRow({ issueId: I2, status: "REJECTED" }) as never);
    const { server, base } = await listen();
    try {
      const response = await post(base, `/api/admin/magazine/articles/${A1}/moderate`, {
        decision: "REJECT",
        issueId: I1,
      });
      expect(response.status).toBe(200);
      expect(prisma.article.update).toHaveBeenCalledWith({
        where: { id: A1 },
        data: { status: "REJECTED" },
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "REJECT",
          entity: "Article",
          entityId: A1,
          after: expect.objectContaining({ issueId: I2, status: "REJECTED" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("denies WING_LEAD on every admin route before any data access", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u9",
      email: "user@diu.edu.bd",
      name: "User",
      role: "WING_LEAD",
      wingId: "w1",
    } as never);
    const { server, base } = await listen();
    try {
      const adminGet = await fetch(`${base}/api/admin/magazine`, { headers: { cookie: cookie("WING_LEAD") } });
      expect(adminGet.status).toBe(403);
      expect((await post(base, "/api/admin/magazine", { number: 13, title: "Issue 13" }, "WING_LEAD")).status).toBe(403);
      expect(
        (await post(base, `/api/admin/magazine/articles/${A1}/moderate`, { decision: "REJECT" }, "WING_LEAD")).status,
      ).toBe(403);
      expect(prisma.magazineIssue.findMany).not.toHaveBeenCalled();
      expect(prisma.article.findMany).not.toHaveBeenCalled();
      expect(prisma.magazineIssue.upsert).not.toHaveBeenCalled();
      expect(prisma.article.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("allows PUBLICATION_EDITOR to read, save issues and moderate articles", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u2",
      email: "editor@diu.edu.bd",
      name: "Editor",
      role: "PUBLICATION_EDITOR",
      wingId: null,
    } as never);
    vi.mocked(prisma.article.findUnique).mockResolvedValue(articleRow() as never);
    const editorCookie = cookie("PUBLICATION_EDITOR");
    const { server, base } = await listen();
    try {
      expect((await fetch(`${base}/api/admin/magazine`, { headers: { cookie: editorCookie } })).status).toBe(200);
      expect(
        (await post(base, "/api/admin/magazine", { number: 14, title: "Issue 14", pdfUrl: "/uploads/issue-14.pdf" }, "PUBLICATION_EDITOR"))
          .status,
      ).toBe(201);
      expect(
        (await post(base, `/api/admin/magazine/articles/${A1}/moderate`, { decision: "REJECT" }, "PUBLICATION_EDITOR"))
          .status,
      ).toBe(200);
      expect(prisma.magazineIssue.upsert).toHaveBeenCalledOnce();
      expect(prisma.article.update).toHaveBeenCalledOnce();
    } finally {
      server.close();
    }
  });
});

describe("service guards", () => {
  it("rejects a missing PDF for a new issue and an invalid moderation body", async () => {
    await expect(upsertMagazineIssue({ number: 12, title: "No PDF", featured: true }, "u1")).rejects.toMatchObject({
      status: 400,
    });
    await expect(moderateArticle({ id: A1, decision: "APPROVE" }, "u1")).rejects.toMatchObject({ status: 400 });
    expect(prisma.magazineIssue.upsert).not.toHaveBeenCalled();
    expect(prisma.article.update).not.toHaveBeenCalled();
  });
});
