import { createApp } from "./app.js";
const dailySeconds = Number(process.env.TRANSCRIPTION_DAILY_SECONDS || 3600);
if (!Number.isSafeInteger(dailySeconds) || dailySeconds < 0)
  throw new Error("TRANSCRIPTION_DAILY_SECONDS must be a nonnegative integer");
const answerDailyRequests = Number(process.env.ANSWER_DAILY_REQUESTS || 500);
if (!Number.isSafeInteger(answerDailyRequests) || answerDailyRequests < 0) throw new Error("ANSWER_DAILY_REQUESTS must be a nonnegative integer");
const server = createApp({
  answerModel: process.env.OPENAI_ANSWER_MODEL || "gpt-6.2-sol",
  answerDailyRequests,
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  transcriptionDailySeconds: dailySeconds,
  databasePath: process.env.DATABASE_PATH || "./data/rechat.sqlite",
  origins: (
    process.env.ALLOWED_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173"
  )
    .split(",")
    .map((s) => s.trim()),
  secureCookies:
    process.env.COOKIE_SECURE !== undefined
      ? process.env.COOKIE_SECURE === "true"
      : process.env.NODE_ENV === "production",
  trustProxy: process.env.TRUST_PROXY === "true",
});
const port = Number(process.env.PORT || 3001);
server.listen(port, process.env.HOST || "127.0.0.1", () =>
  console.log(`REChat API listening on port ${port} (approved knowledge answers)`),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  });
