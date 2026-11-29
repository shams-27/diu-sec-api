import { createHmac, timingSafeEqual } from "node:crypto";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { PDF_SAFE_TEXT_REGEX, type dto } from "@diu-sec/contracts";
import { HttpError } from "../../shared/errors.js";

const PNG_FALLBACK = "Name contains characters the PDF font cannot encode. Download the PNG preview instead.";

/** shortcut: unsupported system-field glyphs become ?, the name is validated instead of rewritten. */
function pdfSafe(value: string): string {
  return Array.from(value, (char) => (PDF_SAFE_TEXT_REGEX.test(char) ? char : "?")).join("");
}

function hmac(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Card token: same base64url HMAC-SHA256 scheme as sessions, payload `{ memberId }`, no expiry. */
export function signCardToken(memberId: string, secret: string): string {
  const body = Buffer.from(JSON.stringify({ memberId }), "utf8").toString("base64url");
  return `${body}.${hmac(body, secret)}`;
}

/** Verify signature and that the token binds exactly this member; never throws. */
export function verifyCardToken(token: string, memberId: string, secret: string): boolean {
  if (typeof token !== "string" || token.length === 0) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return false;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!safeEqual(sig, hmac(body, secret))) return false;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  if (!payload || typeof payload !== "object") return false;
  return (payload as { memberId?: unknown }).memberId === memberId;
}

export type MemberCardSource = Pick<dto.MemberPublicDto, "name" | "studentId" | "memberCardNo" | "status">;

/** Render a Digital Member ID Card PDF in-process with pdf-lib standard fonts. */
export async function renderMemberCardPdf(member: MemberCardSource): Promise<Uint8Array> {
  const name = member.name.trim();
  // Validate the recipient name against Latin-1 before drawing; unsupported scripts are a 422, not a 500.
  if (name.length === 0 || !PDF_SAFE_TEXT_REGEX.test(name)) throw new HttpError(422, PNG_FALLBACK);

  const pdf = await PDFDocument.create();
  const page = pdf.addPage([480, 300]);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);

  try {
    bold.encodeText(name);
  } catch {
    throw new HttpError(422, PNG_FALLBACK);
  }

  const ink = rgb(0.05, 0.09, 0.16);
  const pending = member.status === "PENDING";

  page.drawText("DIU SOFTWARE ENGINEERING CLUB", { x: 28, y: 262, size: 11, font: bold, color: ink });
  page.drawText("MEMBER ID CARD", { x: 28, y: 244, size: 9, font: regular, color: ink });
  page.drawText(name, { x: 28, y: 190, size: 20, font: bold, color: ink });
  page.drawText(`Student ID: ${pdfSafe(member.studentId)}`, { x: 28, y: 158, size: 12, font: regular, color: ink });
  page.drawText(`Member No: ${pdfSafe(member.memberCardNo ?? "PENDING")}`, { x: 28, y: 138, size: 12, font: regular, color: ink });
  page.drawText(`Status: ${pdfSafe(member.status)}`, { x: 28, y: 118, size: 12, font: regular, color: ink });
  page.drawText(pending ? "PENDING APPROVAL" : "DIU SEC MEMBER", { x: 28, y: 60, size: 10, font: bold, color: ink });

  return pdf.save();
}
