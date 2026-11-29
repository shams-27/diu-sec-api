import { Router } from "express";
import type { dto } from "@diu-sec/contracts";
import { asyncRoute } from "../../shared/errors.js";
import { getHomeHighlights } from "./queries.js";

export const homeRouter = Router();

// GET /api/home/highlights — public read; no auth and no audit.
homeRouter.get(
  "/highlights",
  asyncRoute(async (_req, res) => {
    const body: dto.HomeHighlightsDto = await getHomeHighlights();
    res.status(200).json(body);
  }),
);
