import { DatabaseSync } from "node:sqlite";
const [email, role] = process.argv.slice(2);
if (!email || !["normal", "caretaker"].includes(role)) {
 console.error("Usage: node --env-file-if-exists=.env scripts/set-role.js email normal|caretaker"); process.exit(1);
}
const db = new DatabaseSync(process.env.DATABASE_PATH || "./data/rechat.sqlite", { open: true });
try {
 db.exec("PRAGMA busy_timeout=5000");
 const result = db.prepare("UPDATE users SET role=? WHERE email=?").run(role, email.trim().toLowerCase());
 if (result.changes !== 1) throw new Error("Account not found. The user must register first.");
 console.log(`Account role updated to ${role}. Reload the website to refresh the badge.`);
} catch (error) { console.error(error.message); process.exitCode = 1; } finally { db.close(); }
