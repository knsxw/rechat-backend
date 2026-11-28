import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../src/app.js";

const origin = "http://localhost:5173";
const password = "a-long-test-password-123";
async function start(t, options = {}) {
  const app = createApp({ databasePath: ":memory:", ...options });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const close = () =>
    app.listening
      ? new Promise((resolve) => app.close(resolve))
      : Promise.resolve();
  t.after(close);
  const base = `http://127.0.0.1:${app.address().port}`;
  async function request(
    path,
    { method = "GET", body, cookie, headers = {} } = {},
  ) {
    return fetch(base + "/api" + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Rechat-Request": "1",
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      ...(body !== undefined
        ? { body: typeof body === "string" ? body : JSON.stringify(body) }
        : {}),
    });
  }
  async function register(email = `${randomUUID()}@example.com`) {
    const response = await request("/auth/register", {
      method: "POST",
      body: { email, password },
    });
    assert.equal(response.status, 201);
    return {
      cookie: response.headers.get("set-cookie").split(";")[0],
      email,
      response,
    };
  }
  return { request, register, close };
}
const messages = [
  { id: 1, role: "user", text: "What is RELY?" },
  { id: 2, role: "assistant", text: "Sample response", topic: "rely" },
];

test("guest answers require no account and are never saved", async (t) => {
  const { request } = await start(t);
  const answer = await request("/answers", {
    method: "POST",
    body: { question: "RELY คืออะไร", language: "th" },
  });
  assert.equal(answer.status, 200);
  const body = await answer.json();
  assert.equal(body.topic, "rely");
  assert.equal(body.mode, "sample");
  assert.match(body.text, /บริการ/);
  assert.equal((await request("/chats")).status, 401);
  assert.deepEqual(await (await request("/auth/me")).json(), { user: null });
  const fallback = await (
    await request("/answers", {
      method: "POST",
      body: { question: "Book a ride", language: "en" },
    })
  ).json();
  assert.match(fallback.text, /confirmed pricing/);
});
test("accounts hash passwords, rotate sessions, and revoke on logout", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "rechat-auth-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "test.sqlite");
  const { request, register } = await start(t, { databasePath: file });
  const account = await register();
  assert.match(
    account.response.headers.get("set-cookie"),
    /HttpOnly; SameSite=Lax/,
  );
  const db = new DatabaseSync(file);
  const row = db.prepare("SELECT * FROM users").get();
  assert.notEqual(row.password_hash, password);
  assert.equal(row.password_hash.length, 128);
  assert.notEqual(
    db.prepare("SELECT token_hash FROM sessions").get().token_hash,
    account.cookie.split("=")[1],
  );
  db.close();
  const bad = await request("/auth/login", {
    method: "POST",
    body: { email: account.email, password: "wrong-password-123" },
  });
  assert.equal(bad.status, 401);
  const login = await request("/auth/login", {
    method: "POST",
    cookie: account.cookie,
    body: { email: account.email, password },
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.notEqual(cookie, account.cookie);
  assert.equal(
    (await request("/chats", { cookie: account.cookie })).status,
    401,
  );
  assert.equal(
    (await request("/auth/logout", { method: "POST", cookie })).status,
    204,
  );
  assert.equal((await request("/chats", { cookie })).status, 401);
});
test("chats enforce ownership, revisions, and deletion", async (t) => {
  const { request, register } = await start(t);
  const a = await register();
  const b = await register();
  const id = randomUUID();
  assert.equal(
    (
      await request(`/chats/${id}`, {
        method: "PUT",
        body: { messages, revision: 0 },
      })
    ).status,
    401,
  );
  const saved = await request(`/chats/${id}`, {
    method: "PUT",
    cookie: a.cookie,
    body: { messages, revision: 0 },
  });
  assert.equal(saved.status, 201);
  assert.equal((await saved.json()).chat.revision, 1);
  assert.equal(
    (await request(`/chats/${id}`, { cookie: b.cookie })).status,
    404,
  );
  assert.equal(
    (
      await request(`/chats/${id}`, {
        method: "PUT",
        cookie: b.cookie,
        body: { messages, revision: 0 },
      })
    ).status,
    404,
  );
  assert.equal(
    (await request(`/chats/${id}`, { method: "DELETE", cookie: b.cookie }))
      .status,
    404,
  );
  assert.equal(
    (
      await request(`/chats/${id}`, {
        method: "PUT",
        cookie: a.cookie,
        body: { messages, revision: 0 },
      })
    ).status,
    409,
  );
  const outcomes = await Promise.all(
    [1, 2].map(() =>
      request(`/chats/${id}`, {
        method: "PUT",
        cookie: a.cookie,
        body: { messages, revision: 1 },
      }),
    ),
  );
  assert.deepEqual(outcomes.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    (await (await request("/chats", { cookie: a.cookie })).json()).chats.length,
    1,
  );
  assert.equal(
    (await request(`/chats/${id}`, { method: "DELETE", cookie: a.cookie }))
      .status,
    204,
  );
  assert.equal(
    (await request(`/chats/${id}`, { cookie: a.cookie })).status,
    404,
  );
});
test("sessions and saved history survive a server restart", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "rechat-persist-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "test.sqlite");
  const first = await start(t, { databasePath });
  const a = await first.register();
  const id = randomUUID();
  await first.request(`/chats/${id}`, {
    method: "PUT",
    cookie: a.cookie,
    body: { messages, revision: 0 },
  });
  await first.close();
  const second = await start(t, { databasePath });
  const response = await second.request(`/chats/${id}`, { cookie: a.cookie });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).chat.messages, messages);
});
test("invalid bodies and cross-site mutations are rejected", async (t) => {
  const { request, register } = await start(t);
  assert.equal(
    (await request("/answers", { method: "POST", body: "{" })).status,
    400,
  );
  assert.equal(
    (
      await request("/answers", {
        method: "POST",
        body: { question: "hi", language: "fr" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request("/auth/register", {
        method: "POST",
        body: { email: "bad", password },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request("/auth/register", {
        method: "POST",
        body: { email: "ok@example.com", password: "short" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request("/auth/logout", {
        method: "POST",
        headers: { Origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("/auth/logout", {
        method: "POST",
        headers: { "X-Rechat-Request": "" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("/answers", {
        method: "POST",
        body: "{}",
        headers: { "Content-Type": "text/plain" },
      })
    ).status,
    415,
  );
  const a = await register();
  assert.equal(
    (
      await request(`/chats/${randomUUID()}`, {
        method: "PUT",
        cookie: a.cookie,
        body: {
          messages: [{ id: 1, role: "system", text: "bad" }],
          revision: 0,
        },
      })
    ).status,
    400,
  );
});
test("authentication rate limits return retry information", async (t) => {
  const { request } = await start(t, { authLimit: 1 });
  await request("/auth/login", {
    method: "POST",
    body: { email: "missing@example.com", password },
  });
  const blocked = await request("/auth/login", {
    method: "POST",
    body: { email: "missing@example.com", password },
  });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
});
test("secure cookies, duplicate registration, expired sessions, and API documentation", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "rechat-expiry-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "test.sqlite");
  const { request, register } = await start(t, {
    databasePath,
    secureCookies: true,
  });
  const a = await register();
  assert.match(a.response.headers.get("set-cookie"), /; Secure/);
  assert.equal(
    (
      await request("/auth/register", {
        method: "POST",
        body: { email: a.email, password },
      })
    ).status,
    409,
  );
  const db = new DatabaseSync(databasePath);
  db.prepare("UPDATE sessions SET expires=0").run();
  db.close();
  assert.equal((await request("/chats", { cookie: a.cookie })).status, 401);
  const spec = await (await request("/openapi.json")).json();
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(spec.paths["/chats/{id}"]);
});

test("history activity changes only when a new user message is saved", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "rechat-order-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "test.sqlite");
  const { request, register } = await start(t, { databasePath });
  const { cookie } = await register();
  const a = randomUUID(),
    b = randomUUID();
  for (const id of [a, b])
    await request(`/chats/${id}`, {
      method: "PUT",
      cookie,
      body: { messages, revision: 0 },
    });
  const db = new DatabaseSync(databasePath);
  db.prepare("UPDATE chats SET updated=? WHERE id=?").run(1000, a);
  db.prepare("UPDATE chats SET updated=? WHERE id=?").run(2000, b);
  db.close();
  const read = await (await request(`/chats/${a}`, { cookie })).json();
  assert.equal(read.chat.updated, 1000);
  let revision = 1;
  for (const snapshot of [
    messages,
    [messages[0], { ...messages[1], feedback: true }],
    [...messages, { id: 3, role: "assistant", text: "More information" }],
  ]) {
    const result = await request(`/chats/${a}`, {
      method: "PUT",
      cookie,
      body: { messages: snapshot, revision },
    });
    assert.equal(result.status, 200);
    const { chat } = await result.json();
    revision = chat.revision;
    assert.equal(chat.updated, 1000);
    assert.deepEqual(
      (await (await request("/chats", { cookie })).json()).chats.map(
        (c) => c.id,
      ),
      [b, a],
    );
  }
  const result = await request(`/chats/${a}`, {
    method: "PUT",
    cookie,
    body: {
      messages: [...messages, { id: 4, role: "user", text: "Tell me more" }],
      revision,
    },
  });
  assert.ok((await result.json()).chat.updated > 2000);
  assert.deepEqual(
    (await (await request("/chats", { cookie })).json()).chats.map((c) => c.id),
    [a, b],
  );
});
