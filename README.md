# DIU SEC API

Express + TypeScript + Prisma API for DIU SEC.

## Local development

Requires Node 22+, pnpm and PostgreSQL. Copy `.env.example` to `.env` and replace the placeholders; never commit `.env`.

```bash
pnpm install
pnpm prisma:generate
pnpm dev                 # http://localhost:4000/api/health
```

Apply migrations with `pnpm prisma migrate dev` when a database is available. The health endpoint needs no database.

`@diu-sec/contracts` is a local `file:./src/packages/contracts` dependency; `diu-sec-web` consumes the same package as a sibling repo. This keeps one validator source across the two repos.

Commands: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`.

Bootstrap repos are local only: no remote or commit is part of this bootstrap.
