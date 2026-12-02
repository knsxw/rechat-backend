# REChat backend architecture — 2 December 2026

## Request flow

1. Browser sends HTTPS requests through the existing Docker Caddy reverse proxy. Caddy routes `/api/*` to the Node.js API and other requests to the React frontend container.
2. The API validates origin, input, request limits and the HttpOnly session cookie. SQLite stores hashed sessions, scrypt password hashes, account roles, private chat history and daily usage counters.
3. The answer endpoint reads the user's role from SQLite on each request. Guests and Normal users get the eight approved RE entries. Caretakers get those same entries plus three verified Thai government elder-support entries. The ten disabled RE entries remain excluded.
4. Government entries must be enabled, link to an official HTTPS `.go.th` source, and be within their review window. The initial records were reviewed on 2026-12-02 and expire on 2027-03-02. There is no runtime web browsing.
5. OpenAI receives only the question, optional topic hint and permitted catalog. GPT-6.2 Sol returns a structured status and knowledge IDs. The API validates every selected ID against that request's catalog and renders canonical bilingual text and source links. Model-written prose is never displayed.
6. Unknown facts, unsupported policies and actions receive fixed fallback responses. The assistant cannot determine personal eligibility, submit applications, book services or make payments.
7. The separate audio endpoint decodes a bounded recording with FFmpeg and sends it to OpenAI transcription. The user reviews the transcript before submitting a question. Audio is not permanently stored.

## Roles and administration

| Capability | Guest | Normal | Caretaker |
|---|---|---|---|
| Approved RE questions and microphone | Yes | Yes | Yes |
| Save private chat history | No | Yes | Yes |
| Verified Thai elder-support questions | No | No | Yes |
| Assign roles through website | No | No | No |

All existing and new accounts default to Normal. Role assignment requires host access; there is no third application role and no public promotion API. Register the account first, then use:

```sh
# Local (DATABASE_PATH from .env, or ./data/rechat.sqlite)
node --env-file-if-exists=.env scripts/set-role.js user@example.com caretaker
# Revoke
node --env-file-if-exists=.env scripts/set-role.js user@example.com normal
# Production container, after deployment
 docker exec rechat-backend-1 node scripts/set-role.js user@example.com caretaker
```

Role changes apply to the next API request. Reload the page to update the displayed role. Revocation prevents new government answers but does not erase previously saved conversations. Do not share server access with ordinary users.

## Data model

- `users`: id, email, salt, password_hash, created, **role** constrained to normal/caretaker.
- `sessions`: token_hash, user_id, expires; role is read from users, not cached in a token.
- `chats`: id, user_id, title, messages JSON, revision, updated; ownership and revision checks remain enforced.
- `answer_usage`, `transcription_usage`: persisted daily usage limits.
- SQLite schema version 2 adds role with default normal; existing users/chats remain intact.
- RE catalog: `knowledge/rely-knowledge.draft.json`, existing approval flags unchanged.
- Government catalog: `knowledge/thai-elder-support.json`, reviewed bilingual excerpts with official URLs and expiry dates.

## Initial government coverage and maintenance

Rates and contact authorities: [Department of Older Persons](https://www.dop.go.th/th/faq/view=967).
Bangkok-specific application channels: [Bangkok official service guide](https://gov.bangkok.go.th/ServiceDetail?id=8386002e-d892-4975-ad48-7f06332310a8).

This is a deliberately limited initial catalog, not comprehensive coverage of Thai policies. Maintainers must check official sources, correct both languages and record a new review date and expiry before extending the review window. Expired entries fail closed; dates are not automatically renewed.
