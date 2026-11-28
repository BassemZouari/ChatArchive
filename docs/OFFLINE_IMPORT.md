# Offline import and legacy migration

Official user-requested ChatGPT data export is the supported acquisition workflow. The importer has no network access. See https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data and https://help.openai.com/en/articles/20001279-exporting-data-from-a-chatgpt-edu-workspace. JSON/numbered file availability is documented; an exhaustive schema is not.

From the repository root, with the pinned toolchain and locked dependencies:

    npm run build:offline
    node dist/offline/cli.mjs import "PATH-TO-EXPORT.zip" "NEW-SNAPSHOT-DIRECTORY"
    node dist/offline/cli.mjs verify "SNAPSHOT-DIRECTORY"

An extracted directory is also accepted. Input and output must be outside the repository, not overlap, and the destination parent must exist. Use a private local directory and retain the original export. This source-build CLI is not a packaged end-user release.

Supported fixtures: root conversations.json or conversations-NNN.json / conversations_NNN.json with array records and mapping-based graphs. Numbered-file gaps are explicit warnings; ambiguous and unrecognized conversation filenames are refused. Nested conversation filenames and symbolic links are refused in both input formats. Other entries are not imported. Assets and account artifacts remain in the original export; references and unknown content remain in exact conversation source files. No account/workspace identity is inferred.

Output: source/ contains exact selected bytes; records/ normalized JSON; archive.json contains hashes, original zero-based positions, identities, projection hashes, findings, counts and status. Only records marked valid are validated projections; conflict/invalid/incomplete projections are evidence, not accepted records. Byte-identical record slices are counted as duplicates; semantically equivalent but differently serialized records are conservatively treated as conflicts. Exact source files retain numeric lexical precision and original timezone representations, including unknown local offset (-00:00) with known UTC instant. Offline node ordering is locale-independent. Source_reconciled is relative to supplied conversation files only; account completeness is unknown and asset/account scopes are not imported. The offline query CLI can export validated records as Markdown; original assets are not resolved. See OFFLINE_CLI.md for query commands.

Exit 0: reconciled; 2: partial snapshot; 1: refused/failed. Logs show aggregate counts. Rerun verifies the deterministic tree; changed, damaged, unsupported or interrupted destinations are refused without overwrite. Verify regenerates from preserved source and compares hashes. This checks consistency, not authenticity against a malicious local writer. Keep private data out of version control.

Limits: 128 MiB per JSON file, 1 GiB total selected input, 1000 selected files, 100000 entries and records, nesting 128, 2 million JSON tokens per source, 16 MiB raw record, 2 GiB projections. The same parser limits apply to the completion manifest before publication; over-limit manifests are refused. JSON files are parsed individually in memory; larger files require future streaming support. ZIP reading uses yauzl lazy entries, strict filenames, size and CRC checks; jsonc-parser checks duplicate members and depth before JSON.parse. Only selected fixed filenames are written. Concurrent hostile local modifications are outside the supported model. Keep directories under user control.

The inherited browser archive remains a separate format. See ADR 0002. Tests use synthetic data only; real export compatibility has not been verified.


## Legacy evidence migration (pre-release)

This is a separate offline snapshot format, not an in-place upgrade or a browser-extension archive. Use an existing, closed legacy archive as input. Keep the original directory and do not run another writer against it.

    node dist/offline/cli.mjs plan-legacy "LEGACY-DIRECTORY"
    node dist/offline/cli.mjs migrate-legacy "LEGACY-DIRECTORY" "NEW-DESTINATION" "PLAN-ID"
    node dist/offline/cli.mjs verify-legacy "NEW-DESTINATION"

Planning is read-only; it reports aggregate findings and a deterministic plan ID. Migration requires that ID and a nonexistent destination. It rechecks the input, copies content-addressed file bytes to evidence/, writes only validated normalized records to records/, and reconciles both before publishing migration.json. The private manifest contains original relative paths, hashes, identities, and unresolved rows. Verification reconstructs the plan from the copied evidence. A partial result (exit 2) is not proof of account completeness. Refusal/failure (exit 1) never authorizes deleting the original. Interrupted destinations are preserved; choose a new destination rather than retrying in place.

Source limits: 100,000 entries, 64 levels, 8 GiB total, 1 GiB per file, 128 MiB per parsed JSON file; parser token and manifest bounds also apply. Paths must not overlap the repository or each other. Symbolic links and unsupported file types are refused. Original file bytes and relative names are preserved; empty directories, permissions and filesystem timestamps are not a migration contract. Project and account artifact manifests, expected identities, metadata and referenced file bytes are checked for the supported historical representation; unsupported, missing or inconsistent auxiliary evidence is preserved and reported as unverified. This does not establish account-wide completeness or cover every auxiliary schema. Historical layouts beyond synthetic fixtures, concurrent writers, arbitrary Windows absolute paths and real export variants remain unverified.


### Supported legacy integrity contract

The supported input is a closed, user-selected schema-version-1 legacy archive with an inventory and matching page, conversation and marker evidence in the historical layout exercised by synthetic fixtures. Ordinary legacy IDs retain their existing paths; other conversation IDs use a disjoint digest namespace for new writes. Ambiguous existing ownership is refused rather than renamed. Historical records can enter the migrated snapshot only if ownership, raw evidence and derived semantics reconcile; retained records additionally require an original current row from a hash-checked historical inventory snapshot with reconciled page chains. Unresolved records and auxiliary evidence are retained but not represented as validated projections. The migration format is a separate evidence snapshot, not a native writable extension archive.

Resume checks referenced listing, raw detail, batch, metadata, normalized data, Markdown and physical assets before skipping. Damaged immutable revisions are refused; derived repair preserves superseded bytes before replacement. Project and account evidence is validated before reuse. Independent audit, not capture, publishes authoritative conversation and verified physical-asset indexes. Conversation completeness is separate from asset completeness; a valid conversation may have missing assets, and the audit then reports a partial asset state. Existing authoritative indexes describe the last audit until revalidation succeeds. Do not consume them as current while a capture or repair is in progress. The inherited adapter remains for synthetic compatibility tests only; no supported live acquisition is added.

Use only a trusted local source and destination under the same user's authority, with no concurrent writers. No elevation, external path sandbox for hostile local processes, crash-atomic multi-file transaction, native writable migration, universal historical schema compatibility or account-wide completeness is promised. A refused or interrupted operation does not authorize removing its input or damaged evidence. Test coverage does not establish that all Windows reparse-point variants, ACL failures or real export formats are supported.
