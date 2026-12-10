# Try ChatArchive with synthetic data

Try the released offline application without requesting a ChatGPT export or using private conversation history. The supplied [conversations.json](synthetic-export/conversations.json) contains three fictional, single-message conversations. No account, personal export, browser session or API key is needed for this example.

## Prepare

1. Download the v0.2.0 portable ZIP and checksum from the [release page](https://github.com/BassemZouari/ChatArchive/releases/tag/v0.2.0). Follow its verification and extraction instructions. Node.js 24 is required. This example was verified on Windows with the released portable ZIP.
2. Save the raw [synthetic conversations.json](synthetic-export/conversations.json) file into a new directory named `source` under a separate, newly created example workspace. On GitHub, use the file's raw download action, not the HTML page. Keep the filename `conversations.json`.
3. Open a terminal in the extracted application's directory. Set the example workspace path below to the actual existing directory. The destination `snapshot` must not already exist. Keep source and snapshot separate.

## Windows (PowerShell)

~~~powershell
$demo = 'D:\Examples\ChatArchive-demo'
$source = Join-Path $demo 'source'
$snapshot = Join-Path $demo 'snapshot'

.\chatarchive.cmd import $source $snapshot
.\chatarchive.cmd verify $snapshot
.\chatarchive.cmd search $snapshot --query 'archive integrity'
~~~

## Linux

The Linux launcher is supported by the v0.2.0 release; this exact example was tested on Windows, not independently rerun on Linux.

~~~sh
demo="$HOME/examples/chatarchive-demo"
source="$demo/source"
snapshot="$demo/snapshot"

sh ./chatarchive.sh import "$source" "$snapshot"
sh ./chatarchive.sh verify "$snapshot"
sh ./chatarchive.sh search "$snapshot" --query 'archive integrity'
~~~

## Expected results

| Command | Observed Windows result |
|---|---|
| Import | 3 valid conversations; no invalid, incomplete, duplicate, unsupported or conflicting conversations |
| Verify | 3 valid conversations; source reconciled |
| Search | 2 matches for `archive integrity` |

Account-wide completeness remains unknown. These files are synthetic examples, not evidence that an entire ChatGPT account can be reconstructed or that attachments are included. The example uses a write-once snapshot; use a different new destination for an independent repeat.

After trying the example, see the [real export quick start](../README.md#quick-start), [offline CLI guide](../docs/OFFLINE_CLI.md), and [privacy model](../docs/PRIVACY.md). Do not publish private input, archive or output data when reporting issues.
