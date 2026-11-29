import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createArchiveServer, type ArchiveGate } from "./server";
import { openRetrievalService, type RetrievalService } from "./service";
import { grantEnabled, parseIdentity, providerKeys, READ_SCOPE, readSmallJson, tokenVerifier, type Identity, type VerifiedIdentity } from "./oauth";
import { parseArgs } from "node:util";
import path from "node:path";

const MAX_BODY=64*1024,MAX_WIRE=512*1024;
type Config={port:number;identity:Identity;grant:string};
type Verify=(token:string)=>Promise<VerifiedIdentity|null>;
export type HttpDiagnostic="host_rejected"|"origin_rejected"|"authorization_missing"|"authorization_malformed"|"grant_disabled"|"authorization_rejected"|"session_rejected"|"method_rejected"|"content_type_rejected"|"release_rejected"|"operation_refused"|"initialize"|"server_discover"|"tools_list"|"tools_call"|"other_mcp";
type HttpObserver=(event:HttpDiagnostic,status?:number)=>void;
/** Bounded opt-in diagnostics; never buffer an unbounded stderr queue. */
export function boundedDiagnostics(write:(line:string)=>boolean) {
  let total=0,windowStart=0,windowCount=0,blocked=false;
  return (event:HttpDiagnostic|import("./oauth").TokenDiagnostic,status?:number)=>{
    if(blocked||total>=2000)return;
    const now=Date.now();
    if(now-windowStart>=60000){windowStart=now;windowCount=0;}
    if(windowCount>=120)return;
    total++;windowCount++;
    try{if(!write(JSON.stringify({time:new Date(now).toISOString(),component:"auth",event,...(status===undefined?{}:{status})})+"\n"))blocked=true;}
    catch{blocked=true;}
  };
}
function reply(res:ServerResponse,status:number,body:unknown,headers:Record<string,string>={}) {
  if(res.destroyed||res.headersSent)return;
  res.writeHead(status,{"content-type":"application/json","cache-control":"no-store",...headers});res.end(JSON.stringify(body));
}
async function body(req:IncomingMessage):Promise<Buffer> {
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of req){const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=b.length;if(size>MAX_BODY)throw new Error("Body limit");chunks.push(b);}
  return Buffer.concat(chunks);
}
/** Stateless SDK HTTP handler: fresh protocol instance per request; one shared
 * archive gate and fixed service. No session identifier grants any authority. */
export function createRemoteServer(service:RetrievalService,c:Config,verify:Verify,enabled=()=>grantEnabled(c.grant),diagnostic:HttpObserver=()=>{}) {
  const resource="http://127.0.0.1:"+c.port+"/mcp",metadata="http://127.0.0.1:"+c.port+"/.well-known/oauth-protected-resource/mcp";
  const observe:HttpObserver=(event,status)=>{try{diagnostic(event,status);}catch{/* Logging cannot change request outcomes. */}};
  const gate:ArchiveGate={active:false,closing:false};
  const handler=createMcpHandler(()=>createArchiveServer(service,gate).server,{legacy:"stateless",responseMode:"auto",maxRequestBodySize:MAX_BODY,maxSubscriptions:0});
  let inflight=0,closing=false;
  const challenge=(res:ServerResponse)=>reply(res,401,{error:"unauthorized"},{"www-authenticate":'Bearer resource_metadata="'+metadata+'", scope="'+READ_SCOPE+'"'});
  const server=createServer({maxHeaderSize:32768,requestTimeout:10000,headersTimeout:5000,keepAliveTimeout:1000},async(req,res)=>{
    if(req.headers.host!=="127.0.0.1:"+c.port){observe("host_rejected",403);reply(res,403,{error:"forbidden"});return;}
    if(req.headers.origin!==undefined&&req.headers.origin!=="http://127.0.0.1:"+c.port){observe("origin_rejected",403);reply(res,403,{error:"forbidden"});return;}
    if(req.url==="/healthz"&&req.method==="GET"){reply(res,closing?503:200,{ready:!closing});return;}
    if((req.url==="/.well-known/oauth-protected-resource/mcp"||req.url==="/.well-known/oauth-protected-resource")&&req.method==="GET"){
      reply(res,200,{resource:c.identity.audience,authorization_servers:[c.identity.issuer],scopes_supported:[READ_SCOPE],bearer_methods_supported:["header"]});return;
    }
    if(req.url!=="/mcp"){reply(res,404,{error:"not_found"});return;}
    if(closing||inflight>=4){reply(res,503,{error:"busy"});return;}
    inflight++;
    const abort=new AbortController();
    res.once("close",()=>abort.abort());
    try{
      const a=req.headers.authorization;
      if(a===undefined){observe("authorization_missing",401);challenge(res);return;}
      if(typeof a!=="string"||!/^Bearer [A-Za-z0-9_.-]{1,16384}$/i.test(a)){observe("authorization_malformed",401);challenge(res);return;}
      if(!(await enabled())){observe("grant_disabled",401);challenge(res);return;}
      const verified=await verify(a.slice(7));if(!verified){observe("authorization_rejected",401);challenge(res);return;}
      if(req.headers["mcp-session-id"]!==undefined){observe("session_rejected",400);reply(res,400,{error:"stateless_endpoint"});return;}
      if(req.method!=="POST"){observe("method_rejected",405);reply(res,405,{error:"method_not_allowed"},{"allow":"POST"});return;}
      if(!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]??"")){observe("content_type_rejected",415);reply(res,415,{error:"unsupported_media_type"});return;}
      if(Number(req.headers["content-length"]??0)>MAX_BODY){reply(res,413,{error:"request_limit"});return;}
      let payload:Buffer;
      try{payload=await body(req);}catch{reply(res,413,{error:"request_limit"});return;}
      const headers=new Headers();
      for(const name of ["content-type","accept","mcp-protocol-version","mcp-method","mcp-name"]){const value=req.headers[name];if(typeof value==="string")headers.set(name,value);}
      // This read-only server offers no subscriptions. Reject batch and
      // subscription envelopes explicitly before dispatch; they cannot hold
      // the response-buffering boundary open.
      let envelope:unknown;
      try{envelope=JSON.parse(payload.toString("utf8"));}catch{reply(res,400,{error:"invalid_json"});return;}
      if(!envelope||typeof envelope!=="object"||Array.isArray(envelope)||("method" in envelope && envelope.method==="subscriptions/listen")){reply(res,400,{error:"unsupported_envelope"});return;}
      const request=new Request(resource,{method:"POST",headers,body:new Uint8Array(payload),signal:abort.signal});
      const response=await handler.fetch(request,{authInfo:{token:a.slice(7),clientId:c.identity.clientId,scopes:[READ_SCOPE],expiresAt:verified.expiresAt}});
      // Buffer the complete bounded response before release, so a grant removed
      // during source verification or an expired token cannot leak a result.
      const reader=response.body?.getReader();const parts:Uint8Array[]=[];let bytes=0;
      if(reader){try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>MAX_WIRE)throw new Error("Response limit");parts.push(value);}}finally{await reader.cancel().catch(()=>{});}}
      if(closing||verified.expiresAt<=Math.floor(Date.now()/1000)||!(await enabled())){observe("release_rejected",401);challenge(res);return;}
      if(res.destroyed)return;
      const out:Record<string,string>={"cache-control":"no-store"};
      const type=response.headers.get("content-type");if(type)out["content-type"]=type;
      const method="method" in envelope?envelope.method:undefined;
      observe(method==="initialize"?"initialize":method==="server/discover"?"server_discover":method==="tools/list"?"tools_list":method==="tools/call"?"tools_call":"other_mcp",response.status);
      res.writeHead(response.status,out);res.end(Buffer.concat(parts));
    }catch{observe("operation_refused",500);reply(res,500,{error:"operation_refused"});}
    finally{inflight--;}
  });
  server.maxConnections=12;
  server.on("clientError",(_e,socket)=>socket.destroy());
  return {server,async close(){if(closing)return;closing=true;gate.closing=true;await handler.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));if(!gate.active)service.close();}};
}
async function main(){
  const {values:v}=parseArgs({options:{index:{type:"string"},catalog:{type:"string"},scope:{type:"string"},identity:{type:"string"},grant:{type:"string"},port:{type:"string"},diagnostics:{type:"boolean",default:false}},strict:true});
  if(!v.index||!v.catalog||!v.scope||!v.identity||!v.grant||!v.port||!path.isAbsolute(v.identity)||!path.isAbsolute(v.grant))throw new Error("Configuration required");
  const port=Number(v.port);if(!Number.isInteger(port)||port<1024||port>65535)throw new Error("Invalid port");
  const identity=parseIdentity(await readSmallJson(v.identity));
  if(!(await grantEnabled(v.grant)))throw new Error("Local grant disabled");
  const key=await providerKeys(identity);
  const service=await openRetrievalService(v.index,v.catalog,v.scope);
  const diagnostic=v.diagnostics?boundedDiagnostics(line=>process.stderr.write(line)):()=>{};
  const app=createRemoteServer(service,{port,identity,grant:v.grant},tokenVerifier(identity,key,diagnostic),undefined,diagnostic);
  try{await new Promise<void>((resolve,reject)=>{app.server.once("error",reject);app.server.listen(port,"127.0.0.1",resolve);});}
  catch(e){await app.close();throw e;}
  console.error("ChatArchive authenticated loopback ready");
  const stop=()=>{void app.close().catch(()=>{process.exitCode=1;});};
  process.once("SIGINT",stop);process.once("SIGTERM",stop);
}
if(process.argv[1]&&path.basename(process.argv[1])==="mcp-http.mjs"){
  try{await main();}catch{console.error("ChatArchive authenticated startup refused; check private configuration and provider availability.");process.exitCode=1;}
}
