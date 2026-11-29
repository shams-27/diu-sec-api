import { Prisma, type PrismaClient } from "@prisma/client";
import { roleAssignmentSchema, type dto } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import type { AdminActor } from "../../shared/rbac.js";
import { requireModule } from "../../shared/require-user.js";
import { toAccessUser } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

/** Change one user's role/wing; never remove the last SUPER_ADMIN. */
export async function assignRole(
  actor: AdminActor,
  userId: string,
  input: unknown,
  db: PrismaClient = prisma,
): Promise<dto.AccessUserDto> {
  requireModule(actor, "access", "write");
  const parsed = roleAssignmentSchema.safeParse({ ...((input ?? {}) as object), userId });
  if (!parsed.success) throw new HttpError(400, "Invalid role assignment");
  const { role, wingId } = parsed.data;

  try {
    return await db.$transaction(
      async (tx) => {
        const target = await tx.user.findUnique({ where: { id: userId } });
        if (!target) throw new HttpError(404, "User not found");

        const superAdmins = await tx.user.count({ where: { role: "SUPER_ADMIN" } });
        if (target.role === "SUPER_ADMIN" && role !== "SUPER_ADMIN" && superAdmins <= 1) {
          throw new HttpError(409, "Cannot remove the last SUPER_ADMIN");
        }

        // An empty role clears the wing too; an omitted/empty wing keeps the current one.
        const nextWingId = role === null ? null : wingId === undefined ? target.wingId : wingId;
        const updated = await tx.user.update({
          where: { id: userId },
          data: { role, wingId: nextWingId },
          include: { wing: { select: { name: true } } },
        });
        await writeAudit(
          {
            actorId: actor.id,
            action: "UPDATE",
            entity: "User",
            entityId: userId,
            before: { role: target.role, wingId: target.wingId },
            after: { role: updated.role, wingId: updated.wingId },
          },
          tx,
        );
        return toAccessUser(updated);
      },
      SERIALIZABLE,
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new HttpError(409, "Role change conflicted with another request; please retry.", { cause: error });
    }
    throw error;
  }
}
