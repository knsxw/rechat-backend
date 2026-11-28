import { createApp } from "./app.js";
const server = createApp({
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
  console.log(`REChat API listening on port ${port} (sample answers)`),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  });
