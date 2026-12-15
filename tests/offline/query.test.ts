import { spawnSync, execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { conversationDetail } from "../fixtures/chatgpt";
import { recordPath } from "../../src/offline/importer";
import { csvCell } from "../../src/offline/commands";

const cli = path.resolve("dist/offline/cli.mjs");
beforeAll(() => { execFileSync(process.execPath, ["scripts/build-offline.mjs"]); });
function run(code: number, ...args: string[]) {
  const result = spawnSync(process.execPath,[cli,...args],{encoding:"utf8",maxBuffer:16*1024*1024});
  expect(result.status, result.stderr).toBe(code);
  return result.stdout;
}
async function fixture(fn: (root:string, archive:string, source:string)=>Promise<void>, partial = false) {
  const root = await mkdtemp(path.join(tmpdir(),"chatarchive-query-fixture-"));
  try {
    const raw = conversationDetail({title:"=Synthetic café"});
    raw.mapping["user-1"]!.message!.content.parts = ["こんにちは, \"fixture\"\nsecond line"];
    raw.mapping["assistant-1"]!.message!.create_time = null;
    raw.mapping["alternate"] = { ...raw.mapping["assistant-1"]!, id:"alternate", message: {
      ...raw.mapping["assistant-1"]!.message!, id:"alt-message", create_time:1700000003,
      content:{content_type:"text",parts:["alternative unique phrase"]},
    }};
    raw.mapping["user-1"]!.children.push("alternate");
    const records: unknown[] = [{...raw,create_time:"2023-11-14T23:13:20.123456+01:00"},
      conversationDetail({id:"later",title:"Other",create_time:1700200000})];
    if (partial) records.push({id:"unsupported",mapping:[]});
    const text = JSON.stringify(records).replace('"create_time":1700000003','"create_time":1700000003.123456789');
    const source = path.join(root,"synthetic.zip"), archive = path.join(root,"snapshot");
    await writeFile(source,zipSync({"conversations.json":strToU8(text)}));
    run(partial?2:0,"import",source,archive);
    await fn(root,archive,source);
  } finally { await rm(root,{recursive:true,force:true}); }
}
async function tree(root:string) {
  const files = new Map<string,string>();
  for (const entry of await readdir(root,{recursive:true,withFileTypes:true})) if(entry.isFile()) {
    const filename=path.join(entry.parentPath,entry.name);
    files.set(path.relative(root,filename),(await readFile(filename)).toString("base64"));
  }
  return files;
}
describe("offline CLI workflow",()=>{
  it("imports, verifies, queries, branches and exports without mutating evidence",async()=>fixture(async(root,archive,source)=>{
    const before = await tree(archive);
    expect(JSON.parse(run(0,"verify",archive)).counts.valid).toBe(2);
    const list = JSON.parse(run(0,"list",archive,"--from","2023-11-14","--to","2023-11-15"));
    expect(list.count).toBe(1);
    expect(list.rows[0].created.originalJson).toBe('"2023-11-14T23:13:20.123456+01:00"');
    expect(list.rows[0].created.utc).toBe("2023-11-14T22:13:20.123Z");
    expect(JSON.parse(run(0,"search",archive,"--query","こんにちは")).count).toBe(1);
    expect(JSON.parse(run(0,"search",archive,"--query","unique phrase","--branch","selected")).count).toBe(0);
    const detail = JSON.parse(run(0,"inspect",archive,"conversation-1")).rows[0];
    expect(detail.nodes).toHaveLength(4);
    expect(detail.messages).toHaveLength(3);
    expect(detail.messages.find((m:{messageId:string})=>m.messageId==="alt-message").messageCreated.originalJson).toBe("1700000003.123456789");
    const selected = JSON.parse(run(0,"inspect",archive,"conversation-1","--branch","selected")).rows[0];
    expect(selected.messages.map((m:{messageId:string})=>m.messageId)).toEqual(["message-user-1","message-assistant-1"]);
    expect(selected.messages[1].messageCreated).toEqual({originalJson:"null",unixSeconds:null,utc:null});
    expect(selected.nodes).toHaveLength(4);
    const csv=path.join(root,"messages.csv"), json=path.join(root,"messages.json"), md=path.join(root,"messages.md");
    run(0,"export",archive,"--output",csv,"--format","csv","--id","conversation-1");
    const csvText=await readFile(csv,"utf8");
    expect(csvText).toContain("\"'=Synthetic café\"");
    expect(csvText).toContain('こんにちは, ""fixture""\nsecond line');
    run(0,"export",archive,"--output",json,"--message-id","alt-message","--from","2023-11-14","--to","2023-11-15");
    const data=JSON.parse(await readFile(json,"utf8"));
    expect(data.count).toBe(1);
    expect(data.rows[0]).toMatchObject({messageId:"alt-message",parentNodeId:"user-1",selected:false,validationStatus:"validated"});
    run(0,"export",archive,"--output",md,"--format","markdown","--unit","conversations","--id","conversation-1");
    expect(await readFile(md,"utf8")).toContain("alternative unique phrase");
    run(1,"export",archive,"--output",csv);
    expect(await readFile(csv,"utf8")).toBe(csvText);
    run(1,"export",archive,"--output",path.join(archive,"new.json"));
    expect(JSON.parse(run(0,"import",source,archive)).unchanged).toBe(true);
    expect(await tree(archive)).toEqual(before);
  }),60000);
  it("reports unresolved rows, excludes them from content access and refuses damage",async()=>fixture(async(root,archive)=>{
    const stats=JSON.parse(run(2,"stats",archive));
    expect(stats.counts.unsupported).toBe(1);
    expect(stats.unresolved[0]).toMatchObject({conversationId:"unsupported",status:"unsupported"});
    expect(JSON.parse(run(2,"list",archive)).count).toBe(2);
    run(1,"inspect",archive,"unsupported");
    run(1,"list",archive,"--from","2023-02-30");
    run(1,"stats",archive,"--query","wrong option");
    const target=path.join(root,"out.json");
    await writeFile(path.join(archive,recordPath("conversation-1")),"damaged");
    run(1,"export",archive,"--output",target);
    expect(await readdir(root)).not.toContain("out.json");
  },true),60000);
  it("retains a long synthetic selected path with null timestamps and deterministic ordering", async () => {
    const root = await mkdtemp(path.join(tmpdir(),"chatarchive-long-fixture-"));
    try {
      const count = 500;
      const mapping = Object.fromEntries(Array.from({length:count}, (_,i)=> {
        const id = "node-"+String(i).padStart(4,"0");
        return [id,{ id, parent:i ? "node-"+String(i-1).padStart(4,"0") : null,
          children:i+1<count?["node-"+String(i+1).padStart(4,"0")]:[],
          message:{id:"message-"+i,author:{role:i%2?"assistant":"user"},create_time:i%3?1700000000+i:null,
            content:{content_type:"text",parts:["Synthetic long history "+i]}} }];
      }));
      const source=path.join(root,"fixture.zip"), archive=path.join(root,"snapshot");
      await writeFile(source,zipSync({"conversations.json":strToU8(JSON.stringify([{id:"long-history",title:"Long synthetic",create_time:null,update_time:null,current_node:"node-0499",mapping}]))}));
      run(0,"import",source,archive);
      const output=JSON.parse(run(0,"inspect",archive,"long-history","--branch","selected")).rows[0];
      expect(output.messages).toHaveLength(count);
      expect(output.messages[0].messageId).toBe("message-0");
      expect(output.messages.at(-1).messageId).toBe("message-499");
      // Verify every lookup, including a missing update property and explicit null.
      for (let i = 0; i < count; i++) {
        expect(output.messages[i].messageCreated.originalJson).toBe(i%3?String(1700000000+i):"null");
        expect(output.messages[i].messageUpdated.originalJson).toBeNull();
      }
      expect(JSON.parse(run(0,"list",archive,"--from","2023-01-01")).count).toBe(0);
      const file=path.join(root,"filtered.json");
      run(0,"export",archive,"--output",file,"--from","2023-01-01");
      expect(JSON.parse(await readFile(file,"utf8")).count).toBe(333);
    } finally { await rm(root,{recursive:true,force:true}); }
  },60000);
  it("neutralizes spreadsheet formulas and quotes arbitrary text",()=>{
    fc.assert(fc.property(fc.string(), text=>{
      const value=" \t="+text;
      expect(csvCell(value)).toBe('"'+("'"+value).replaceAll('"','""')+'"');
    }),{seed:28112028,numRuns:100});
    expect(csvCell("normal")).toBe('"normal"');
    expect(csvCell("\tplain")).toBe('"\'\tplain"');
  });
});


describe("native pionxzh imports",()=>{
  it("imports original single filename, preserves tokens and provenance, and retains separate revisions",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-pion-fixture-"));
    try{
      const raw={...conversationDetail(),gizmo_id:"project-fixture",gizmo_type:"snorlax",is_archived:true};
      const source=path.join(root,"ChatGPT-Fixture_Title.json"),archive=path.join(root,"snapshot"),later=path.join(root,"later");
      const text="  "+JSON.stringify(raw).replace('"create_time":1700000001','"create_time":1700000001.123456789')+"\n";
      await writeFile(source,text);
      const result=JSON.parse(run(0,"import-pionxzh",source,archive));
      expect(result).toMatchObject({kind:"chatarchive-pionxzh-snapshot",acquisition:{exporter:"pionxzh/chatgpt-exporter",exporterVersion:null,attribution:"user_declared"},counts:{valid:1}});
      expect(await readFile(path.join(archive,"source","ChatGPT-Fixture_Title.json"),"utf8")).toBe(text);
      const inspected=JSON.parse(run(0,"inspect",archive,"conversation-1")).rows[0];
      expect(inspected.sourceMetadata).toEqual({gizmo_id:"project-fixture",gizmo_type:"snorlax",is_archived:true});
      expect(inspected.provenance.sourceFile).toBe("ChatGPT-Fixture_Title.json");
      expect(inspected.messages.find((m:{messageId:string})=>m.messageId==="message-user-1").messageCreated.originalJson).toBe("1700000001.123456789");
      expect(JSON.parse(run(0,"search",archive,"--query","synthetic fixture")).count).toBe(1);
      const exported=path.join(root,"result.json");
      run(0,"export",archive,"--output",exported,"--unit","conversations");
      expect(JSON.parse(await readFile(exported,"utf8")).rows[0].provenance.acquisition.exporter).toBe("pionxzh/chatgpt-exporter");
      expect(JSON.parse(run(0,"import-pionxzh",source,archive)).unchanged).toBe(true);
      const before=await tree(archive);
      await writeFile(source,text.replace("Synthetic conversation","Updated fixture"));
      run(1,"import-pionxzh",source,archive);
      expect(await tree(archive)).toEqual(before);
      const updated=JSON.parse(run(0,"import-pionxzh",source,later));
      expect(updated.snapshotId).not.toBe(result.snapshotId);
      expect(JSON.parse(run(0,"verify",archive)).counts.valid).toBe(1);
      expect(JSON.parse(run(0,"verify",later)).counts.valid).toBe(1);
      const manifest=path.join(later,"archive.json");
      await writeFile(manifest,(await readFile(manifest,"utf8")).replace("user_declared","invented"));
      run(1,"verify",later);
    }finally{await rm(root,{recursive:true,force:true});}
  },60000);
  it("reconciles batch arrays and reports missing, ambiguous, malformed and conflicting evidence",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-pion-batch-"));
    try{
      const input=path.join(root,"input");
      const {mkdir}=await import("node:fs/promises");
      await mkdir(input);
      const a=conversationDetail(),b=conversationDetail({id:"another"});
      await writeFile(path.join(input,"chatgpt-export-part-01-of-02.json"),JSON.stringify([a,a]));
      const missing=path.join(root,"missing");
      expect(JSON.parse(run(2,"import-pionxzh",input,missing))).toMatchObject({counts:{valid:1,duplicate:1},sourceWarnings:["missing_export_batch_parts"]});
      run(2,"verify",missing);
      await writeFile(path.join(input,"chatgpt-export-part-02-of-02.json"),JSON.stringify([b]));
      const good=path.join(root,"good");
      expect(JSON.parse(run(0,"import-pionxzh",input,good))).toMatchObject({counts:{valid:2,duplicate:1},sourceWarnings:[]});
      run(0,"verify",good);
      await writeFile(path.join(input,"chatgpt-export.json"),JSON.stringify([{...a,title:"Changed"}]));
      await writeFile(path.join(input,"broken.json"),'{"id":"a","id":"b"}');
      await writeFile(path.join(input,"empty.json"),"[]");
      const conflict=path.join(root,"conflict");
      expect(JSON.parse(run(2,"import-pionxzh",input,conflict))).toMatchObject({counts:{valid:1,conflict:3},sourceWarnings:["ambiguous_export_batch","empty_export_file"]});
      expect(JSON.parse(run(2,"list",conflict)).count).toBe(1);
      run(2,"verify",conflict);
    }finally{await rm(root,{recursive:true,force:true});}
  },60000);
});

describe("official source metadata",()=>{
  it("exposes supplied project, archive, star and pin fields in JSON views without changing CSV columns",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-official-metadata-"));
    try{
      const project={...conversationDetail({title:"In project"}),gizmo_id:"g-p-fixture",is_archived:true,is_starred:false,pinned_time:null};
      const plain=conversationDetail({id:"plain",title:"No metadata"});
      const source=path.join(root,"synthetic.zip"),archive=path.join(root,"snapshot");
      await writeFile(source,zipSync({"conversations.json":strToU8(JSON.stringify([project,plain]))}));
      run(0,"import",source,archive);
      const inspected=JSON.parse(run(0,"inspect",archive,"conversation-1")).rows[0];
      expect(inspected.sourceMetadata).toEqual({gizmo_id:"g-p-fixture",is_archived:true,is_starred:false,pinned_time:null});
      // Absent fields stay absent: consumers must not read them as false.
      expect(JSON.parse(run(0,"inspect",archive,"plain")).rows[0].sourceMetadata).toEqual({});
      const exported=path.join(root,"conversations.json");
      run(0,"export",archive,"--output",exported,"--unit","conversations");
      expect(JSON.parse(await readFile(exported,"utf8")).rows.find((r:{conversationId:string})=>r.conversationId==="conversation-1").sourceMetadata.gizmo_id).toBe("g-p-fixture");
      const csv=path.join(root,"conversations.csv");
      run(0,"export",archive,"--output",csv,"--unit","conversations","--format","csv");
      expect((await readFile(csv,"utf8")).split("\r\n")[0]).not.toContain("sourceMetadata");
    } finally { await rm(root,{recursive:true,force:true}); }
  });
  it("exposes the project template identity that current official exports use instead of gizmo_id",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-official-template-"));
    try{
      // Synthetic shape of a current official export: no gizmo_id; project membership as conversation_template_id.
      const inProject={...conversationDetail({title:"Template project"}),conversation_template_id:"g-p-template",is_archived:false};
      const outside={...conversationDetail({id:"outside",title:"Outside"}),conversation_template_id:null,is_archived:false};
      const source=path.join(root,"synthetic.zip"),archive=path.join(root,"snapshot");
      await writeFile(source,zipSync({"conversations.json":strToU8(JSON.stringify([inProject,outside]))}));
      run(0,"import",source,archive);
      expect(JSON.parse(run(0,"inspect",archive,"conversation-1")).rows[0].sourceMetadata).toEqual({conversation_template_id:"g-p-template",is_archived:false});
      // An explicit null is supplied data (known to be outside a project), distinct from an absent field.
      expect(JSON.parse(run(0,"inspect",archive,"outside")).rows[0].sourceMetadata).toEqual({conversation_template_id:null,is_archived:false});
    } finally { await rm(root,{recursive:true,force:true}); }
  });
});
