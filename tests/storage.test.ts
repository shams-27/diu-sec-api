import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import { MAX_IMAGE_BYTES, MAX_PDF_BYTES } from "@diu-sec/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { HttpError } from "../src/shared/errors.js";
import { removeImageUpload, removeUpload, saveImageUpload, savePdfUpload, uploadsDir } from "../src/shared/storage.js";

const PNG = `data:image/png;base64,${Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/nK8AAAAASUVORK5CYII=",
  "base64",
).toString("base64")}`;
const PDF = `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64")}`;

const written: string[] = [];

afterEach(() => {
  for (const file of written.splice(0)) {
    if (existsSync(file)) unlinkSync(file);
  }
});

describe("saveImageUpload", () => {
  it("writes a base64 PNG under uploads and returns a public URL", async () => {
    const url = await saveImageUpload(PNG, "portrait");
    expect(url).toMatch(/^\/uploads\/portrait-[A-Za-z0-9]+\.png$/);
    const file = resolve(uploadsDir, basename(url));
    written.push(file);
    expect(file.startsWith(`${resolve(uploadsDir)}${sep}`)).toBe(true);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file)).toEqual(Buffer.from(PNG.slice(PNG.indexOf(",") + 1), "base64"));
  });

  it("rejects an unlisted MIME type with 415", async () => {
    await expect(saveImageUpload("data:image/gif;base64,R0lGODlhAQABAAAAACw=", "portrait")).rejects.toMatchObject({
      name: "HttpError",
      status: 415,
    });
  });

  it("rejects a payload larger than the shared image limit with 400", async () => {
    const big = `data:image/png;base64,${Buffer.alloc(MAX_IMAGE_BYTES + 1, 1).toString("base64")}`;
    await expect(saveImageUpload(big, "portrait")).rejects.toMatchObject({ status: 400 });
  });

  it("rejects path traversal and separators in the prefix with 400", async () => {
    for (const prefix of ["../escape", "a/b", "..\\escape", ""]) {
      await expect(saveImageUpload(PNG, prefix)).rejects.toBeInstanceOf(HttpError);
    }
  });

  it("rejects non-base64 input with 400", async () => {
    for (const input of ["not a data URL", "data:image/png;base64,not-base64!"]) {
      await expect(saveImageUpload(input, "portrait")).rejects.toMatchObject({ status: 400 });
    }
  });

  it("serves uploaded files from /uploads", async () => {
    const url = await saveImageUpload(PNG, "served");
    const file = resolve(uploadsDir, basename(url));
    written.push(file);
    const server = createApp().listen(0);
    try {
      await new Promise<void>((done) => server.once("listening", done));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No TCP address");
      const response = await fetch(`http://127.0.0.1:${address.port}${url}`);
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(readFileSync(file));
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it("lets a MAX_IMAGE_BYTES data URL past the app's JSON body limit", async () => {
    const dataUrl = `data:image/png;base64,${Buffer.alloc(MAX_IMAGE_BYTES, 1).toString("base64")}`;
    const server = createApp().listen(0);
    try {
      await new Promise<void>((done) => server.once("listening", done));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No TCP address");
      // No POST route exists here: 404 proves the parser accepted the body (413 would mean it did not).
      const response = await fetch(`http://127.0.0.1:${address.port}/api/health`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dataUrl, prefix: "boundary" }),
      });
      expect(response.status).toBe(404);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
});

describe("savePdfUpload", () => {
  it("writes a base64 PDF under uploads and returns a public URL", async () => {
    const url = await savePdfUpload(PDF, "issue");
    expect(url).toMatch(/^\/uploads\/issue-[A-Za-z0-9]+\.pdf$/);
    const file = resolve(uploadsDir, basename(url));
    written.push(file);
    expect(file.startsWith(`${resolve(uploadsDir)}${sep}`)).toBe(true);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file)).toEqual(Buffer.from(PDF.slice(PDF.indexOf(",") + 1), "base64"));
  });

  it("rejects non-PDF MIME with 415", async () => {
    await expect(savePdfUpload(PNG, "issue")).rejects.toMatchObject({ name: "HttpError", status: 415 });
  });

  it("rejects a payload larger than the shared PDF limit with 400", async () => {
    const big = `data:application/pdf;base64,${Buffer.alloc(MAX_PDF_BYTES + 1, 1).toString("base64")}`;
    await expect(savePdfUpload(big, "issue")).rejects.toMatchObject({ status: 400 });
  });

  it("rejects non-base64 input with 400", async () => {
    for (const input of ["not a data URL", "data:application/pdf;base64,not-base64!"]) {
      await expect(savePdfUpload(input, "issue")).rejects.toMatchObject({ status: 400 });
    }
  });

  it("rejects path traversal and separators in the prefix with 400", async () => {
    for (const prefix of ["../escape", "a/b", "..\\escape", ""]) {
      await expect(savePdfUpload(PDF, prefix)).rejects.toBeInstanceOf(HttpError);
    }
  });
});

describe("removeUpload", () => {
  it("deletes a saved upload and ignores paths outside uploads/", async () => {
    const url = await saveImageUpload(PNG, "cleanup");
    const file = resolve(uploadsDir, basename(url));
    written.push(file);
    expect(existsSync(file)).toBe(true);

    await removeUpload(url);
    expect(existsSync(file)).toBe(false);

    await removeUpload("/uploads/../package.json");
    expect(existsSync(resolve(uploadsDir, "..", "package.json"))).toBe(true);
  });
});

describe("removeImageUpload", () => {
  it("deletes a saved upload and ignores paths outside uploads/", async () => {
    const url = await saveImageUpload(PNG, "cleanup");
    const file = resolve(uploadsDir, basename(url));
    written.push(file);
    expect(existsSync(file)).toBe(true);

    await removeImageUpload(url);
    expect(existsSync(file)).toBe(false);

    await removeImageUpload("/uploads/../package.json");
    expect(existsSync(resolve(uploadsDir, "..", "package.json"))).toBe(true);
  });
});

describe("contract DTOs", () => {
  it("exports the twelve step-3 DTO interfaces", () => {
    const source = readFileSync("src/packages/contracts/src/dto.ts", "utf8");
    for (const name of [
      "SessionDto",
      "CommitteeMemberDto",
      "CommitteeDto",
      "RosterDto",
      "WingDetailDto",
      "WingsPageDto",
      "EventDto",
      "EventsPageDto",
      "RegistrationDto",
      "RegistrationResultDto",
      "VerifyDto",
      "CertificateAdminDto",
    ]) {
      expect(source, `${name} must be exported`).toMatch(new RegExp(`export interface ${name}\\b`));
    }
  });

  it("exports the nine step-4 DTO interfaces", () => {
    const source = readFileSync("src/packages/contracts/src/dto.ts", "utf8");
    for (const name of [
      "MagazineIssueDto",
      "MagazineArticleDto",
      "MagazineIssueDetailDto",
      "MagazineAdminIssueDto",
      "MagazineAdminDto",
      "ProjectDto",
      "HallOfFameEntryDto",
      "NoticeDto",
      "NoticeAdminDto",
    ]) {
      expect(source, `${name} must be exported`).toMatch(new RegExp(`export interface ${name}\\b`));
    }
  });

  it("uses ISO strings rather than Prisma or Date types in step-3 DTOs", () => {
    const source = readFileSync("src/packages/contracts/src/dto.ts", "utf8");
    expect(source).not.toMatch(/from "@prisma\/client"/);
    expect(source).toMatch(/startsAt: string/);
  });
});

describe("app JSON limit", () => {
  it("uses Math.max(MAX_IMAGE_BYTES, MAX_PDF_BYTES) for the JSON body limit", () => {
    const source = readFileSync("src/app.ts", "utf8");
    expect(source).toMatch(/Math\.max\(MAX_IMAGE_BYTES,\s*MAX_PDF_BYTES\)/);
  });
});
