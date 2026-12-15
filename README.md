# <img src="docs/assets/readme/folio-mark.svg" width="32" height="32" alt=""> ChatArchive

[![CI: current main push workflow](https://github.com/bassemzouari/ChatArchive/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/bassemzouari/ChatArchive/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/bassemzouari/ChatArchive)](https://github.com/bassemzouari/ChatArchive/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-007ec6)](LICENSE)

**Preserve your ChatGPT history as verifiable local data.**

Import supplied conversation exports into a verifiable local archive. Search, inspect and export records through the CLI, or retrieve them through a local read-only MCP server.

[Download latest release](https://github.com/bassemzouari/ChatArchive/releases/latest) · [Documentation](https://bassemzouari.github.io/ChatArchive/) · [Released versions and notes](https://github.com/bassemzouari/ChatArchive/releases)

Windows and Linux · Node.js 24 · MIT license

ChatArchive works offline with exports you supply. It never signs in or retrieves live account data.

## Quick start

**Try without personal data:** [Run the synthetic example](examples/README.md) to import, verify and search three fictional conversations before requesting your own export.

1. Request your data through the [official ChatGPT export procedure](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data). Keep the original ZIP private.
2. Install Node.js 24, then download the [portable ZIP and checksum](https://github.com/bassemzouari/ChatArchive/releases/latest). Verify the SHA-256 using the instructions on that same release page before extracting it into a private application directory.
3. In the extracted application directory, run the three commands below. Replace the paths and search term. Use separate paths under an existing private directory.

~~~powershell
$e = 'D:\Private\export.zip'
$s = 'D:\Private\snapshot'
$q = 'portable'

.\chatarchive.cmd import $e $s
.\chatarchive.cmd verify $s
.\chatarchive.cmd search $s --query $q
~~~

Choose a term you expect to find. On Linux, set equivalent shell variables or use literal paths; replace `.\chatarchive.cmd` with `sh ./chatarchive.sh` in all three commands. No npm installation, Git or browser is required at runtime.

**Expected result:** import and verify report `source_reconciled` for a reconciled snapshot; search returns matching validated records. Account completeness remains `unknown`. Exit codes: 0 for success, 2 for partial source, 1 for failure.

[Supported formats and import rules](docs/OFFLINE_IMPORT.md) · [Complete CLI reference](docs/OFFLINE_CLI.md)

<details>
<summary>Watch the 10-second synthetic import, verify and search demo</summary>

In a Windows release test with v0.2.0, import and verify both reported one valid conversation and source reconciliation. Search returned one matching record. All three commands exited successfully; account completeness remained unknown.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme/offline-demo.svg">
  <img src="docs/assets/readme/offline-demo-animated.svg" alt="Three selected command results from an actual synthetic v0.2.0 test: import and verify reconcile one valid conversation; search finds Portable synthetic; account completeness remains unknown.">
</picture>

[Static final result](docs/assets/readme/offline-demo.svg)

*Animated excerpts of observed command output, with edited pacing; not a live terminal recording or a performance benchmark. The paths in the illustration are relative to the extracted application directory.*

</details>

## Capabilities

- **Preserve evidence.** Write-once snapshots retain source bytes, message graphs, provenance and SHA-256 hashes.
- **Find conversations.** Verified snapshot search and exact indexed retrieval; optional SQLite full-text discovery returns hits without reverifying the source.
- **Export records.** JSON, CSV and Markdown views with original timestamp tokens and explicit provenance.
- **Connect AI clients.** Read-only local stdio MCP access with an optional snapshot catalog and index.
- **Migrate existing archives.** Import supported third-party JSON and migrate validated legacy snapshots without overwriting their source.


## How it works

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/archive-flow-dark.svg">
  <img src="docs/assets/readme/archive-flow-light.svg" alt="The offline importer reads a user-supplied export and preserves source evidence. The source feeds a derived snapshot. Validation reconciles the source and snapshot; local queries and exports use the snapshot.">
</picture>
</p>

Source bytes are authoritative; normalized records and reports are derived. Indexing is optional and separate from snapshot import. Verification reconciles the supplied source and derived snapshot, not an entire provider account. Indexed discovery is explicitly not reverified; exact indexed retrieval checks the relevant snapshot. The `ingest-export` command composes import, verified catalog registration and indexing when you need a multi-snapshot workflow.

[Offline archive design](docs/adr/0002-offline-archive.md) · [Offline CLI and catalog/index contract](docs/OFFLINE_CLI.md)

## Reliability and boundaries

- **Offline only:** supported input is a user-supplied official export, explicitly supplied pionxzh/chatgpt-exporter JSON, or a supported legacy snapshot. The inherited browser extension is retained for compatibility and synthetic development tests; live acquisition and the extension are not part of this release. See [ADR 0001](docs/adr/0001-supported-acquisition.md) and the historical [web contract](docs/WEB_CONTRACT.md).
- **Integrity, not completeness:** verification cannot establish account-wide coverage. Official export assets and account artifacts are not imported.
- **Local plaintext, not encrypted:** snapshots, indexes, stdout and exports contain plaintext private data. A connected AI client may transmit returned text to its provider; review the data scope before granting access. Keep separate paths and private backups; avoid concurrent writers. Verified snapshot reads may take time because they check the whole snapshot.

See [known limitations](docs/OFFLINE_RELEASE_NOTES.md#known-limitations), the [privacy model](docs/PRIVACY.md) and [security policy](SECURITY.md).

## Documentation

- **Install or upgrade:** [Released versions and notes](https://github.com/bassemzouari/ChatArchive/releases)
- **Import data safely:** [Offline import](docs/OFFLINE_IMPORT.md)
- **Search, export or configure MCP:** [Offline CLI](docs/OFFLINE_CLI.md) · [Local access](docs/LOCAL_ACCESS.md)
- **Understand storage and provenance:** [Offline archive design](docs/adr/0002-offline-archive.md) · [Legacy extension architecture](docs/ARCHITECTURE.md)
- **Diagnose problems:** [Troubleshooting](docs/TROUBLESHOOTING.md)


[Changelog](CHANGELOG.md) · [CI](https://github.com/bassemzouari/ChatArchive/actions/workflows/ci.yml)

## Development

Use Node.js 24 LTS (see `.node-version`), npm 11.17.0, Git, OpenSSL and Chromium. Work with synthetic fixtures only. Follow [CONTRIBUTING.md](CONTRIBUTING.md) for the full build, hooks, privacy scanner and browser-test instructions. The portable offline package is built with `npm run package:offline`.

## License and provenance

[MIT](LICENSE). ChatArchive is maintained independently and is not an official OpenAI product. It builds on [ChatGPTExporter](https://github.com/siraht/ChatGPTExporter), originally developed by Travis Hinton; the original Git history, authorship and license are preserved. Narrow storage, dashboard and build primitives were adapted from GrokExporter; endpoint and content-shape research used pinned MIT upstream projects. The exact upstream revisions, accepted ideas and research are documented in [UPSTREAM_RESEARCH.md](docs/UPSTREAM_RESEARCH.md).
