import type { AdminActor } from "../shared/rbac.js";

declare global {
  namespace Express {
    interface Request {
      /** Populated by `requireUser` after authentication. */
      actor?: AdminActor;
    }
  }
}

export {};
