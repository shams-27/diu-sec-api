import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    galleryAlbum: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    galleryPhoto: { findMany: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

vi.mock("../src/shared/storage.js", () => ({
  uploadsDir: "/tmp/uploads",
  saveImageUpload: vi.fn(async () => "/uploads/gallery-new.png"),
  removeUpload: vi.fn(async () => {}),
}));

import { createApp } from "../src/app.js";
import { getAdminGallery, getGalleryPage, toAlbum } from "../src/features/gallery/queries.js";
import { addPhoto, upsertAlbum } from "../src/features/gallery/service.js";
import { prisma } from "../src/shared/db.js";
import { SESSION_COOKIE, signSession } from "../src/shared/session.js";
import { removeUpload, saveImageUpload } from "../src/shared/storage.js";

const A1 = "gal0123456789012345678901";
const A2 = "gal0123456789012345678902";
const P1 = "pho0123456789012345678901";
const P2 = "pho0123456789012345678902";
const createdAt = new Date("2026-10-01T00:00:00Z");
const COVER_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";
const PHOTO_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

function albumRow(overrides: Record<string, unknown> = {}) {
  return {
    id: A1,
    title: "Freshers week",
    category: "ORIENTATION" as const,
    coverUrl: "/uploads/old-cover.png",
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function photoRow(overrides: Record<string, unknown> = {}) {
  return {
    id: P1,
    albumId: A1,
    url: "/uploads/old-photo.png",
    caption: "Opening ceremony",
    order: 1,
    ...overrides,
  };
}

function validAlbum(overrides: Record<string, unknown> = {}) {
  return { title: "Freshers week", category: "ORIENTATION", ...overrides };
}

/** writeAudit maps a null snapshot to Prisma's DB NULL (omitted key); restore the row value here. */
function auditRows(): Record<string, unknown>[] {
  return vi.mocked(prisma.auditLog.create).mock.calls.map((call) => {
    const data = call[0].data as Record<string, unknown>;
    return { ...data, before: data.before ?? null };
  });
}

function upsertArgs(): { create: Record<string, unknown>; update: Record<string, unknown> } {
  return vi.mocked(prisma.galleryAlbum.upsert).mock.calls[0][0] as {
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

function mockActor(role: string, id = "u1") {
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id,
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
  vi.mocked(prisma.galleryAlbum.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.galleryAlbum.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.galleryAlbum.upsert).mockResolvedValue(albumRow() as never);
  vi.mocked(prisma.galleryPhoto.create).mockResolvedValue(photoRow() as never);
});

describe("gallery queries", () => {
  it("public list filters by a valid category, includes photos ordered by order, and returns all for invalid/missing category", async () => {
    vi.mocked(prisma.galleryAlbum.findMany).mockResolvedValue([
      { ...albumRow({ id: A1 }), photos: [photoRow({ id: P2, order: 0 }), photoRow({ id: P1, order: 2 })] },
      { ...albumRow({ id: A2, coverUrl: null, category: "CONTEST" }), photos: [] },
    ] as never);
    const { server, base } = await listen();
    try {
      const filtered = await fetch(`${base}/api/gallery?category=ORIENTATION`);
      expect(filtered.status).toBe(200);
      expect(prisma.galleryAlbum.findMany).toHaveBeenCalledWith({
        where: { category: "ORIENTATION" },
        orderBy: [{ createdAt: "desc" }],
        include: { photos: { orderBy: { order: "asc" } } },
      });
      const body = await filtered.json();
      expect(body.albums.map((album: { id: string }) => album.id)).toEqual([A1, A2]);
      expect(body.albums[0]).toEqual({
        id: A1,
        title: "Freshers week",
        category: "ORIENTATION",
        coverUrl: "/uploads/old-cover.png",
        createdAt: createdAt.toISOString(),
        photos: [
          { id: P2, albumId: A1, url: "/uploads/old-photo.png", caption: "Opening ceremony", order: 0 },
          { id: P1, albumId: A1, url: "/uploads/old-photo.png", caption: "Opening ceremony", order: 2 },
        ],
      });
      expect(body.albums[1].coverUrl).toBeNull();

      for (const query of ["?category=SPORTS", ""]) {
        expect((await fetch(`${base}/api/gallery${query}`)).status).toBe(200);
      }
      expect(vi.mocked(prisma.galleryAlbum.findMany).mock.calls[1][0]).not.toHaveProperty("where");
      expect(vi.mocked(prisma.galleryAlbum.findMany).mock.calls[2][0]).not.toHaveProperty("where");
      expect((await getGalleryPage("CONTEST")).albums).toHaveLength(2);
    } finally {
      server.close();
    }
  });

  it("admin list returns all albums with all their photos", async () => {
    vi.mocked(prisma.galleryAlbum.findMany).mockResolvedValue([
      { ...albumRow(), photos: [photoRow()] },
      { ...albumRow({ id: A2, category: "CONTEST", coverUrl: null }), photos: [photoRow({ id: P2, order: 2 })] },
    ] as never);
    const { server, base } = await listen();
    try {
      const response = await fetch(`${base}/api/admin/gallery`, { headers: { cookie: cookie("SUPER_ADMIN") } });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.albums).toHaveLength(2);
      expect(body.albums[0].photos.map((photo: { id: string }) => photo.id)).toEqual([P1]);
      expect(body.albums[1].photos.map((photo: { id: string }) => photo.id)).toEqual([P2]);
      expect((await getAdminGallery()).albums).toHaveLength(2);
      expect(prisma.galleryAlbum.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ include: { photos: { orderBy: { order: "asc" } } } }),
      );
    } finally {
      server.close();
    }
  });

  it("toAlbum maps a Date createdAt to ISO and preserves null coverUrl", () => {
    expect(toAlbum(albumRow({ coverUrl: null }), [photoRow()])).toEqual({
      id: A1,
      title: "Freshers week",
      category: "ORIENTATION",
      coverUrl: null,
      createdAt: createdAt.toISOString(),
      photos: [{ id: P1, albumId: A1, url: "/uploads/old-photo.png", caption: "Opening ceremony", order: 1 }],
    });
  });
});

describe("gallery mutations", () => {
  it("creates an album with an uploaded cover, stores only its URL and audits CREATE", async () => {
    vi.mocked(prisma.galleryAlbum.upsert).mockResolvedValue(
      albumRow({ coverUrl: "/uploads/gallery-new.png" }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/gallery", { ...validAlbum(), cover: COVER_DATA_URL });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ id: A1, coverUrl: "/uploads/gallery-new.png" });
      expect(saveImageUpload).toHaveBeenCalledExactlyOnceWith(COVER_DATA_URL, "album-cover");
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      expect(upsertArgs().create).toMatchObject({
        id: expect.any(String),
        title: "Freshers week",
        category: "ORIENTATION",
        coverUrl: "/uploads/gallery-new.png",
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "GalleryAlbum",
          entityId: A1,
          actorId: "u1",
          before: null,
          after: expect.objectContaining({
            id: A1,
            title: "Freshers week",
            coverUrl: "/uploads/gallery-new.png",
            createdAt: createdAt.toISOString(),
          }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("audits CREATE with before: null for an unknown supplied id and returns 201", async () => {
    const unknownId = "gal9999999999999999999999";
    vi.mocked(prisma.galleryAlbum.upsert).mockResolvedValue(albumRow({ id: unknownId }) as never);
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/gallery", validAlbum({ id: unknownId }));
      expect(response.status).toBe(201);
      expect((await response.json()).id).toBe(unknownId);
      expect(upsertArgs().create.id).toBe(unknownId);
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "GalleryAlbum",
          entityId: unknownId,
          before: null,
          after: expect.objectContaining({ id: unknownId, title: "Freshers week" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("updates a known id, preserves an omitted cover and audits UPDATE from the transaction-time before row", async () => {
    vi.mocked(prisma.galleryAlbum.findUnique).mockResolvedValue(albumRow({ title: "Old title" }) as never);
    vi.mocked(prisma.galleryAlbum.upsert).mockResolvedValue(
      albumRow({ title: "Renamed album", category: "CONTEST" }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/gallery", {
        id: A1,
        title: "Renamed album",
        category: "CONTEST",
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: A1, title: "Renamed album", coverUrl: "/uploads/old-cover.png" });
      expect(upsertArgs().update).not.toHaveProperty("coverUrl");
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "UPDATE",
          entity: "GalleryAlbum",
          entityId: A1,
          actorId: "u1",
          before: expect.objectContaining({ id: A1, title: "Old title", coverUrl: "/uploads/old-cover.png" }),
          after: expect.objectContaining({ id: A1, title: "Renamed album", category: "CONTEST" }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("removes only the new cover when the DB write fails, and does not audit", async () => {
    vi.mocked(prisma.galleryAlbum.upsert).mockRejectedValueOnce(new Error("db down"));
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/gallery", {
        ...validAlbum({ coverUrl: "/uploads/old-cover.png" }),
        cover: COVER_DATA_URL,
      });
      expect(response.status).toBe(500);
      expect(removeUpload).toHaveBeenCalledExactlyOnceWith("/uploads/gallery-new.png");
      expect(removeUpload).not.toHaveBeenCalledWith("/uploads/old-cover.png");
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("rejects an invalid album before any upload or write", async () => {
    await expect(upsertAlbum({ title: "ab", category: "ORIENTATION" }, "u1")).rejects.toMatchObject({ status: 400 });
    const { server, base } = await listen();
    try {
      expect(
        (await post(base, "/api/admin/gallery", { title: "ab", category: "ORIENTATION", cover: COVER_DATA_URL })).status,
      ).toBe(400);
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(prisma.galleryAlbum.upsert).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("requires a base64 photo and an existing album", async () => {
    const { server, base } = await listen();
    try {
      expect((await post(base, "/api/admin/gallery/photos", { albumId: A1 })).status).toBe(400);
      expect((await post(base, "/api/admin/gallery/photos", { albumId: A1, photo: "not-a-data-url" })).status).toBe(400);
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(prisma.galleryAlbum.findUnique).not.toHaveBeenCalled();
      expect(prisma.galleryPhoto.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();

      expect(
        (await post(base, "/api/admin/gallery/photos", { albumId: "missing", photo: PHOTO_DATA_URL })).status,
      ).toBe(400);
      expect(saveImageUpload).toHaveBeenCalledExactlyOnceWith(PHOTO_DATA_URL, "gallery-photo");
      expect(removeUpload).toHaveBeenCalledExactlyOnceWith("/uploads/gallery-new.png");
      expect(prisma.galleryPhoto.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("creates a photo from a base64 upload and audits CREATE with before: null", async () => {
    vi.mocked(prisma.galleryAlbum.findUnique).mockResolvedValue({ id: A1 } as never);
    vi.mocked(prisma.galleryPhoto.create).mockResolvedValue(
      photoRow({ url: "/uploads/gallery-new.png", caption: "Opening", order: 2 }) as never,
    );
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/gallery/photos", {
        albumId: A1,
        photo: PHOTO_DATA_URL,
        caption: "Opening",
        order: "2",
      });
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({
        id: P1,
        albumId: A1,
        url: "/uploads/gallery-new.png",
        caption: "Opening",
        order: 2,
      });
      expect(saveImageUpload).toHaveBeenCalledExactlyOnceWith(PHOTO_DATA_URL, "gallery-photo");
      expect(prisma.galleryPhoto.create).toHaveBeenCalledWith({
        data: { albumId: A1, url: "/uploads/gallery-new.png", caption: "Opening", order: 2 },
      });
      expect(auditRows()).toEqual([
        expect.objectContaining({
          action: "CREATE",
          entity: "GalleryPhoto",
          entityId: P1,
          actorId: "u1",
          before: null,
          after: expect.objectContaining({ albumId: A1, url: "/uploads/gallery-new.png", order: 2 }),
        }),
      ]);
    } finally {
      server.close();
    }
  });

  it("removes only the new photo when the DB write fails, and does not audit", async () => {
    vi.mocked(prisma.galleryAlbum.findUnique).mockResolvedValue({ id: A1 } as never);
    vi.mocked(prisma.galleryPhoto.create).mockRejectedValueOnce(new Error("db down"));
    const { server, base } = await listen();
    try {
      const response = await post(base, "/api/admin/gallery/photos", {
        albumId: A1,
        url: "/uploads/old-photo.png",
        photo: PHOTO_DATA_URL,
      });
      expect(response.status).toBe(500);
      expect(removeUpload).toHaveBeenCalledExactlyOnceWith("/uploads/gallery-new.png");
      expect(removeUpload).not.toHaveBeenCalledWith("/uploads/old-photo.png");
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("rejects a photo without a URL in the service", async () => {
    await expect(addPhoto({ albumId: A1 }, "u1")).rejects.toMatchObject({ status: 400 });
    expect(prisma.galleryPhoto.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("requires authentication for admin reads and writes", async () => {
    const { server, base } = await listen();
    try {
      expect((await fetch(`${base}/api/admin/gallery`)).status).toBe(401);
      expect((await post(base, "/api/admin/gallery", validAlbum(), null)).status).toBe(401);
      expect((await post(base, "/api/admin/gallery/photos", { albumId: A1, photo: PHOTO_DATA_URL }, null)).status).toBe(
        401,
      );
      expect(prisma.galleryAlbum.findMany).not.toHaveBeenCalled();
      expect(prisma.galleryAlbum.upsert).not.toHaveBeenCalled();
      expect(prisma.galleryPhoto.create).not.toHaveBeenCalled();
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("denies WING_LEAD reads and writes before any data access or upload", async () => {
    mockActor("WING_LEAD", "u9");
    const { server, base } = await listen();
    try {
      const deniedCookie = cookie("WING_LEAD");
      expect((await fetch(`${base}/api/admin/gallery`, { headers: { cookie: deniedCookie } })).status).toBe(403);
      expect((await post(base, "/api/admin/gallery", validAlbum(), "WING_LEAD")).status).toBe(403);
      expect(
        (await post(base, "/api/admin/gallery/photos", { albumId: A1, photo: PHOTO_DATA_URL }, "WING_LEAD")).status,
      ).toBe(403);
      expect(prisma.galleryAlbum.findMany).not.toHaveBeenCalled();
      expect(prisma.galleryAlbum.findUnique).not.toHaveBeenCalled();
      expect(prisma.galleryAlbum.upsert).not.toHaveBeenCalled();
      expect(prisma.galleryPhoto.create).not.toHaveBeenCalled();
      expect(saveImageUpload).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it("allows GENERAL_SECRETARY and PUBLICATION_EDITOR album and photo writes", async () => {
    const { server, base } = await listen();
    try {
      for (const role of ["GENERAL_SECRETARY", "PUBLICATION_EDITOR"]) {
        mockActor(role, "u2");
        const roleCookie = cookie(role);
        expect((await fetch(`${base}/api/admin/gallery`, { headers: { cookie: roleCookie } })).status).toBe(200);
        expect((await post(base, "/api/admin/gallery", validAlbum(), role)).status).toBe(201);
        vi.mocked(prisma.galleryAlbum.findUnique).mockResolvedValue({ id: A1 } as never);
        expect(
          (await post(base, "/api/admin/gallery/photos", { albumId: A1, photo: PHOTO_DATA_URL }, role)).status,
        ).toBe(201);
        vi.mocked(prisma.galleryAlbum.findUnique).mockResolvedValue(null);
      }
      expect(prisma.galleryAlbum.upsert).toHaveBeenCalledTimes(2);
      expect(prisma.galleryPhoto.create).toHaveBeenCalledTimes(2);
      expect(prisma.auditLog.create).toHaveBeenCalledTimes(4);
      expect(auditRows().map((row) => row.actorId)).toEqual(["u2", "u2", "u2", "u2"]);
    } finally {
      server.close();
    }
  });
});
