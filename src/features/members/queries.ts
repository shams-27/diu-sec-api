import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import { requireModule } from "../../shared/require-user.js";
import type { AdminActor } from "../../shared/rbac.js";

type Db = PrismaClient | Prisma.TransactionClient;

/** Card number `SEC-<UTC year>-<4-digit seq>`; call inside a serializable transaction. */
export async function nextMemberCardNo(tx: Prisma.TransactionClient, date: Date): Promise<string> {
  const prefix = `SEC-${date.getUTCFullYear()}-`;
  const used = await tx.member.count({ where: { memberCardNo: { startsWith: prefix } } });
  return `${prefix}${String(used + 1).padStart(4, "0")}`;
}

/** Public projection of a member; never exposes email/phone. */
export async function getPublicMember(id: string, db: Db = prisma): Promise<dto.MemberPublicDto | null> {
  const member = await db.member.findUnique({ where: { id } });
  if (!member) return null;
  return toPublicMember(member);
}

export function toPublicMember(member: {
  id: string;
  name: string;
  studentId: string;
  status: string;
  memberCardNo: string | null;
  wingPrefId: string | null;
}): dto.MemberPublicDto {
  return {
    id: member.id,
    name: member.name,
    studentId: member.studentId,
    status: member.status as dto.MemberPublicDto["status"],
    memberCardNo: member.memberCardNo,
    wingPrefId: member.wingPrefId,
  };
}

/** Public card detail for the reference /join/:memberId page; never exposes phone. */
export async function getPublicMemberCard(id: string, db: Db = prisma): Promise<dto.MemberCardDto | null> {
  const member = await db.member.findUnique({
    where: { id },
    include: { wingPref: { select: { name: true } } },
  });
  if (!member) return null;
  return {
    ...toPublicMember(member),
    email: member.email,
    batch: member.batch,
    wingName: member.wingPref?.name ?? null,
  };
}

// ───────── Admin queue (A-02) ─────────

export type MemberAdminStatus = dto.MemberPublicDto["status"];

export interface MemberQueueFilter {
  status?: MemberAdminStatus;
  wingPrefId?: string;
}

/** Admin projection; adds contact fields + application time to the public DTO. */
export interface MemberAdminDto extends dto.MemberPublicDto {
  email: string;
  batch: string | null;
  phone: string | null;
  createdAt: Date;
}

/** Wing-lead scope: own wing always wins; everyone else may filter by `wingPrefId`. */
export function memberWingScope(actor: AdminActor, wingPrefId?: string | null): string | null {
  if (actor.role === "WING_LEAD") return actor.wingId ?? null;
  return wingPrefId ?? null;
}

/**
 * Admin membership queue. Server-enforced `members` read; wing leads are forced
 * to their own wing (a supplied `wingPrefId` is overridden). take:100, newest first.
 */
export async function getMemberQueue(filter: MemberQueueFilter, actor: AdminActor, db: Db = prisma): Promise<MemberAdminDto[]> {
  const wingScope = memberWingScope(actor, filter.wingPrefId ?? null);
  requireModule(actor, "members", "read", wingScope);

  const where: Prisma.MemberWhereInput = {};
  if (filter.status) where.status = filter.status;
  if (wingScope) where.wingPrefId = wingScope;

  const members = await db.member.findMany({ where, orderBy: { createdAt: "desc" }, take: 100 });
  return members.map(toAdminMember);
}

export function toAdminMember(member: {
  id: string;
  name: string;
  studentId: string;
  status: string;
  memberCardNo: string | null;
  wingPrefId: string | null;
  email: string;
  batch: string | null;
  phone: string | null;
  createdAt: Date;
}): MemberAdminDto {
  return {
    ...toPublicMember(member),
    email: member.email,
    batch: member.batch,
    phone: member.phone,
    createdAt: member.createdAt,
  };
}
