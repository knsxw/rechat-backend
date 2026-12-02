import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  randomBytes,
  randomUUID,
  createHash,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { answerWithAI } from "./ai-answers.js";
import { knowledgeSources } from "./knowledge.js";
import {
  readAudio,
  normalizeAudio,
  transcribeAudio,
  TranscriptionError,
} from "./transcription.js";

const derive = promisify(scrypt);
const hashToken = (token) => createHash("sha256").update(token).digest("hex");
const SESSION_MS = 7 * 86400000;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code, message) => {
  throw new ApiError(status, code, message);
};
function check(condition, message) {
  if (!condition) fail(400, "VALIDATION_ERROR", message);
}
function object(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}
function validateMessages(messages, role) {
  check(
    Array.isArray(messages) && messages.length > 0 && messages.length <= 200,
    "Provide 1–200 messages.",
  );
  const ids = new Set();
  return messages.map((m) => {
    check(
      object(m) && Number.isSafeInteger(m.id) && m.id > 0 && !ids.has(m.id),
      "Message IDs must be unique positive integers.",
    );
    ids.add(m.id);
    check(["user", "assistant"].includes(m.role), "Invalid message role.");
    check(
      typeof m.text === "string" &&
        m.text.trim().length > 0 &&
        m.text.length <= 8000,
      "Message text must contain 1–8000 characters.",
    );
    check(
      m.topic === undefined || ["rely", "reconnect", "government"].includes(m.topic),
      "Invalid topic.",
    );
    check(
      m.feedback === undefined || typeof m.feedback === "boolean",
      "Invalid feedback.",
    );
    return {
      id: m.id,
      role: m.role,
      text: m.text,
      ...(m.topic ? { topic: m.topic } : {}),
      ...(Array.isArray(m.sources) ? {sources: knowledgeSources(m.sources.slice(0,4).map(s => s?.id), /[ก-๙]/.test(m.text) ? "th" : "en", role)} : {}),
      ...(m.feedback !== undefined ? { feedback: m.feedback } : {}),
    };
  });
}
async function readJson(req) {
  if (!req.headers["content-type"]?.startsWith("application/json"))
    fail(415, "UNSUPPORTED_MEDIA_TYPE", "Use application/json.");
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024)
      fail(413, "BODY_TOO_LARGE", "Request exceeds 1 MiB.");
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString());
    check(object(result), "Expected a JSON object.");
    return result;
  } catch (error) {
    if (error instanceof ApiError || error instanceof TranscriptionError)
      throw error;
    fail(400, "INVALID_JSON", "Invalid JSON body.");
  }
}

export function createApp({
  databasePath = "./data/rechat.sqlite",
  origins = ["http://localhost:5173", "http://127.0.0.1:5173"],
  secureCookies = false,
  trustProxy = false,
  authLimit = 20,
  requestLimit = 300,
  openaiApiKey = "",
  transcriptionDailySeconds = 3600,
  transcriptionFetch = fetch,
  answerFetch = fetch,
  answerModel = "gpt-6.2-sol",
  answerDailyRequests = 500,
} = {}) {
  if (databasePath !== ":memory:")
    mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
    CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, messages TEXT NOT NULL, revision INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS chats_owner ON chats(user_id, updated DESC);
    CREATE TABLE IF NOT EXISTS answer_usage (day TEXT PRIMARY KEY, requests INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS transcription_usage (day TEXT PRIMARY KEY, seconds INTEGER NOT NULL);
    `);
  if (!db.prepare("PRAGMA table_info(users)").all().some(column => column.name === "role"))
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'normal' CHECK(role IN ('normal','caretaker'))");
  db.exec("PRAGMA user_version=2;");
  const limits = new Map();
  let activeTranscriptions = 0;
  let activeAnswers = 0;
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, item] of limits) if (item.until <= now) limits.delete(key);
    db.prepare("DELETE FROM sessions WHERE expires <= ?").run(now);
  }, 60000);
  cleanup.unref();
  function rate(key, maximum, windowMs, res) {
    const now = Date.now();
    let state = limits.get(key);
    if (!state || state.until <= now) {
      state = { count: 0, until: now + windowMs };
      limits.set(key, state);
    }
    if (++state.count > maximum) {
      res.setHeader("Retry-After", Math.ceil((state.until - now) / 1000));
      fail(429, "RATE_LIMITED", "Too many requests. Please try again later.");
    }
  }
  function token(req) {
    return /(?:^|;\s*)rechat_session=([a-f0-9]{64})(?:;|$)/.exec(
      req.headers.cookie || "",
    )?.[1];
  }
  function user(req) {
    const value = token(req);
    if (!value) return null;
    return (
      db
        .prepare(
          "SELECT users.id, users.email, users.role FROM sessions JOIN users ON users.id=sessions.user_id WHERE token_hash=? AND expires>?",
        )
        .get(hashToken(value), Date.now()) || null
    );
  }
  function requireUser(req) {
    const result = user(req);
    if (!result)
      fail(401, "UNAUTHENTICATED", "Please sign in to access saved chats.");
    return result;
  }
  function setSession(req, res, userId) {
    const old = token(req);
    if (old)
      db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hashToken(old));
    db.prepare("DELETE FROM sessions WHERE expires <= ?").run(Date.now());
    const value = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(
      hashToken(value),
      userId,
      Date.now() + SESSION_MS,
    );
    res.setHeader(
      "Set-Cookie",
      `rechat_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secureCookies ? "; Secure" : ""}`,
    );
  }
  const send = (res, status, data) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(data === undefined ? undefined : JSON.stringify(data));
  };
  function chatRecord(row) {
    return {
      id: row.id,
      title: row.title,
      messages: JSON.parse(row.messages),
      revision: row.revision,
      updated: row.updated,
    };
  }
  const server = createServer(async (req, res) => {
    const requestId = randomUUID();
    res.setHeader("X-Request-Id", requestId);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    try {
      const path = new URL(req.url, "http://backend").pathname;
      const method = req.method;
      const ip = trustProxy
        ? String(req.headers["x-real-ip"] || req.socket.remoteAddress)
        : req.socket.remoteAddress;
      rate(`request:${ip}`, requestLimit, 60000, res);
      if (["POST", "PUT", "DELETE", "PATCH"].includes(method)) {
        // Custom header prevents cross-site form submissions; no cross-origin CORS is enabled.
        if (
          req.headers["x-rechat-request"] !== "1" ||
          (req.headers.origin && !origins.includes(req.headers.origin)) ||
          req.headers["sec-fetch-site"] === "cross-site"
        )
          fail(403, "FORBIDDEN_ORIGIN", "Request origin is not allowed.");
      }
      if (method === "GET" && path === "/api/health") {
        db.prepare("SELECT 1").get();
        return send(res, 200, { status: "ok", answerMode: openaiApiKey ? "approved-ai" : "unavailable" });
      }
      if (method === "GET" && path === "/api/openapi.json")
        return send(
          res,
          200,
          JSON.parse(
            readFileSync(
              new URL("../docs/openapi.json", import.meta.url),
              "utf8",
            ),
          ),
        );
      if (method === "GET" && path === "/api/auth/me")
        return send(res, 200, { user: user(req) });
      if (
        method === "POST" &&
        ["/api/auth/register", "/api/auth/login"].includes(path)
      ) {
        rate(`auth:${ip}`, authLimit, 15 * 60000, res);
        const body = await readJson(req);
        check(
          typeof body.email === "string" &&
            body.email.length <= 254 &&
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()),
          "Enter a valid email.",
        );
        check(
          typeof body.password === "string" &&
            body.password.length >= 12 &&
            body.password.length <= 128,
          "Password must contain 12–128 characters.",
        );
        const email = body.email.trim().toLowerCase();
        if (path.endsWith("/register")) {
          check(body.role === undefined || body.role === "normal", "Roles are assigned by the administrator.");
          const salt = randomBytes(16).toString("hex");
          const passwordHash = (
            await derive(body.password, salt, 64, {
              N: 32768,
              r: 8,
              p: 1,
              maxmem: 64 * 1024 * 1024,
            })
          ).toString("hex");
          const id = randomUUID();
          try {
            db.prepare("INSERT INTO users (id,email,salt,password_hash,created) VALUES (?, ?, ?, ?, ?)").run(
              id,
              email,
              salt,
              passwordHash,
              Date.now(),
            );
          } catch (error) {
            if (String(error.message).includes("UNIQUE"))
              fail(
                409,
                "EMAIL_IN_USE",
                "An account with this email already exists.",
              );
            throw error;
          }
          setSession(req, res, id);
          return send(res, 201, { user: { id, email, role: "normal" } });
        }
        const row = db.prepare("SELECT * FROM users WHERE email=?").get(email);
        // Derive a hash even for unknown accounts to reduce timing differences.
        const actual = await derive(
          body.password,
          row?.salt || "00000000000000000000000000000000",
          64,
          { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
        );
        if (
          !row ||
          !timingSafeEqual(actual, Buffer.from(row.password_hash, "hex"))
        )
          fail(401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
        setSession(req, res, row.id);
        return send(res, 200, { user: { id: row.id, email: row.email, role: row.role } });
      }
      if (method === "POST" && path === "/api/auth/logout") {
        const value = token(req);
        if (value)
          db.prepare("DELETE FROM sessions WHERE token_hash=?").run(
            hashToken(value),
          );
        res.setHeader(
          "Set-Cookie",
          `rechat_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookies ? "; Secure" : ""}`,
        );
        return send(res, 204);
      }
      if (method === "GET" && path === "/api/transcriptions/config")
        return send(res, 200, {
          enabled: !!openaiApiKey,
          provider: openaiApiKey ? "openai" : "browser",
          model: openaiApiKey ? "gpt-transcribe" : null,
          maxSeconds: 60,
        });
      if (method === "POST" && path === "/api/transcriptions") {
        if (!openaiApiKey)
          fail(
            503,
            "TRANSCRIPTION_NOT_CONFIGURED",
            "OpenAI transcription is not configured. Browser transcription is still available.",
          );
        rate(`transcription:${ip}`, 10, 10 * 60000, res);
        if (activeTranscriptions >= 2)
          fail(
            429,
            "TRANSCRIPTION_BUSY",
            "Transcription is busy. Please try again shortly.",
          );
        const language = new URL(req.url, "http://backend").searchParams.get(
          "language",
        );
        check(["en", "th"].includes(language), "Language must be en or th.");
        activeTranscriptions++;
        const controller = new AbortController();
        const cancel = () => {
          if (!res.writableEnded) controller.abort();
        };
        res.on("close", cancel);
        try {
          const audio = await readAudio(req);
          const { wav, duration } = await normalizeAudio(
            audio,
            controller.signal,
          );
          const day = new Date().toISOString().slice(0, 10);
          const seconds = Math.ceil(duration);
          const used =
            db
              .prepare("SELECT seconds FROM transcription_usage WHERE day=?")
              .get(day)?.seconds || 0;
          if (used + seconds > transcriptionDailySeconds)
            fail(
              429,
              "TRANSCRIPTION_DAILY_LIMIT",
              "Today's voice transcription allowance has been reached. Please type your question.",
            );
          db.prepare(
            "INSERT INTO transcription_usage VALUES (?,?) ON CONFLICT(day) DO UPDATE SET seconds=seconds+excluded.seconds",
          ).run(day, seconds);
          const result = await transcribeAudio({
            wav,
            language,
            apiKey: openaiApiKey,
            signal: controller.signal,
            fetchImpl: transcriptionFetch,
          });
          return send(res, 200, result);
        } finally {
          activeTranscriptions--;
          res.off("close", cancel);
        }
      }
      if (method === "POST" && path === "/api/answers") {
        const body = await readJson(req);
        check(
          typeof body.question === "string" &&
            body.question.trim().length > 0 &&
            body.question.length <= 2000,
          "Question must contain 1–2000 characters.",
        );
        check(
          ["en", "th"].includes(body.language),
          "Language must be en or th.",
        );
        check(
          body.previousTopic === undefined ||
            ["rely", "reconnect", "government"].includes(body.previousTopic),
          "Invalid previous topic.",
        );
        rate(`answers:${req.socket.remoteAddress}:${trustProxy ? req.headers["x-real-ip"] || "" : ""}`, 20, 600000, res);
        if (activeAnswers >= 2) fail(429, "ANSWER_BUSY", "The assistant is busy. Please try again shortly.");
        const day = new Date().toISOString().slice(0,10);
        const used = db.prepare("SELECT requests FROM answer_usage WHERE day=?").get(day)?.requests || 0;
        if (used >= answerDailyRequests) fail(429, "ANSWER_DAILY_LIMIT", "The assistant has reached its daily limit. Please try later.");
        if (openaiApiKey) db.prepare("INSERT INTO answer_usage VALUES (?,1) ON CONFLICT(day) DO UPDATE SET requests=requests+1").run(day);
        activeAnswers++;
        const controller = new AbortController();
        const cancel = () => controller.abort();
        res.on("close", cancel);
        try {
          const answer = await answerWithAI({role:user(req)?.role || "normal",question:body.question,language:body.language,previousTopic:body.previousTopic,apiKey:openaiApiKey,model:answerModel,fetchImpl:answerFetch,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(35000)])});
          return send(res, 200, answer);
        } finally { activeAnswers--; res.off("close",cancel); }
      }
      if (method === "GET" && path === "/api/chats") {
        const owner = requireUser(req);
        const rows = db
          .prepare(
            "SELECT id,title,revision,updated FROM chats WHERE user_id=? ORDER BY updated DESC",
          )
          .all(owner.id);
        return send(res, 200, { chats: rows });
      }
      const match = /^\/api\/chats\/([^/]+)$/.exec(path);
      if (match && ["GET", "PUT", "DELETE"].includes(method)) {
        const owner = requireUser(req);
        const id = match[1];
        check(uuid.test(id), "Chat ID must be a UUID v4.");
        const row = db.prepare("SELECT * FROM chats WHERE id=?").get(id);
        if (row && row.user_id !== owner.id)
          fail(404, "NOT_FOUND", "Conversation not found.");
        if (method === "GET") {
          if (!row) fail(404, "NOT_FOUND", "Conversation not found.");
          return send(res, 200, { chat: chatRecord(row) });
        }
        if (method === "DELETE") {
          if (!row) fail(404, "NOT_FOUND", "Conversation not found.");
          db.prepare("DELETE FROM chats WHERE id=? AND user_id=?").run(
            id,
            owner.id,
          );
          return send(res, 204);
        }
        const body = await readJson(req);
        check(
          Number.isSafeInteger(body.revision) && body.revision >= 0,
          "Provide the current revision (0 for a new chat).",
        );
        const messages = validateMessages(body.messages, owner.role);
        // Re-read after the asynchronous body read to detect concurrent saves/deletes.
        const current = db.prepare("SELECT * FROM chats WHERE id=?").get(id);
        if (current && current.user_id !== owner.id)
          fail(404, "NOT_FOUND", "Conversation not found.");
        if ((current?.revision || 0) !== body.revision)
          fail(
            409,
            "REVISION_CONFLICT",
            "This conversation changed elsewhere. Reopen it before saving.",
          );
        if (
          !current &&
          db
            .prepare("SELECT count(*) AS total FROM chats WHERE user_id=?")
            .get(owner.id).total >= 500
        )
          fail(
            409,
            "CHAT_LIMIT",
            "Limit of 500 saved conversations reached. Delete an old conversation first.",
          );
        const title = (
          messages.find((m) => m.role === "user")?.text || "Conversation"
        ).slice(0, 65);
        // History reflects new user messages, not reads, feedback, or assistant completion.
        const previousUserIds = new Set(
          current
            ? JSON.parse(current.messages)
                .filter((m) => m.role === "user")
                .map((m) => m.id)
            : [],
        );
        const hasNewUserMessage = messages.some(
          (m) => m.role === "user" && !previousUserIds.has(m.id),
        );
        const updated =
          !current || hasNewUserMessage ? Date.now() : current.updated;
        const revision = body.revision + 1;
        db.prepare(
          "INSERT INTO chats VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, messages=excluded.messages, revision=excluded.revision, updated=excluded.updated",
        ).run(id, owner.id, title, JSON.stringify(messages), revision, updated);
        return send(res, current ? 200 : 201, {
          chat: { id, title, messages, revision, updated },
        });
      }
      fail(404, "NOT_FOUND", "Endpoint not found.");
    } catch (error) {
      if (!(error instanceof ApiError || error instanceof TranscriptionError))
        console.error("Request failed", requestId, error.name);
      if (!res.headersSent)
        send(res, error.status || 500, {
          error: {
            code:
              error instanceof ApiError || error instanceof TranscriptionError
                ? error.code
                : "INTERNAL_ERROR",
            message:
              error instanceof ApiError || error instanceof TranscriptionError
                ? error.message
                : "An unexpected error occurred.",
            requestId,
          },
        });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.once("close", () => {
    clearInterval(cleanup);
    db.close();
  });
  return server;
}
