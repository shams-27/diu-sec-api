import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

function toSession(session: {
  id: string;
  year: number;
  label: string;
  isCurrent: boolean;
  archived: boolean;
}): dto.SessionDto {
  return {
    id: session.id,
    year: session.year,
    label: session.label,
    isCurrent: session.isCurrent,
    archived: session.archived,
  };
}

/** JSON social links are normalised to string values only; no raw JsonValue reaches a DTO. */
function toSocialLinks(value: Prisma.JsonValue | null): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const links: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") links[key] = entry;
  }
  return links;
}

export function toCommitteeMember(member: {
  id: string;
  sessionId: string;
  name: string;
  title: string;
  batch: string | null;
  photoUrl: string | null;
  socialLinks: Prisma.JsonValue | null;
  order: number;
}): dto.CommitteeMemberDto {
  return {
    id: member.id,
    sessionId: member.sessionId,
    name: member.name,
    title: member.title,
    batch: member.batch,
    photoUrl: member.photoUrl,
    socialLinks: toSocialLinks(member.socialLinks),
    order: member.order,
  };
}

/** One joined read: sessions newest first, each session's members by `order`. */
export async function getCommittee(year?: number, sessionId?: string, db: Db = prisma): Promise<dto.CommitteeDto> {
  const where: Prisma.ExecSessionWhereInput = {};
  if (year !== undefined) where.year = year;
  if (sessionId) where.id = sessionId;

  const sessions = await db.execSession.findMany({
    where,
    orderBy: { year: "desc" },
    include: { members: { orderBy: { order: "asc" } } },
  });

  return {
    sessions: sessions.map(toSession),
    members: sessions.flatMap((session) => session.members.map(toCommitteeMember)),
  };
}
