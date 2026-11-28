import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { parseArgs } from "node:util";
import { openRetrievalService } from "./service";
import { createArchiveServer } from "./server";

try {
  const {values:v}=parseArgs({options:{index:{type:"string"},catalog:{type:"string"},scope:{type:"string"}},strict:true});
  if(!v.index||!v.catalog||!v.scope)throw new Error("Configuration required");
  const service=await openRetrievalService(v.index,v.catalog,v.scope);
  const adapter=createArchiveServer(service);
  const handle=serveStdio(()=>adapter.server,{transport:new StdioServerTransport(process.stdin,process.stdout,{maxBufferSize:64*1024}),onerror:()=>console.error("ChatArchive MCP transport error")});
  let stopped=false;
  const stop=()=>{if(stopped)return;stopped=true;adapter.close();void handle.close().catch(()=>{process.exitCode=1;});};
  process.stdin.once("end",stop);
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
} catch {
  console.error("ChatArchive MCP startup refused. Supply --index, --catalog and --scope for matching private archives.");
  process.exitCode=1;
}
