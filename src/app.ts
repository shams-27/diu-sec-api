import express, { type Express } from "express";
import { MAX_IMAGE_BYTES, MAX_PDF_BYTES } from "@diu-sec/contracts";
import { sendError } from "./shared/errors.js";
import { authRouter } from "./features/auth/router.js";
import { auditRouter } from "./features/audit/router.js";
import { accessRouter } from "./features/access/router.js";
import { homeRouter } from "./features/home/router.js";
import { adminMembersRouter, membersRouter } from "./features/members/router.js";
import { adminCommitteeRouter, committeeRouter } from "./features/committee/router.js";
import { adminWingsRouter, wingsRouter } from "./features/wings/router.js";
import { adminEventsRouter, eventsRouter } from "./features/events/router.js";
import { dashboardRouter } from "./features/dashboard/router.js";
import { adminCertificatesRouter, certificatesRouter, verifyRouter } from "./features/certificates/router.js";
import { adminMagazineRouter, magazineRouter } from "./features/magazine/router.js";
import { adminProjectsRouter, projectsRouter } from "./features/projects/router.js";
import { adminHallOfFameRouter, hallOfFameRouter } from "./features/hall-of-fame/router.js";
import { adminNoticesRouter, noticesRouter } from "./features/notices/router.js";
import { adminResourcesRouter, resourcesRouter } from "./features/resources/router.js";
import { adminSponsorsRouter, partnersRouter } from "./features/partners/router.js";
import { adminGalleryRouter, galleryRouter } from "./features/gallery/router.js";
import { faqRouter } from "./features/faq/router.js";
import { contactRouter } from "./features/contact/router.js";
import { uploadsDir } from "./shared/storage.js";

export function createApp(): Express {
  const app = express();
  app.set("trust proxy", 1);
  // Base64 adds ~4/3 overhead; upload helpers still enforce the byte limits.
  app.use(express.json({ limit: Math.ceil((Math.max(MAX_IMAGE_BYTES, MAX_PDF_BYTES) * 4) / 3) + 64 * 1024 }));
  app.use("/uploads", express.static(uploadsDir));
  app.get("/api/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });
  app.use("/api/auth", authRouter);
  app.use("/api/home", homeRouter);
  app.use("/api/admin/audit", auditRouter);
  app.use("/api/admin/access", accessRouter);
  app.use("/api/members", membersRouter);
  app.use("/api/admin/members", adminMembersRouter);
  app.use("/api/committee", committeeRouter);
  app.use("/api/admin/committee", adminCommitteeRouter);
  app.use("/api/wings", wingsRouter);
  app.use("/api/admin/wings", adminWingsRouter);
  app.use("/api/events", eventsRouter);
  app.use("/api/admin/events", adminEventsRouter);
  app.use("/api/admin/dashboard", dashboardRouter);
  app.use("/api/verify", verifyRouter);
  app.use("/api/certificates", certificatesRouter);
  app.use("/api/admin/certificates", adminCertificatesRouter);
  app.use("/api/magazine", magazineRouter);
  app.use("/api/admin/magazine", adminMagazineRouter);
  app.use("/api/projects", projectsRouter);
  app.use("/api/admin/projects", adminProjectsRouter);
  app.use("/api/hall-of-fame", hallOfFameRouter);
  app.use("/api/admin/hall-of-fame", adminHallOfFameRouter);
  app.use("/api/notices", noticesRouter);
  app.use("/api/admin/notices", adminNoticesRouter);
  app.use("/api/resources", resourcesRouter);
  app.use("/api/admin/resources", adminResourcesRouter);
  app.use("/api/partners", partnersRouter);
  app.use("/api/admin/sponsors", adminSponsorsRouter);
  app.use("/api/gallery", galleryRouter);
  app.use("/api/admin/gallery", adminGalleryRouter);
  app.use("/api/faq", faqRouter);
  app.use("/api/contact", contactRouter);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    void _next; // Express recognises an error handler only with four parameters
    sendError(res, error);
  });
  return app;
}
