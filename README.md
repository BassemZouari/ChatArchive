# ChatArchive release documentation

This generated-site candidate is derived exclusively from the public v0.2.0 release source at commit d247c808a59b4f6af422ab0623342883422b0e8d. The source repository and its Markdown guides remain authoritative. The site preserves the original MIT license and clearly labels historical extension/acquisition documents.

## Rebuild

Use Python 3 and Pandoc 3.14. Clone the v0.2.0 release into an isolated source directory and check its exact commit. Run: python build-site.py SOURCE NEW_OUTPUT NEW_RECEIPT.json. The builder refuses a changed or dirty release checkout and an occupied output. Compare the generated file hashes in the receipt. Review the rendered pages and run the existing repository privacy checks before publication.

## Deployment

Candidate static site under docs/, including .nojekyll. No backend, telemetry, runtime dependency installation or custom domain. A dedicated generated-site branch can be selected as the GitHub Pages publishing source only after repository acceptance and deployment review. Do not copy real exports or account data into this tree. Update the version-pinned builder and its reviewed source mapping when a new release is intentionally documented.
