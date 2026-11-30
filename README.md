# DIU SEC API

Express + TypeScript API for the DIU Software Engineering Club platform. It provides auth, public content, admin mutations, certificate/PDF generation and audit logging for the `diu-sec-web` SPA.

> **Status:** active backend for the React rewrite. `diu-sec` is the original Next.js reference app kept for behavior/parity checks during cutover.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node 22+, Express 5, TypeScript 5 |
| Database | PostgreSQL + Prisma 6 |
| Validation | Zod 3 via shared `@diu-sec/contracts` |
| Auth | Google OAuth (`@diu.edu.bd` only), signed app session cookie |
| PDFs/QR | `pdf-lib`, `qrcode` |
| Tests | Vitest |

## Project Structure

```text
diu-sec-api/
├── prisma/
│   ├── schema.prisma        # Prisma 6 data model
│   ├── migrations/          # SQL migrations
│   ├── sql/                 # raw SQL (append-only audit trigger etc.)
│   └── seed.ts              # bootstrap/demo seed
├── src/
│   ├── app.ts               # Express app, JSON/static/error middleware, route mount
│   ├── server.ts            # listens on PORT (default 4000)
│   ├── config/env.ts        # required env loading
│   ├── features/            # domain routers/services/queries
│   ├── packages/contracts/  # local shared validators/schemas package
│   └── shared/              # auth, db, audit, RBAC, rate limit, storage
├── tests/                   # Vitest tests
└── .env.example
```

## Local Development

Requirements: Node 22+, pnpm, PostgreSQL.

```bash
pnpm install
cp .env.example .env         # fill values; never commit .env
pnpm prisma:generate
pnpm dev                     # http://localhost:4000/api/health
```

With a database available:

```bash
pnpm prisma migrate dev
BOOTSTRAP_ONLY=true pnpm prisma:seed   # admin + 5 wings only
# or: SEED_DEMO=true pnpm prisma:seed  # local/demo content
```

`@diu-sec/contracts` is a local `file:./src/packages/contracts` dependency. The API `prepare` script compiles it; `diu-sec-web` consumes the same package from this repo to keep validators identical across apps.

## Environment Variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string. |
| `AUTH_SECRET` | Secret for signing session/state cookies. Generate with `openssl rand -base64 32`. |
| `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` | Google OAuth credentials. Redirect URI: `${PUBLIC_SITE_URL}/api/auth/callback`. |
| `PUBLIC_SITE_URL` | Public API/web origin, no trailing slash. Used for OAuth callback, certificate QR links and generated URLs. |
| `SUPER_ADMIN_EMAIL` | Seeded/bootstrap super-admin email. Must be a real `@diu.edu.bd` account. |
| `SEED_DEMO` | `true` adds demo content. Keep `false` in production. |
| `BOOTSTRAP_ONLY` | `true` or default non-demo seed creates only admin + 5 wings. |

## Commands

| Command | Purpose |
|---|---|
| `pnpm dev` | Watch server with `tsx` |
| `pnpm build` | TypeScript build to `dist/` |
| `pnpm start` | Run compiled server |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | `tsc -p tsconfig.check.json` (includes tests) |
| `pnpm test` | Vitest |
| `pnpm prisma:generate` | Generate Prisma client |
| `pnpm prisma:seed` | Run `prisma/seed.ts` |

## API Notes

- Health: `GET /api/health` returns `{ "status": "ok" }` and needs no DB.
- Uploads are served from `/uploads` and stored in the local uploads directory; keep it persistent and single-instance.
- Auth is restricted to verified `@diu.edu.bd` Google accounts; RBAC and audit are enforced server-side on every mutation.
- Rate limiting uses shared Postgres buckets. Run behind a reverse proxy that **overwrites** `x-forwarded-for` with the real client IP.
- Audit logs are append-only; DB triggers block update/delete/truncate.

## Deployment Notes

Production setup is single-instance and self-hosted for now. Run `prisma migrate deploy`, build, and start `node dist/server.js` (or `pnpm start`) behind TLS. Do not use Vercel/serverless until shared storage and shared cache invalidation are implemented.

See `diu-sec/docs/deployment.md` for the current rehearsal/cutover notes and operator checklist.