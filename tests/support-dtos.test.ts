import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync("src/packages/contracts/src/dto.ts", "utf8");
const declaration = (name: string) =>
  source.match(new RegExp(`export interface ${name}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

describe("supporting DTO contracts", () => {
  it("declares the nine supporting interfaces and their page wrappers", () => {
    for (const name of [
      "ResourceDto",
      "ResourcePageDto",
      "SponsorDto",
      "SponsorPageDto",
      "GalleryPhotoDto",
      "GalleryAlbumDto",
      "GalleryPageDto",
      "FaqDto",
      "FaqPageDto",
    ]) {
      expect(source, `${name} must be exported`).toMatch(new RegExp(`export interface ${name}\\b`));
    }

    for (const [name, field, item] of [
      ["ResourcePageDto", "resources", "ResourceDto"],
      ["SponsorPageDto", "sponsors", "SponsorDto"],
      ["GalleryPageDto", "albums", "GalleryAlbumDto"],
      ["FaqPageDto", "faqs", "FaqDto"],
    ]) {
      expect(declaration(name), `${name} must wrap ${field}`).toMatch(
        new RegExp(`${field}: ${item}\\[\\];`),
      );
    }
  });

  it("uses the specified fields, string dates and nullable links", () => {
    for (const [name, fields] of [
      ["ResourceDto", ["id", "type", "title", "url", "tags", "createdAt"]],
      ["SponsorDto", ["id", "kind", "name", "logoUrl", "websiteUrl", "tier", "bio", "order", "createdAt"]],
      ["GalleryPhotoDto", ["id", "albumId", "url", "caption", "order"]],
      ["GalleryAlbumDto", ["id", "title", "category", "coverUrl", "photos", "createdAt"]],
      ["FaqDto", ["id", "question", "answer", "order"]],
    ] as const) {
      const declared = [...declaration(name).matchAll(/^\s*(\w+):/gm)].map((match) => match[1]);
      expect(declared, `${name} fields`).toEqual([...fields]);
    }

    expect(declaration("ResourceDto")).toMatch(/url: string;/);
    expect(declaration("SponsorDto")).toMatch(/websiteUrl: string \| null;/);
    expect(declaration("GalleryAlbumDto")).toMatch(/photos: GalleryPhotoDto\[\];/);
    for (const name of ["ResourceDto", "SponsorDto", "GalleryAlbumDto"]) {
      expect(declaration(name), `${name}.createdAt`).toMatch(/createdAt: string;/);
    }
  });

  it("never imports Prisma into the contracts DTO module", () => {
    expect(source).not.toMatch(/import[^;]*prisma/i);
    expect(source).not.toMatch(/\bPrismaClient\b/);
  });
});
