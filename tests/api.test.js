import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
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
        ? {
            body:
              Buffer.isBuffer(body) || typeof body === "string"
                ? body
                : JSON.stringify(body),
          }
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
  assert.equal(body.status, "unavailable");
  assert.equal(body.mode, "approved");
  assert.match(body.text, /บริการ/);
  assert.equal((await request("/chats")).status, 401);
  assert.deepEqual(await (await request("/auth/me")).json(), { user: null });
  const fallback = await (
    await request("/answers", {
      method: "POST",
      body: { question: "Book a ride", language: "en" },
    })
  ).json();
  assert.match(fallback.text, /temporarily unavailable/);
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

function wavFixture(seconds = 0.25) {
  const pcm = Buffer.alloc(Math.floor(seconds * 16000) * 2);
  for (let i = 0; i < pcm.length / 2; i++)
    pcm.writeInt16LE(
      Math.round(Math.sin((i / 16000) * 440 * Math.PI * 2) * 1000),
      i * 2,
    );
  const h = Buffer.alloc(44);
  h.write("RIFF");
  h.writeUInt32LE(pcm.length + 36, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
test("transcription configuration stays safe when no API key is set", async (t) => {
  const { request } = await start(t);
  const config = await (await request("/transcriptions/config")).json();
  assert.equal(config.enabled, false);
  assert.equal(config.provider, "browser");
  assert.equal(
    (await request("/transcriptions?language=en", { method: "POST" })).status,
    503,
  );
});
test("audio is decoded, bounded, forwarded to OpenAI and not stored as a chat", async (t) => {
  let calls = 0;
  const { request } = await start(t, {
    openaiApiKey: "test-secret",
    transcriptionDailySeconds: 1,
    transcriptionFetch: async (url, options) => {
      calls++;
      assert.equal(url, "https://api.openai.com/v1/audio/transcriptions");
      assert.equal(options.headers.Authorization, "Bearer test-secret");
      assert.equal(options.body.get("model"), "gpt-transcribe");
      assert.equal(options.body.get("languages[]"), "th");
      assert.equal(options.body.get("file").type, "audio/wav");
      return new Response(JSON.stringify({ text: "RELY คืออะไร" }), {
        status: 200,
      });
    },
  });
  const config = await (await request("/transcriptions/config")).json();
  assert.equal(config.enabled, true);
  assert.ok(!JSON.stringify(config).includes("test-secret"));
  const sendAudio = (audio = wavFixture(), extra = {}) =>
    request("/transcriptions?language=th", {
      method: "POST",
      headers: { "Content-Type": "audio/wav", ...extra },
      body: audio,
    });
  const success = await sendAudio();
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { text: "RELY คืออะไร" });
  assert.equal((await sendAudio()).status, 429);
  assert.equal(calls, 1);
  assert.equal(
    (await sendAudio(wavFixture(), { Origin: "https://evil.example" })).status,
    403,
  );
  assert.equal((await sendAudio(Buffer.from("not audio"))).status, 422);
  assert.equal((await sendAudio(wavFixture(61))).status, 413);
});
test("OpenAI errors are sanitized and blank speech is rejected", async () => {
  const { transcribeAudio } = await import("../src/transcription.js");
  const base = {
    wav: wavFixture(),
    language: "en",
    apiKey: "never-leak",
    signal: new AbortController().signal,
  };
  await assert.rejects(
    () =>
      transcribeAudio({
        ...base,
        fetchImpl: async () =>
          new Response("secret upstream details", { status: 401 }),
      }),
    (e) => e.status === 502 && !e.message.includes("secret"),
  );
  await assert.rejects(
    () =>
      transcribeAudio({
        ...base,
        fetchImpl: async () => new Response(JSON.stringify({ text: " " })),
      }),
    (e) => e.code === "NO_SPEECH",
  );
  await assert.rejects(
    () =>
      transcribeAudio({
        ...base,
        fetchImpl: async () => {
          throw new Error("secret transport error");
        },
      }),
    (e) => e.status === 503 && !e.message.includes("secret"),
  );
});

test("browser WebM and fragmented MP4 recordings decode without disk storage", async () => {
  const { normalizeAudio } = await import("../src/transcription.js");
  for (const codec of [
    ["-c:a", "libopus", "-f", "webm"],
    ["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"],
  ]) {
    const encoded = spawnSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        ...codec,
        "pipe:1",
      ],
      { input: wavFixture(), maxBuffer: 1024 * 1024 },
    );
    assert.equal(encoded.status, 0);
    const decoded = await normalizeAudio(
      encoded.stdout,
      new AbortController().signal,
    );
    assert.ok(decoded.duration >= 0.2 && decoded.duration < 0.5);
    assert.equal(decoded.wav.subarray(0, 4).toString(), "RIFF");
  }
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => normalizeAudio(wavFixture(), controller.signal),
    (error) => error.code === "CANCELLED",
  );
});

test("saved source references are canonical and exclude disabled knowledge", async t => {
  const {request,register}=await start(t);
  const {cookie}=await register();
  const id=randomUUID();
  const response=await request(`/chats/${id}`,{method:"PUT",cookie,body:{revision:0,messages:[{id:1,role:"user",text:"What is RELY?"},{id:2,role:"assistant",text:"Approved answer",sources:[{id:"RELY-01",url:"https://evil.example",text:"Fake price"},{id:"RELY-10"}]}]}});
  assert.equal(response.status,201);
  const result=await (await request(`/chats/${id}`,{cookie})).json();
  assert.equal(result.chat.messages[1].sources.length,1);
  assert.equal(result.chat.messages[1].sources[0].url,"https://relyride.com/");
  assert.doesNotMatch(result.chat.messages[1].sources[0].text,/Fake/);
});

 test("roles migrate safely, cannot be self-assigned, and update existing sessions", async t => {
  const dir=mkdtempSync(join(tmpdir(),"rechat-roles-")); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,"db.sqlite");
  const legacy=new DatabaseSync(path);
  legacy.exec("CREATE TABLE users (id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,salt TEXT NOT NULL,password_hash TEXT NOT NULL,created INTEGER NOT NULL); INSERT INTO users VALUES ('legacy','legacy@example.com','salt','hash',1); PRAGMA user_version=1;"); legacy.close();
  let observed=[];
  const {request,register}=await start(t,{databasePath:path,openaiApiKey:"test",answerFetch:async(url,init)=>{
   observed=JSON.parse(JSON.parse(init.body).input).catalog.map(e=>e.id);
   return {ok:true,json:async()=>({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify({status:"answer",ids:["GOV-01"]})}]}]})};
  }});
  const db=new DatabaseSync(path); t.after(()=>db.close());
  assert.equal(db.prepare("SELECT role FROM users WHERE id='legacy'").get().role,"normal");
  const rejected=await request("/auth/register",{method:"POST",body:{email:"spoof@example.com",password,role:"caretaker"}});assert.equal(rejected.status,400);
  const account=await register();assert.equal((await account.response.json()).user.role,"normal");
  const ask=cookie=>request("/answers",{method:"POST",cookie,body:{question:"elderly allowance",language:"en",role:"caretaker"}});
  for(const cookie of [undefined,account.cookie]) { const response=await ask(cookie); assert.equal((await response.json()).status,"unsupported"); assert.ok(!observed.includes("GOV-01")); }
  const cli=role=>spawnSync(process.execPath,["scripts/set-role.js",account.email,role],{env:{...process.env,DATABASE_PATH:path},encoding:"utf8"});
  assert.equal(cli("caretaker").status,0);
  assert.equal((await (await request("/auth/me",{cookie:account.cookie})).json()).user.role,"caretaker");
  const answer=await (await ask(account.cookie)).json();assert.equal(answer.status,"answer");assert.equal(answer.topic,"government");assert.equal(answer.sources[0].reviewedAt,"2026-12-02");
  assert.equal(cli("normal").status,0);assert.equal((await (await ask(account.cookie)).json()).status,"unsupported");
 });
