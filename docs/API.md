# REChat API v0.1.0

Base URL: `/api` on the frontend origin. Direct local API: `http://127.0.0.1:3001/api`. See [OpenAPI schema](openapi.json) for exact request/response fields.

Bodies use JSON except raw audio uploads to `/transcriptions` and empty 204 responses. Mutation requests must include `X-Rechat-Request: 1`; requests with JSON bodies also need `Content-Type: application/json`. Browsers send their Origin automatically, which must match `ALLOWED_ORIGINS`. Cookies are sent using same-origin credentials; do not store session tokens in localStorage. No CORS setup is needed when using the supplied proxies.

## Routes

| Method | Path | Account required | Result |
| --- | --- | --- | --- |
| GET | `/health` | No | API/database health and approved AI availability |
| GET | `/openapi.json` | No | OpenAPI 3.1 document |
| GET | `/auth/me` | No | `{ "user": { "id", "email" } }` or `{ "user": null }` |
| POST | `/auth/register` | No | Create account, set cookie; 201 |
| POST | `/auth/login` | No | Verify password, set cookie; 200 |
| POST | `/auth/logout` | No | Revoke current session, clear cookie; 204 |
| POST | `/answers` | No | Approved bilingual knowledge selection; 200 |
| GET | `/chats` | Yes | `{ "chats": [...] }` summaries, newest first |
| GET | `/chats/{id}` | Yes | `{ "chat": { ... } }` with messages |
| PUT | `/chats/{id}` | Yes | Create (201) or replace (200) owned snapshot |
| DELETE | `/chats/{id}` | Yes | Permanently remove owned conversation; 204 |

## Register and sign in

Both endpoints accept `{ "email": "you@example.com", "password": "at-least-12-characters" }`. Passwords must contain 12–128 characters; emails are trimmed and lowercased. Registration does not verify email ownership. Successful responses contain only the public user ID/email and set an HttpOnly session cookie. Duplicate registration returns 409; wrong credentials return 401. Seven-day sessions survive server restarts and expire without sliding renewal.

```sh
curl -i -c /tmp/rechat-cookies.txt http://127.0.0.1:3001/api/auth/register \
  -H 'Content-Type: application/json' -H 'X-Rechat-Request: 1' \
  -d '{"email":"student@example.com","password":"replace-with-a-private-password"}'
curl -b /tmp/rechat-cookies.txt http://127.0.0.1:3001/api/auth/me
```

Keep the cookie jar private; remove it after testing. Use `/auth/login` with the same request body for an existing account. Send the cookie jar to `/auth/logout` with POST and `X-Rechat-Request: 1` to revoke it.

## Ask a question (guest or signed in)

```sh
curl http://127.0.0.1:3001/api/answers \
  -H 'Content-Type: application/json' -H 'X-Rechat-Request: 1' \
  -d '{"question":"What is RELY?","language":"en"}'
```

```json
{
  "text": "RELY offers private transportation for older adults with caregiver support.",
  "topic": "rely",
  "mode": "approved",
  "status": "answer",
  "sources": [{"id":"RELY-01","title":"Service overview","url":"https://relyride.com/","text":"RELY offers private transportation for older adults with caregiver support."}]
}
```

`language` is `en` or `th`; optional `previousTopic` is `rely` or `reconnect` for follow-up context. This endpoint never persists messages, even for signed-in callers. It selects from eight approved records and never executes service actions. Returned `sources` contain approved IDs, URLs and text. `status` indicates answer, unsupported, unrelated, clarify, action, or unavailable. Ten unapproved entries never enter the model context. The frontend saves conversations separately after authentication. Voice input uses OpenAI when configured, with browser recognition as the fallback. See [transcription setup and API](TRANSCRIPTION.md).

## Save and retrieve history

Generate a UUID v4 for the conversation. PUT `/chats/{id}` with `revision: 0` to create it:

```json
{
  "revision": 0,
  "messages": [
    { "id": 1, "role": "user", "text": "What is RELY?" },
    { "id": 2, "role": "assistant", "text": "RELY provides transportation and care.", "topic": "rely", "feedback": true }
  ]
}
```

The response is `{ "chat": { "id", "title", "messages", "revision": 1, "updated" } }`. The server derives the title from the first user message (up to 65 characters). `updated` is the last new-user-message activity time in Unix milliseconds. Opening a chat, saving feedback, or completing an assistant response does not change its history position. To update, submit the latest returned revision and the full message array. Revisions increment on each successful save. 409 means another update/deletion happened: fetch the current conversation and reconcile before resubmitting; do not silently overwrite.

Message IDs must be unique positive integers within the chat. Roles are `user` or `assistant`; topic and boolean feedback are optional. All snapshots are client-submitted account data, not trusted evidence of generated answers.

List returns summaries without message bodies. GET by ID returns the complete conversation. Read, write, and delete are scoped to the current user; another user's ID returns 404. Deleting an absent chat returns 404. Up to 500 chats are returned; pagination is not included in v0.1.

## Errors

```json
{
  "error": {
    "code": "REVISION_CONFLICT",
    "message": "This conversation changed elsewhere. Reopen it before saving.",
    "requestId": "ea672f17-b224-4f41-8ec5-6acb087c7619"
  }
}
```

| Status | Codes / meaning |
| --- | --- |
| 400 | `VALIDATION_ERROR`, `INVALID_JSON` |
| 401 | `UNAUTHENTICATED`, `INVALID_CREDENTIALS` |
| 403 | `FORBIDDEN_ORIGIN` (including missing custom header) |
| 404 | `NOT_FOUND` |
| 409 | `EMAIL_IN_USE`, `REVISION_CONFLICT`, `CHAT_LIMIT` |
| 413 | `BODY_TOO_LARGE` |
| 415 | `UNSUPPORTED_MEDIA_TYPE` |
| 429 | `RATE_LIMITED`; respect `Retry-After` seconds |
| 500 | `INTERNAL_ERROR`; include request ID in a bug report |

All API responses use `Cache-Control: no-store` and include an `X-Request-Id`. Internal database details and passwords are not returned in errors.

## Voice transcription

`GET /api/transcriptions/config` reports availability. `POST /api/transcriptions?language=en` (or `th`) accepts raw audio and returns `{ "text": "..." }`. It is available to guests with size, duration, concurrency, and usage limits. See [the transcription guide](TRANSCRIPTION.md) for formats, errors, configuration, and privacy behavior.


## Account roles and caretaker answers

`POST /api/auth/register`, `POST /api/auth/login`, and `GET /api/auth/me` return `user.role` (`normal` or `caretaker`). All existing and new accounts default to `normal`. Registration rejects a non-normal role. No public role-change endpoint exists.

`POST /api/answers` resolves role from the session and database on every request. A body field claiming a different role has no effect. Guests and normal users receive only the eight approved RE entries; caretakers additionally receive enabled, unexpired official Thai elder-support entries. Government answers have `topic: "government"`; their sources include `reviewedAt` and `expiresAt` (YYYY-MM-DD). English and Thai are supported. Unknown policies, personal eligibility decisions, and application submission are not supported. Existing saved chats remain available to their owner after role revocation.

See [backend architecture and administrator instructions](BACKEND-ARCHITECTURE.md). Government knowledge is curated, not live web search; it must be reviewed before its expiry date.
