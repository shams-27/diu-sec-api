import { Prisma, type PrismaClient } from "@prisma/client";
import { memberReviewSchema } from "@diu-sec/contracts";
import type { z } from "zod";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { assertCan, type AdminActor } from "../../shared/rbac.js";
import { nextMemberCardNo, toPublicMember } from "./queries.js";
import type { dto } from "@diu-sec/contracts";

export { getMemberQueue } from "./queries.js";

// ───────── Admin membership review (A-02) ─────────

const decisionSchema = memberReviewSchema.shape.decision;
export type MemberReviewDecision = z.infer<typeof decisionSchema>;

/** Decision → target member status. */
const REVIEW_TARGET: Record<MemberReviewDecision, "APPROVED" | "REJECTED" | "REVOKED"> = {
  APPROVE: "APPROVED",
  REJECT: "REJECTED",
  REVOKE: "REVOKED",
  REISSUE: "APPROVED",
};

function snapshot(member: { status: string; memberCardNo: string | null; cardIssuedAt: Date | null; wingPrefId: string | null }): Prisma.InputJsonValue {
  return {
    status: member.status,
    memberCardNo: member.memberCardNo,
    cardIssuedAt: member.cardIssuedAt ? member.cardIssuedAt.toISOString() : null,
    wingPrefId: member.wingPrefId,
  };
}

function isPrismaError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

/**
 * Apply an admin review decision. RBAC (`members` write, wing-scoped) is checked
 * before any write; no-op when the target status already matches; card number is
 * reused for APPROVE/REISSUE and allocated only when missing; REJECT/REVOKE keep
 * the number; `cardIssuedAt` updates only when a number is active; audited with
 * before/after snapshots; everything in one serializable transaction; P2034→409 RETRY.
 */
export async function reviewMember(
  actor: AdminActor,
  memberId: string,
  decision: MemberReviewDecision,
  db: PrismaClient = prisma,
): Promise<dto.MemberPublicDto> {
  const parsedDecision = decisionSchema.safeParse(decision);
  if (!parsedDecision.success) throw new HttpError(400, "Invalid decision");

  try {
    return await db.$transaction(
      async (tx) => {
        const before = await tx.member.findUnique({ where: { id: memberId } });
        if (!before) throw new HttpError(404, "Member not found");
        assertCan(actor, "members", "write", before.wingPrefId); // 403 cross-wing, before any write

        const target = REVIEW_TARGET[parsedDecision.data];
        const needsNumber = target === "APPROVED";
        const beforeSnap = snapshot(before);

        // No-op when the target status already matches (still audited; nothing written).
        if (before.status === target && (!needsNumber || before.memberCardNo)) {
          await writeAudit(
            { actorId: actor.id, action: parsedDecision.data, entity: "Member", entityId: memberId, before: beforeSnap, after: beforeSnap },
            tx,
          );
          return toPublicMember(before);
        }

        const data: Prisma.MemberUpdateInput = { status: target };
        if (needsNumber) {
          // Reuse the existing number; allocate only when missing; number is active.
          data.memberCardNo = before.memberCardNo ?? (await nextMemberCardNo(tx, new Date()));
          data.cardIssuedAt = new Date();
        }
        // REJECT/REVOKE keep memberCardNo and do not touch cardIssuedAt.

        const updated = await tx.member.update({ where: { id: memberId }, data });
        await writeAudit(
          { actorId: actor.id, action: parsedDecision.data, entity: "Member", entityId: memberId, before: beforeSnap, after: snapshot(updated) },
          tx,
        );
        return toPublicMember(updated);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (isPrismaError(error, "P2034")) throw new HttpError(409, "RETRY", { cause: error }); // serialization retry
    throw error;
  }
}

// ───────── CSV export ─────────

export const MEMBER_CSV_HEADER = ["Student ID", "Name", "Email", "Batch", "Wing", "Status", "Member Card No"] as const;

export interface MemberCsvRow {
  studentId: string;
  name: string;
  email: string;
  batch: string | null;
  wing: string | null;
  status: string;
  memberCardNo: string | null;
}

/** RFC-4180 cell: double quotes; prefix `= + - @` formula starts with `'`; quote when needed. */
function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`; // spreadsheet formula injection guard
  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** CSV with header `Student ID,Name,Email,Batch,Wing,Status,Member Card No`. */
export function membersToCsv(rows: ReadonlyArray<Partial<MemberCsvRow>>): string {
  const lines = [MEMBER_CSV_HEADER.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.studentId ?? "",
        row.name ?? "",
        row.email ?? "",
        row.batch ?? "",
        row.wing ?? "",
        row.status ?? "",
        row.memberCardNo ?? "",
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\n");
}
