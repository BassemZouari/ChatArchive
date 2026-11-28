import { describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { DirectoryArchiveFileSystem, MemoryArchiveFileSystem } from "../../src/core/filesystem";
import { ChatGptInventoryEngine, DEFAULT_INVENTORY_SETTINGS } from "../../src/chatgpt/inventory";
import { ChatGptCaptureEngine } from "../../src/chatgpt/capture-engine";
import type { ChatGptTransport, DiscoveredWorkspace } from "../../src/chatgpt/client";
import type { ChatGptOperationParameters } from "../../src/chatgpt/endpoints";
import type { JsonValue } from "../../src/core/types";
import { BRIDGE_PROTOCOL_VERSION, type ApiSuccessResponse } from "../../src/extension/protocol";
import { conversationDetail } from "../fixtures/chatgpt";
import { sha256Hex } from "../../src/core/hash";
import { commitOrderedHistory, resumeOrderedHistory, verifyOrderedRevision, reportOrderedHistory, auditCompatibilityArchive } from "../../src/offline/ordered-history-store";
import { type PageObservation } from "../../src/offline/ordered-history";

const workspace: DiscoveredWorkspace = {
  accountId:"synthetic-account",workspaceFingerprint:"a".repeat(32),label:"Synthetic",kind:"personal",deactivated:false,
};
const scope={workspaceFingerprint:workspace.workspaceFingerprint,conversationId:"ordered-fixture"};
const longCursor="x".repeat(600)+"+/=";
const listing=(id:string)=>({id,title:"Synthetic",create_time:1,update_time:2});
function transport(expanded:boolean):ChatGptTransport {
  return {request:vi.fn(async (op:ChatGptOperationParameters):Promise<ApiSuccessResponse>=>{
    let body:JsonValue;
    if(op.operation==="conversation_page") body={items:[listing("graph-fixture")],total:1,offset:0,limit:op.parameters.limit};
    else if(op.operation==="project_page") {
      if(op.parameters.cursor===null) body={items:[{id:"project-1"}],cursor:longCursor};
      else if(op.parameters.cursor===longCursor) body={items:[{id:"project-2"}],cursor:42};
      else if(op.parameters.cursor==="42") body={items:[],cursor:""};
      else throw Error("Unexpected synthetic cursor");
    } else if(op.operation==="project_conversation_page") {
      body={items:op.parameters.projectId==="project-1"?(expanded?[listing("ordered-fixture")]:[]):[listing("graph-fixture")],cursor:""};
    } else if(op.operation==="conversation_batch" && !expanded) {
      body=op.parameters.conversationIds.map(id=>{
        const detail=conversationDetail({id});
        detail.mapping["user-1"]!.children.push("alternate");
        detail.mapping["alternate"]={...detail.mapping["assistant-1"]!,id:"alternate",message:{...detail.mapping["assistant-1"]!.message!,id:"alternative-message"}};
        return detail;
      }) as unknown as JsonValue;
    } else if(op.operation==="conversation_detail" && !expanded) {
      body=conversationDetail({id:op.parameters.conversationId}) as unknown as JsonValue;
    } else throw Error("Unexpected synthetic operation");
    return {requestId:"synthetic",protocolVersion:BRIDGE_PROTOCOL_VERSION,ok:true,status:200,body,responseBytes:JSON.stringify(body).length,correlationId:"synthetic"};
  })} as ChatGptTransport;
}
const settings={...DEFAULT_INVENTORY_SETTINGS,includeArchived:false,includeShared:false,includeProjects:false};
async function inventory(fs:MemoryArchiveFileSystem|DirectoryArchiveFileSystem, expanded:boolean) {
  return new ChatGptInventoryEngine({transport:transport(expanded),filesystem:fs,workspace,settings:{...settings,includeProjects:true},now:()=>new Date("2026-09-01T00:00:00Z")}).run();
}
function pages(revised=false): PageObservation[] {
  const message=(id:string,text:string)=>'{"id":"'+id+'","author":{"role":"user"},"create_time":1700000000.123456789,"content":{"content_type":"text","parts":["'+text+'"]}}';
  const boundary=message("m2","Synthetic overlap");
  const latest=[boundary,message("m3",revised?"Synthetic revised":"Synthetic old")];
  const older=[message("m1","Synthetic older"),boundary];
  return [
    {...scope,before:null,bodyText:'{"conversation_id":"ordered-fixture","messages":['+latest.join(",")+'],"page_info":{"has_previous_page":true,"has_next_page":false,"start_cursor":"older"}}'},
    {...scope,before:"older",bodyText:'{"messages":['+older.join(",")+'],"page_info":{"has_previous_page":false,"has_next_page":true,"start_cursor":null}}'},
  ];
}

// Test-only local disk implementation of the File System Access handles.
// Exercise the real DirectoryArchiveFileSystem with fresh handles after restart.
function directory(root:string): FileSystemDirectoryHandle {
  function fileHandle(filename:string) {
    return {
      kind:"file",
      async getFile() { return new Blob([await readFile(filename)]); },
      async createWritable() {
        const chunks:Uint8Array[]=[];
        return {
          async write(chunk:Uint8Array) { chunks.push(new Uint8Array(chunk)); },
          async close() {
            await writeFile(filename+".fixture-tmp",Buffer.concat(chunks));
            await rename(filename+".fixture-tmp",filename);
          },
          async abort() { await rm(filename+".fixture-tmp",{force:true}); },
        };
      },
    };
  }
  return {
    kind:"directory",
    async getDirectoryHandle(name:string,options?:{create?:boolean}) {
      const next=path.join(root,name);
      if(options?.create) await mkdir(next,{recursive:true});
      else await readdir(next).catch(e=>{if(e.code==="ENOENT")throw new DOMException("Missing","NotFoundError");throw e;});
      return directory(next);
    },
    async getFileHandle(name:string,options?:{create?:boolean}) {
      const next=path.join(root,name);
      if(options?.create) await writeFile(next,"",{flag:"wx"}).catch(e=>{if(e.code!=="EEXIST")throw e;});
      else await readFile(next).catch(e=>{if(e.code==="ENOENT")throw new DOMException("Missing","NotFoundError");throw e;});
      return fileHandle(next);
    },
    async *entries() {
      for(const entry of await readdir(root,{withFileTypes:true})) yield [entry.name,entry.isDirectory()?directory(path.join(root,entry.name)):fileHandle(path.join(root,entry.name))];
    },
    async removeEntry(name:string) { await rm(path.join(root,name)); },
  } as unknown as FileSystemDirectoryHandle;
}

describe("local ordered history archive lifecycle",()=>{
  it("persists mixed graph and ordered histories on disk and verifies revisions after reopening",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-compatibility-fixture-"));
    try {
      let fs=new DirectoryArchiveFileSystem(directory(root));
      await inventory(fs,false);
      await new ChatGptCaptureEngine({transport:transport(false),filesystem:fs,workspace,runId:"synthetic-graph",includeAssets:false,includeAccountArtifacts:false}).run();
      const graphBefore=await fs.readText("conversations/graph-fixture/complete.json");
      expect(graphBefore).toBeTruthy();
      expect(await fs.readText("conversations/graph-fixture/conversation.json")).toContain("alternative-message");
      const inv=await inventory(fs,true);
      expect(inv.projects).toHaveLength(2);
      expect(inv.conversations).toHaveLength(2);
      const a=await commitOrderedHistory(fs,scope,pages());
      const b=await commitOrderedHistory(fs,scope,pages(true));
      expect(a.revision).not.toBe(b.revision);
      expect((await commitOrderedHistory(fs,scope,pages())).unchanged).toBe(true);
      fs=new DirectoryArchiveFileSystem(directory(root));
      const snapshot=await fs.listPaths("ordered-histories");
      expect(snapshot.filter(p=>p.includes("/pages/"))).toHaveLength(3);
      const before=await Promise.all(snapshot.map(async p=>sha256Hex((await fs.readBytes(p))!)));
      const report=await auditCompatibilityArchive(fs,scope.workspaceFingerprint,"synthetic");
      expect(report).toMatchObject({inventory:"source_reconciled",account:"unknown",graph:{expectedConversationCount:2,completeConversationCount:1,terminalState:"incomplete"}});
      expect(report.ordered[0]).toMatchObject({status:"verified",branches:"unknown",assets:"not_verified",verified:[a.revision,b.revision].sort()});
      expect((await verifyOrderedRevision(fs,scope,a.revision))?.messages[2]?.created.originalJson).toBe("1700000000.123456789");
      expect(await verifyOrderedRevision(fs,scope,b.revision)).not.toBeNull();
      expect(await fs.readText("conversations/graph-fixture/complete.json")).toBe(graphBefore);
      expect(await fs.exists("conversations/ordered-fixture/complete.json")).toBe(false);
      expect(await fs.listPaths("ordered-histories")).toEqual(snapshot);
      expect(await Promise.all(snapshot.map(async p=>sha256Hex((await fs.readBytes(p))!)))).toEqual(before);
    } finally { await rm(root,{recursive:true,force:true}); }
  },30000);

  it.each(["attempts","pages","revisions"])("retries identical input after an interrupted %s write",async stage=>{
    const fs=new MemoryArchiveFileSystem();
    await inventory(fs,true);
    const original=fs.writeTextAtomic.bind(fs);
    let failed=false;
    const spy=vi.spyOn(fs,"writeTextAtomic").mockImplementation(async(name,text)=>{
      if(!failed && name.includes("/"+stage+"/")) {
        failed=true; await original(name,""); throw Error("Synthetic interrupted write");
      }
      await original(name,text);
    });
    await expect(commitOrderedHistory(fs,scope,pages())).rejects.toThrow("Synthetic interrupted write");
    expect((await reportOrderedHistory(fs,scope)).verified).toEqual([]);
    spy.mockRestore();
    const pending=(await reportOrderedHistory(fs,scope)).pending;
    expect(pending).toHaveLength(1);
    if(stage==="pages") await expect(resumeOrderedHistory(fs,scope,pending[0]!)).rejects.toThrow("ORDERED_STORE_PENDING_SOURCE");
    const result=stage==="revisions"?await resumeOrderedHistory(fs,scope,pending[0]!):await commitOrderedHistory(fs,scope,pages());
    expect(await verifyOrderedRevision(fs,scope,result.revision)).not.toBeNull();
    expect((await reportOrderedHistory(fs,scope)).pending).toEqual([]);
    expect((await commitOrderedHistory(fs,scope,pages())).unchanged).toBe(true);
  });

  it("keeps historical inventory binding and reports retained evidence outside current inventory",async()=>{
    const fs=new MemoryArchiveFileSystem();
    await inventory(fs,true);
    const saved=await commitOrderedHistory(fs,scope,pages());
    const paths=await fs.listPaths("ordered-histories");
    const attemptPath=paths.find(p=>p.includes("/attempts/"))!;
    const attempt=JSON.parse((await fs.readText(attemptPath))!);
    const inventorySnapshot="source/inventory/snapshots/inventory-"+attempt.inventoryHash+".json";
    await inventory(fs,false);
    expect(await verifyOrderedRevision(fs,scope,saved.revision)).not.toBeNull();
    const report=await auditCompatibilityArchive(fs,scope.workspaceFingerprint,"synthetic");
    expect(report.ordered).toEqual([]);
    expect(report.outsideCurrentInventory).toEqual(paths);
    const source=(await fs.readText(inventorySnapshot))!;
    await fs.writeTextAtomic(inventorySnapshot,"{}");
    expect(await verifyOrderedRevision(fs,scope,saved.revision)).toBeNull();
    await fs.writeTextAtomic(inventorySnapshot,source);
    expect(await verifyOrderedRevision(fs,scope,saved.revision)).not.toBeNull();
    const revisionPath=paths.find(p=>p.includes("/revisions/"))!;
    const revisionText=(await fs.readText(revisionPath))!;
    await fs.writeTextAtomic(revisionPath,revisionText.replace('"branches": "unknown"','"branches": "complete"'));
    expect(await verifyOrderedRevision(fs,scope,saved.revision)).toBeNull();
    expect((await reportOrderedHistory(fs,scope)).damaged).toEqual([saved.revision]);
  });

  it("refuses corrupt/missing evidence, wrong workspace and conflicting pages without rewriting",async()=>{
    const fs=new MemoryArchiveFileSystem();
    await inventory(fs,true);
    const a=await commitOrderedHistory(fs,scope,pages());
    const originalPaths=await fs.listPaths();
    const conflicting=pages();
    conflicting[1]!.bodyText=conflicting[1]!.bodyText.replace("Synthetic overlap","Synthetic conflict");
    await expect(commitOrderedHistory(fs,scope,conflicting)).rejects.toThrow("ORDERED_HISTORY_CONFLICT");
    await expect(commitOrderedHistory(fs,{...scope,workspaceFingerprint:"b".repeat(32)},pages().map(p=>({...p,workspaceFingerprint:"b".repeat(32)})))).rejects.toThrow("ORDERED_STORE_INVENTORY");
    expect(await fs.listPaths()).toEqual(originalPaths);
    const target=originalPaths.find(p=>p.includes("/pages/"))!;
    const original=(await fs.readText(target))!;
    await fs.writeTextAtomic(target,"damaged");
    expect(await verifyOrderedRevision(fs,scope,a.revision)).toBeNull();
    expect((await reportOrderedHistory(fs,scope)).damaged).toEqual([a.revision]);
    await expect(commitOrderedHistory(fs,scope,pages())).rejects.toThrow("ORDERED_STORE_EXISTING_EVIDENCE");
    expect(await fs.readText(target)).toBe("damaged");
    await fs.remove(target);
    expect(await verifyOrderedRevision(fs,scope,a.revision)).toBeNull();
    await fs.writeTextAtomic(target,original);
    expect(await verifyOrderedRevision(fs,scope,a.revision)).not.toBeNull();
    const inventoryPage=(await fs.listPaths("source/inventory")).find(p=>p.includes("/page-"))!;
    await fs.remove(inventoryPage);
    await expect(commitOrderedHistory(fs,scope,pages(true))).rejects.toThrow("ORDERED_STORE_INVENTORY");
    expect(await verifyOrderedRevision(fs,scope,a.revision)).toBeNull();
  });
});
