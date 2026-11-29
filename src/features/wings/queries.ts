import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

interface RosterSource {
  id: string;
  memberId: string;
  role: "LEAD" | "CORE" | "MEMBER";
  member: { name: string; batch: string | null; status: "APPROVED" | "PENDING" | "REJECTED" | "REVOKED" };
}

interface WingSource {
  id: string;
  slug: string;
  name: string;
  description: string;
  responsibilities: string[];
  syllabusUrl: string | null;
  members: RosterSource[];
}

const ROLE_ORDER: Record<RosterSource["role"], number> = { LEAD: 0, CORE: 1, MEMBER: 2 };

/** Explicit DTO projection; no timestamps or raw Prisma rows reach the API response. */
export function toWingDetail(wing: WingSource): dto.WingDetailDto {
  const roster = [...wing.members]
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.member.name.localeCompare(b.member.name))
    .map((entry) => ({
      id: entry.id,
      memberId: entry.memberId,
      name: entry.member.name,
      batch: entry.member.batch,
      status: entry.member.status,
      role: entry.role,
    }));
  return {
    id: wing.id,
    slug: wing.slug,
    name: wing.name,
    description: wing.description,
    responsibilities: [...wing.responsibilities],
    syllabusUrl: wing.syllabusUrl,
    roster,
  };
}

function includeMembers() {
  return {
    members: { include: { member: { select: { name: true, batch: true, status: true } } } },
  } as const;
}

export async function getWingBySlug(slug: string, db: Db = prisma): Promise<dto.WingDetailDto | null> {
  const wing = await db.wing.findUnique({ where: { slug }, include: includeMembers() });
  return wing ? toWingDetail(wing) : null;
}

/** `wingId` narrows an own-wing read; admins pass null for every wing. */
export async function getAdminWings(wingId: string | null = null, db: Db = prisma): Promise<dto.WingsPageDto> {
  const [wings, members] = await Promise.all([
    db.wing.findMany({
      where: wingId ? { id: wingId } : {},
      orderBy: { name: "asc" },
      include: includeMembers(),
    }),
    db.member.findMany({
      where: { status: "APPROVED", ...(wingId ? { wingPrefId: wingId } : {}) },
      select: { id: true, name: true, batch: true },
      orderBy: { name: "asc" },
      take: 200,
    }),
  ]);
  return { wings: wings.map(toWingDetail), members };
}
