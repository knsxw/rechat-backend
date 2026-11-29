import { readFileSync } from "node:fs";
const data = JSON.parse(readFileSync(new URL("../knowledge/rely-knowledge.draft.json", import.meta.url), "utf8"));
export const approvedKnowledge = Object.freeze(data.entries.filter(e => e.review_status === "approved" && e.approved === true && e.runtime_enabled === true).map(e => Object.freeze({id:e.id,title:e.title,en:e.answer_en,th:e.answer_th,url:e.source_url})));
export function knowledgeSources(ids, language = "en") {
 return [...new Set(ids)].map(id => approvedKnowledge.find(e => e.id === id)).filter(Boolean).map(e => ({id:e.id,title:e.title,url:e.url,text:e[language]}));
}
