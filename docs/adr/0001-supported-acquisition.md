# ADR 0001: Official data export as the supported acquisition path

Date: 2026-11-28. Status: accepted; offline importer implemented and synthetically verified. Real-format acceptance remains separate.

## Context
The inherited browser extension depends on private, undocumented web interfaces and authenticated page context. Synthetic tests establish behavior against fixtures, not current provider compatibility, completeness, or permission to automate extraction. Consumer terms restrict programmatic extraction; a signed-in session alone does not establish authorization. See the current applicable terms and documented export options.

## Decision
The supported future acquisition path is user-requested official export, followed by offline import from user-provided data. Existing browser adapter stays as inherited legacy source for synthetic regression testing and archive compatibility only; do not recommend or perform live bulk extraction without explicit provider-supported authorization. No new acquisition subsystem in S0. Do not bypass authentication, access restrictions, rate limits, or managed-workspace policy.

Official export is requested in account settings or the Privacy Portal. Availability depends on account/workspace. Consumer Free, Go, Plus and Pro and eligible Edu workspaces are documented; Business, Enterprise and Healthcare self-service exports are not. Use approved administrator procedures for managed workspaces. Current ZIP contains JSON and a local viewer, earlier exports may include chat.html. Exports can take up to seven days; settings download links expire after 24 hours. Export scope is not proof that all historical data exists, deleted chats are not restored.

## Acceptance criteria for subsequent implementation
- Offline parser accepts user-provided official ZIP/extracted directory, with safe path handling, size limits, source checksum and no network.
- Preserve supplied IDs, timestamp precision, graph branches and unknown fields. Mark absent/unknown metadata, unavailable scopes, malformed items and conflicting identity explicitly.
- Reconcile source records and derived archive; do not claim account-wide completeness absent independent evidence.
- Keep official input intact; derive a versioned archive without overwriting legacy data. Use synthetic fixtures only in repository/CI.

## Consequences
This reduces dependence on unstable interfaces and simplifies threat model. Trade-offs: export delay, workspace availability, no live incremental synchronization guarantee, and format evolution. Reassess documented export formats and terms before implementation. This ADR is an engineering boundary, not legal advice or release certification.

Sources reviewed 2026-11-28:
- https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data
- https://help.openai.com/en/articles/7730893-data-controls-in-chatgpt
- https://openai.com/policies/eu-terms-of-use/
- https://openai.com/policies/terms-of-use/

## Reassessment 2026-12-02

The current official consumer export guide continues to document the settings
and Privacy Portal routes, up to seven days of delivery latency, and 24-hour
settings download links. Sign in with ChatGPT explicitly does not grant
conversation access. The API Conversations resource is for Responses API
state; enterprise Compliance Logs require an eligible authorized enterprise
workspace. None establishes a supported immediate bulk personal-history
contract. Current European terms still restrict automatic/programmatic
extraction. Preserve the independent on-demand acquisition requirement as
unresolved; do not activate the inherited browser transport or reinterpret
identity scopes as provider permission. The local ingest-export workflow
composes existing offline operations after an export is supplied.

Sources:
- https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data
- https://developers.openai.com/siwc/quickstart
- https://developers.openai.com/api/docs/guides/conversation-state
- https://developers.openai.com/cookbook/examples/chatgpt/compliance_api/logs_platform
- https://openai.com/policies/eu-terms-of-use/
