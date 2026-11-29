import { Router } from "express";
import { prisma } from "../../shared/db.js";
import { asyncRoute, HttpError } from "../../shared/errors.js";
import { requireModule, requireUser } from "../../shared/require-user.js";
import { removeUpload, saveImageUpload, savePdfUpload } from "../../shared/storage.js";
import { getMagazineAdminData, getMagazineIssueDetail, getMagazinePage } from "./queries.js";
import { moderateArticle, upsertMagazineIssue } from "./service.js";

export const magazineRouter = Router();

// GET /api/magazine — public module 06.
magazineRouter.get(
  "/",
  asyncRoute(async (_req, res) => {
    res.status(200).json(await getMagazinePage());
  }),
);

magazineRouter.get(
  "/:issueId",
  asyncRoute(async (req, res) => {
    const issueId = typeof req.params.issueId === "string" ? req.params.issueId : "";
    const issue = await getMagazineIssueDetail(issueId);
    if (!issue) throw new HttpError(404, "Magazine issue not found");
    res.status(200).json(issue);
  }),
);

// ───────── A-07 magazine management (mounted at /api/admin/magazine) ─────────

export const adminMagazineRouter = Router();

/** Base64 file inputs are stored before the write; only these new URLs are cleaned up on failure. */
async function resolveUploads(body: Record<string, unknown>, uploaded: string[]): Promise<void> {
  const pdf = typeof body.pdf === "string" ? body.pdf : "";
  if (pdf.startsWith("data:")) {
    const url = await savePdfUpload(pdf, "magazine-pdf");
    body.pdfUrl = url;
    uploaded.push(url);
  } else if (pdf && body.pdfUrl === undefined) {
    body.pdfUrl = pdf;
  }

  const cover = typeof body.cover === "string" ? body.cover : "";
  if (cover.startsWith("data:")) {
    const url = await saveImageUpload(cover, "magazine-cover");
    body.coverUrl = url;
    uploaded.push(url);
  } else if (cover && body.coverUrl === undefined) {
    body.coverUrl = cover;
  }
}

adminMagazineRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "magazine", "read");
    res.status(200).json(await getMagazineAdminData());
  }),
);

adminMagazineRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "magazine", "write");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uploaded: string[] = [];
    try {
      await resolveUploads(body, uploaded);
      const { saved, created } = await upsertMagazineIssue(body, actor.id);
      res.status(created ? 201 : 200).json(saved);
    } catch (error) {
      await Promise.all(uploaded.map((url) => removeUpload(url)));
      throw error;
    }
  }),
);

adminMagazineRouter.post(
  "/articles/:id/moderate",
  asyncRoute(async (req, res) => {
    const actor = await requireUser(req, prisma);
    requireModule(actor, "magazine", "write");
    const input = { ...((req.body ?? {}) as Record<string, unknown>), id: req.params.id };
    res.status(200).json(await moderateArticle(input, actor.id));
  }),
);
