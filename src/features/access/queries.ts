import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";
import type { AdminActor } from "../../shared/rbac.js";
import { requireModule } from "../../shared/require-user.js";

type Db = PrismaClient | Prisma.TransactionClient;

interface AccessUserSource {
  id: string;
  email: string;
  name: string | null;
  role: "SUPER_ADMIN" | "GENERAL_SECRETARY" | "WING_LEAD" | "PUBLICATION_EDITOR" | null;
  wingId: string | null;
  wing?: { name: string } | null;
}

/** Explicit DTO projection; no timestamps or raw Prisma row reach the API. */
export function toAccessUser(user: AccessUserSource): dto.AccessUserDto {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    wingId: user.wingId,
    wingName: user.wing?.name ?? null,
  };
}

export async function getAccessUsers(actor: AdminActor, db: Db = prisma): Promise<dto.AccessPageDto> {
  requireModule(actor, "access", "read");
  const users = await db.user.findMany({
    orderBy: { email: "asc" },
    include: { wing: { select: { name: true } } },
  });
  return { users: users.map(toAccessUser) };
}
