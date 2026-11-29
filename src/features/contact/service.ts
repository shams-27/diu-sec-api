import { Prisma, type PrismaClient } from "@prisma/client";
import { contactSchema } from "@diu-sec/contracts";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { isBot } from "../../shared/honeypot.js";
import { rateLimited } from "../../shared/rate-limit.js";
import { TOO_MANY } from "../members/service.js";

/** Public contact form: honeypot, shared rate limit, Zod, then stored + audited in one transaction. */
export async function submitContact(
  input: unknown,
  ip: string,
  db: PrismaClient = prisma,
): Promise<{ sent: true }> {
  // Bots get a success response but no rate-limit count, write or audit entry.
  if (isBot(input)) return { sent: true };

  if (await rateLimited("contact", ip, db)) throw new HttpError(429, TOO_MANY);

  const parsed = contactSchema.safeParse(input);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  const data = parsed.data;

  await db.$transaction(
    async (tx) => {
      const saved = await tx.contactMessage.create({ data });
      await writeAudit(
        {
          actorId: null,
          actorEmail: data.email,
          action: "CREATE",
          entity: "ContactMessage",
          entityId: saved.id,
          before: null,
          after: { ...data },
        },
        tx,
      );
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

  return { sent: true };
}
