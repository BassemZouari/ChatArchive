import { filesystemEvidence, validateAccountEvidence } from "./auxiliary-validation";
import { preserveAndWrite } from "../core/recovery";
import type { ArchiveFileSystem } from "../core/filesystem";
import { sha256Hex } from "../core/hash";
import { parseJson, prettyJson } from "../core/serialization";
import type { JsonValue, SafeFailure } from "../core/types";
import type { ChatGptTransport, DiscoveredWorkspace } from "./client";

export interface AccountArtifactManifest {
  schemaVersion: 1;
  provider: "chatgpt-web";
  workspaceFingerprint: string;
  capturedAt: string;
  status: "complete" | "partial";
  artifacts: Array<{
    kind: "memories" | "custom_instructions" | "settings" | "beta_features" | "session_metadata";
    status: "complete" | "failed";
    hash: string | null;
    currentPath: string | null;
    revisionPath: string | null;
    failure?: SafeFailure;
  }>;
}

export class AccountArtifactCapture {
  constructor(private readonly options: {
    transport: ChatGptTransport;
    filesystem: ArchiveFileSystem;
    workspace: DiscoveredWorkspace;
    now?: () => Date;
  }) {}

  async capture(refresh = false): Promise<AccountArtifactManifest> {
    const existing = await this.validManifest();
    if (existing && !refresh) return existing;
    const capturedAt = (this.options.now ?? (() => new Date()))().toISOString();
    const artifacts: AccountArtifactManifest["artifacts"] = [];
    const sessionMetadata: JsonValue = {
      provider: "chatgpt-web",
      workspaceFingerprint: this.options.workspace.workspaceFingerprint,
      workspaceKind: this.options.workspace.kind,
      capturedAt,
    };
    artifacts.push(await this.persist("session_metadata", sessionMetadata, "session-metadata"));
    for (const kind of ["memories", "custom_instructions", "settings", "beta_features"] as const) {
      try {
        const response = await this.options.transport.request({ operation: "account_artifact", parameters: { kind } }, this.options.workspace.accountId);
        artifacts.push(await this.persist(kind, response.body, kind.replaceAll("_", "-")));
      } catch (error) {
        artifacts.push({ kind, status: "failed", hash: null, currentPath: null, revisionPath: null, failure: safeFailure(error) });
      }
    }
    const manifest: AccountArtifactManifest = {
      schemaVersion: 1,
      provider: "chatgpt-web",
      workspaceFingerprint: this.options.workspace.workspaceFingerprint,
      capturedAt,
      status: artifacts.some((artifact) => artifact.status === "failed") ? "partial" : "complete",
      artifacts,
    };
    await preserveAndWrite(this.options.filesystem, "source/account/artifacts-complete.json", prettyJson(manifest));
    return manifest;
  }

  private async persist(kind: AccountArtifactManifest["artifacts"][number]["kind"], value: JsonValue, filename: string) {
    const content = prettyJson(value);
    const hash = await sha256Hex(content);
    const revisionPath = `source/account/${filename}-${hash}.json`;
    const currentPath = `source/account/${filename}.json`;
    const existing = await this.options.filesystem.readBytes(revisionPath);
    if (existing !== undefined && await sha256Hex(existing) !== hash) throw new Error("Existing account revision hash mismatch.");
    if (existing === undefined) await this.options.filesystem.writeTextAtomic(revisionPath, content);
    await preserveAndWrite(this.options.filesystem, currentPath, content);
    return { kind, status: "complete" as const, hash, currentPath, revisionPath };
  }

  private async validManifest(): Promise<AccountArtifactManifest | undefined> {
    if (!await validateAccountEvidence(filesystemEvidence(this.options.filesystem), this.options.workspace.workspaceFingerprint)) return undefined;
    return parseJson<AccountArtifactManifest>(await this.options.filesystem.readText("source/account/artifacts-complete.json"));
  }
}

function safeFailure(error: unknown): SafeFailure {
  const candidate = error as { code?: unknown; retryable?: unknown; correlationId?: unknown } | null;
  return {
    code: typeof candidate?.code === "string" ? candidate.code : "ACCOUNT_ARTIFACT_FAILED",
    message: error instanceof Error ? error.message : "Account artifact capture failed.",
    retryable: candidate?.retryable === true,
    correlationId: typeof candidate?.correlationId === "string" ? candidate.correlationId : crypto.randomUUID(),
  };
}
