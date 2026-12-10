# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.2.x offline application | Yes |
| 0.2.0 previews | No; upgrade to 0.2.0 |
| Inherited browser extension (0.1.x) | No |

Security fixes are released for the latest 0.2.x version. Maintenance is best-effort, without a response-time guarantee. ChatArchive is local software: it has no network service, and you remain responsible for protecting the machine, archives, indexes and exports.

## Reporting a vulnerability

Report suspected vulnerabilities privately via the repository's [Security advisories](https://github.com/bassemzouari/ChatArchive/security/advisories/new). If private reporting is unavailable, contact the maintainer privately before sharing details; do not open a public issue with reproduction details.

Include the affected commit/version, synthetic reproduction, impact, and proposed mitigation. Do not send actual conversation data, credentials, signed URLs, user IDs, browser profiles or full provider responses. Do not test against other users' accounts or infrastructure.

Maintainers review privately, coordinate remediation and disclosure, and avoid exposing user data. The scanner is a defense-in-depth gate, not proof that content is safe to publish. See docs/PRIVACY.md and docs/adr/0001-supported-acquisition.md.
