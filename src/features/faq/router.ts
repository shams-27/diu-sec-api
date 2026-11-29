import { Router } from "express";
import { asyncRoute } from "../../shared/errors.js";
import { getFaqs } from "./queries.js";

export const faqRouter = Router();

// GET /api/faq — public module 14; read-only, no admin route.
faqRouter.get(
  "/",
  asyncRoute(async (_req, res) => {
    res.status(200).json(await getFaqs());
  }),
);
