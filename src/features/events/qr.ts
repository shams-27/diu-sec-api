import { randomBytes } from "node:crypto";
import QRCode from "qrcode";

/** Unguessable token shown as a QR code and used for manual check-in. */
export function newQrToken(): string {
  return `DIU-SEC-EVT-${randomBytes(16).toString("hex")}`;
}

export function qrDataUrl(token: string): Promise<string> {
  return QRCode.toDataURL(token, { margin: 1, width: 240 });
}
