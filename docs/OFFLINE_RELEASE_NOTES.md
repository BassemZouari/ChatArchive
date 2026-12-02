# ChatArchive 0.2.0-preview.13 (local candidate)

**Technical preview — local supplied-data and synthetic validation.** This is an independent MIT-licensed offline application, not an official OpenAI product or a supported live capture extension.

## Features

- Import user-requested official conversation export ZIPs or extracted directories into separately verified local snapshots.
- List, search, inspect and filter validated conversations, preserving message identities, branches and source timestamp tokens.
- Export selected data as JSON, CSV or Markdown without replacing existing files.
- Plan, migrate and verify supported historical legacy archive evidence separately.
- Portable Windows and Linux launchers, bundled locked MIT and Apache-2.0 dependencies and SHA-256 checksum. Requires Node.js 24; npm, Git and a browser are not runtime requirements.

## Changes since preview.12

- Explicit local ingest-export composes verified import, catalog registration and incremental indexing for supplied official ZIPs/directories or supported pionxzh JSON. No automatic account access or new provider transport.
- Shared canonical import preflight rejects linked sources and destination parents, checks installation and data separation, and preserves existing evidence. Dedicated single-scope catalog/index, exact snapshot identity and independent stage commits support retry without silent relocation or overwrite.
- No archive or index schema changes, new runtime dependencies, or remote permissions. Independent on-demand live acquisition remains unresolved.

## Changes since the local preview.8 baseline

- Verify official and pionxzh snapshots in place, reconstructing all expected file hashes and comparing the complete existing tree without temporary snapshot writes. Snapshot formats, exact retrieval semantics and legacy verification remain unchanged.
- Prefer direct CLI or scoped stdio MCP access. Include local access guidance in the portable package. No remote HTTP adapter or new authentication dependency is included.
- Preview.9 through preview.11 were experimental remote candidates; preview.12 continues the local-first main branch. No public release or live acquisition is implied.

## Earlier preview.8 changes

- Local read-only MCP stdio server using official TypeScript SDK v2.4.0. Six bounded, scope-isolated tools for status, discovery, revisions, exact message/context and paginated conversation retrieval. Explicit cached versus reverified provenance. Portable package includes pinned SDK/core (Apache-2.0) and Zod (MIT) with licenses. No remote endpoint or archive mutations.

## Earlier preview.7 changes

- Separate versioned SQLite FTS5 index; transactional incremental synchronization, cached literal/phrase/token discovery, metadata filters and generation-checked pagination. Explicit reverified message/context and conversation retrieval. Full index verification and rebuild from preserved snapshots. Existing catalogs and snapshots remain unchanged; indexed discovery is not current source verification.

## Earlier preview.6 changes

- Local SQLite snapshot catalog with explicit comparison scopes, transactional registration, exact raw-record revision observations, verified cross-snapshot scan and selected revision inspection. Source snapshots remain unchanged. Catalog list/revision output is cached registration metadata; text indexing is deferred.

## Earlier preview.5 changes

- Index message nodes lazily for original timestamp lookup in long graph exports.
- Avoid a redundant JSON serialization and parse of each normalized record before canonical serialization. Snapshot format, verification rules and resource limits are unchanged.

## Earlier preview.4 changes

- Native import-pionxzh command accepts original JSON filenames, individual graph objects and arrays in a single file or flat directory. Separate user-declared acquisition provenance; immutable original bytes and explicit missing batch warnings.
- Existing graph retrieval and verification operate on third-party snapshots; real user-supplied single-conversation and multi-conversation datasets reconciled locally. Automated tests remain synthetic.

## Earlier preview.3 changes

- Read-only ordered-history search and exact revision inspection from verified migrated snapshots; graph and ordered coverage remain distinct.
- Reuse strict JSON validation in a browser-safe core module without changing existing parser limits.
- Repository-only controlled Chromium/OPFS acceptance runs the graph and ordered-history lifecycle, including interruption recovery, migration and CLI retrieval. No live-provider integration is enabled.

## Earlier preview.2 changes

- Clarified complete-conversation versus matching-message export, UTC date boundaries, temporary disk space and private output handling.
- Include this release note and the security policy in the portable package.
- Stabilized the inherited synthetic browser-test checkpoint observer against transient filesystem entry disappearance. This does not change offline archive semantics or enable live acquisition.

## Known limitations

Only the documented conversation JSON formats are supported; broader real-world export variants and complete account coverage have not been validated. Account-wide completeness is unknown; assets and account artifacts are not imported from official exports. Read operations fully verify the snapshot before querying and require adjacent temporary space. Large archives may be slow or exceed documented parser/resource limits. Export requires a filesystem supporting hard links. No overwrite, no multi-writer safety claim, no encryption and no production support guarantee.

Use a private installation directory and keep original exports separately. Treat archives, stdout and exported files as sensitive. Do not submit them to GitHub or CI. Consult README.md and OFFLINE_IMPORT.md in this package for commands and integrity limits, SECURITY.md for private vulnerability reporting, and LICENSE and THIRD_PARTY_NOTICES.txt for attribution.

No live-provider retrieval is supported. Import existing local third-party JSON or official export files; no provider requests are performed. This package excludes the inherited browser extension.
