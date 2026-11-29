import type { Prisma, PrismaClient } from "@prisma/client";
import { type dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

export type SponsorRow = Omit<dto.SponsorDto, "createdAt"> & { createdAt: Date };

export function toSponsor(sponsor: SponsorRow): dto.SponsorDto {
  return {
    id: sponsor.id,
    kind: sponsor.kind,
    name: sponsor.name,
    logoUrl: sponsor.logoUrl,
    websiteUrl: sponsor.websiteUrl,
    tier: sponsor.tier,
    bio: sponsor.bio,
    order: sponsor.order,
    createdAt: sponsor.createdAt.toISOString(),
  };
}

/** Public list: every sponsor, ordered by display order then name. */
export async function getSponsorsPage(db: Db = prisma): Promise<dto.SponsorPageDto> {
  const sponsors = await db.sponsor.findMany({ orderBy: [{ order: "asc" }, { name: "asc" }] });
  return { sponsors: sponsors.map(toSponsor) };
}

/** Admin list: same rows and stable ordering as the public page. */
export async function getAdminSponsors(db: Db = prisma): Promise<dto.SponsorPageDto> {
  const sponsors = await db.sponsor.findMany({ orderBy: [{ order: "asc" }, { name: "asc" }] });
  return { sponsors: sponsors.map(toSponsor) };
}
