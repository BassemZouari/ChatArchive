# Changelog

All notable changes to ChatArchive are recorded here. The project follows [Semantic Versioning](https://semver.org/). Versions before 0.2.0 were inherited from ChatGPTExporter or were technical previews.

## [Unreleased]

### Added

- `sourceMetadata` also includes `conversation_template_id` when supplied. Current official exports record project membership there (`g-p-…`) rather than in `gizmo_id`; an explicit `null` is kept as supplied.

## [0.3.0] - release candidate

### Added

- JSON views (`list`, `search`, `inspect`, `export`, `catalog-search`) of official snapshots now include `sourceMetadata` with the supplied `gizmo_id`, `gizmo_type`, `is_archived`, `is_starred` and `pinned_time` fields, as pionxzh snapshots already did. Absent fields stay absent. CSV columns for official snapshots are unchanged; legacy snapshots are unaffected.

### Fixed

- Accept bounded colon-delimited identifiers only for null-message, null-parent roots in official parent-only graphs. Other invalid identifiers remain invalid.
- Verify historical unmarked snapshots using their original strict projection rules, preserving partial status and exact source evidence. Fresh repaired snapshots use an explicit projection-rules marker when necessary. Reimport into a new destination; use a separate catalog and index when the historical projection is registered.

## [0.2.0] - 2026-12-10

First stable release of the offline archive application: the portable package `ChatArchive-0.2.0-offline.zip` for Node.js 24 on Windows and Linux. See [release notes](https://github.com/bassemzouari/ChatArchive/blob/v0.2.0/docs/OFFLINE_RELEASE_NOTES.md) for the supported environment, upgrade notes and known limitations.

### Added

- `ingest-export` composes import, verified catalog registration and incremental indexing for a supplied export.
- Read-only local stdio MCP server with six bounded tools: `archive_status`, `search_conversations`, `search_messages`, `conversation_revisions`, `get_conversation` and `get_message`.
- Persistent SQLite FTS5 index (`index-*` commands) with literal, phrase and token search, filters, generation-checked pagination and reverified exact retrieval.
- Scoped SQLite snapshot catalog (`catalog-*` commands) with transactional registration and exact raw-record revisions.
- Native import of pionxzh/chatgpt-exporter JSON (`import-pionxzh`) with user-declared provenance.
- Ordered-history search and inspection for migrated legacy snapshots.
- Changelog, supported-environment matrix and upgrade notes.

### Changed

- Official and pionxzh snapshot verification runs in place, without temporary staging files.
- The MCP cooperative time budget is 120 seconds (was 30), so completed exact retrieval from a realistically sized snapshot is no longer discarded.
- Faster original-timestamp lookup and projection serialization on long conversations.
- Documentation describes a stable release rather than a technical preview; the security policy lists supported versions.

### Fixed

- Official exports that encode graph edges only on child nodes are imported instead of being classified invalid. Derived child lists follow source order and are marked `children_derived_from_parent`.
- Shards numbered from `conversations-000.json` no longer raise a spurious `numbered_file_sequence_gap` warning.
- Shared import preflight rejects linked sources and destination parents and guards registration identity.
- Catalog initialization validates its parent before writing.
- The offline bundle is published atomically so concurrent builds cannot truncate it.
- `cross-spawn` updated for a Windows advisory (development dependency).

### Security

- No new runtime permissions, network access or acquisition paths. The package bundles locked MIT and Apache-2.0 runtime dependencies with their licenses.

## [0.2.0-preview.2] - 2026-11-28

Offline technical preview: official export import, verification, list/search/inspect and JSON/CSV/Markdown export, legacy archive migration, portable Windows and Linux package.

## [0.1.6]

Last release of the inherited ChatGPTExporter browser extension.

[0.3.0]: https://github.com/bassemzouari/ChatArchive/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/bassemzouari/ChatArchive/compare/v0.2.0-preview.2...v0.2.0
[0.2.0-preview.2]: https://github.com/bassemzouari/ChatArchive/releases/tag/v0.2.0-preview.2
[0.1.6]: https://github.com/bassemzouari/ChatArchive/releases/tag/v0.1.6
