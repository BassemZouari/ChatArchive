# ChatArchive engineering instructions

Read CONTRIBUTING.md, SECURITY.md, docs/ARCHITECTURE.md and docs/adr/0001-supported-acquisition.md before changing code. The private audit, if present locally, is not for publication.

- Preserve original authorship, MIT license, raw evidence, workspace identity, graph branches, timestamp provenance and archive compatibility.
- One concern per branch/commit; reproduce defects with synthetic fixtures first; add regression tests that fail before the fix and pass after it. Distinguish a failed request from missing/unknown data.
- Keep the provider adapter, archive/storage core and UI boundaries. Avoid speculative refactoring, new dependencies and manifest permission expansion.
- Prefer official export and offline import; do not implement or test unauthorized provider access, extract credentials, bypass restrictions, or run private sampling scripts. No real accounts, archives, tokens, HARs or browser profiles in tests, logs, issues or PRs.
- Run the pinned Node toolchain, npm ci --ignore-scripts, npm run check, node --test scripts/privacy-check.test.mjs, npm run test:e2e and npm run package. Run full index privacy check before push. Review the exact staged diff and lockfile. Never weaken assertions or conceal failures.
- Document evidence, scope, limitations and acceptance criteria. Do not claim completeness or release readiness from fixtures alone. Stop on unexplained failures. No force pushes, releases or sensitive disclosures without maintainer approval.
