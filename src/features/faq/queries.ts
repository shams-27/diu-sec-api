import type { PrismaClient } from "@prisma/client";
import type { dto } from "@diu-sec/contracts";
import { prisma } from "../../shared/db.js";

/** Public FAQ list. FaqDto has no dates: the Prisma Faq model has no timestamp column. */
export async function getFaqs(db: PrismaClient = prisma): Promise<dto.FaqPageDto> {
  const faqs = await db.faq.findMany({ orderBy: { order: "asc" } });
  return {
    faqs: faqs.map((faq) => ({
      id: faq.id,
      question: faq.question,
      answer: faq.answer,
      order: faq.order,
    })),
  };
}
