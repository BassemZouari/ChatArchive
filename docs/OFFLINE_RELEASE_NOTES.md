# ChatArchive 0.2.0

ChatArchive 0.2.0 is the first stable release of the offline archive application. It is an independent, MIT-licensed continuation of ChatGPTExporter. It is not an official OpenAI product and does not sign in to, or retrieve anything from, ChatGPT.

## What it does

- Imports a user-requested official ChatGPT data export (ZIP or extracted directory) or locally supplied pionxzh/chatgpt-exporter JSON into a write-once, verifiable local snapshot. Original source bytes are preserved with SHA-256 provenance.
- Lists, searches, inspects and exports conversations as JSON, CSV or Markdown, preserving message identities, branches and original timestamp tokens.
- Keeps an optional local catalog of snapshots and a SQLite full-text index for fast discovery, with exact retrieval that reverifies the source snapshot.
- Offers a local, read-only stdio MCP server with six bounded tools for AI clients.
- `ingest-export` composes import, catalog registration and indexing in one command.
- Plans, migrates and verifies supported historical archives from the inherited browser extension.

## Supported environment

| Area | Supported in 0.2.0 | Qualification |
| --- | --- | --- |
| Runtime | Node.js 24 (no npm, Git or browser needed at runtime) | CI on Node 24.19.0; local acceptance on Node 24.22.3 |
| Operating systems | Windows x64 (`chatarchive.cmd`), Linux x64 (`chatarchive.sh`) | CI on `windows-latest` and `ubuntu-latest`; macOS is not tested |
| Official export | ZIP or extracted directory; `conversations.json` or numbered `conversations-NNN.json` shards starting at 0 or 1; explicit or parent-only node graphs | Synthetic fixtures, plus one real official export of several thousand conversations |
| pionxzh/chatgpt-exporter JSON | Single file or flat directory of graph objects or arrays | Synthetic fixtures and locally supplied real samples |
| Legacy extension archives | Closed schema-version-1 archives in the historical layout | Synthetic fixtures only |
| MCP | Local stdio, legacy and 2026-07-28 protocol eras | Synthetic tests; real-export smoke test of all six tools |

## Changes since 0.2.0-preview.2

- Accept current official exports, which encode graph edges only on child nodes and number shards from `conversations-000.json`. Earlier builds classified every conversation of such an export as invalid.
- Raise the MCP cooperative time budget to 120 seconds, so exact retrieval from a realistically sized snapshot is no longer discarded as `TIMEOUT`.
- `ingest-export` command for local import, verified catalog registration and indexing in one step.
- Local SQLite snapshot catalog, persistent full-text index, verified exact retrieval, and the read-only stdio MCP server.
- Native import of pionxzh/chatgpt-exporter JSON with user-declared provenance.
- Verification of official and pionxzh snapshots in place, without temporary staging files.
- Ordered-history search and inspection for migrated legacy snapshots.
- Faster timestamp lookup and projection serialization on long conversations.

The full list is in [CHANGELOG.md](https://github.com/bassemzouari/ChatArchive/blob/v0.2.0/CHANGELOG.md).

## Upgrading from a preview

Snapshot formats are unchanged since 0.2.0-preview.2, and catalog and index formats are unchanged since they were introduced. Snapshots, catalogs and indexes created by a preview build keep working, with one exception: a preview build classified every conversation of a current-format official export as invalid. Such a snapshot fails verification under 0.2.0 (exit 1) and is never modified. Import the original export again into a **new** snapshot directory, then register and index the new snapshot. If the earlier snapshot was registered in a catalog built with a local preview build, create a new catalog and index and register only the snapshots that verify; registrations cannot be removed. Keep the earlier snapshot as historical evidence or remove it yourself; ChatArchive never deletes it.

## Known limitations

- **Completeness:** ChatArchive reconciles what the supplied export contains. It cannot prove account-wide completeness. Assets and account artifacts are not imported from official exports.
- **Unsupported node identifiers:** node identifiers must use only letters, digits, underscores and hyphens. A conversation containing another identifier (for example a `placeholder-request-WEB:` node) is kept as invalid evidence, and the snapshot is reported as partial (exit 2). This affected one conversation in the real export used for acceptance.
- **First shard:** a missing first numbered shard cannot be detected from file names alone. Gaps after the first shard are reported.
- **Latency:** every snapshot read verifies the whole snapshot first. On the acceptance export (about 270 MB of conversation JSON) and a current desktop, import took about 2.5 minutes and each verified read about 30 to 60 seconds. MCP exact retrieval took about 35 to 40 seconds at that size, and snapshots about four times larger can exceed the 120-second MCP budget; use the CLI for them. Indexed search returned in under a second.
- **Resources:** JSON files are parsed individually in memory, within the documented size limits. Export requires a filesystem that supports hard links. Legacy verification and export may need writable temporary space.
- **Safety model:** no overwrite, no multi-writer safety, no encryption and no protection against a hostile local writer. Archives, indexes, standard output and exports contain private plaintext.
- **Excluded:** the inherited browser extension and any live acquisition are not part of this release.

## Verify and install

Download `ChatArchive-0.2.0-offline.zip` and `ChatArchive-0.2.0-offline.zip.sha256` from the release page into the same folder, and verify the archive before extracting it. In PowerShell, in the download folder (prints `True` if the archive matches):

    $expected = ((Get-Content .\ChatArchive-0.2.0-offline.zip.sha256 -Raw).Trim() -split '\s+')[0]
    (Get-FileHash .\ChatArchive-0.2.0-offline.zip -Algorithm SHA256).Hash -eq $expected

On Linux, in the download folder (prints `ChatArchive-0.2.0-offline.zip: OK`):

    sha256sum -c ChatArchive-0.2.0-offline.zip.sha256

Do not extract the archive if the check fails.

Extract it to a private application directory, separate from your exports and archives, then run `.\chatarchive.cmd --help` (Windows) or `sh ./chatarchive.sh --help` (Linux). See README.md (the CLI guide), OFFLINE_IMPORT.md and LOCAL_ACCESS.md in the package, SECURITY.md for private vulnerability reporting, and LICENSE and THIRD_PARTY_NOTICES.txt for attribution.
