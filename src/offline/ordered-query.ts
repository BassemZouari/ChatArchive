import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { verifyLegacy } from "./legacy-migration";
import { digest, externalDirectory, LEGACY_LIMITS } from "./legacy-evidence";
import { readVerifiedOrderedObservation, reportOrderedHistory, type OrderedEvidenceReader } from "./ordered-history-store";
import { isJsonObject } from "../core/json";

/** Read only a verified legacy migration's content-addressed evidence.
 * Never infer graph relationships or a latest revision for ordered histories.
 */
export async function queryOrdered(input:string, selection:{query:string}|{id:string;revision:string}) {
  const root=await externalDirectory(input);
  const plan=await verifyLegacy(root);
  const files=new Map(plan.files.map(file=>[file.path,file]));
  const names=[...files.keys()].sort();
  const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
  async function bytes(name:string,max=LEGACY_LIMITS.jsonBytes):Promise<Uint8Array|undefined>{
    const file=files.get(name);
    if(!file) return undefined;
    if(!/^[a-f0-9]{64}$/.test(file.sha256)||file.bytes>max)throw Error("Invalid evidence reference");
    const filename=path.join(root,"evidence",file.sha256);
    const info=await lstat(filename);
    if(!info.isFile()||info.isSymbolicLink()||info.size!==file.bytes)throw Error("Evidence changed");
    const data=await readFile(filename);
    if(data.length!==file.bytes||digest(data)!==file.sha256)throw Error("Evidence changed");
    return data;
  }
  const reader:OrderedEvidenceReader={
    async readText(name){const data=await bytes(name);return data===undefined?undefined:decoder.decode(data);},
    async *readByteChunks(name,chunkSize=1048576){
      const data=await bytes(name,256*1024*1024);
      if(data===undefined)throw new DOMException("Missing evidence","NotFoundError");
      for(let i=0;i<data.length;i+=chunkSize)yield data.subarray(i,i+chunkSize);
    },
    async listPaths(prefix=""){return names.filter(name=>!prefix||name===prefix||name.startsWith(prefix+"/"));}
  };
  const groups=new Map<string,string>();
  const unresolved:string[]=[];
  for(const name of names.filter(n=>n.startsWith("ordered-histories/"))){
    const parts=name.split("/");
    const match=/^ordered-histories\/([a-f0-9]{32})\/id-([a-f0-9]{64})\/(attempts|pages|revisions)\/([a-f0-9]{64})\.json$/.exec(name);
    if(!match||match[1]!==plan.workspaceFingerprint){unresolved.push("unexpected_ordered_path");continue;}
    const group=parts.slice(0,3).join("/");
    if(!groups.has(group))groups.set(group,"");
    if(match[3]!=="attempts")continue;
    try{
      const value:unknown=JSON.parse((await reader.readText(name))!);
      if(!isJsonObject(value)||typeof value.conversationId!=="string"||!/^[A-Za-z0-9_-]{1,256}$/.test(value.conversationId)||
        digest(value.conversationId)!==match[2]||value.workspaceFingerprint!==plan.workspaceFingerprint)throw Error("Invalid identity");
      groups.set(group,value.conversationId);
    }catch{unresolved.push("invalid_attempt_identity");}
  }
  const rows=[];
  let verified=0;
  const reports=[];
  for(const id of groups.values()){
    if(!id){unresolved.push("unresolved_ordered_namespace");continue;}
    const scope={workspaceFingerprint:plan.workspaceFingerprint,conversationId:id};
    const report=await reportOrderedHistory(reader,scope);
    reports.push(report);
    if(report.status!=="verified")unresolved.push("ordered_"+report.status);
    for(const revision of report.verified){
      verified++;
      if("id" in selection && (selection.id!==id||selection.revision!==revision))continue;
      const observation=await readVerifiedOrderedObservation(reader,scope,revision);
      if(!observation){unresolved.push("revision_unverified");continue;}
      if("id" in selection){rows.push(observation);continue;}
      const needle=selection.query.toLowerCase();
      const titleMatch=[observation.listing.title,observation.sourceTitle].some(title=>typeof title==="string"&&title.toLowerCase().includes(needle));
      const matching=observation.history.messages.filter(m=>titleMatch||(m.message.content.parts??[]).some(part=>typeof part==="string"&&part.toLowerCase().includes(needle)));
      if(matching.length||titleMatch)rows.push({conversationId:id,revision,inventorySha256:observation.inventorySha256,
        title:observation.listing.title,sourceTitle:observation.sourceTitle,memberships:observation.listing.memberships,coverage:observation.history.coverage,
        matchingMessages:matching.map(m=>({id:m.id,created:m.created,observations:m.observations}))});
    }
  }
  return {kind:"chatarchive-ordered-query",archiveId:plan.planId,workspaceFingerprint:plan.workspaceFingerprint,
    accountCompleteness:"unknown",graphStatus:plan.conversationStatus,orderedStatus:unresolved.length?"partial":verified?"source_reconciled":"absent",
    verifiedRevisions:verified,unresolved,reports,rows,count:rows.length};
}
