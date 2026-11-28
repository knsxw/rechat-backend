# REChat backend

A question-answering backend with real email/password accounts, private saved chat history, and bilingual sample answers. Guest questions are not saved. No booking, payment, or other service actions are implemented.

## Run locally

Requires Node.js **24 or newer** (uses built-in `node:sqlite`). There are no runtime npm dependencies.

```sh
cd /Users/sasori/Desktop/ReChat/website/rechat-backend
cp .env.example .env
npm start
```

The API runs at `http://127.0.0.1:3001`. In a second terminal:

```sh
cd /Users/sasori/Desktop/ReChat/website/rechat-frontend
npm ci
npm run dev
```

Open `http://localhost:5173` or `http://127.0.0.1:5173`. Vite proxies `/api` to the backend. Use `npm run dev` in the backend for automatic restarts.

## Run both with Docker

Docker Desktop / Docker Engine with Compose must be running. Keep the two repositories next to one another:

```text
website/
  rechat-backend/    # compose.yaml lives here
  rechat-frontend/
```

From this directory:

```sh
docker compose up --build -d
docker compose ps
```

Open **http://localhost:8088**. Caddy serves the compiled React app and proxies `/api/*` to the backend. The backend port is internal to Docker; SQLite is stored in the named `rechat_data` volume. Containers restart automatically and have health checks.

```sh
docker compose logs -f
docker compose down            # retains accounts and history
```

`docker compose down -v` also deletes the database volume and all accounts/chats. Do not use it when you need that data.

The Compose file is a local deployment bound to loopback HTTP. For public deployment, configure HTTPS at the ingress, set `COOKIE_SECURE=true`, set `ALLOWED_ORIGINS` to the exact HTTPS frontend origin, and adjust the ingress/network bindings. Do not expose the backend directly with `TRUST_PROXY=true`. The provided Caddy route overwrites `X-Real-IP`; only trust that private proxy.

To change the local port, set both `WEB_PORT` and `ALLOWED_ORIGINS`, for example `WEB_PORT=8090 ALLOWED_ORIGINS=http://localhost:8090,http://127.0.0.1:8090 docker compose up -d`.

## API documentation

- [Endpoint guide and examples](docs/API.md)
- [OpenAPI 3.1 specification](docs/openapi.json), importable into Postman, Swagger Editor, or other OpenAPI tools.
- Running specification: `GET /api/openapi.json` (for Docker: `http://localhost:8088/api/openapi.json`).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listener; Docker sets `0.0.0.0` |
| `PORT` | `3001` | API port |
| `DATABASE_PATH` | `./data/rechat.sqlite` | SQLite file; Docker uses `/app/data/rechat.sqlite` |
| `ALLOWED_ORIGINS` | localhost and 127.0.0.1 on port 5173 | Comma-separated exact frontend origins |
| `COOKIE_SECURE` | true in production; false otherwise | Secure cookie flag; local HTTP Compose explicitly uses false |
| `TRUST_PROXY` | false | Trust private Caddy's overwritten `X-Real-IP` for rate limiting |

## Storage and authentication

- SQLite WAL mode, foreign keys, prepared statements, schema version 1. The current schema is initialized automatically; future schema changes need explicit migrations.
- Passwords use salted scrypt (`N=32768, r=8, p=1`, 64-byte result). Plaintext passwords are never stored.
- Opaque random 256-bit session tokens; only SHA-256 token hashes are stored. Cookies are HttpOnly, SameSite=Lax, and expire after seven days. Login rotates the current session; logout revokes it.
- Each chat belongs to one account. Other accounts receive 404 for its read/write/delete routes.
- Revisions reject stale overwrites with 409. The frontend serializes saves; conflicted chats should be reopened before further editing.
- Mutations require `X-Rechat-Request: 1` and an allowlisted browser Origin. Cross-origin CORS access is not enabled. Vite/Caddy keep browser traffic same-origin.
- Request limit: 300/minute/IP. Registration/login additionally share 20 attempts/15 minutes/IP. Limits are in memory and reset on restart; a multi-instance deployment would need shared limits.
- Chat bounds: 500 conversations/account; 200 messages/conversation; 8,000 characters/message; 1 MiB request limit. Question API limit: 2,000 characters.
- Snapshot storage is user-owned conversation data, not an immutable audit log. Clients can edit submitted messages; the API does not certify message provenance.
- Email verification, password reset, and account deletion are not included in this initial backend. Emails identify accounts but are not verified. The answer provider is sample content, not an LLM/RAG integration.
- No old browser-demo accounts or history are automatically imported: those email labels were not authenticated.

## Tests

```sh
npm run check
npm test
```

Backend tests cover authentication, session revocation/expiry, password storage, ownership isolation, optimistic concurrency, persistence across restart, origin protection, validation, rate limiting, and the documentation endpoint. Frontend `npm test` starts isolated API/Vite test servers automatically, with an in-memory test database.

## Backup

Back up SQLite using its online backup facility, or stop the backend before copying the full data directory (including any WAL/SHM files). Copying only a live `.sqlite` file may lose recent writes. Store backups separately and test restoration. Never commit database files, `.env`, or session data.

Implementation references: [Node crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html), [Node SQLite](https://nodejs.org/api/sqlite.html), [Caddy routing](https://caddyserver.com/docs/caddyfile/directives/handle).
