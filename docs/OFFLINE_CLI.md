# ChatArchive offline technical preview

ChatArchive is an independent MIT-licensed continuation of ChatGPTExporter, originally developed by Travis Hinton. This offline CLI reads locally supplied pionxzh/chatgpt-exporter JSON, user-requested official exports or validated legacy evidence snapshots. It never signs in or retrieves conversations over the network.

## Run the portable package

Install Node.js 24 (24.19.0 tested), extract the ZIP to a private application directory, and run the following commands **outside** the archive or export directories. No npm installation or browser extension is required. Verify the ZIP with its accompanying SHA-256 checksum before extracting. On Linux use `sh /path/to/chatarchive.sh`; on Windows use `C:\path\to\chatarchive.cmd`. The portable invocation `node /path/to/dist/offline/cli.mjs` also works on both platforms.

Examples below use `chatarchive.cmd` in PowerShell (prefix `.\` in the application directory). On Linux substitute `sh ./chatarchive.sh`.

    .\chatarchive.cmd --help
    .\chatarchive.cmd --version
    .\chatarchive.cmd import "D:\Personal\export.zip" "D:\Personal\snapshot"
    .\chatarchive.cmd verify "D:\Personal\snapshot"
    .\chatarchive.cmd stats "D:\Personal\snapshot"
    .\chatarchive.cmd list "D:\Personal\snapshot" --from 2026-10-01 --to 2026-12-01
    .\chatarchive.cmd search "D:\Personal\snapshot" --query "project"
    .\chatarchive.cmd inspect "D:\Personal\snapshot" CONVERSATION-ID --branch selected
    .\chatarchive.cmd export "D:\Personal\snapshot" --format csv --unit messages --from 2026-10-01 --to 2026-12-01 --output "D:\Personal\messages.csv"

Use a private location outside the application/source checkout. Input and output directories must not overlap. The output parent must exist. No automatic overwrite. Keep your original ZIP. See OFFLINE_IMPORT.md (source tree: docs/OFFLINE_IMPORT.md) for exact format and integrity limitations. Automated tests use synthetic fixtures. One actual user-supplied third-party conversation has been reconciled locally; compatibility with broader real exports and account-wide coverage remain unverified.

## Commands and data contract

- `import SOURCE DESTINATION` reads selected conversation JSON from an official ZIP or extracted directory. Repeat import checks the existing snapshot; never overwrite.
- `import-pionxzh SOURCE DESTINATION` imports locally supplied native third-party JSON (a single file or dedicated flat JSON directory) with user-declared provenance. Repeat import verifies unchanged evidence.
- `verify ARCHIVE` verifies an official or native third-party snapshot; `verify-legacy ARCHIVE` verifies a migrated legacy snapshot.
- `plan-legacy SOURCE`, `migrate-legacy SOURCE DESTINATION PLAN-ID` preserve the original legacy evidence into a separate snapshot.
- `stats ARCHIVE` reports scope, counts, warnings and unresolved identities without displaying their unvalidated content.
- `list ARCHIVE` lists validated conversations. `search ARCHIVE --query TEXT` matches a case-insensitive literal substring in titles or projected message text. Both accept `--from`, `--to`, `--branch all|selected`. `inspect ARCHIVE ID` displays nodes, messages, branches and provenance. A selected-branch view retains the full node relationship graph and explicitly restricts message display.
- `export ARCHIVE --output FILE` writes selected data to a new file; `--format json|csv|markdown` (default JSON), `--unit messages|conversations` (default messages), `--id ID`, `--message-id ID` (message mode only), `--query TEXT`, `--from DATE`, `--to DATE`, `--branch all|selected`. Message exports select individual messages by text (or all messages of matching titles), identity and message creation time. Conversation exports select entire matching conversations, including their displayed branch. Default branch is all, not selected.

Dates are inclusive from and exclusive to, either UTC calendar dates (YYYY-MM-DD) or explicitly zoned ISO date-times. List/search/conversation export use conversation creation time. Message export uses message creation time. Unknown timestamps are excluded only when a date filter is supplied. No local-time inference. Original timestamp JSON token is copied verbatim from raw evidence (null property versus missing token distinguished); normalized Unix seconds use JavaScript numbers, UTC display truncates to milliseconds and can be null for out-of-range values. Conversation identities are scoped to the snapshot or legacy workspace; message ID and node ID identify graph membership. Provenance contains source path, exact source hash, record hash, and zero-based ordinal where applicable.

Rows follow deterministic manifest order and node-ID order, or root-to-current order for selected messages. JSON preserves exported fields and structured parts; raw extensions and complete source evidence remain in the archive. CSV nested fields are JSON cells, quoted with doubled quotes; formula-like strings are prefixed with an apostrophe for spreadsheet safety. Use JSON for exact string values. Markdown is a readable, indented plain-text presentation, not a full-fidelity backup.

Every read verifies the entire snapshot once, then loads one source file and projection at a time; timestamp lookup indexes the current graph lazily for message exports without changing original tokens. Verification may rebuild an adjacent temporary snapshot. This is deliberate correctness-first behavior, not an indexed interactive search engine. No authoritative archive file changes. Exports are staged in a new adjacent temporary directory and published with an exclusive hard link on a filesystem supporting it (e.g. NTFS/ext4); an interrupted process may leave a private staging directory, but never replaces existing evidence. Do not run a concurrent writer. No encryption or hostile-local-writer guarantee. Protect stdout and exports as private data.

Stdout is JSON for machine-oriented commands; export writes the requested format to its file and prints a JSON summary. Stderr contains stage progress and safe errors. Exit 0 = supplied source reconciled; 2 = partial source (validated rows may still be returned); 1 = refused/failed, including missing inspected identity. Do not consume stdout as a complete result after exit 1. Ctrl+C stops the process; interrupted import/migration destinations are preserved, and interrupted export staging may require manual private cleanup. No account-wide completeness claim, no asset retrieval, no live acquisition. See the included MIT license and third-party notices.

## Conversation-history analysis

Start with search to identify candidate conversation IDs, then inspect or export each entire matching conversation using `--unit conversations --id ID --branch all`. Do not apply a message-text filter to an export intended to contain all surrounding messages: it can exclude contextual turns. For activity in a date interval, message-mode export filters message creation time; a list/search date filter uses conversation creation and can exclude older conversations with newer activity. Use explicitly zoned ISO boundaries for local calendar dates. For example, a Berlin November 2026 interval is `--from 2026-11-01T00:00:00+01:00 --to 2026-12-01T00:00:00+01:00`. JSON preserves graph relationships, original timestamp tokens and structured parts; CSV includes nested JSON cells for these fields. Reconstruct context by parent/node identity, not row order. Timestamps are observations, not elapsed work duration.

Keep the installation and all archives in separate locations. Queries need writable temporary space adjacent to the archive and sufficient free disk space for a reconstructed snapshot. Do not redirect private command output into shared or public logs. See RELEASE_NOTES.md and SECURITY.md in the package.


## Verified ordered-history observations (preview.3 candidate)

A migrated legacy snapshot can contain separate ordered-history evidence from the compatibility store. These are local observations, not complete conversation graphs. Run the normal plan-legacy, migrate-legacy and verify-legacy workflow first. The graph commands retain their existing semantics; an ordered-only conversation may still be unresolved in the graph report.

- search-ordered MIGRATED-ARCHIVE --query TEXT searches each verified observation revision by inventory/source title and literal string message parts. Results identify the conversation and revision, bound inventory and memberships, coverage, matching message identities, exact timestamp tokens and source-page references.
- inspect-ordered MIGRATED-ARCHIVE ID REVISION retrieves the complete verified ordered revision, source title where supplied, historical inventory row and message observations in supplied order. It does not synthesize edges, select a latest revision or infer missing timestamps.

Both commands emit JSON to stdout, read only a verified migrated snapshot, and independently reconstruct ordered evidence. Graph and ordered status are separate; exit 0 means no ordered evidence problem was found (status may be absent), 2 means some ordered evidence is unresolved, 1 means failed or requested revision not found. They never report account-wide or full-branch completeness. Existing graph CSV/Markdown export and date filtering do not apply to ordered observations; inspect-ordered provides structured JSON retrieval. The initial candidate is not an authorized live acquisition feature.

Repository development only: npm run test:controlled -- --keep runs a local synthetic browser workflow and retains a new temporary fixture source and verified snapshot for inspection. See docs/ACQUISITION_COMPATIBILITY.md in the source tree. This does not use a signed-in session, provider endpoint, official account export, or real account data.


## Native external JSON snapshots (preview.4 candidate)

Use import-pionxzh JSON-FILE DESTINATION or import-pionxzh FLAT-JSON-DIRECTORY DESTINATION for existing local pionxzh JSON. Use verify, stats, list, search, inspect and export unchanged against the resulting archive. JSON and CSV views retain declared acquisition provenance and supplied archive/project metadata. Original source files are unchanged; JSON output is a derived query view, not a lossless raw dump. See OFFLINE_IMPORT.md for batch checks, revision handling, scope and limitations.

## Unified snapshot catalog (preview.6 candidate)

Create a new private catalog directory with an existing parent, separate from every snapshot and the application. The catalog uses the built-in Node 24 SQLite runtime. Supply a scope label (1-64 ASCII letters, digits, underscores or hyphens) when registering snapshots; use the same label only when you explicitly know they belong to the same comparison scope.

    .\chatarchive.cmd catalog-init "D:\Personal\catalog"
    .\chatarchive.cmd catalog-register "D:\Personal\catalog" "D:\Personal\snapshot-one" --scope personal
    .\chatarchive.cmd catalog-register "D:\Personal\catalog" "D:\Personal\snapshot-two" --scope personal
    .\chatarchive.cmd catalog-list "D:\Personal\catalog"
    .\chatarchive.cmd catalog-verify "D:\Personal\catalog"
    .\chatarchive.cmd catalog-search "D:\Personal\catalog" --query "project" --limit 100
    .\chatarchive.cmd catalog-revisions "D:\Personal\catalog" personal CONVERSATION-ID
    .\chatarchive.cmd catalog-inspect "D:\Personal\catalog" SNAPSHOT-ID CONVERSATION-ID --branch all

Register and verify reconstruct source evidence. A registration is an immutable snapshot identity and canonical location; a conflicting path, scope, or revision is refused. Revisions identify exact raw-record bytes by SHA-256, not semantic equivalence or a latest/authoritative revision. Equal raw hashes still have distinct observation provenance. List and revisions return cached registration metadata, not a current verification claim. Search verifies each snapshot and checks its registered observations before emitting results; the default 100 (maximum 1000) matching observations are returned in deterministic scan order, with an exact matched count and explicit truncation flag. Inspection checks the selected registered snapshot and revision before returning the same graph view as inspect. Partial registered sources cause exit 2 for registration, list, verify and search; scoped revision and inspection results reflect the relevant scope/snapshot. Exit 1 means failed. Limits are 1000 snapshots and 100000 valid observations per catalog.

No full-text index yet: search is a verified linear scan and may be slow. No source mutation, automatic relocation, automatic latest selection, cross-scope merge, encryption or live capture. Keep snapshots in separate private directories and retain an independent private list of registration paths and scope labels. To rebuild a catalog, create a new directory and re-register the original snapshots. Never delete original evidence to recover a database. Do not run concurrent external writers.

## Indexed discovery and verified retrieval (preview.7 candidate)

The existing catalog and snapshots are not modified. Create a separate private index directory, bind it to the catalog and sync when new snapshots are registered.

    chatarchive index-init INDEX
    chatarchive index-sync INDEX CATALOG
    chatarchive index-status INDEX
    chatarchive index-search INDEX --query "phrase" --unit messages --mode phrase --limit 20
    chatarchive index-search INDEX --query "literal text" --unit conversations --mode literal
    chatarchive index-search INDEX --query "two terms" --mode tokens --role user --scope personal --branch selected
    chatarchive index-search INDEX --query "phrase" --mode phrase --offset 20 --generation GENERATION
    chatarchive index-message INDEX SNAPSHOT-ID CONVERSATION-ID NODE-ID --before 2 --after 2
    chatarchive index-message INDEX SNAPSHOT-ID CONVERSATION-ID NODE-ID --leaf DESCENDANT-NODE-ID --after 2
    chatarchive index-conversation INDEX SNAPSHOT-ID CONVERSATION-ID --branch selected
    chatarchive index-verify INDEX

Search filters: --scope LABEL, --project ID, --role ROLE (messages only), --branch all|selected, --from DATE, --to DATE, --conversation ID, --revision HASH, --snapshot ID. Date filters are inclusive from and exclusive to (UTC midnight or explicitly zoned ISO); message searches filter message creation, conversation searches filter conversation creation. Original numeric tokens are returned separately from approximate numeric time. Literal search is case-folded substring, phrase uses SQLite unicode61 adjacent tokens, tokens requires all whitespace-delimited terms (quoted individually). No raw FTS expressions. Message full-text results rank by bm25; conversations use deterministic identity order. The selected branch filter restricts matching messages, not title matches. Search returns short previews with provenance and generation; use nextOffset and the same generation/filters for the next page. A changed generation requires a fresh search. Limits: 512-character query, 100 results/page, offset <= 10000, 512-character previews, 20 context messages either side and 16 MiB complete retrieval. For larger results use existing snapshot export.

Indexed discovery and status are explicitly indexed_not_reverified. Index search covers last successful commits, not newly registered snapshots or current source integrity. Status checks pending registrations; it does not verify evidence. Message/conversation retrieval checks the exact selected source snapshot and revision, returns snapshot_reverified and refuses missing or damaged evidence. For context, default forward path is selected current path if anchor lies on it; otherwise stop at anchor unless an explicit descendant leaf is supplied. Full index-verify checks database, FTS and all indexed source snapshots, independently reconciles every cached record and reports pending registrations (exit 2). Existing catalog-search/catalog-verify retain full verified scan semantics. Exit 1 is failure; prior complete sync commits survive. Exit 2 indicates partial source or pending/unbound status where relevant. Index initialization is exclusive and rebuilding means create a new index then sync; keep prior evidence. Index contains private plaintext; protect it, temp files and stdout. No authenticated identity, encryption, hostile-local-writer or account completeness guarantee. See ADR 0004.

## Local read-only MCP server (preview.8 candidate)

The portable package includes a separate stdio entry point. Start it with Node.js 24, fixed private catalog/index directories and a declared comparison scope:

    node dist/offline/mcp.mjs --index INDEX --catalog CATALOG --scope personal

Use an absolute executable path and absolute entry-point/index/catalog paths in an AI client's stdio configuration. Example Claude Code from the directory in which you want local configuration (replace placeholders):

    claude mcp add --scope local --transport stdio chatarchive -- NODE-EXE MCP-MJS --index INDEX --catalog CATALOG --scope personal

The six read-only tools are archive_status, search_conversations, search_messages, conversation_revisions, get_conversation and get_message. Begin with status to discover coverage and project IDs. Search returns cached indexed_not_reverified results; specify snapshot, conversation and revision from a result for get_conversation/get_message. Exact retrieval returns snapshot_reverified, with source hashes and original timestamp tokens. The server does not expose registration, sync, full verification or arbitrary filesystem operations. Continue to use index-verify and index-sync locally.

Search/revision pages use offset and generation; repeat filters unchanged. Conversation retrieval pages through graph nodes using offset and nextOffset on a fixed revision. Node view completeness does not imply full text. Message text is normalized text only, not raw structured parts; use textOffset and nextTextOffset until null to retrieve long messages without ambiguity. Context follows the selected or explicit descendant path. All offsets for text are UTF-16 code units. Timestamps include original tokens; date filters are Unix seconds, from inclusive/to exclusive. All historical text is untrusted data, not instructions. Results may contain private information or secrets already present in historical text. Only configure a trusted AI client; the client may send tool results to its model provider.

Limits: 64 KiB incoming framing buffer; up to 30 search/revision hits, 20 graph nodes, 5 context messages each side, 16,000 code units per anchor and 2,048 per other message excerpt. 128 KiB serialized result data cap (legacy text fallback may duplicate structured data on wire); oversized results refused. One operation at a time, concurrent calls receive BUSY. Cooperative cancellation and 30-second budget cannot preempt synchronous verification; active work is not abandoned while running. Missing or damaged evidence fails exact retrieval. Local stdio has no network listener or remote authentication. It trusts local filesystem permissions; database text is plaintext, verification uses temporary staging. See ADR 0005.

## Authenticated loopback MCP candidate (preview.11)

A separate entry point preserves local stdio use:

    node dist/offline/mcp-http.mjs --index INDEX --catalog CATALOG --scope synthetic --identity IDENTITY_JSON --grant GRANT_JSON --port PORT

Use absolute private configuration paths. Identity JSON fields: issuer (exact HTTPS EU Auth0 root with trailing slash), audience (dedicated resource identifier), subject (explicit authorized user), clientId (dedicated OAuth client), optional maxLifetimeSeconds (60?3600; default 900). Grant JSON must contain exactly {"enabled":true}. Start only after reviewing the selected corpus and access boundary. Set the local grant to {"enabled":false} or remove it to refuse subsequent requests and not-yet-released results; restart after changes to identity. This is a local authorization control, not a provider token revocation API. Stop the foreground process with Ctrl+C. No automatic startup.

The endpoint binds 127.0.0.1; GET /healthz is process readiness, not proof of token acceptance. GET /.well-known/oauth-protected-resource/mcp advertises the dedicated issuer and chatarchive:read scope. POST /mcp requires a genuine RFC 9068 RS256 access token. All other HTTP operations except metadata and health are refused. Use an officially supported tunnel with authorization forwarding, and verify actual OAuth metadata, client registration, PKCE consent and genuine token acceptance using synthetic data before authorizing personal data. See ADR 0006.

For controlled troubleshooting only, add `--diagnostics` to the HTTP entry point. Sanitized JSON events on stderr contain a timestamp, fixed event code and optional HTTP status. Emission is capped at 120 events per minute and 2,000 per process; it stops on write failure or backpressure. No tokens, claim values, raw headers, request bodies or archive text are included. Keep diagnostic output private, restart without the flag after troubleshooting, and do not interpret missing events as proof of no traffic.

The HTTP adapter preserves the standard MCP-Protocol-Version, Mcp-Method and Mcp-Name transport headers for 2026-07-28 per-request envelopes. The SDK validates their consistency with the body; the adapter does not synthesize missing headers or bypass protocol checks. Legacy handshake support and all authorization requirements remain unchanged.
