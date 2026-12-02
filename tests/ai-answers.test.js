import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {approvedKnowledge, knowledgeForRole} from "../src/knowledge.js";
import {answerWithAI} from "../src/ai-answers.js";
import {createApp} from "../src/app.js";
const mock = selection => async (url,request) => {
 const body=JSON.parse(request.body);
 assert.equal(url,"https://api.openai.com/v1/responses");
 assert.equal(body.store,false);
 assert.equal(body.tools,undefined);
 const catalog=JSON.parse(body.input).catalog;
 assert.equal(catalog.length,8);
 assert.deepEqual(catalog.map(e=>e.id),["RELY-01","RELY-02","RELY-03","RELY-06","RELY-07","RELY-13","RELY-16","RELY-17"]);
 assert.equal(JSON.stringify(catalog).includes("20 บาท"),false);
 assert.equal(JSON.stringify(catalog).includes("review_note"),false);
 return {ok:true,json:async()=>({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(selection)}]}]})};
};
const call=(selection,language="en")=>answerWithAI({question:"test",language,apiKey:"test",fetchImpl:mock(selection)});
test("only eight explicitly approved records enter the model catalog",async()=>{
 assert.equal(approvedKnowledge.length,8);
 const result=await call({status:"answer",ids:["RELY-01"]});
 assert.equal(result.text,approvedKnowledge[0].en);
 assert.equal(result.sources[0].url,"https://relyride.com/");
});
test("Thai replies use approved Thai text, and office answers include no walk-ins",async()=>{
 const result=await call({status:"answer",ids:["RELY-16"]},"th");
 assert.match(result.text,/Walk-in/);assert.equal(result.sources.length,2);
});
test("disabled, unknown, empty and excessive selections fail closed",async()=>{
 for(const ids of [["RELY-10"],["invented"],[],["RELY-01","RELY-02","RELY-03","RELY-06"]]){
  const r=await call({status:"answer",ids});assert.equal(r.status,"unsupported");assert.deepEqual(r.sources,[]);
 }
});
test("model prose cannot reach the user even if injected into structured output",async()=>{
 const r=await call({status:"answer",ids:["RELY-01"],text:"Your booking is confirmed for 20 baht"});
 assert.equal(r.text,approvedKnowledge[0].en);assert.doesNotMatch(r.text,/confirmed|20/);
});
test("out of scope, missing knowledge, clarification and actions use fixed safe replies",async()=>{
 for(const status of ["unrelated","unsupported","clarify","action"]){const r=await call({status,ids:[]});assert.equal(r.status,status);assert.deepEqual(r.sources,[]);}
 assert.match((await call({status:"action",ids:[]})).text,/cannot make/);
});
test("no key, provider failures and incomplete output never fall back to sample answers",async()=>{
 for(const fetchImpl of [async()=>{throw Error("secret")},async()=>({ok:false}),async()=>({ok:true,json:async()=>({status:"incomplete"})})]){
  const r=await answerWithAI({question:"RELY",language:"en",apiKey:"test",fetchImpl});assert.equal(r.status,"unavailable");assert.doesNotMatch(r.text,/secret/);
 }
 assert.equal((await answerWithAI({question:"RELY",language:"en",apiKey:""})).status,"unavailable");
});
test("API uses AI for guests and enforces the daily cap",async t=>{
 const app=createApp({databasePath:":memory:",openaiApiKey:"test",answerFetch:mock({status:"answer",ids:["RELY-01"]}),answerDailyRequests:1});
 app.listen(0,"127.0.0.1");await once(app,"listening");t.after(()=>new Promise(r=>app.close(r)));
 const query=()=>fetch(`http://127.0.0.1:${app.address().port}/api/answers`,{method:"POST",headers:{"Content-Type":"application/json","X-Rechat-Request":"1",Origin:"http://localhost:5173"},body:JSON.stringify({question:"What is RELY?",language:"en"})});
 const r=await query();assert.equal(r.status,200);assert.equal((await r.json()).status,"answer");
 const limited=await query();assert.equal(limited.status,429);assert.equal((await limited.json()).error.code,"ANSWER_DAILY_LIMIT");
});

test("government knowledge is role-scoped and expires closed",()=>{
 assert.equal(knowledgeForRole("normal").length,8);
 assert.equal(knowledgeForRole("admin").length,8);
 assert.equal(knowledgeForRole("caretaker",new Date("2026-12-02")).length,11);
 assert.equal(knowledgeForRole("caretaker",new Date("2027-03-02")).length,8);
 assert.equal(knowledgeForRole("caretaker",new Date("2026-12-01")).length,8);
});
