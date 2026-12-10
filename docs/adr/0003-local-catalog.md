# ADR 0003: Local snapshot catalog and revision observations

Status: accepted; released in 0.2.0 (proposed in preview.6).

## Context

Offline snapshots already preserve exact immutable source bytes and deterministic projections. They intentionally scope identities to the snapshot (ADR 0002). A unified catalog must not infer account/workspace identity from an exporter filename or silently select an authoritative latest revision. Long-conversation CPU profiling justified a separate timestamp/serialization optimization; it does not justify removing verification or replacing authoritative evidence.

## Decision

Use the pinned Node 24 runtime's built-in SQLite for a private local catalog. Store registrations and exact raw-record observations in strict, versioned tables, with a foreign key and transaction per registration. The registration location is a canonical external directory. An explicit scope label is a user declaration that observations may be compared, not verified account identity. A revision key is the exact raw-record SHA-256, not an inferred semantic revision or timestamp ordering. Identical raw hashes remain separate observations; different hashes remain visible without auto-merging. Register valid records only, and retain partial snapshot status and counts.

The catalog is a derived index and path registry, not a replacement for snapshots. No source data is modified, moved, deleted or copied into the database. Inspection re-verifies the selected snapshot and checks identity and raw record hash. Search scans all registered snapshots and compares their recomputed observations against registrations; it is not yet indexed text search. List/revision commands explicitly report registration-only status. A lost or damaged catalog can be replaced by initializing a separate catalog and re-registering the preserved snapshots with known scope labels. Keep an independent list of paths and user-declared labels; they cannot be recovered from unknown account identity.

## Alternatives

- JSON manifest: fewer runtime features, but requires custom atomic write/locking and increasingly expensive lookup; weaker multi-table transaction support.
- SQLite: embedded transactional storage, prepared parameters, uniqueness constraints, no extra runtime dependency. Node's SQLite API and SQLite version follow the pinned toolchain. FTS5 availability must be verified on supported runners before making it a runtime requirement.
- Client/server or vector search: additional service/operational burden, premature for a local single-user archive.

Use SQLite FTS5 or another measured index only in a follow-up: index normalized text with explicit tokenizer and query semantics, keep exact literal substring behavior separate, store provenance, and verify relevant evidence before returning authoritative content. Rebuildable indexes must not weaken integrity checks. Content-addressed shared source storage is a distinct versioned migration requiring evidence of storage benefit and preservation of original files and manifests. Existing snapshots remain immutable.

## Acceptance

Transactional, repeat-safe registration; scoped duplicate and changed observations; valid/partial status; query result provenance; exact inspection; explicit missing/damaged evidence; catalog corruption detection; rebuild from existing snapshots; portable Windows/Linux tests. No account completeness, authenticated identity, encryption, concurrent hostile writer, automatic relocation, or live capture guarantee.
