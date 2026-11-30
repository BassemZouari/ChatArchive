# ADR 0007: Local-first archive access; optional remote transport

Status: proposed local-first deployment decision.

## Context

The archive is a durable evidence store, not a particular ChatGPT plugin.
Its offline import, identity, integrity, catalog, indexing and query paths
already run independently of the MCP transport. A local read-only MCP adapter
provides a narrower typed contract to multiple AI clients. Authorized local
execution can invoke either interface. Remote native discovery may be useful,
but is a separate requirement from archive retrieval and acquisition.

## Decision

Use the CLI as the administrative and direct local scripting interface;
retain the existing stdio MCP adapter for scoped read-only AI consumers.
Use an existing compatible MCP client or scoped MCPorter configuration
rather than introducing another server, protocol implementation or daemon.
Keep ingestion and data formats unchanged. The retrieval service currently
lives under src/mcp but imports the offline modules rather than an MCP SDK;
the adapter owns protocol schemas, framing, request bounds and error mapping.
No physical module move is required for this decision.

Do not make a remote HTTP adapter, gateway, tunnel, OAuth tenant, credential
store or startup supervisor a prerequisite for normal archive use. Preserve
experimental remote adapter code and historical test evidence; deployment
may remain inactive until a justified native consumer and explicit scope
authorization exist. Prefer a reviewed existing gateway to duplicate
infrastructure only if its real authorization and lifecycle contract is
sufficient. Do not equate local file access with authorization to transmit
personal records remotely.

Keep independent on-demand acquisition as a product requirement. Its
provider-specific compatibility and authorization gates remain independent;
offline import is not a replacement for it.

## Consequences

Fewer services, credentials and network boundaries for ordinary operation.
The local client must have access to the workstation and its installed
package, and process startup can add latency. A direct native connector can
offer discovery and avoid an additional execution hop; retain that option
only where measured value warrants maintenance. No assertion of universal
speed improvement: exact source verification is required in every path.

The CLI and MCP contracts overlap but differ; use the MCP fixed scope,
revision checks and bounded output for read-only AI workflows. No access
broadening, live acquisition or weakening of verification is required.
See docs/LOCAL_ACCESS.md for tested replacement and rollback criteria.
