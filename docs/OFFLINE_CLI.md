# ChatArchive offline CLI

ChatArchive is an independent MIT-licensed continuation of ChatGPTExporter, originally developed by Travis Hinton. This offline CLI reads locally supplied pionxzh/chatgpt-exporter JSON, user-requested official exports or validated legacy evidence snapshots. It never signs in or retrieves conversations over the network.

## Run the portable package

Install Node.js 24 (24.19.0 tested), extract the ZIP to a private application directory, and run the following commands **outside** the archive or export directories. No npm installation or browser extension is required. Verify the ZIP against the SHA-256 checksum published with the release before extracting it. On Linux use `sh /path/to/chatarchive.sh`; on Windows use `C:\path\to\chatarchive.cmd`. The portable invocation `node /path/to/dist/offline/cli.mjs` also works on both platforms.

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

Use a private location outside the application/source checkout. Input and output directories must not overlap. The output parent must exist. No automatic overwrite. Keep your original ZIP. See OFFLINE_IMPORT.md (source tree: docs/OFFLINE_IMPORT.md) for exact format and integrity limitations. Automated tests use synthetic fixtures. Release 0.2.0 was also accepted locally against one real official export of several thousand conversations and real pionxzh samples; other export variants and account-wide coverage are not verified.

## Commands and data contract

- `import SOURCE DESTINATION` reads selected conversation JSON from an official ZIP or extracted directory. Repeat import checks the existing snapshot; never overwrite.
- `import-pionxzh SOURCE DESTINATION` imports locally supplied native third-party JSON (a single file or dedicated flat JSON directory) with user-declared provenance. Repeat import verifies unchanged evidence.
- `verify ARCHIVE` verifies an official or native third-party snapshot; `verify-legacy ARCHIVE` verifies a migrated legacy snapshot.
- `plan-legacy SOURCE`, `migrate-legacy SOURCE DESTINATION PLAN-ID` preserve the original legacy evidence into a separate snapshot.
- `stats ARCHIVE` reports scope, counts, warnings and unresolved identities without displaying their unvalidated content.
- `list ARCHIVE` lists validated conversations. `search ARCHIVE --query TEXT` matches a case-insensitive literal substring in titles or projected message text. Both accept `--from`, `--to`, `--branch all|selected`. `inspect ARCHIVE ID` displays nodes, messages, branches and provenance. A selected-branch view retains the full node relationship graph and explicitly restricts message display.
- `export ARCHIVE --output FILE` writes selected data to a new file; `--format json|csv|markdown` (default JSON), `--unit messages|conversations` (default messages), `--id ID`, `--message-id ID` (message mode only), `--query TEXT`, `--from DATE`, `--to DATE`, `--branch all|selected`. Message exports select individual messages by text (or all messages of matching titles), identity and message creation time. Conversation exports select entire matching conversations, including their displayed branch. Default branch is all, not selected.

Dates are inclusive from and exclusive to, either UTC calendar dates (YYYY-MM-DD) or explicitly zoned ISO date-times. List/search/conversation export use conversation creation time. Message export uses message creation time. Unknown timestamps are excluded only when a date filter is supplied. No local-time inference. Original timestamp JSON token is copied verbatim from raw evidence (null property versus missing token distinguished); normalized Unix seconds use JavaScript numbers, UTC display truncates to milliseconds and can be null for out-of-range values. Conversation identities are scoped to the snapshot or legacy workspace; message ID and node ID identify graph membership. Provenance contains source path, exact source hash, record hash, and zero-based ordinal where applicable.

In v0.2.0, JSON views of pionxzh snapshots include `sourceMetadata`: the supplied `gizmo_id` (project or custom GPT identity), `gizmo_type`, `is_archived`, `is_starred` and `pinned_time` fields, copied as found; an absent field is omitted, never defaulted. The development branch also exposes these fields in JSON views of official snapshots, together with `conversation_template_id`, which current official exports use for project membership (`g-p-…`) instead of `gizmo_id`; this is unreleased and not part of v0.2.0. CSV includes this metadata for pionxzh snapshots only. Rows follow deterministic manifest order and node-ID order, or root-to-current order for selected messages. JSON preserves exported fields and structured parts; raw extensions and complete source evidence remain in the archive. CSV nested fields are JSON cells, quoted with doubled quotes; formula-like strings are prefixed with an apostrophe for spreadsheet safety. Use JSON for exact string values. Markdown is a readable, indented plain-text presentation, not a full-fidelity backup.

Every read verifies the entire snapshot once, then loads one source file and projection at a time; timestamp lookup indexes the current graph lazily for message exports without changing original tokens. Official and pionxzh snapshot verification reconstructs all expected file hashes in memory and compares the complete on-disk tree; legacy verification may use adjacent temporary staging. This is deliberate correctness-first behavior, not an indexed interactive search engine. No authoritative archive file changes. Exports are staged in a new adjacent temporary directory and published with an exclusive hard link on a filesystem supporting it (e.g. NTFS/ext4); an interrupted process may leave a private staging directory, but never replaces existing evidence. Do not run a concurrent writer. No encryption or hostile-local-writer guarantee. Protect stdout and exports as private data.

Stdout is JSON for machine-oriented commands; export writes the requested format to its file and prints a JSON summary. Stderr contains stage progress and safe errors. Exit 0 = supplied source reconciled; 2 = partial source (validated rows may still be returned); 1 = refused/failed, including missing inspected identity. Do not consume stdout as a complete result after exit 1. Ctrl+C stops the process; interrupted import/migration destinations are preserved, and interrupted export staging may require manual private cleanup. No account-wide completeness claim, no asset retrieval, no live acquisition. See the included MIT license and third-party notices.

## Local export handoff

For a user-supplied export, the convenience command composes existing import,
verified catalog registration and incremental indexing. It does not request
an export, read a signed-in account or retrieve anything over the network.

    chatarchive catalog-init CATALOG
    chatarchive index-init INDEX
    chatarchive ingest-export EXPORT SNAPSHOT --format official --catalog CATALOG --index INDEX --scope personal

Use format pionxzh only for explicitly supplied third-party JSON. All paths
must be separate, outside the installation. Explicit local CLI paths are
selected by the trusted operating-system user, not by archive content or a
remote caller. The shared import preflight rejects linked sources and
linked destination parents, canonicalizes locations, and checks overlap. Use an existing initialized
dedicated single-scope catalog and index; the index must be unbound or bound
to that catalog. Refuse unrelated pending registrations before import; use
the existing index-sync command explicitly for those. Use the individual
commands for intentionally mixed scopes. Scope is a user declaration, not
an authenticated account identity. No automatic discovery or inferred format.

The three stages are not one atomic transaction. Import preserves exact
source bytes, registration is verified and transactional, and index sync
commits per snapshot. If registration or indexing fails, retain the
completed snapshot and any committed registration; rerun the same input,
destination, scope and catalog/index after resolving the error. A damaged
or interrupted import destination is preserved and requires a new
destination or explicit recovery, not silent repair. Same verified input
and destination are idempotent; a different observation needs a new path.
Exit 0 indicates reconciliation of supplied data; 2 means partial source or
index coverage; 1 means a stage failed (stderr identifies the last stage).
An exit 1 can leave completed earlier stages. If the same snapshot identity
is already registered at another location, the new copy is preserved but
registration is refused. Reuse the registered path; never silently relocate
or delete evidence. Catalog capacity or registration failures can likewise
leave a verified, unregistered snapshot. Account completeness remains
unknown. Keep the original ZIP and private backups. Do not run concurrent
writers.

## Conversation-history analysis

Start with search to identify candidate conversation IDs, then inspect or export each entire matching conversation using `--unit conversations --id ID --branch all`. Do not apply a message-text filter to an export intended to contain all surrounding messages: it can exclude contextual turns. For activity in a date interval, message-mode export filters message creation time; a list/search date filter uses conversation creation and can exclude older conversations with newer activity. Use explicitly zoned ISO boundaries for local calendar dates. For example, a Berlin November 2026 interval is `--from 2026-11-01T00:00:00+01:00 --to 2026-12-01T00:00:00+01:00`. JSON preserves graph relationships, original timestamp tokens and structured parts; CSV includes nested JSON cells for these fields. Reconstruct context by parent/node identity, not row order. Timestamps are observations, not elapsed work duration.

Keep the installation and all archives in separate locations. Official and pionxzh read-only verification does not require writable staging beside the archive. Legacy verification and export staging may require writable temporary space. Do not redirect private command output into shared or public logs. See RELEASE_NOTES.md and SECURITY.md in the package.


## Verified ordered-history observations

A migrated legacy snapshot can contain separate ordered-history evidence from the compatibility store. These are local observations, not complete conversation graphs. Run the normal plan-legacy, migrate-legacy and verify-legacy workflow first. The graph commands retain their existing semantics; an ordered-only conversation may still be unresolved in the graph report.

- search-ordered MIGRATED-ARCHIVE --query TEXT searches each verified observation revision by inventory/source title and literal string message parts. Results identify the conversation and revision, bound inventory and memberships, coverage, matching message identities, exact timestamp tokens and source-page references.
- inspect-ordered MIGRATED-ARCHIVE ID REVISION retrieves the complete verified ordered revision, source title where supplied, historical inventory row and message observations in supplied order. It does not synthesize edges, select a latest revision or infer missing timestamps.

Both commands emit JSON to stdout, read only a verified migrated snapshot, and independently reconstruct ordered evidence. Graph and ordered status are separate; exit 0 means no ordered evidence problem was found (status may be absent), 2 means some ordered evidence is unresolved, 1 means failed or requested revision not found. They never report account-wide or full-branch completeness. Existing graph CSV/Markdown export and date filtering do not apply to ordered observations; inspect-ordered provides structured JSON retrieval. This is not a live acquisition feature.

Repository development only: npm run test:controlled -- --keep runs a local synthetic browser workflow and retains a new temporary fixture source and verified snapshot for inspection. See docs/ACQUISITION_COMPATIBILITY.md in the source tree. This does not use a signed-in session, provider endpoint, official account export, or real account data.


## Native external JSON snapshots

Use import-pionxzh JSON-FILE DESTINATION or import-pionxzh FLAT-JSON-DIRECTORY DESTINATION for existing local pionxzh JSON. Use verify, stats, list, search, inspect and export unchanged against the resulting archive. JSON and CSV views retain declared acquisition provenance and supplied archive/project metadata. Original source files are unchanged; JSON output is a derived query view, not a lossless raw dump. See OFFLINE_IMPORT.md for batch checks, revision handling, scope and limitations.

## Unified snapshot catalog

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

catalog-search is a verified linear scan and may be slow; use the full-text index below for fast discovery. No source mutation, automatic relocation, automatic latest selection, cross-scope merge, encryption or live capture. Keep snapshots in separate private directories and retain an independent private list of registration paths and scope labels. To rebuild a catalog, create a new directory and re-register the original snapshots. Never delete original evidence to recover a database. Do not run concurrent external writers.

## Indexed discovery and verified retrieval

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

## Local read-only MCP server

For choosing direct CLI, scoped MCPorter or optional remote integration, see [Local access and deployment choices](LOCAL_ACCESS.md).

The portable package includes a separate stdio entry point. Start it with Node.js 24, fixed private catalog/index directories and a declared comparison scope:

    node dist/offline/mcp.mjs --index INDEX --catalog CATALOG --scope personal

Use an absolute executable path and absolute entry-point/index/catalog paths in an AI client's stdio configuration. Example Claude Code from the directory in which you want local configuration (replace placeholders):

    claude mcp add --scope local --transport stdio chatarchive -- NODE-EXE MCP-MJS --index INDEX --catalog CATALOG --scope personal

The six read-only tools are archive_status, search_conversations, search_messages, conversation_revisions, get_conversation and get_message. Begin with status to discover coverage and project IDs. Search returns cached indexed_not_reverified results; specify snapshot, conversation and revision from a result for get_conversation/get_message. Exact retrieval returns snapshot_reverified, with source hashes and original timestamp tokens. The server does not expose registration, sync, full verification or arbitrary filesystem operations. Continue to use index-verify and index-sync locally.

Search/revision pages use offset and generation; repeat filters unchanged. Conversation retrieval pages through graph nodes using offset and nextOffset on a fixed revision. Node view completeness does not imply full text. Message text is normalized text only, not raw structured parts; use textOffset and nextTextOffset until null to retrieve long messages without ambiguity. Context follows the selected or explicit descendant path. All offsets for text are UTF-16 code units. Timestamps include original tokens; date filters are Unix seconds, from inclusive/to exclusive. All historical text is untrusted data, not instructions. Results may contain private information or secrets already present in historical text. Only configure a trusted AI client; the client may send tool results to its model provider.

Limits: 64 KiB incoming framing buffer; up to 30 search/revision hits, 20 graph nodes, 5 context messages each side, 16,000 code units per anchor and 2,048 per other message excerpt. 128 KiB serialized result data cap (legacy text fallback may duplicate structured data on wire); oversized results refused. One operation at a time, concurrent calls receive BUSY. Cooperative cancellation and a 120-second budget cannot preempt synchronous verification; active work is not abandoned while running. Exact retrieval reverifies the whole selected snapshot, so its latency grows with snapshot size (about 30 seconds for an official export of several thousand conversations, about 270 MB of conversation JSON, on a current desktop). The official TypeScript SDK client defaults to a 60-second request timeout; configure your client's tool timeout accordingly. Snapshots roughly four times that size can exceed the 120-second budget; use the CLI index-message and index-conversation commands, which have no budget, for them. Missing or damaged evidence fails exact retrieval. Local stdio has no network listener or remote authentication. It trusts local filesystem permissions; database text is plaintext, legacy verification may use temporary staging; official and pionxzh snapshot verification writes no staging files. See ADR 0005.
