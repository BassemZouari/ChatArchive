# ChatArchive 0.3.0

ChatArchive 0.3.0 adds official export metadata and repairs a narrow class of null-root identifiers while preserving historical snapshots. It is an independent, MIT-licensed continuation of ChatGPTExporter. It is not an official OpenAI product and does not sign in to, or retrieve anything from, ChatGPT.

## What it does

- Imports a user-requested official ChatGPT data export (ZIP or extracted directory) or locally supplied pionxzh/chatgpt-exporter JSON into a write-once, verifiable local snapshot. Original source bytes are preserved with SHA-256 provenance.
- Lists, searches, inspects and exports conversations as JSON, CSV or Markdown, preserving message identities, branches and original timestamp tokens.
- Keeps an optional local catalog of snapshots and a SQLite full-text index for fast discovery, with exact retrieval that reverifies the source snapshot.
- Offers a local, read-only stdio MCP server with six bounded tools for AI clients.
- `ingest-export` composes import, catalog registration and indexing in one command.
- Plans, migrates and verifies supported historical archives from the inherited browser extension.

## Supported environment

| Area | Supported in 0.3.0 | Qualification |
| --- | --- | --- |
| Runtime | Node.js 24 (no npm, Git or browser needed at runtime) | Pinned qualification on Node 24.19.0; local synthetic tests |
| Operating systems | Windows x64 (`chatarchive.cmd`), Linux x64 (`chatarchive.sh`) | CI targets `windows-latest` and `ubuntu-latest`; the release candidate requires both quality jobs to pass; macOS is not tested |
| Official export | ZIP or extracted directory; `conversations.json` or numbered `conversations-NNN.json` shards starting at 0 or 1; explicit or parent-only node graphs | Synthetic fixtures; real-export qualification was performed for 0.2.0, not repeated for 0.3.0 |
| pionxzh/chatgpt-exporter JSON | Single file or flat directory of graph objects or arrays | Synthetic fixtures; real samples were used for 0.2.0 |
| Legacy extension archives | Closed schema-version-1 archives in the historical layout | Synthetic fixtures only |
| MCP | Local stdio, legacy and 2026-07-28 protocol eras | Synthetic tests; real-export smoke of all six tools was performed for 0.2.0 |

## Changes since 0.2.0

- JSON views of official snapshots expose supplied project/custom GPT and archive, star and pin metadata; CSV columns are unchanged.
- Accept colon-delimited null roots in official parent-only graphs within the documented identifier constraints. Historical unmarked snapshots retain their original projection rules and verification results.
- Add synthetic regression coverage for mixed historical snapshots, catalog identity conflicts and deterministic sibling ordering.

See [CHANGELOG.md](https://github.com/bassemzouari/ChatArchive/blob/v0.3.0/CHANGELOG.md).

## Upgrading from 0.2.0

Keep your original exports and existing snapshots. Older unmarked snapshots continue to verify with their original strict projection rules, including any partial status. To obtain a repaired projection, import the original supplied source into a **new** destination. Do not overwrite an existing snapshot. A repaired snapshot that uses the exception records the projection rules explicitly. Because the snapshot identity still identifies the same source bytes, a catalog already containing the older projection must not register the differing projection under that identity. Use a separate catalog and index for the repaired projection. Older binaries need not verify newly marked snapshots. For rollback, use the retained previous binary, historical snapshots and their original catalog and index; do not point it at new marked snapshots.

## Upgrading from a preview

The catalog and index formats are unchanged. Older unmarked snapshots retain their original projection rules, subject to the existing preview compatibility limitation below. Newly repaired snapshots can include a projection-rules marker that earlier binaries do not understand. A preview build classified every conversation of a current-format official export as invalid. Such a snapshot fails verification under 0.2.0 (exit 1) and is never modified. Import the original export again into a **new** snapshot directory, then register and index the new snapshot. If the earlier snapshot was registered in a catalog built with a local preview build, create a new catalog and index and register only the snapshots that verify; registrations cannot be removed. Keep the earlier snapshot as historical evidence or remove it yourself; ChatArchive never deletes it.

## Known limitations

- **Completeness:** ChatArchive reconciles what the supplied export contains. It cannot prove account-wide completeness. Assets and account artifacts are not imported from official exports.
- **Unsupported node identifiers:** identifiers normally use only letters, digits, underscores and hyphens. Official parent-only graphs allow bounded colon-delimited null-message, null-parent roots. Other unsupported identifiers remain invalid evidence and cause partial status (exit 2). See OFFLINE_IMPORT.md for exact constraints.
- **First shard:** a missing first numbered shard cannot be detected from file names alone. Gaps after the first shard are reported.
- **Latency:** every snapshot read verifies the whole snapshot first. In v0.2.0 measurements on the acceptance export (about 270 MB of conversation JSON) and a desktop, import took about 2.5 minutes and each verified read about 30 to 60 seconds. MCP exact retrieval took about 35 to 40 seconds at that size, and snapshots about four times larger can exceed the 120-second MCP budget; use the CLI for them. Indexed search returned in under a second.
- **Resources:** JSON files are parsed individually in memory, within the documented size limits. Export requires a filesystem that supports hard links. Legacy verification and export may need writable temporary space.
- **Safety model:** no overwrite, no multi-writer safety, no encryption and no protection against a hostile local writer. Archives, indexes, standard output and exports contain private plaintext.
- **Excluded:** the inherited browser extension and any live acquisition are not part of this release.

## Verify and install

Once v0.3.0 is published, download `ChatArchive-0.3.0-offline.zip` and `ChatArchive-0.3.0-offline.zip.sha256` from the release page into the same folder, and verify the archive before extracting it. In PowerShell, in the download folder (prints `True` if the archive matches):

    $expected = ((Get-Content .\ChatArchive-0.3.0-offline.zip.sha256 -Raw).Trim() -split '\s+')[0]
    (Get-FileHash .\ChatArchive-0.3.0-offline.zip -Algorithm SHA256).Hash -eq $expected

On Linux, in the download folder (prints `ChatArchive-0.3.0-offline.zip: OK`):

    sha256sum -c ChatArchive-0.3.0-offline.zip.sha256

Do not extract the archive if the check fails.

Extract it to a private application directory, separate from your exports and archives, then run `.\chatarchive.cmd --help` (Windows) or `sh ./chatarchive.sh --help` (Linux). See README.md (the CLI guide), OFFLINE_IMPORT.md and LOCAL_ACCESS.md in the package, SECURITY.md for private vulnerability reporting, and LICENSE and THIRD_PARTY_NOTICES.txt for attribution.
