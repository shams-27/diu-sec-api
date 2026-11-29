import type { NextFunction, Request, RequestHandler, Response } from "express";

/** Error carrying an HTTP status; anything else maps to 500. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "HttpError";
    this.status = status;
  }
}

/** Wraps an Express handler so async rejections are forwarded to `next`. */
export function asyncRoute(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/** Sends an error response without leaking stacks or internals. */
export function sendError(res: Response, error: unknown): void {
  if (res.headersSent) return;
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  res.status(500).json({ error: "Internal server error" });
}
