import type { Prisma, PrismaClient } from "@prisma/client";
import { hallOfFameFilterSchema, type dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";

type Db = PrismaClient | Prisma.TransactionClient;

/** Prisma allows a null description; the DTO requires a string. */
export type HallOfFameRow = Omit<dto.HallOfFameEntryDto, "createdAt" | "description"> & {
  description: string | null;
  createdAt: Date;
};

export function toHallOfFameEntry(entry: HallOfFameRow): dto.HallOfFameEntryDto {
  return {
    id: entry.id,
    category: entry.category,
    title: entry.title,
    personName: entry.personName,
    year: entry.year,
    description: entry.description ?? "",
    imageUrl: entry.imageUrl,
    verified: entry.verified,
    createdAt: entry.createdAt.toISOString(),
  };
}

/** Public list: verified only, optional category, year descending then person name ascending. */
export async function getHallOfFamePage(
  category?: string,
  db: Db = prisma,
): Promise<{ entries: dto.HallOfFameEntryDto[] }> {
  const parsed = hallOfFameFilterSchema.safeParse({ category });
  if (!parsed.success) throw new HttpError(400, "Invalid hall of fame filter");
  const entries = await db.hallOfFameEntry.findMany({
    where: { verified: true, ...(parsed.data.category ? { category: parsed.data.category } : {}) },
    orderBy: [{ year: "desc" }, { personName: "asc" }],
  });
  return { entries: entries.map(toHallOfFameEntry) };
}

/** Admin list: every entry, same stable ordering as the public page. */
export async function getAdminHallOfFame(db: Db = prisma): Promise<{ entries: dto.HallOfFameEntryDto[] }> {
  const entries = await db.hallOfFameEntry.findMany({ orderBy: [{ year: "desc" }, { personName: "asc" }] });
  return { entries: entries.map(toHallOfFameEntry) };
}
