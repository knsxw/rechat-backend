# REChat Backend

Backend API for **REChat**, a Thai/English question-answering assistant for RE senior services. It provides email/password accounts, cookie-based sessions, private chat history, and approved Thai/English answers selected by OpenAI.

[Frontend repository](https://github.com/knsxw/rechat-frontend) · [API guide](docs/API.md) · [OpenAPI specification](docs/openapi.json) · [VM deployment guide](docs/VM-DEPLOYMENT.md)

## Features

- Guest question-answering without saving conversations.
- Account registration, login, session lookup, and logout.
- Persistent chat history with account ownership checks.
- Conversation retrieval, deletion, and revision checks to prevent stale overwrites.
- Thai and English answers from eight approved RELY knowledge entries.
- Request validation, rate limits, health checks, and Docker deployment.

**Current scope:** OpenAI selects relevant approved knowledge IDs; the server renders only approved wording. Ten unapproved entries remain excluded. The API does not perform bookings, payments, or other service actions. Optional OpenAI transcription supports Thai/English microphone recordings. Browser speech recognition remains the fallback when no key is configured. Email verification, password reset, and account deletion are not implemented yet.

## Technology

| Component | Implementation |
| --- | --- |
| Runtime | Node.js 24+ with JavaScript ES modules |
| HTTP server | Built-in `node:http` |
| Database | SQLite through `node:sqlite`, with WAL enabled |
| Password hashing | Salted scrypt through `node:crypto` |
| Sessions | Opaque cookie tokens; token hashes stored in SQLite |
| Testing | Node.js built-in test runner |
| Deployment | Docker Compose and Caddy reverse proxy |

There are no third-party npm runtime dependencies. Audio decoding requires FFmpeg, which is included in Docker. Sample chat answers need no API key; optional OpenAI voice transcription does. See [transcription setup](docs/TRANSCRIPTION.md).

## Quick start

Install **Node.js 24 or newer**, then clone the repository:

```sh
git clone https://github.com/knsxw/rechat-backend.git
cd rechat-backend
cp .env.example .env
npm start
```

The server starts at `http://127.0.0.1:3001`. Database tables and the local `data/` directory are created automatically.

Verify the API:

```sh
curl http://127.0.0.1:3001/api/health
```

```json
{"status":"ok","answerMode":"approved-ai"}
```

Use `npm run dev` for automatic server restarts during development.

## Voice transcription

See [OpenAI transcription setup](docs/TRANSCRIPTION.md) to configure the backend API key and daily audio allowance. Keep keys out of the frontend and Git.

## Configuration

Copy [.env.example](.env.example) to `.env` for local development. The `start` and `dev` scripts load it automatically.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | Empty | Enables OpenAI transcription when set |
| `TRANSCRIPTION_DAILY_SECONDS` | `3600` | Installation-wide decoded audio allowance per UTC day |
| `HOST` | `127.0.0.1` | Bind address; Docker uses `0.0.0.0` |
| `PORT` | `3001` | API listener port |
| `DATABASE_PATH` | `./data/rechat.sqlite` | Persistent SQLite file |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated frontend origins, including scheme and port |
| `COOKIE_SECURE` | `true` when `NODE_ENV=production`, otherwise `false` | Restrict session cookies to HTTPS; explicit values override the default |
| `TRUST_PROXY` | `false` | Use the trusted proxy's `X-Real-IP` header for rate limiting |

Use `COOKIE_SECURE=true` for HTTPS deployment. Enable `TRUST_PROXY` only behind a trusted proxy that overwrites `X-Real-IP`; do not expose that backend directly to the internet. Environment files and database files are excluded from Git.

## API overview

All paths below include the `/api` prefix.

| Method | Endpoint | Authentication | Purpose |
| --- | --- | --- | --- |
| GET | `/api/health` | Public | API and database health |
| GET | `/api/openapi.json` | Public | OpenAPI 3.1 specification |
| GET | `/api/auth/me` | Public | Current user, or `null` for a guest |
| POST | `/api/auth/register` | Public | Create an account and session |
| POST | `/api/auth/login` | Public | Sign in |
| POST | `/api/auth/logout` | Public | Revoke the current session |
| POST | `/api/answers` | Public | Select approved knowledge without saving the question |
| GET | `/api/chats` | Required | List owned conversation summaries |
| GET | `/api/chats/{id}` | Required | Read an owned conversation |
| PUT | `/api/chats/{id}` | Required | Create or update an owned conversation |
| DELETE | `/api/chats/{id}` | Required | Delete an owned conversation |

Mutation requests require `X-Rechat-Request: 1`. Requests containing a body must use `Content-Type: application/json`. If an `Origin` header is supplied, it must match an allowed frontend origin. Cross-origin CORS access is not enabled; use the frontend's Vite proxy locally and Caddy in deployment.

Example guest question:

```sh
curl http://127.0.0.1:3001/api/answers \
  -H 'Content-Type: application/json' \
  -H 'X-Rechat-Request: 1' \
  -d '{"question":"What is RELY?","language":"en"}'
```

Use `"language":"th"` for Thai. See the [API guide](docs/API.md) for authentication examples, message schemas, revision handling, and error responses. Import [docs/openapi.json](docs/openapi.json) into an OpenAPI-compatible tool to explore the contract.

## Run with the frontend

Keep both repositories in the same parent directory:

```text
rechat/
├── rechat-backend/
└── rechat-frontend/
```

If the backend is already cloned, run from its parent directory:

```sh
git clone https://github.com/knsxw/rechat-frontend.git
cd rechat-frontend
npm ci
npm run dev
```

Keep the backend running in a separate terminal. Open `http://localhost:5173`; Vite forwards `/api` requests to `http://127.0.0.1:3001`. See the [frontend README](https://github.com/knsxw/rechat-frontend#readme) for UI and microphone setup.

## Docker

### Local full stack

With Docker Engine/Desktop and Docker Compose installed, and both repositories checked out as siblings, run from the backend directory:

```sh
docker compose up --build -d
docker compose ps
```

Open **http://localhost:8088**. The frontend container serves the built app through Caddy and proxies API requests to the backend. The backend port is internal to Docker, and SQLite persists in the Compose-managed `rechat_data` volume.

```sh
docker compose logs -f
docker compose down
```

Normal shutdown retains accounts and history. **`docker compose down -v` deletes the database volume.**

To change the local port, also update the allowed origins:

```sh
WEB_PORT=8090 \
ALLOWED_ORIGINS=http://localhost:8090,http://127.0.0.1:8090 \
docker compose up -d
```

### VM behind an existing Caddy proxy

[compose.vm.yaml](compose.vm.yaml) is a separate configuration for `https://rechat.ksx.app`. It expects an existing Docker network named `web`, publishes no host ports, and enables secure cookies. The existing edge Caddy routes API and frontend traffic using [deploy/rechat.caddy](deploy/rechat.caddy).

```sh
docker compose -f compose.vm.yaml up --build -d --wait
```

Use this file on its own; do not merge it with the local `compose.yaml`. Follow the [VM deployment guide](docs/VM-DEPLOYMENT.md) for DNS, upload, proxy configuration, verification, and rollback. For another domain, update both the Caddy site address and `ALLOWED_ORIGINS` in the VM configuration.

## Development and tests

Install FFmpeg before running audio integration tests (`brew install ffmpeg` on macOS). Tests mock OpenAI and do not make paid provider calls.

| Command | Purpose |
| --- | --- |
| `npm start` | Start the API |
| `npm run dev` | Start with file watching |
| `npm run check` | Check server JavaScript syntax |
| `npm test` | Run backend integration tests |

```sh
npm run check
npm test
```

Tests use isolated databases and cover password storage, session rotation/revocation/expiry, ownership isolation, concurrent saves, restart persistence, validation, origin protection, rate limiting, and the documentation endpoint. The frontend repository has separate browser integration tests that start an isolated backend.

## Project structure

```text
src/
  server.js              Environment configuration and server lifecycle
  app.js                 HTTP routes, authentication, validation, and SQLite storage
  ai-answers.js          Restricted AI knowledge selection
  knowledge.js           Approved-only catalog and source mapping
  transcription.js       Audio validation, conversion, and OpenAI calls
tests/
  api.test.js            Backend integration tests
docs/
  API.md                 Endpoint guide and examples
  openapi.json           OpenAPI 3.1 specification
  VM-DEPLOYMENT.md        Deployment instructions
deploy/
  rechat.caddy           Site block for the existing edge proxy
.env.example             Local environment template
Dockerfile               Backend container image
compose.yaml             Local full-stack deployment
compose.vm.yaml          Deployment behind an existing Caddy proxy
```

## Storage, limits, and operational notes

- Passwords use salted scrypt (`N=32768`, `r=8`, `p=1`). Plaintext passwords are not stored.
- Sessions use random 256-bit tokens; only SHA-256 hashes are stored. Cookies are HttpOnly, SameSite=Lax, and expire after seven days. Login rotates the current session; logout revokes it.
- Chat access is scoped to the signed-in account. Revision mismatches return HTTP 409 rather than overwriting newer data.
- Limits: 300 requests/minute/IP; registration and login share 20 attempts/15 minutes/IP. These limits are in memory and reset on restart.
- Storage bounds: 500 conversations/account, 200 messages/conversation, 8,000 characters/message, and 1 MiB/request. Questions are limited to 2,000 characters.
- Saved messages are client-submitted conversation snapshots, not an immutable audit log. Guest questions are not persisted by `/api/answers`.
- SQLite schema version 1 is initialized automatically. Future schema changes need explicit migrations. Multiple API instances would also require a shared rate-limit strategy and a storage design appropriate for that deployment.
- Old browser-demo accounts and history are not imported because their email labels were not authenticated.

Back up SQLite using its online backup facility, or stop the backend before copying the full data directory, including any WAL/SHM files. Copying only a live `.sqlite` file can omit recent writes. Keep backups outside the deployment and verify restoration.

## Approved AI answers

Uses `OPENAI_API_KEY` and `OPENAI_ANSWER_MODEL` (default `gpt-6.2-sol`). `ANSWER_DAILY_REQUESTS` defaults to 500; set 0 to stop requests. The daily count persists in SQLite and includes failed attempts; it is not a dollar budget. Up to two concurrent requests and 20 per 10 minutes per IP. Timeout: 35 seconds. No live browsing or action tools. Questions and the eight approved answer texts are sent to OpenAI with `store:false`; this does not override provider retention policies. Chat history is not sent to the model; only the prior service topic is a context hint.

Review `knowledge/review/RELY-Knowledge-Review.html`. Only records with `review_status=approved`, `approved=true`, and `runtime_enabled=true` enter the runtime catalog. Raw excerpts, review notes, and all ten disabled records are excluded. The model selects IDs; user-visible factual text and URLs come exclusively from approved records. It may still misclassify a question or select an irrelevant approved fact; this is not a general-purpose generative assistant. Provider failures never fall back to old sample content.
