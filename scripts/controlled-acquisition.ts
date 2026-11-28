// Local-only executable acceptance fixture. No live service adapter or account access.
import { DirectoryArchiveFileSystem } from "../src/core/filesystem";
import { ChatGptInventoryEngine, DEFAULT_INVENTORY_SETTINGS } from "../src/chatgpt/inventory";
import { ChatGptCaptureEngine } from "../src/chatgpt/capture-engine";
import { commitOrderedHistory, auditCompatibilityArchive, verifyOrderedRevision, reportOrderedHistory, resumeOrderedHistory } from "../src/offline/ordered-history-store";
import type { PageObservation } from "../src/offline/ordered-history";
import type { ChatGptTransport, DiscoveredWorkspace } from "../src/chatgpt/client";
import type { ChatGptOperationParameters } from "../src/chatgpt/endpoints";
import type { JsonValue } from "../src/core/types";
import { BRIDGE_PROTOCOL_VERSION, type ApiSuccessResponse } from "../src/extension/protocol";
import { conversationDetail } from "../tests/fixtures/chatgpt";
import { sha256Hex } from "../src/core/hash";

const workspace:DiscoveredWorkspace={accountId:"fixture-account",workspaceFingerprint:"a".repeat(32),label:"Controlled synthetic workspace",kind:"personal",deactivated:false};
const longCursor="x".repeat(600)+"+/=";
const fixedNow=()=>new Date("2026-11-28T00:00:00Z");
const fs=new DirectoryArchiveFileSystem(await navigator.storage.getDirectory());
const status=document.querySelector<HTMLPreElement>("#status")!;
const controls=[...document.querySelectorAll<HTMLButtonElement>("button")];
const fixture=(id:string)=>({id,title:"Fixture "+id,create_time:1,update_time:2});
function ensure(condition:unknown,message:string): asserts condition {if(!condition)throw Error(message);}
function transport(expanded:boolean):ChatGptTransport {
  return {async request(op:ChatGptOperationParameters):Promise<ApiSuccessResponse>{
    let body:JsonValue;
    if(op.operation==="conversation_page") body={items:[fixture("graph-fixture")],total:1,offset:0,limit:op.parameters.limit};
    else if(op.operation==="project_page") {
      if(op.parameters.cursor===null) body={items:[{id:"project-1"}],cursor:longCursor};
      else if(op.parameters.cursor===longCursor) body={items:[{id:"project-2"}],cursor:42};
      else if(op.parameters.cursor==="42") body={items:[],cursor:""};
      else throw Error("Unexpected fixture cursor");
    } else if(op.operation==="project_conversation_page") {
      body={items:op.parameters.projectId==="project-1"?(expanded?[fixture("ordered-one"),fixture("ordered-two")]:[]):[fixture("graph-fixture")],cursor:""};
    } else if(op.operation==="conversation_batch" && !expanded) {
      body=op.parameters.conversationIds.map(id=>{
        const detail=conversationDetail({id,title:"Fixture graph"});
        detail.mapping["user-1"]!.children.push("alternate");
        detail.mapping["alternate"]={...detail.mapping["assistant-1"]!,id:"alternate",message:{...detail.mapping["assistant-1"]!.message!,id:"alternate-message"}};
        return detail;
      }) as unknown as JsonValue;
    } else throw Error("Unexpected fixture operation");
    return {requestId:"fixture",protocolVersion:BRIDGE_PROTOCOL_VERSION,ok:true,status:200,body,responseBytes:JSON.stringify(body).length,correlationId:"fixture"};
  }} as ChatGptTransport;
}
async function inventory(expanded:boolean) {
  return new ChatGptInventoryEngine({transport:transport(expanded),filesystem:fs,workspace,settings:{...DEFAULT_INVENTORY_SETTINGS,includeArchived:false,includeShared:false,includeProjects:true},now:fixedNow}).run();
}
function scope(id:string){return {workspaceFingerprint:workspace.workspaceFingerprint,conversationId:id};}
function pages(id:string,revised:boolean):PageObservation[]{
  const message=(mid:string,text:string)=>'{"id":'+JSON.stringify(mid)+',"author":{"role":"user"},"create_time":1700000000.123456789,"content":{"content_type":"text","parts":['+JSON.stringify(text)+']}}';
  const overlap=message("m2","Fixture overlap "+id);
  return [
    {...scope(id),before:null,bodyText:'{"conversation_id":'+JSON.stringify(id)+',"title":'+JSON.stringify("Fixture "+id)+',"messages":['+overlap+','+message("m3",revised?"Fixture updated result":"Fixture original result")+'],"page_info":{"has_previous_page":true,"has_next_page":false,"start_cursor":"older"}}'},
    {...scope(id),before:"older",bodyText:'{"messages":['+message("m1","Fixture earlier result")+','+overlap+'],"page_info":{"has_previous_page":false,"has_next_page":true,"start_cursor":null}}'},
  ];
}
async function minimal(){
  const inv=await inventory(false);
  const result=await new ChatGptCaptureEngine({transport:transport(false),filesystem:fs,workspace,runId:"fixture-graph",includeAssets:false,includeAccountArtifacts:false,now:fixedNow}).run();
  ensure(inv.conversations.length===1 && result.failedCount===0,"Minimal capture failed");
  return {graphCount:inv.conversations.length};
}
async function acquire(revised:boolean){
  const inv=await inventory(true);
  ensure(inv.conversations.length===3 && inv.projects?.length===2,"Inventory mismatch");
  const revisions=[];
  for(const id of ["ordered-one","ordered-two"]) revisions.push(await commitOrderedHistory(fs,scope(id),pages(id,revised&&id==="ordered-one")));
  return {inventoryCount:inv.conversations.length,projects:inv.projects?.length,revisions};
}
async function updateWithInterruption(){
  await inventory(true);
  const target=scope("ordered-one");
  const write=fs.writeTextAtomic.bind(fs);
  let interrupted=false;
  fs.writeTextAtomic=async(name,text)=>{
    if(!interrupted && name.includes("/revisions/")){
      interrupted=true;
      await write(name,"");
      throw Error("Controlled interrupted final write");
    }
    await write(name,text);
  };
  try {await commitOrderedHistory(fs,target,pages("ordered-one",true));throw Error("Expected interruption");}
  catch(error){ensure(error instanceof Error && error.message==="Controlled interrupted final write","Unexpected update result");}
  finally {fs.writeTextAtomic=write;}
  const pending=await reportOrderedHistory(fs,target);
  ensure(pending.pending.length===1 && pending.verified.length===1,"Interrupted revision was incorrectly published");
  const resumed=await resumeOrderedHistory(fs,target,pending.pending[0]!);
  ensure(!resumed.unchanged,"Resume failed");
  const result=await acquire(true);
  ensure(result.revisions.every(r=>r.unchanged),"Repeated updated observation failed");
  return {...result,resumed,interrupted};
}
async function verify(){
  const report=await auditCompatibilityArchive(fs,workspace.workspaceFingerprint,"controlled-fixture");
  ensure(report.graph.completeConversationCount===1 && report.ordered.length===2 && report.ordered.every(r=>r.status==="verified"),"Mixed audit failed");
  const histories=[];
  for(const row of report.ordered) for(const revision of row.verified){
    const claim=await verifyOrderedRevision(fs,scope(row.conversationId),revision);
    ensure(claim,"Invalid revision");
    const matches=claim.messages.filter(m=>JSON.stringify(m.message.content).includes("Fixture"));
    ensure(matches.length===3 && matches[0]?.created.originalJson==="1700000000.123456789","Search or timestamp mismatch");
    histories.push({revision,conversationId:row.conversationId,messageCount:matches.length,coverage:claim.coverage});
  }
  const graph=await fs.readText("conversations/graph-fixture/conversation.json");
  ensure(graph?.includes("alternate-message"),"Alternative graph branch missing");
  const paths=await fs.listPaths();
  const entries=[];
  for(const path of paths) {const bytes=await fs.readBytes(path);ensure(bytes,"Missing file");entries.push({path,sha256:await sha256Hex(bytes),bytes:bytes.length});}
  return {graphCount:report.graph.completeConversationCount,ordered:report.ordered,histories,account:report.account,entries};
}
const actions:Record<string,()=>Promise<unknown>>={minimal,acquire:()=>acquire(false),update:updateWithInterruption,verify};
for(const button of controls) button.onclick=async()=>{
  controls.forEach(b=>b.disabled=true);
  status.dataset.state="running";
  try {status.textContent=JSON.stringify(await actions[button.id]!());status.dataset.state="success";}
  catch(error){status.textContent=error instanceof Error?error.message:"Controlled workflow failed";status.dataset.state="failure";}
  finally{controls.forEach(b=>b.disabled=false);}
};
status.dataset.state="ready";
