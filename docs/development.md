# Development

## Prerequisites

Docker Desktop (or Docker Engine) with Compose v2 is enough to run everything. To run tests outside
containers you also need Bun **1.3.14**, Node.js 20.9+, Python **3.12** with `uv`, and Java **21** (Maven
comes with the repository wrapper).

## Running the stack

```sh
cp .env.example .env
openssl rand -hex 32   # paste into JWT_SECRET_KEY in .env
openssl rand -hex 24   # paste into POSTGRES_PASSWORD
openssl rand -hex 24   # paste into MONGO_PASSWORD
docker compose up --build
```

Open **http://127.0.0.1:8080** once the services have started; the first build takes several minutes.
`docker compose ps` and `docker compose logs --tail=50` show progress. Only Nginx publishes a host port.

`docker compose up` also loads `compose.override.yaml`: the frontend and the collaboration service run
from your source with live reload. To run the production images instead (standalone Next.js build, no
source mounts, non-root users), use only the base file: `docker compose -f compose.yaml up --build -d`.

If port 8080 is taken, set `PORT=18080` and `APP_ORIGINS=http://127.0.0.1:18080` in `.env`.

**Frontend on its own:** copy `frontend/env.sample` to `frontend/.env.local`, start the backend with
Compose, then run `bun install --frozen-lockfile && bun run dev` in `frontend`. Presence and editing need
Nginx's `/ws` route, so Compose is the supported setup.

## Configuration

Never commit `.env` or other secrets, and keep the same secrets across restarts.

| Variable | Configuration |
| --- | --- |
| `JWT_SECRET_KEY` | Required, at least 32 characters; shared by Auth, Documents and Workspaces |
| `POSTGRES_PASSWORD` | Required; hex avoids URL-encoding problems. Changing it does not change an existing database role |
| `MONGO_PASSWORD` | Required; password of the MongoDB `marksync` user (hex) |
| `AUTH_RATE_LIMIT` | Optional, Nginx: sign-up and login attempts per client IP, default `10r/m` with a burst of 10 |
| `PORT` | Optional gateway port, default `8080` |
| `APP_ORIGINS` | Comma-separated allowed browser origins; default `http://127.0.0.1:8080,http://localhost:8080` |
| `COOKIE_SECURE` | `false` for local HTTP; `true` behind HTTPS |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional, frontend server only: enables the AI agent |
| `INVITATION_TTL` | Optional, Workspace Service: how long an invitation can be accepted, default `7d` |
| `REVALIDATE_INTERVAL_MS` | Optional, Collaboration service: how often memberships are checked again, `10000` in Compose |
| `CORS_ORIGINS` | Allowed origins when calling FastAPI directly in development |

Compose sets the internal service addresses itself: `AUTH_SERVICE_URL`, `DOCUMENT_SERVICE_URL`,
`WORKSPACE_SERVICE_URL`, `COLLABORATION_SERVICE_URL`, `MONGODB_URL`/`MONGODB_DATABASE`, `DATABASE_URL`
(Auth) and `SPRING_DATASOURCE_*` (Documents and Workspaces).

## Requests and security

Browser traffic goes through Nginx, so pages, APIs and `/ws` share one origin. `/auth` is a Next.js page,
and `/api/auth/*` is a Next.js adapter for FastAPI's internal `/auth/*`. Document requests are forwarded
to the Document Service; only `GET /api/documents/{id}` is open to anonymous visitors. `/ws` goes straight
to Bun. The Workspace Service (port 8083) is reached only by the other services.

The JWT lives in a host-only, HttpOnly, SameSite=Lax cookie, never in browser storage or a WebSocket URL.
Next.js checks it before serving `/documents` and proxying requests, and Spring checks the signature and
expiry again, deriving the caller from the token rather than the request body. Mutating requests and
WebSocket upgrades need an allowed Origin. Logout clears the cookie; tokens expire after one hour and are
not revoked on the server. Nginx adds security headers (`nosniff`, no framing, a strict referrer policy)
and hides versions. HTTPS is handled by Caddy in production ([Deployment](deployment.md)).

The AI agent runs inside the frontend (`/api/ai/agent`). `backend/ai-service` and
`backend/notification-service` are unused skeletons that Compose does not start.

## Data and migrations

`postgres_data` holds the three PostgreSQL databases (`marksync_auth`, `marksync_documents`,
`marksync_workspaces`) and `mongo_data` the Yjs state of documents. `docker compose down` keeps them;
`docker compose down -v` deletes them.

- **Auth** creates missing tables without touching existing rows, and adds and backfills
  `users.username` on older databases.
- **Documents** use Flyway (`V1`–`V5`); Hibernate only validates. `V3__BackfillDocumentWorkspaces` moves
  older documents into their author's "Personal" workspace through the Workspace Service, so the Document
  Service needs it reachable when starting against such a database (Compose restarts it until it is).
- **Workspaces** use Flyway (`V1`, `V2`). User ids are plain strings without foreign keys, because users
  live in the Auth database. One pending invitation per workspace and user is enforced by a unique
  constraint over (workspace, user, `pending_marker`), which is `TRUE` only while pending.

Two things only happen when a volume is first created. On an older volume, either run
`docker compose down -v` (deletes all data) or create them once by hand:

```sh
# the workspaces database
docker compose exec postgres psql -U marksync -d postgres -c "CREATE DATABASE marksync_workspaces;"
# the MongoDB user, with the password from .env
docker compose exec mongo mongosh --quiet --eval 'db.getSiblingDB("admin").createUser({user: "marksync", pwd: "<MONGO_PASSWORD>", roles: ["root"]})'
docker compose up -d
```

## Tests

| Part | Commands (from its folder) |
| --- | --- |
| Frontend | `bun install --frozen-lockfile`, then `bun run lint`, `typecheck`, `format:check`, `build`; for browser tests `bun x playwright install --with-deps chromium` and `bun run test:e2e` |
| Auth | `uv sync --locked --group dev --python 3.12`, then `uv run ruff check .`, `uv run ruff format --check .`, `uv run mypy .`, `uv run pytest` |
| Documents, Workspaces | `./mvnw -B verify` (H2 runs the real Flyway migrations) |
| Collaboration | `bun install --frozen-lockfile`, then `bun run typecheck`, `bun run format:check`, `bun test` |

- **Chaos test:** `bun test tests/chaos.test.ts` in the collaboration service simulates three clients with
  random edits and delayed, reordered and dropped updates (`fast-check`), and checks they all converge.
- **MongoDB:** the collaboration storage tests also run against a real MongoDB when `MONGODB_URL` is set,
  for example `docker run -d -p 127.0.0.1:27018:27017 mongo:7` and
  `MONGODB_URL=mongodb://127.0.0.1:27018 bun test`.
- **Integration**, with Compose running, from the repository root:

  ```sh
  python3 scripts/verify-persistence.py
  cd frontend && bun x playwright test --config playwright.integration.config.ts
  ```

  The persistence check creates a test account and document, restarts PostgreSQL, Auth and Documents,
  and checks the content survived. Playwright covers sign-up and login, private documents, the safe
  preview, presence and messages between two accounts, revoked access, CSRF protection and logout. Set
  `E2E_BASE_URL` for another gateway address.

## CI

`.github/workflows/ci.yml` runs on pull requests and pushes to `main`: the frontend, Auth, Java and
Collaboration checks above; Terraform format, validation and tests; `ansible-lint` and ShellCheck;
`actionlint` on the workflows; and a Compose integration run including PostgreSQL restarts. Lockfiles are
enforced. Failed integration runs upload Playwright traces, which can contain session data, so treat them
as sensitive.

When CI passes on `main`, `cd.yml` deploys; see [Deployment](deployment.md). CodeRabbit, if installed on
the repository, reviews pull requests with its default settings.
