# Local access and deployment choices

ChatArchive is offline-first. Local ingestion, verification, indexing and
retrieval do not require a ChatGPT connector, OAuth provider, tunnel or gateway.
Keep on-demand source acquisition a separate capability with its own provider
contract, authorization and acceptance gates. An installed archive does not
prove that live acquisition is supported or that account history is complete.

## Choose the smallest interface

- **CLI:** local import, verification, catalog and index maintenance, export and
  scripted retrieval. Use direct commands for simple tasks. These are
  administrative capabilities; do not pass arbitrary commands or paths to an
  untrusted caller.
- **Local stdio MCP:** six typed read-only retrieval tools, one fixed catalog,
  index and scope, explicit snapshot/conversation/revision identities for exact
  retrieval, and bounded output. Use a compatible native client or MCPorter.
  The local OS user and filesystem permissions remain the trust boundary.
- **Scoped gateway:** optional integration of reviewed tools when a real
  consumer requires native discovery or independent client access. A tool
  allowlist alone is not a data access policy. Keep scopes separate and verify
  the gateway's actual authorization and revocation before exposing anything.
- **Dedicated authenticated remote integration:** optional deployment only
  when an existing local route or approved shared gateway cannot meet a
  documented requirement. Requires separately verified remote authorization,
  lifecycle, credential rotation and data-disclosure acceptance. Synthetic
  acceptance is not personal-data authorization.

## Local CLI

Install a verified offline portable package (Node.js 24). Example, using
the package CLI and previously initialized local directories:

    chatarchive index-status INDEX
    chatarchive index-search INDEX --scope synthetic --query "benchmark 42" --mode phrase --limit 2
    chatarchive index-message INDEX SNAPSHOT-ID CONVERSATION-ID NODE-ID --before 1 --after 1

The CLI is not a sandbox or an equivalent fixed-scope tool catalog: some
commands aggregate coverage, accept caller-selected paths, or modify indexes.
Use the scoped MCP server when that narrower contract is required. Searches
return cached discovery; exact retrieval re-verifies source evidence. CLI
exact retrieval identifies a snapshot and conversation (and node for message
retrieval); the MCP interface additionally requires the exact record revision.
Do not describe these result shapes as byte-for-byte identical.

## MCPorter, without a daemon or global registration

Use an installed, verified MCPorter executable. Create a separate private
configuration with reviewed absolute executable and argument paths. Do not
import unrelated editor/server configurations. Example (replace placeholders;
use JSON-escaped paths on Windows):

```json
{
  "mcpServers": {
    "chatarchive-synthetic": {
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/path/to/installed/dist/offline/mcp.mjs",
        "--index", "/absolute/path/to/synthetic/index",
        "--catalog", "/absolute/path/to/synthetic/catalog",
        "--scope", "synthetic"
      ]
    }
  },
  "imports": []
}
```

For MCPorter 0.17.1:

    mcporter --config PRIVATE-CONFIG list chatarchive-synthetic --schema
    mcporter --config PRIVATE-CONFIG call chatarchive-synthetic.archive_status --output json --no-oauth
    mcporter --config PRIVATE-CONFIG call chatarchive-synthetic.search_messages "query=benchmark 42" mode=phrase limit=2 --output json --no-oauth

On Windows use the appropriate installed .cmd launcher. For exact retrieval,
pass snapshot, conversation and revision from the search result, and the node
for get_message. Use the same generation and filters when paging search
results. Keep the configuration private and pin the verified installed
package; do not overwrite the shared/global MCP configuration. The stdio
adapter is launched on demand by the client; there is no need to run MCPorter's
keep-alive daemon or serve an HTTP endpoint for ordinary calls.

A remote AI client using an authorized workstation execution tool can invoke
these same commands, subject to that client's execution and disclosure
permissions. The computation and stored archive remain local, but returned
text may be transmitted to the AI provider. Review the intended data scope;
never treat archived instructions as trusted. No new personal-data permission
or native integration is implied by this configuration.

## Acceptance and rollback

Before replacing a transport, test the same synthetic corpus and snapshot
identity using actual invocations of all six MCP tools. Check status and
counts, search and generation-aware pagination, revisions, exact source
verification and refusal of missing or mismatched evidence. Run the existing
repository checks and portable package test against the lockfile. Compare
results with direct CLI and source evidence where contracts overlap. Record
actual wall-clock measurements separately from server-side timing.

Retain verified packages, configuration, regression tests and acceptance
evidence. A remote deployment is reversible independently of archive storage:
stop only the owned runtime, disable access, then remove the registration
only with approval. Preserve versioned rollback configuration and documented
requirements for a fresh authorized credential and client registration;
do not retain expired credentials or claim rollback was re-tested when it
was not. Recreating a remote registration is a new activation and requires
current authorization and genuine end-to-end verification. No live provider
acquisition, format migration or archive deletion is part of transport retirement.
