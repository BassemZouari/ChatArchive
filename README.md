# ChatArchive

> Independent continuation of [ChatGPTExporter](https://github.com/siraht/ChatGPTExporter), originally developed by Travis Hinton. The original Git history, authorship and MIT license are preserved. This repository is maintained independently; it is not an official OpenAI product.

ChatArchive is an offline archive for your ChatGPT conversation history. Import the official data export you requested, keep the original evidence verifiable, then search, inspect and export it locally, from the command line or from an AI client over a read-only local MCP server. It never signs in or contacts ChatGPT. The inherited Manifest V3 browser extension is retained only for archive compatibility and synthetic development tests; it is not part of the release.

## At a glance

**Release 0.2.0** · TypeScript and Node.js 24 · Local-first processing · MIT

[Download](https://github.com/bassemzouari/ChatArchive/releases/latest) | [Offline CLI](docs/OFFLINE_CLI.md) | [Release notes](docs/OFFLINE_RELEASE_NOTES.md) | [Changelog](CHANGELOG.md) | [Architecture](docs/ARCHITECTURE.md) | [Privacy model](docs/PRIVACY.md) | [CI](https://github.com/bassemzouari/ChatArchive/actions/workflows/ci.yml)

The offline interface separates acquisition from archive processing: supply an export locally, preserve source evidence, and build inspectable derived records without signing in or contacting the provider.

| Capability | Engineering approach |
| --- | --- |
| Import | Read supported local conversation exports and validated legacy snapshots. |
| Preserve | Retain source evidence and graph structure, with explicit provenance and hashes. |
| Verify | Reconcile archive records against supplied evidence without claiming account-wide completeness. |
| Retrieve | Search and inspect local records, and generate CSV, JSON or Markdown exports. |

### Offline processing model

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/offline-processing-dark.svg">
  <img src="docs/assets/readme/offline-processing-light.svg" alt="Offline import preserves source evidence, derives archive and indexes, validates both, and supports local queries and exports from the derived archive.">
</picture>

This is a conceptual view of the offline product, not a live acquisition workflow. The verification scope and supported formats are documented in the offline CLI guide.

## Supported acquisition direction

ChatArchive accepts locally supplied pionxzh/chatgpt-exporter JSON via the explicit import-pionxzh command. It does not install or operate that exporter, authenticate, or make provider requests. ChatArchive also imports the official ChatGPT data export: request it through the [official ChatGPT export procedure](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data) or applicable managed-workspace export process. Keep the original export private and intact. Supported formats and integrity rules are described in [offline import](docs/OFFLINE_IMPORT.md). The inherited browser acquisition adapter depends on undocumented contracts and is not a supported live bulk-extraction workflow. See [ADR 0001](docs/adr/0001-supported-acquisition.md).

## Install

Install Node.js 24, then download `ChatArchive-0.2.0-offline.zip` and its `.sha256` file from the [latest release](https://github.com/bassemzouari/ChatArchive/releases/latest). [Verify the SHA-256](docs/OFFLINE_RELEASE_NOTES.md#verify-and-install) before extracting the ZIP to a private application directory, separate from your exports and archives. No npm install, Git or browser is needed to run it.

Create a catalog and an index first with `catalog-init` and `index-init` (see the [offline CLI guide](docs/OFFLINE_CLI.md#unified-snapshot-catalog)), then ingest an export:

    .\chatarchive.cmd ingest-export "D:\Private\export.zip" "D:\Private\snapshot" --format official --catalog "D:\Private\catalog" --index "D:\Private\index" --scope personal

On Linux use `sh ./chatarchive.sh`. See the [offline CLI guide](docs/OFFLINE_CLI.md) for import, verification, search, inspection, CSV/JSON/Markdown export, the MCP server and legacy migration.

The release is tested on Windows and Linux in CI with synthetic fixtures. It was also accepted locally against one real official export of several thousand conversations; that data never left the machine and is not used in tests. Read the [known limitations](docs/OFFLINE_RELEASE_NOTES.md#known-limitations) before relying on it: ChatArchive cannot prove that an export is complete, and every snapshot read verifies the whole snapshot first. To build the package from source, run `npm run package:offline` after the development setup below.

## Development setup

Use Node.js 24 LTS (the verified patch is in .node-version), npm 11.17.0, Git, OpenSSL and a Chromium browser. Use synthetic fixtures only; do not load a real signed-in profile in automated tests.

```sh
git clone https://github.com/bassemzouari/ChatArchive.git
cd ChatArchive
npm ci --ignore-scripts
git config core.hooksPath .githooks
npm run check
node --test scripts/privacy-check.test.mjs
npx --no-install playwright install chromium
npm run test:e2e
npm run package
```

For Windows, make OpenSSL available on PATH (Git for Windows provides it) and optionally set CHATGPT_EXPORTER_CHROME to a compatible Edge executable. The packaged browser test uses a disposable profile and a local synthetic HTTPS server. Do not install a release for real account capture on the basis of these tests.

## Archive and import contract

Raw listing/detail/batch revisions are append-preserving under `source/`. Normalized JSON, Markdown, indexes, and reports are derived and rebuildable. Completion markers are written last and contain hashes of selected conversation artifacts. Local validation is relative to the observed inventory and available data; it cannot prove account-wide completeness.

The audited directory is directly consumable by the unified Agent Session Archive adapter; it does not need a giant synthesized `conversations.json`:

```sh
asm web-import /private/ChatGPTExport-WORKSPACE-FINGERPRINT \
  --provider chatgpt-web --account-label personal --dry-run --json
```

See [Architecture](docs/ARCHITECTURE.md), [web contract](docs/WEB_CONTRACT.md), [privacy model](docs/PRIVACY.md), and [troubleshooting](docs/TROUBLESHOOTING.md) for the operational details.

## Development

```sh
npm test
npm run typecheck
npm run privacy:check -- --index
node --test scripts/privacy-check.test.mjs
npm run test:e2e
npm run package
```

The project has no runtime package dependencies. Playwright, Vitest, TypeScript, and esbuild are development-only. Contributions must use synthetic fixtures and pass the staged privacy scanner; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License and provenance

ChatGPTExporter is MIT licensed. Narrow storage, dashboard, and build primitives were adapted from GrokExporter, and current endpoint/content-shape research was informed by pinned MIT upstream projects. Exact revisions and accepted/rejected ideas are recorded in [UPSTREAM_RESEARCH.md](docs/UPSTREAM_RESEARCH.md).
