import { describe,it,expect,beforeAll } from "vitest";
import { createServer } from "node:net";
import { once } from "node:events";
import { generateKeyPair, SignJWT, createLocalJWKSet, exportJWK } from "jose";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { conversationDetail } from "../fixtures/chatgpt";
import { createRemoteServer } from "../../src/mcp/http";
import { parseIdentity, tokenVerifier, grantEnabled, READ_SCOPE } from "../../src/mcp/oauth";
import { openRetrievalService } from "../../src/mcp/service";

const cli=path.resolve("dist/offline/cli.mjs");
beforeAll(()=>execFileSync(process.execPath,["scripts/build-offline.mjs"]));
const run=(...a:string[])=>JSON.parse(execFileSync(process.execPath,[cli,...a],{encoding:"utf8"}));
async function port(){
  const s=createServer();s.listen(0,"127.0.0.1");await once(s,"listening");
  const a=s.address();if(!a||typeof a==="string")throw new Error("No port");
  await new Promise<void>(r=>s.close(()=>r()));return a.port;
}
describe("authenticated stateless MCP",()=>{
  it("checks exact RFC 9068 access token claims and key identity",async()=>{
    const i=parseIdentity({issuer:"https://fixture.eu.auth0.com/",audience:"https://archive.example/mcp",subject:"authorized-user",clientId:"fixture-client"});
    const {privateKey,publicKey}=await generateKeyPair("RS256");
    const other=await generateKeyPair("RS256");
    const key=createLocalJWKSet({keys:[{...await exportJWK(publicKey),kid:"fixture",alg:"RS256",use:"sig"}]});
    const verify=tokenVerifier(i,key);
    const now=Math.floor(Date.now()/1000);
    const payload={iss:i.issuer,aud:i.audience,sub:i.subject,client_id:i.clientId,scope:READ_SCOPE,iat:now,exp:now+600,jti:"fixture"};
    const sign=(extra:Record<string,unknown>={},header:Record<string,unknown>={},k=privateKey)=>new SignJWT({...payload,...extra}).setProtectedHeader({alg:"RS256",typ:"at+jwt",kid:"fixture",...header}).sign(k);
    expect(await verify(await sign())).toEqual({expiresAt:now+600});
    for(const changes of [{iss:"https://other.eu.auth0.com/"},{aud:"https://wrong.example/mcp"},{sub:"other"},{client_id:"other"},{scope:"other"},{exp:now-1},{nbf:now+300},{iat:now+60},{exp:now+3601},{jti:""},{scope:undefined},{exp:undefined}]){
      expect(await verify(await sign(changes))).toBeNull();
    }
    for(const h of [{typ:"JWT"},{kid:"unknown"},{jku:"https://wrong.example/jwks"},{jwk:{kty:"RSA"}},{x5u:"https://wrong.example"}])expect(await verify(await sign({},h))).toBeNull();
    expect(await verify(await sign({}, {}, other.privateKey))).toBeNull();
    expect(await verify("not-a-token")).toBeNull();
    expect(await verify("x".repeat(16385))).toBeNull();
    expect(await verify(await new SignJWT(payload).setProtectedHeader({alg:"HS256",typ:"at+jwt",kid:"fixture"}).sign(new Uint8Array(32)))).toBeNull();
  },20000);
  it("gates every HTTP call, rechecks revocation before disclosure and keeps source data unchanged",async()=>{
    const root=await mkdtemp(path.join(tmpdir(),"chatarchive-auth-http-"));
    let app:ReturnType<typeof createRemoteServer>|undefined;
    try{
      const input=path.join(root,"input"),archive=path.join(root,"archive"),catalog=path.join(root,"catalog"),index=path.join(root,"index");
      await mkdir(input);await writeFile(path.join(input,"fixture.json"),JSON.stringify([conversationDetail({title:"Synthetic HTTP acceptance"})]));
      run("import-pionxzh",input,archive);run("catalog-init",catalog);run("catalog-register",catalog,archive,"--scope","synthetic");run("index-init",index);run("index-sync",index,catalog);
      const grant=path.join(root,"grant.json");await writeFile(grant,'{"enabled":true}');
      const prt=await port(),base="http://127.0.0.1:"+prt;
      const i=parseIdentity({issuer:"https://fixture.eu.auth0.com/",audience:base+"/mcp",subject:"authorized-user",clientId:"fixture-client"});
      const keys=await generateKeyPair("RS256");
      const jwks=createLocalJWKSet({keys:[{...await exportJWK(keys.publicKey),kid:"key",alg:"RS256",use:"sig"}]});
      const verify=tokenVerifier(i,jwks);
      const now=Math.floor(Date.now()/1000);
      const token=await new SignJWT({iss:i.issuer,aud:i.audience,sub:i.subject,client_id:i.clientId,scope:READ_SCOPE,iat:now,exp:now+600,jti:"fixture"}).setProtectedHeader({alg:"RS256",typ:"at+jwt",kid:"key"}).sign(keys.privateKey);
      const service=await openRetrievalService(index,catalog,"synthetic");
      let revokeOnRelease=false,checks=0;
      app=createRemoteServer(service,{port:prt,identity:i,grant},verify,async()=>{checks++;if(revokeOnRelease&&checks===2)return false;return grantEnabled(grant);});
      app.server.listen(prt,"127.0.0.1");await once(app.server,"listening");
      const send=(method:string,params:Record<string,unknown>={},auth:string|null=token,headers:Record<string,string>={})=>fetch(base+"/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream",...(auth?{authorization:"Bearer "+auth}:{}),...headers},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
      const decode=async(r:Response)=>{const text=await r.text();return r.headers.get("content-type")?.includes("text/event-stream")?JSON.parse(text.split("\n").find(x=>x.startsWith("data: "))!.slice(6)):JSON.parse(text);};
      const meta=await fetch(base+"/.well-known/oauth-protected-resource/mcp");expect(meta.status).toBe(200);expect(await meta.json()).toMatchObject({resource:i.audience,authorization_servers:[i.issuer],scopes_supported:[READ_SCOPE]});
      const init={protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"fixture",version:"1"}};
      expect((await send("initialize",init,null)).status).toBe(401);
      expect((await send("tools/list",{},"bad")).status).toBe(401);
      expect((await send("tools/list",{},token,{origin:"https://evil.example"})).status).toBe(403);
      expect((await send("tools/list",{},token,{"mcp-session-id":"untrusted"})).status).toBe(400);
      const initialized=await decode(await send("initialize",init));expect(initialized.result.protocolVersion).toBe("2025-11-25");
      const listed=await decode(await send("tools/list"));expect(listed.result.tools).toHaveLength(6);
      for(const tool of listed.result.tools)expect((await send("tools/call",{name:tool.name,arguments:{}},null)).status).toBe(401);
      const status=await decode(await send("tools/call",{name:"archive_status",arguments:{}}));
      expect(status.result.structuredContent).toMatchObject({scope:"synthetic",observations:1,messages:2,verification:"indexed_not_reverified"});
      const search=await decode(await send("tools/call",{name:"search_conversations",arguments:{query:"Synthetic HTTP"}}));const hit=search.result.structuredContent.rows[0];
      expect(hit.conversationId).toBe("conversation-1");
      const exact=await decode(await send("tools/call",{name:"get_message",arguments:{snapshot:hit.snapshotId,conversation:hit.conversationId,revision:hit.revision,node:"user-1"}}));
      expect(exact.result.structuredContent).toMatchObject({verification:"snapshot_reverified",scope:"synthetic",anchor:{nodeId:"user-1"}});
      const invalid=await decode(await send("tools/call",{name:"search_messages",arguments:{query:"synthetic",scope:"personal",path:root}}));
      expect(Boolean(invalid.error||invalid.result.isError)).toBe(true);
      revokeOnRelease=true;checks=0;
      expect((await send("tools/call",{name:"archive_status",arguments:{}})).status).toBe(401);
      revokeOnRelease=false;await writeFile(grant,'{"enabled":false}');
      expect((await send("tools/list")).status).toBe(401);
      await writeFile(grant,'{"enabled":true}');expect((await send("tools/list")).status).toBe(200);
      expect((await send("subscriptions/listen",{})).status).toBe(400);
      const batch=await fetch(base+"/mcp",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json",accept:"application/json, text/event-stream"},body:"[]"});
      expect(batch.status).toBe(400);
      const long=await fetch(base+"/mcp",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json",accept:"application/json, text/event-stream"},body:"x".repeat(70000)});
      expect(long.status).toBe(413);
      expect((await fetch(base+"/mcp",{headers:{authorization:"Bearer "+token}})).status).toBe(405);
      await app.close();app=undefined;
      await expect(fetch(base+"/healthz")).rejects.toThrow();
      expect(run("index-verify",index).messages).toBe(2);
      expect(await readFile(path.join(input,"fixture.json"),"utf8")).toContain("Synthetic HTTP acceptance");
    }finally{if(app)await app.close();await rm(root,{recursive:true,force:true});}
  },60000);
});
