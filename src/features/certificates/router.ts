import { Router } from "express";
import { certIdSchema, type dto } from "@diu-sec/contracts";
import { siteUrl } from "../../config/env.js";
import { prisma } from "../../shared/db.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { getAdminCertificates, findCertificateByCertId } from "./queries.js";
import { renderCertificatePdf } from "./pdf.js";
import { issueCertificates, revokeCertificate, verifyCertificate } from "./service.js";

function param(req: { params: Record<string, string | string[] | undefined> }, key: string): string {
  const value = req.params[key];
  return typeof value === "string" ? value : "";
}

function ownWing(actor: { role: string | null | undefined; wingId?: string | null }): string | null {
  return actor.role === "WING_LEAD" ? actor.wingId ?? null : null;
}

export const verifyRouter = Router();

verifyRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const parsed = certIdSchema.safeParse(req.query.certId);
    if (!parsed.success) throw new HttpError(400, "Invalid certificate ID");
    const body: dto.VerifyDto = await verifyCertificate(parsed.data);
    res.status(200).json(body);
  }),
);

export const certificatesRouter = Router();

certificatesRouter.get(
  "/:certId/pdf",
  asyncRoute(async (req, res) => {
    const parsed = certIdSchema.safeParse(param(req, "certId"));
    if (!parsed.success) throw new HttpError(400, "Invalid certificate ID");
    const cert = await findCertificateByCertId(parsed.data);
    if (!cert) throw new HttpError(404, "Certificate not found");
    const bytes = await renderCertificatePdf({
      certId: cert.certId,
      recipientName: cert.recipientName,
      type: cert.type,
      issuedAt: cert.issuedAt,
      eventTitle: cert.event?.title ?? null,
      siteUrl: siteUrl(),
      status: cert.status,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${cert.certId}.pdf"`);
    res.status(200).send(Buffer.from(bytes));
  }),
);

export const adminCertificatesRouter = Router();

adminCertificatesRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "certificates", "read", ownWing(actor));
    res.status(200).json(await getAdminCertificates(ownWing(actor)));
  }),
);

adminCertificatesRouter.post(
  "/issue",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "certificates", "write", ownWing(actor));
    const created = await issueCertificates(req.body, actor);
    res.status(200).json({ certificates: created });
  }),
);

adminCertificatesRouter.post(
  "/:certId/revoke",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "certificates", "write", ownWing(actor));
    const cert = await revokeCertificate(param(req, "certId"), req.body, actor);
    res.status(200).json(cert);
  }),
);
