import { PDFPage } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/db.js", () => {
  const db = {
    user: { findUnique: vi.fn() },
    event: { findUnique: vi.fn() },
    certificate: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    auditLog: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { prisma: db };
});

vi.mock("../src/shared/storage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/shared/storage.js")>();
  return {
    ...actual,
    savePdf: vi.fn(async () => "/uploads/cert.pdf"),
    removeUpload: vi.fn(async () => undefined),
  };
});

const PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn(async () => PNG_DATA_URL) },
}));

import QRCode from "qrcode";
import { createApp } from "../src/app.js";
import { prisma } from "../src/shared/db.js";
import { savePdf, removeUpload } from "../src/shared/storage.js";
import { SESSION_COOKIE, signSession } from "../src/shared/session.js";

const E1 = "cle0123456789012345678901";
const W1 = "clw0123456789012345678901";
const W2 = "clw0123456789012345678902";
const C1 = "clc0123456789012345678901";
const CERT_ID = "DIU-SEC-CERT-A1B2C3";
const ISSUED = new Date("2026-11-27T00:00:00Z");

const certRow = {
  id: C1,
  certId: CERT_ID,
  recipientName: "Jane Doe",
  recipientEmail: "jane@diu.edu.bd",
  type: "PARTICIPANT",
  eventId: E1,
  event: { title: "Hackathon", wingId: W1 },
  status: "VALID",
  pdfUrl: "/uploads/cert.pdf",
  issuedAt: ISSUED,
  revokedAt: null,
  revokeReason: null,
};

function cookie(role: string | null, wingId: string | null = null) {
  const token = signSession(
    { email: "user@diu.edu.bd", name: "User", id: "u1", role: role as never, wingId },
    "secret",
  );
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

async function listen(app: ReturnType<typeof createApp>) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { server, base };
}

async function post(base: string, path: string, body: unknown, role: string | null = "SUPER_ADMIN", wingId: string | null = null) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: cookie(role, wingId) },
    body: JSON.stringify(body),
  });
}

function asLead(wingId: string | null) {
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "u1", email: "user@diu.edu.bd", name: "User", role: "WING_LEAD", wingId,
  } as never);
}

function auditRows(): Record<string, unknown>[] {
  return vi.mocked(prisma.auditLog.create).mock.calls.map((call) => call[0].data as Record<string, unknown>);
}

beforeEach(() => {
  process.env.AUTH_SECRET = "secret";
  process.env.PUBLIC_SITE_URL = "https://sec.example";
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    id: "u1", email: "user@diu.edu.bd", name: "User", role: "SUPER_ADMIN", wingId: null,
  } as never);
  vi.mocked(prisma.event.findUnique).mockResolvedValue({ id: E1, title: "Hackathon", wingId: W1 } as never);
  vi.mocked(prisma.certificate.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.certificate.findMany).mockResolvedValue([]);
  vi.mocked(prisma.certificate.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.certificate.create).mockImplementation((async (args: Parameters<typeof prisma.certificate.create>[0]) => {
    const data = args.data as Record<string, unknown>;
    return { ...certRow, ...data, id: C1 };
  }) as never);
  vi.mocked(prisma.certificate.update).mockImplementation((async (args: Parameters<typeof prisma.certificate.update>[0]) => {
    const data = args.data as Record<string, unknown>;
    return { ...certRow, ...data };
  }) as never);
  vi.mocked(savePdf).mockResolvedValue("/uploads/cert.pdf");
  vi.mocked(removeUpload).mockResolvedValue(undefined);
});

describe("public verify", () => {
  it("returns VALID DTO with pdfUrl", async () => {
    vi.mocked(prisma.certificate.findUnique).mockResolvedValue(certRow as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/verify?certId=${CERT_ID}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        status: "VALID",
        certificate: {
          certId: CERT_ID,
          recipientName: "Jane Doe",
          type: "PARTICIPANT",
          eventTitle: "Hackathon",
          issuedAt: ISSUED.toISOString(),
          pdfUrl: "/uploads/cert.pdf",
          revokedAt: null,
          revokeReason: null,
        },
      });
    } finally { server.close(); }
  });

  it("returns NOT_FOUND for unknown ID", async () => {
    vi.mocked(prisma.certificate.findUnique).mockResolvedValue(null);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/verify?certId=DIU-SEC-CERT-ZZZZZZ`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "NOT_FOUND" });
    } finally { server.close(); }
  });

  it("returns REVOKED with revoke metadata and a working PDF download link even when the stored file is gone", async () => {
    const revokedAt = new Date("2026-11-28T10:00:00Z");
    vi.mocked(prisma.certificate.findUnique).mockResolvedValue({
      ...certRow,
      status: "REVOKED",
      pdfUrl: null,
      revokedAt,
      revokeReason: "Duplicate",
    } as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/verify?certId=${CERT_ID}`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        status: string;
        certificate?: { pdfUrl: string | null; revokedAt: string | null; revokeReason: string | null };
      };
      expect(body.status).toBe("REVOKED");
      expect(body.certificate?.pdfUrl).toBe(`/api/certificates/${CERT_ID}/pdf`);
      expect(body.certificate?.revokedAt).toBe(revokedAt.toISOString());
      expect(body.certificate?.revokeReason).toBe("Duplicate");
    } finally { server.close(); }
  });

  it("returns 400 for malformed ID", async () => {
    const { server, base } = await listen(createApp());
    try {
      expect((await fetch(`${base}/api/verify?certId=bad`)).status).toBe(400);
      expect(prisma.certificate.findUnique).not.toHaveBeenCalled();
    } finally { server.close(); }
  });
});

describe("certificate PDF endpoint", () => {
  it("streams application/pdf bytes containing %PDF and QR target", async () => {
    vi.mocked(prisma.certificate.findUnique).mockResolvedValue(certRow as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/certificates/${CERT_ID}/pdf`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/application\/pdf/);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
      expect(QRCode.toDataURL).toHaveBeenCalledWith(
        "https://sec.example/verify/DIU-SEC-CERT-A1B2C3",
        expect.objectContaining({ width: 256 }),
      );
    } finally { server.close(); }
  });

  it("marks a downloaded revoked certificate with a visible REVOKED banner", async () => {
    vi.mocked(prisma.certificate.findUnique).mockResolvedValue({
      ...certRow,
      status: "REVOKED",
      pdfUrl: null,
    } as never);
    const drawText = vi.spyOn(PDFPage.prototype, "drawText");
    const { server, base } = await listen(createApp());
    try {
      const response = await fetch(`${base}/api/certificates/${CERT_ID}/pdf`);
      expect(response.status).toBe(200);
      const marked = drawText.mock.calls.some(([text]) => String(text).includes("REVOKED"));
      expect(marked).toBe(true);
    } finally {
      drawText.mockRestore();
      server.close();
    }
  });
});

describe("admin certificate issue", () => {
  it("parses <=50 recipients, stores PDFs, audits once per certificate", async () => {
    vi.mocked(prisma.certificate.findUnique).mockResolvedValue(null);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/certificates/issue", {
        eventId: E1,
        type: "PARTICIPANT",
        recipients: "Jane Doe, jane@diu.edu.bd\nJohn Roe, john@diu.edu.bd",
      });
      expect(response.status).toBe(200);
      expect(savePdf).toHaveBeenCalledTimes(2);
      expect(prisma.certificate.create).toHaveBeenCalledTimes(2);
      expect(auditRows().filter((r) => r.entity === "Certificate" && r.action === "CREATE")).toHaveLength(2);
    } finally { server.close(); }
  });

  it("rejects bad lines and duplicates", async () => {
    const { server, base } = await listen(createApp());
    try {
      const bad = await post(base, "/api/admin/certificates/issue", {
        eventId: E1, type: "PARTICIPANT", recipients: "Jane Doe\nmissing-email",
      });
      expect(bad.status).toBe(400);

      const dup = await post(base, "/api/admin/certificates/issue", {
        eventId: E1, type: "PARTICIPANT", recipients: "Jane Doe, jane@diu.edu.bd\nJane Again, JANE@diu.edu.bd",
      });
      expect(dup.status).toBe(400);
      expect(savePdf).not.toHaveBeenCalled();
    } finally { server.close(); }
  });

  it("retries on ID collision", async () => {
    vi.mocked(prisma.certificate.findUnique)
      .mockResolvedValueOnce({ id: "taken" } as never)
      .mockResolvedValue(null as never);
    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, "/api/admin/certificates/issue", {
        eventId: E1, type: "PARTICIPANT", recipients: "Jane Doe, jane@diu.edu.bd",
      });
      expect(response.status).toBe(200);
      expect(prisma.certificate.create).toHaveBeenCalledTimes(1);
    } finally { server.close(); }
  });

  it("WING_LEAD can issue for own-wing event, gets 403 for another wing and event-less issuance", async () => {
    asLead(W1);
    const { server, base } = await listen(createApp());
    try {
      const own = await post(base, "/api/admin/certificates/issue", {
        eventId: E1, type: "PARTICIPANT", recipients: "Jane Doe, jane@diu.edu.bd",
      }, "WING_LEAD", W1);
      expect(own.status).toBe(200);

      vi.mocked(prisma.event.findUnique).mockResolvedValue({ id: E1, title: "Hackathon", wingId: W2 } as never);
      const other = await post(base, "/api/admin/certificates/issue", {
        eventId: E1, type: "PARTICIPANT", recipients: "Jane Doe, jane@diu.edu.bd",
      }, "WING_LEAD", W1);
      expect(other.status).toBe(403);

      const eventless = await post(base, "/api/admin/certificates/issue", {
        type: "EXECUTIVE", recipients: "Jane Doe, jane@diu.edu.bd",
      }, "WING_LEAD", W1);
      expect(eventless.status).toBe(403);
    } finally { server.close(); }
  });
});

describe("admin certificate revoke", () => {
  it("audits and changes verify result immediately", async () => {
    let status: "VALID" | "REVOKED" = "VALID";
    vi.mocked(prisma.certificate.findUnique).mockImplementation((async () => ({ ...certRow, status })) as never);
    vi.mocked(prisma.certificate.update).mockImplementation((async (args: Parameters<typeof prisma.certificate.update>[0]) => {
      const data = args.data as Record<string, unknown>;
      if (data.status === "REVOKED") status = "REVOKED";
      return { ...certRow, ...data, status };
    }) as never);

    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/admin/certificates/${CERT_ID}/revoke`, { reason: "Duplicate" });
      expect(response.status).toBe(200);
      expect(auditRows()).toEqual([expect.objectContaining({ action: "REVOKE", entity: "Certificate" })]);

      const verify = await fetch(`${base}/api/verify?certId=${CERT_ID}`);
      expect(await verify.json()).toEqual(expect.objectContaining({ status: "REVOKED" }));
    } finally { server.close(); }
  });

  it("nulls the stale PDF path, deletes the old file after commit and keeps the download link", async () => {
    let stored = certRow;
    vi.mocked(prisma.certificate.findUnique).mockImplementation((async () => stored) as never);
    vi.mocked(prisma.certificate.update).mockImplementation((async (args: Parameters<typeof prisma.certificate.update>[0]) => {
      const data = args.data as Record<string, unknown>;
      stored = { ...certRow, ...data } as typeof certRow;
      return stored;
    }) as never);

    const { server, base } = await listen(createApp());
    try {
      const response = await post(base, `/api/admin/certificates/${CERT_ID}/revoke`, { reason: "Duplicate" });
      expect(response.status).toBe(200);
      const updateData = vi.mocked(prisma.certificate.update).mock.calls[0][0].data as Record<string, unknown>;
      expect(updateData.pdfUrl).toBeNull();
      expect(removeUpload).toHaveBeenCalledWith("/uploads/cert.pdf");
      const body = (await response.json()) as { pdfUrl: string | null };
      expect(body.pdfUrl).toBe(`/api/certificates/${CERT_ID}/pdf`);

      const verify = await fetch(`${base}/api/verify?certId=${CERT_ID}`);
      const verified = (await verify.json()) as { certificate?: { pdfUrl: string | null } };
      expect(verified.certificate?.pdfUrl).toBe(`/api/certificates/${CERT_ID}/pdf`);
    } finally { server.close(); }
  });
});

describe("certificate PDF rendering", () => {
  it("rejects a non-Latin recipient name without producing a PDF", async () => {
    const { renderCertificatePdf } = await import("../src/features/certificates/pdf.js");
    await expect(
      renderCertificatePdf({
        certId: CERT_ID,
        recipientName: "আব্দুল করিম",
        type: "PARTICIPANT",
        issuedAt: ISSUED,
        eventTitle: "Hackathon",
        siteUrl: "https://sec.example",
        status: "VALID",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("renders a valid %PDF when a non-Latin event title is substituted", async () => {
    const { renderCertificatePdf } = await import("../src/features/certificates/pdf.js");
    const bytes = await renderCertificatePdf({
      certId: CERT_ID,
      recipientName: "Jane Doe",
      type: "PARTICIPANT",
      issuedAt: ISSUED,
      eventTitle: "হ্যাকাথন ২০২6",
      siteUrl: "https://sec.example",
      status: "VALID",
    });
    expect(Buffer.from(bytes).subarray(0, 4).toString()).toBe("%PDF");
  });

  it("marks a REVOKED render visibly and leaves a VALID render unmarked", async () => {
    const { renderCertificatePdf } = await import("../src/features/certificates/pdf.js");
    const base = {
      certId: CERT_ID,
      recipientName: "Jane Doe",
      type: "PARTICIPANT",
      issuedAt: ISSUED,
      eventTitle: "Hackathon",
      siteUrl: "https://sec.example",
    };
    const drawText = vi.spyOn(PDFPage.prototype, "drawText");
    try {
      await renderCertificatePdf({ ...base, status: "REVOKED" });
      expect(drawText.mock.calls.some(([text]) => String(text).includes("REVOKED"))).toBe(true);

      drawText.mockClear();
      await renderCertificatePdf({ ...base, status: "VALID" });
      expect(drawText.mock.calls.some(([text]) => String(text).includes("REVOKED"))).toBe(false);
    } finally {
      drawText.mockRestore();
    }
  });
});
