/** Hidden form field bots tend to fill. */
export const HONEYPOT_FIELD = "website";

/** True when the honeypot field contains non-whitespace content. */
export function isBot(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const raw = (body as Record<string, unknown>)[HONEYPOT_FIELD];
  return String(raw ?? "").trim().length > 0;
}
