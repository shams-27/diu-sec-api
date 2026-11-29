import type { Prisma, PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

interface CertSource {
  id: string;
  certId: string;
  recipientName: string;
  recipientEmail: string | null;
  type: dto.CertificateAdminDto["type"];
  eventId: string | null;
  event: { title: string; wingId?: string | null } | null;
  status: dto.CertificateAdminDto["status"];
  pdfUrl: string | null;
  issuedAt: Date;
  revokedAt: Date | null;
  revokeReason: string | null;
}

/** Revoked certificates have no stored file; the route regenerates a watermarked PDF on demand. */
export function certificateDownloadUrl(certId: string): string {
  return `/api/certificates/${certId}/pdf`;
}

export function toVerifyDto(cert: CertSource | null): dto.VerifyDto {
  if (!cert) return { status: "NOT_FOUND" };
  return {
    status: cert.status,
    certificate: {
      certId: cert.certId,
      recipientName: cert.recipientName,
      type: cert.type,
      eventTitle: cert.event?.title ?? null,
      issuedAt: cert.issuedAt.toISOString(),
      pdfUrl: cert.pdfUrl ?? certificateDownloadUrl(cert.certId),
      revokedAt: cert.revokedAt ? cert.revokedAt.toISOString() : null,
      revokeReason: cert.revokeReason,
    },
  };
}

export function toCertificateAdminDto(cert: CertSource): dto.CertificateAdminDto {
  return {
    id: cert.id,
    certId: cert.certId,
    recipientName: cert.recipientName,
    recipientEmail: cert.recipientEmail,
    type: cert.type,
    eventId: cert.eventId,
    eventTitle: cert.event?.title ?? null,
    status: cert.status,
    pdfUrl: cert.pdfUrl ?? certificateDownloadUrl(cert.certId),
    issuedAt: cert.issuedAt.toISOString(),
    revokedAt: cert.revokedAt ? cert.revokedAt.toISOString() : null,
    revokeReason: cert.revokeReason,
  };
}

export async function findCertificateByCertId(certId: string, db: Db = prisma) {
  return db.certificate.findUnique({
    where: { certId },
    include: { event: { select: { title: true, wingId: true } } },
  });
}

export async function getAdminCertificates(wingId: string | null = null, db: Db = prisma): Promise<dto.CertificateAdminDto[]> {
  const certs = await db.certificate.findMany({
    where: wingId ? { event: { wingId } } : {},
    include: { event: { select: { title: true, wingId: true } } },
    orderBy: { issuedAt: "desc" },
  });
  return certs.map(toCertificateAdminDto);
}
