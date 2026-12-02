import { readFileSync } from "node:fs";
const data = JSON.parse(readFileSync(new URL("../knowledge/rely-knowledge.draft.json", import.meta.url), "utf8"));
export const approvedKnowledge = Object.freeze(data.entries.filter(e => e.review_status === "approved" && e.approved === true && e.runtime_enabled === true).map(e => Object.freeze({id:e.id,title:e.title,en:e.answer_en,th:e.answer_th,url:e.source_url})));
const government = JSON.parse(readFileSync(new URL("../knowledge/thai-elder-support.json", import.meta.url), "utf8")).entries;
export function knowledgeForRole(role = "normal", now = new Date()) {
 const day = now.toISOString().slice(0,10);
 return [...approvedKnowledge, ...(role === "caretaker" ? government.filter(e => {
  try { const url = new URL(e.url); return e.enabled === true && e.reviewedAt <= day && day < e.expiresAt && url.protocol === "https:" && url.hostname.endsWith(".go.th"); } catch { return false; }
 }) : [])];
}
export function knowledgeSources(ids, language = "en", role = "normal", now = new Date()) {
 const catalog = knowledgeForRole(role, now);
 return [...new Set(ids)].map(id => catalog.find(e => e.id === id)).filter(Boolean).map(e => ({id:e.id,title:e.title,url:e.url,text:e[language],...(e.reviewedAt ? {reviewedAt:e.reviewedAt,expiresAt:e.expiresAt} : {})}));
}
