import { Prisma, type PrismaClient } from "@prisma/client";
import {
  certIssueSchema,
  certRevokeSchema,
  generateCertId,
  parseCertificateRecipients,
  type dto,
} from "@diu-sec/contracts";
import { siteUrl } from "../../config/env.js";
import { writeAudit } from "../../shared/audit.js";
import { prisma } from "../../shared/db.js";
import { HttpError } from "../../shared/errors.js";
import { can, type AdminActor } from "../../shared/rbac.js";
import { requireModule } from "../../shared/require-user.js";
import { removeUpload, savePdf } from "../../shared/storage.js";
import { renderCertificatePdf } from "./pdf.js";
import { findCertificateByCertId, toCertificateAdminDto, toVerifyDto } from "./queries.js";

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

export async function verifyCertificate(certId: string, db: PrismaClient = prisma): Promise<dto.VerifyDto> {
  const cert = await findCertificateByCertId(certId, db);
  return toVerifyDto(cert);
}

export async function issueCertificates(input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<dto.CertificateAdminDto[]> {
  requireModule(actor, "certificates", "write", actor.wingId);
  const parsed = certIssueSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Invalid certificate issue input");

  let recipients;
  try {
    recipients = parseCertificateRecipients(parsed.data.recipients);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "Invalid recipients");
  }
  if (recipients.length === 0) throw new HttpError(400, "At least one recipient is required");
  if (recipients.length > 50) throw new HttpError(400, "Issue at most 50 certificates at a time");
  const emails = recipients.map((r) => r.email);
  if (new Set(emails).size !== emails.length) throw new HttpError(400, "Duplicate recipient email in the list");

  let eventTitle: string | null = null;
  const eventId = parsed.data.eventId ?? null;
  if (eventId) {
    const event = await db.event.findUnique({ where: { id: eventId }, select: { id: true, title: true, wingId: true } });
    if (!event) throw new HttpError(404, "Event not found");
    requireModule(actor, "certificates", "write", event.wingId);
    eventTitle = event.title;
  } else {
    if (actor.role === "WING_LEAD" || !can(actor, "certificates", "write")) throw new HttpError(403, "Forbidden");
  }

  const existing = await db.certificate.findMany({
    where: { eventId, type: parsed.data.type, recipientEmail: { in: emails } },
    select: { recipientEmail: true },
  });
  if (existing.length > 0) {
    throw new HttpError(409, `Certificate already issued to ${existing[0].recipientEmail ?? "a recipient"}`);
  }

  const batch: { certId: string; recipient: { name: string; email: string }; issuedAt: Date; pdfUrl: string }[] = [];
  for (const recipient of recipients) {
    let certId = "";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = generateCertId();
      const taken = await db.certificate.findUnique({ where: { certId: candidate }, select: { id: true } });
      if (!taken) {
        certId = candidate;
        break;
      }
    }
    if (!certId) throw new HttpError(409, "Could not allocate a unique certificate ID");

    const issuedAt = new Date();
    const pdf = await renderCertificatePdf({
      certId,
      recipientName: recipient.name,
      type: parsed.data.type,
      issuedAt,
      eventTitle,
      siteUrl: siteUrl(),
      status: "VALID",
    });
    const pdfUrl = await savePdf(pdf, "cert");
    batch.push({ certId, recipient, issuedAt, pdfUrl });
  }

  try {
    return await db.$transaction(async (tx) => {
      const out: dto.CertificateAdminDto[] = [];
      for (const item of batch) {
        const saved = await tx.certificate.create({
          data: {
            certId: item.certId,
            recipientName: item.recipient.name,
            recipientEmail: item.recipient.email,
            type: parsed.data.type,
            eventId,
            issuedAt: item.issuedAt,
            pdfUrl: item.pdfUrl,
          },
          include: { event: { select: { title: true, wingId: true } } },
        });
        await writeAudit(
          {
            actorId: actor.id,
            action: "CREATE",
            entity: "Certificate",
            entityId: saved.id,
            after: { certId: item.certId, ...item.recipient, type: parsed.data.type, eventId } as Prisma.InputJsonValue,
          },
          tx,
        );
        out.push(toCertificateAdminDto(saved));
      }
      return out;
    }, SERIALIZABLE);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
      await Promise.all(batch.map((item) => removeUpload(item.pdfUrl)));
      throw new HttpError(409, "Issuance conflicted with another request; please retry.");
    }
    throw error;
  }
}

export async function revokeCertificate(certId: string, input: unknown, actor: AdminActor, db: PrismaClient = prisma): Promise<dto.CertificateAdminDto> {
  requireModule(actor, "certificates", "write", actor.wingId);
  const parsed = certRevokeSchema.safeParse({ ...(input && typeof input === "object" ? input as Record<string, unknown> : {}), certId });
  if (!parsed.success) throw new HttpError(400, "Invalid revoke input");

  let stalePdfUrl: string | null = null;
  try {
    const result = await db.$transaction(async (tx) => {
      const before = await tx.certificate.findUnique({
        where: { certId: parsed.data.certId },
        include: { event: { select: { title: true, wingId: true } } },
      });
      if (!before) throw new HttpError(404, "Certificate not found");
      requireModule(actor, "certificates", "write", before.event?.wingId ?? null);

      if (before.status === "REVOKED") return toCertificateAdminDto(before);

      const revokedAt = new Date();
      stalePdfUrl = before.pdfUrl;
      const saved = await tx.certificate.update({
        where: { id: before.id },
        data: { status: "REVOKED", revokedAt, revokeReason: parsed.data.reason ?? null, pdfUrl: null },
        include: { event: { select: { title: true, wingId: true } } },
      });
      await writeAudit(
        {
          actorId: actor.id,
          action: "REVOKE",
          entity: "Certificate",
          entityId: saved.id,
          before: { certId: before.certId, status: before.status } as Prisma.InputJsonValue,
          after: { certId: saved.certId, status: "REVOKED", revokedAt: revokedAt.toISOString(), revokeReason: parsed.data.reason ?? null } as Prisma.InputJsonValue,
        },
        tx,
      );
      return toCertificateAdminDto(saved);
    }, SERIALIZABLE);
    // Only delete after commit; a failed/retried transaction must not lose the stored file.
    if (stalePdfUrl) await removeUpload(stalePdfUrl);
    return result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new HttpError(409, "Revocation conflicted with another request; please retry.");
    }
    throw error;
  }
}
