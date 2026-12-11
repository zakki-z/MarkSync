# MarkSync

MarkSync is a university software engineering project: Markdown documents shared in workspaces and
edited by several people at once. It has accounts, workspaces with roles and invitations, private and
public documents, a safe Markdown preview, live presence and messages, real-time collaborative editing
(Yjs and CodeMirror 6) that survives disconnects and restarts, live `:::poll` blocks, and an AI agent that
writes polls from notes or audits a document. It runs at https://marksync.quantrest.com.

## Architecture

| Component | Stack | Responsibility |
| --- | --- | --- |
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4 | UI, Markdown preview, AI agent, same-origin API adapters |
| Auth | Python 3.12, FastAPI, SQLAlchemy, Argon2 | Accounts and one-hour JWTs |
| Documents | Java 21, Spring Boot 4, Flyway | Workspace documents, visibility and access rules |
| Workspaces | Java 21, Spring Boot 4, Flyway | Workspaces, Owner/Editor/Viewer roles, invitations |
| Collaboration | Bun, TypeScript, WebSockets, Yjs | Presence, messages, live editing and its storage |
| Storage | PostgreSQL 17, MongoDB 7 | PostgreSQL: one database per Java/Python service. MongoDB: live document content |
| Gateway | Nginx (Caddy for HTTPS in production) | One browser origin for pages, APIs and `/ws` |

## Quick start

You need Docker Desktop with Compose v2.

```sh
cp .env.example .env
openssl rand -hex 32   # paste into JWT_SECRET_KEY in .env
openssl rand -hex 24   # paste into POSTGRES_PASSWORD
openssl rand -hex 24   # paste into MONGO_PASSWORD
docker compose up --build
```

Then open **http://127.0.0.1:8080** and sign up. The first build takes a few minutes.

## Documentation

| Page | Read it to |
| --- | --- |
| [Features](docs/features.md) | Learn how each feature behaves, and try them step by step |
| [Development](docs/development.md) | Configure the stack, run the tests, understand the data and CI |
| [Deployment](docs/deployment.md) | Go live on AWS, release, roll back |
| [All documentation](docs/README.md) | Find the ADRs, the formal verification and other coursework evidence |
