import { Router } from "express";
import { prisma } from "../../shared/db.js";
import { asyncRoute } from "../../shared/errors.js";
import { clientIp } from "../../shared/rate-limit.js";
import { submitContact } from "./service.js";

export const contactRouter = Router();

// POST /api/contact — public module 14; success reveals nothing about stored messages.
contactRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    res.status(200).json(await submitContact(req.body, clientIp(req), prisma));
  }),
);
