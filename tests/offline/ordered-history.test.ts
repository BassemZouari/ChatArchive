import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { MemoryArchiveFileSystem } from "../../src/core/filesystem";
import { sha256Hex } from "../../src/core/hash";
import { reconcileOrderedHistory, verifyOrderedHistoryEvidence, type PageObservation } from "../../src/offline/ordered-history";
import { parseConversationDetail } from "../../src/chatgpt/envelopes";

const scope = { workspaceFingerprint: "a".repeat(32), conversationId: "synthetic-history" };
const message = (id: string, timestamp = "1700000000.123456789") =>
  '{"id":'+JSON.stringify(id)+',"author":{"role":"user"},"create_time":'+timestamp+',"content":{"content_type":"text","parts":["Synthetic fixture"]}}';
const page = (messages: string[], previous: boolean, next: boolean, cursor: string | null, identity = '"conversation_id":"synthetic-history",') =>
  '{'+identity+'"messages":['+messages.join(",")+'],"page_info":{"has_previous_page":'+previous+',"has_next_page":'+next+',"start_cursor":'+JSON.stringify(cursor)+'}}';
const observation = (before: string | null, bodyText: string): PageObservation => ({ ...scope, before, bodyText });
const observations = () => [
  observation(null,page([message("m3"),message("m4","null")],true,false,"boundary")),
  observation("boundary",page([message("m1",'"2026-11-01T12:00:00.123456+01:00"'),message("m2"),message("m3")],false,true,null,"")),
];

describe("local ordered-history compatibility evidence (no transport)",()=>{
  it("reconciles ordered pages, records duplicate boundary observations and preserves exact timestamps",async()=>{
    const input=observations();
    const result=await reconcileOrderedHistory(scope,input);
    expect(result.kind).toBe("chatarchive-ordered-history-candidate");
    expect(result.coverage).toEqual({representation:"reconstructed_ordered_history",pages:"cursor_exhausted",branches:"unknown",account:"unknown",relationships:"not_supplied"});
    expect(result.messages.map(m=>m.id)).toEqual(["m1","m2","m3","m4"]);
    expect(result.messages[0]!.created.originalJson).toBe('"2026-11-01T12:00:00.123456+01:00"');
    expect(result.messages[2]!.created.originalJson).toBe("1700000000.123456789");
    expect(result.messages[3]!.created).toEqual({originalJson:"null",unixSeconds:null});
    expect(result.messages[2]!.observations).toHaveLength(2);
    expect(result.pages[1]!.identityBinding).toBe("request_context_only");
    expect(result.pages[0]!.sha256).toBe(await sha256Hex(input[0]!.bodyText));
    expect(()=>parseConversationDetail(result)).toThrow();
    expect(await reconcileOrderedHistory(scope,input)).toEqual(result);
  });

  it("accepts disjoint adjacent pages but records that overlap is not established",async()=>{
    const input=[observation(null,page([message("m2")],true,false,"c")),observation("c",page([message("m1")],false,true,null))];
    const result=await reconcileOrderedHistory(scope,input);
    expect(result.messages.map(m=>m.id)).toEqual(["m1","m2"]);
    expect(result.pages[1]!.overlapCount).toBe(0);
  });

  it("rejects missing or conflicting identity, wrong scope, cursor mismatch, premature or excessive pages",async()=>{
    const [first,older]=observations();
    const invalid: PageObservation[][] = [
      [observation(null,page([message("m1")],false,false,null,""))],
      [observation(null,page([message("m1")],false,false,null,'"conversation_id":"synthetic-history","id":"other",'))],
      [first!,{...older!,workspaceFingerprint:"b".repeat(32)}],
      [first!,{...older!,before:"other"}],
      [first!],
      [first!,older!,older!],
      [first!,observation("boundary",page([message("m1")],false,true,null,'"conversation":{"id":"other"},'))],
      [first!,observation("boundary",page([message("m1")],false,false,null))],
      [first!,observation("boundary",page([message("m1")],true,true,"boundary"))],
    ];
    for(const input of invalid) await expect(reconcileOrderedHistory(scope,input)).rejects.toThrow();
  });

  it("rejects reordered/duplicate identities, no progress, changed boundary and precision conflicts",async()=>{
    const first=observations()[0]!;
    const invalid=[
      [message("m3"),message("m4","null")],
      [message("m1"),message("m4","null")],
      [message("m1"),message("m1")],
      [message("m1"),message("m3","1700000000.123456788")],
      [message("m1"),message("m3").replace("Synthetic fixture","Different fixture")],
      [],
    ];
    for(const messages of invalid) await expect(reconcileOrderedHistory(scope,[first,observation("boundary",page(messages,false,true,null))])).rejects.toThrow();
  });

  it("validates exact local evidence independently of a supplied derived view",async()=>{
    const input=observations(), result=await reconcileOrderedHistory(scope,input);
    const storage=new Map(await Promise.all(input.map(async p=>[await sha256Hex(p.bodyText),p.bodyText] as const)));
    const read=async(hash:string)=>storage.get(hash);
    expect(await verifyOrderedHistoryEvidence(scope,result,read)).toBe(true);
    expect(await verifyOrderedHistoryEvidence(scope,{...result,messages:result.messages.slice(1)},read)).toBe(false);
    expect(await verifyOrderedHistoryEvidence(scope,{...result,coverage:{...result.coverage,branches:"complete"}},read)).toBe(false);
    expect(await verifyOrderedHistoryEvidence(scope,{...result,pages:result.pages.slice(1)},read)).toBe(false);
    expect(await verifyOrderedHistoryEvidence(scope,{...result,pages:result.pages.map(p=>({...p,sha256:"z".repeat(64)}))},read)).toBe(false);
    storage.set(result.pages[1]!.sha256,"{}");
    expect(await verifyOrderedHistoryEvidence(scope,result,read)).toBe(false);
  });

  it("replays a persisted synthetic revision without modifying its evidence", async () => {
    const fs = new MemoryArchiveFileSystem();
    const first = observations();
    const revised = observations();
    revised[0] = observation(null,page([message("m3"),message("m4","null"),message("m5")],true,false,"boundary"));
    const claims = [];
    for (const input of [first,revised]) {
      const claim = await reconcileOrderedHistory(scope,input);
      claims.push(claim);
      for (const observation of input) {
        const hash=await sha256Hex(observation.bodyText);
        const name="source/compatibility/page-"+hash+".json";
        if (!await fs.exists(name)) await fs.writeTextAtomic(name,observation.bodyText);
        else expect(await fs.readText(name)).toBe(observation.bodyText);
      }
      const derived = JSON.stringify(claim);
      await fs.writeTextAtomic("candidate-"+await sha256Hex(derived)+".json",derived);
    }
    const paths=fs.paths().sort();
    const before=await Promise.all(paths.map(p=>fs.readText(p)));
    const read=(hash:string)=>fs.readText("source/compatibility/page-"+hash+".json");
    expect(await verifyOrderedHistoryEvidence(scope,claims[0],read)).toBe(true);
    expect(await verifyOrderedHistoryEvidence(scope,claims[1],read)).toBe(true);
    expect(claims[0]!.messages).toHaveLength(4);
    expect(claims[1]!.messages).toHaveLength(5);
    expect(paths.filter(p=>p.startsWith("source/")).length).toBe(3);
    expect(fs.paths().sort()).toEqual(paths);
    expect(await Promise.all(paths.map(p=>fs.readText(p)))).toEqual(before);
  });

  it("reconciles arbitrary deterministic overlapping page boundaries", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({min:2,max:25}),fc.integer({min:1,max:8}),
      async (n,chunk) => {
        const rows=Array.from({length:n},(_,i)=>message("message-"+i));
        const input:PageObservation[]=[];
        let end=n, before:string|null=null;
        while(end>0) {
          const start=Math.max(0,end-chunk);
          const cursor=start?"cursor-"+start:null;
          input.push(observation(before,page(rows.slice(start,Math.min(n,end+(input.length?1:0))),start>0,input.length>0,cursor)));
          before=cursor;end=start;
        }
        const result=await reconcileOrderedHistory(scope,input);
        expect(result.messages.map(row=>row.id)).toEqual(rows.map((_,i)=>"message-"+i));
      }),{seed:28112026,numRuns:40});
  });

  it("refuses duplicate JSON members, invalid timestamps, malformed flags and oversized evidence",async()=>{
    for (const text of [
      page([message("m1",'"2026-02-30T00:00:00Z"')],false,false,null),
      page([message("m1",'"2026-01-01T00:00:00"')],false,false,null),
      page([message("m1").replace('"id":"m1"','"id":"m1","id":"m2"')],false,false,null),
      page([message("m1")],false,false,null).replace('"has_next_page":false','"has_next_page":0'),
    ]) await expect(reconcileOrderedHistory(scope,[observation(null,text)])).rejects.toThrow();
    await expect(reconcileOrderedHistory(scope,[observation(null,page([message("m1")],false,false,null).replace("Synthetic fixture", "\ud800"))])).rejects.toThrow();
    await expect(reconcileOrderedHistory(scope,observations(),{maxPages:1,maxBytes:100000})).rejects.toThrow();
    await expect(reconcileOrderedHistory(scope,observations(),{maxPages:5,maxBytes:10})).rejects.toThrow();
  });
});
