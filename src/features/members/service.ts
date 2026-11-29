import { Prisma, type PrismaClient } from "@prisma/client";
import { memberApplicationSchema, type dto, type SubmitState } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { isBot } from "../../shared/honeypot.js";
import { rateLimited } from "../../shared/rate-limit.js";
import { signCardToken } from "./card.js";
import { nextMemberCardNo, toPublicMember } from "./queries.js";

const DUPLICATE = "DUPLICATE_MEMBER";
const RETRY = "RETRY";
export const TOO_MANY = "Too many submissions. Please try again in a few minutes.";

export interface SubmitMemberResult extends SubmitState {
  memberId: string;
  cardToken: string;
  member?: dto.MemberPublicDto;
}

function isPrismaError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

function secret(): string {
  return process.env.AUTH_SECRET?.trim() ?? "";
}

/**
 * Public membership application.
 * Honeypot bots are silently accepted; rate-limited before parsing; duplicate
 * studentId/email rejected; PENDING member + SEC-<UTC year>-<4-digit seq>
 * card number allocated in one serializable transaction; audited (actorId null).
 */
export async function submitMember(input: unknown, ip: string, db: PrismaClient = prisma): Promise<SubmitMemberResult> {
  // Silently swallow honeypot bots: no write, no audit, no rate-limit count.
  if (isBot(input)) return { memberId: "", cardToken: "" };

  // Shared Postgres rate limit on `join`, keyed by caller IP, before parsing.
  if (await rateLimited("join", ip, db)) throw new HttpError(429, TOO_MANY);

  const parsed = memberApplicationSchema.safeParse(input);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  const data: dto.MemberApplicationDto = parsed.data;

  // Duplicate pre-check; the unique indexes remain the backstop inside the transaction.
  const duplicate = await db.member.findFirst({
    where: { OR: [{ studentId: data.studentId }, { email: data.email }] },
    select: { id: true },
  });
  if (duplicate) throw new HttpError(409, DUPLICATE);

  const create = {
    name: data.name,
    studentId: data.studentId,
    email: data.email,
    batch: data.batch ?? null,
    phone: data.phone ?? null,
    wingPrefId: data.wingPrefId ?? null,
    status: "PENDING" as const,
  };

  try {
    return await db.$transaction(
      async (tx) => {
        const memberCardNo = await nextMemberCardNo(tx, new Date());
        const member = await tx.member.create({ data: { ...create, memberCardNo } });
        await writeAudit(
          {
            actorId: null,
            actorEmail: data.email,
            action: "CREATE",
            entity: "Member",
            entityId: member.id,
            after: { ...create, memberCardNo },
          },
          tx,
        );
        return {
          memberId: member.id,
          cardToken: signCardToken(member.id, secret()),
          member: toPublicMember(member),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (isPrismaError(error, "P2002")) throw new HttpError(409, DUPLICATE);
    if (isPrismaError(error, "P2003")) throw new HttpError(400, "Selected wing does not exist.");
    if (isPrismaError(error, "P2034")) throw new HttpError(409, RETRY);
    throw error;
  }
}
