# Offline import (S1.1 candidate)

Official user-requested ChatGPT data export is the supported acquisition workflow. The importer has no network access. See https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data and https://help.openai.com/en/articles/20001279-exporting-data-from-a-chatgpt-edu-workspace. JSON/numbered file availability is documented; an exhaustive schema is not.

From the repository root, with the pinned toolchain and locked dependencies:

    npm run build:offline
    node dist/offline/cli.mjs import "PATH-TO-EXPORT.zip" "NEW-SNAPSHOT-DIRECTORY"
    node dist/offline/cli.mjs verify "SNAPSHOT-DIRECTORY"

An extracted directory is also accepted. Input and output must be outside the repository, not overlap, and the destination parent must exist. Use a private local directory and retain the original export. This source-build CLI is not a packaged end-user release.

Supported fixtures: root conversations.json or conversations-NNN.json / conversations_NNN.json with array records and mapping-based graphs. Numbered-file gaps are explicit warnings; ambiguous and unrecognized conversation filenames are refused. Nested conversation filenames and symbolic links are refused in both input formats. Other entries are not imported. Assets and account artifacts remain in the original export; references and unknown content remain in exact conversation source files. No account/workspace identity is inferred.

Output: source/ contains exact selected bytes; records/ normalized JSON; archive.json contains hashes, original zero-based positions, identities, projection hashes, findings, counts and status. Only records marked valid are validated projections; conflict/invalid/incomplete projections are evidence, not accepted records. Byte-identical record slices are counted as duplicates; semantically equivalent but differently serialized records are conservatively treated as conflicts. Exact source files retain numeric lexical precision and original timezone representations, including unknown local offset (-00:00) with known UTC instant. Offline node ordering is locale-independent. Source_reconciled is relative to supplied conversation files only; account completeness is unknown and asset/account scopes are not imported. No Markdown rendering or asset resolution in this CLI.

Exit 0: reconciled; 2: partial snapshot; 1: refused/failed. Logs show aggregate counts. Rerun verifies the deterministic tree; changed, damaged, unsupported or interrupted destinations are refused without overwrite. Verify regenerates from preserved source and compares hashes. This checks consistency, not authenticity against a malicious local writer. Keep private data out of version control.

Limits: 128 MiB per JSON file, 1 GiB total selected input, 1000 selected files, 100000 entries and records, nesting 128, 2 million JSON tokens per source, 16 MiB raw record, 2 GiB projections. The same parser limits apply to the completion manifest before publication; over-limit manifests are refused. JSON files are parsed individually in memory; larger files require future streaming support. ZIP reading uses yauzl lazy entries, strict filenames, size and CRC checks; jsonc-parser checks duplicate members and depth before JSON.parse. Only selected fixed filenames are written. Concurrent hostile local modifications are outside the supported model. Keep directories under user control.

Legacy browser archive format is unchanged. See ADR 0002. Tests use synthetic data only; real export compatibility has not been verified.
