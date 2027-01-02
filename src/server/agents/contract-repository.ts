/**
 * OR-R7-02 — Agent Artifact Contract Repository
 *
 * Security & Tenancy Contract:
 * - Normal user API paths ALWAYS execute through a user-scoped Supabase client
 *   (`createScopedUserSupabaseClient(token)`) so PostgreSQL RLS (`authz.can_view_brand`
 *   / `authz.has_brand_role`) is the final authorization boundary.
 * - Background worker execution (`executeWorkflowWorkerBatch`) passes its explicit
 *   fenced worker client only inside trusted background execution.
 * - Explicit snake_case (PostgreSQL `public.agent_artifacts`) <-> camelCase
 *   (`PersistedAgentArtifactRecord`) mapping; zero silent service-role fallbacks.
 * - Non-live local/demo mode uses an isolated tenant/brand-checked in-memory store.
 */

import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AGENT_ROLE_REGISTRY,
  AgentArtifactWriteInput,
  ArtifactInputRef,
  ArtifactProvenance,
  CanonicalAgentRole,
  CanonicalArtifactType,
  ModelReceipt,
  PersistedAgentArtifactRecord,
  Rev7RunStage,
  AgentTaskResultStatus,
  AllinActorType,
  validateAgentArtifactInput,
} from "../../shared/rev7-agent-contracts.ts";

interface AgentArtifactDbRow {
  id: string;
  organization_id: string;
  brand_id: string;
  run_id: string | null;
  content_id: string | null;
  content_version_id: string | null;
  parent_artifact_id: string | null;
  stage: string;
  agent_role: string;
  artifact_type: string;
  status: string;
  version: number;
  schema_version: string;
  policy_version: string | null;
  input_artifact_refs: unknown;
  payload: Record<string, unknown>;
  provenance: Record<string, unknown>;
  model_receipt: Record<string, unknown> | null;
  idempotency_key: string | null;
  actor_type: string;
  created_by: string | null;
  created_at: string;
}

export function mapDbRowToAgentArtifact(row: AgentArtifactDbRow): PersistedAgentArtifactRecord {
  const agentRole = row.agent_role as CanonicalAgentRole;
  const roleSpec = AGENT_ROLE_REGISTRY[agentRole];
  return {
    id: row.id,
    organizationId: row.organization_id,
    brandId: row.brand_id,
    runId: row.run_id,
    contentId: row.content_id,
    contentVersionId: row.content_version_id,
    parentArtifactId: row.parent_artifact_id,
    stage: row.stage as Rev7RunStage,
    agentRole,
    agentDisplayName: roleSpec?.displayName ?? row.agent_role,
    artifactType: row.artifact_type as CanonicalArtifactType,
    status: row.status as AgentTaskResultStatus,
    version: row.version,
    schemaVersion: row.schema_version,
    policyVersion: row.policy_version,
    inputArtifacts: Array.isArray(row.input_artifact_refs)
      ? (row.input_artifact_refs as ArtifactInputRef[])
      : [],
    payload: row.payload ?? {},
    provenance: (row.provenance as ArtifactProvenance) ?? {
      sourceSystem: "omnirank",
      auditTrace: [],
    },
    modelReceipt: (row.model_receipt as ModelReceipt | null) ?? null,
    idempotencyKey: row.idempotency_key,
    actorType: (row.actor_type as AllinActorType) ?? "ai_agent",
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

// Isolated non-live in-memory store for offline demo mode only (never used when live Supabase is configured)
const demoArtifactStore = new Map<string, PersistedAgentArtifactRecord>();

export function resetDemoAgentArtifactStore(): void {
  demoArtifactStore.clear();
}

export class ContractValidationError extends Error {
  public readonly statusCode: number;
  public readonly details: string[];

  constructor(message: string, details: string[], statusCode = 422) {
    super(message);
    this.name = "ContractValidationError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

export async function persistValidatedAgentArtifact(params: {
  db: SupabaseClient | null;
  isDemo: boolean;
  callerUserId?: string | null;
  authorizedOrganizationId: string;
  authorizedBrandId: string;
  rawInput: unknown;
}): Promise<{ artifact: PersistedAgentArtifactRecord; deduplicated: boolean }> {
  const check = validateAgentArtifactInput(params.rawInput);
  if (!check.valid) {
    throw new ContractValidationError(
      "Typed agent artifact validation failed",
      check.errors,
      422
    );
  }

  const input: AgentArtifactWriteInput = check.data;

  // Hard tenant & brand boundary enforcement before hitting storage
  if (
    input.organizationId !== params.authorizedOrganizationId ||
    input.brandId !== params.authorizedBrandId
  ) {
    throw new ContractValidationError(
      "Forbidden: Cross-tenant or cross-brand artifact write denied",
      [
        `Artifact lineage (${input.organizationId}/${input.brandId}) does not match authorized scope (${params.authorizedOrganizationId}/${params.authorizedBrandId})`,
      ],
      403
    );
  }

  if (params.isDemo || !params.db) {
    if (input.idempotencyKey) {
      for (const existing of demoArtifactStore.values()) {
        if (
          existing.brandId === input.brandId &&
          existing.idempotencyKey === input.idempotencyKey
        ) {
          return { artifact: existing, deduplicated: true };
        }
      }
    }
    if (input.parentArtifactId) {
      const parent = demoArtifactStore.get(input.parentArtifactId);
      if (
        !parent ||
        parent.organizationId !== input.organizationId ||
        parent.brandId !== input.brandId
      ) {
        throw new ContractValidationError(
          "Forbidden: Cross-tenant parent_artifact_id reference denied",
          ["parentArtifactId does not belong to the authorized tenant brand"],
          403
        );
      }
    }

    const record: PersistedAgentArtifactRecord = {
      id: crypto.randomUUID(),
      organizationId: input.organizationId,
      brandId: input.brandId,
      runId: input.runId ?? null,
      contentId: input.contentId ?? null,
      contentVersionId: input.contentVersionId ?? null,
      parentArtifactId: input.parentArtifactId ?? null,
      stage: input.stage,
      agentRole: input.agentRole,
      agentDisplayName: AGENT_ROLE_REGISTRY[input.agentRole].displayName,
      artifactType: input.artifactType,
      status: input.status,
      version: input.version,
      schemaVersion: input.schemaVersion,
      policyVersion: input.policyVersion ?? null,
      inputArtifacts: input.inputArtifacts,
      payload: input.payload,
      provenance: input.provenance,
      modelReceipt: input.modelReceipt ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      actorType: input.actorType,
      createdBy: params.callerUserId ?? null,
      createdAt: new Date().toISOString(),
    };
    demoArtifactStore.set(record.id, record);
    return { artifact: record, deduplicated: false };
  }

  // Live PostgreSQL path via user-scoped (or fenced worker) Supabase client
  if (input.idempotencyKey) {
    const { data: existing, error: exErr } = await params.db
      .from("agent_artifacts")
      .select("*")
      .eq("brand_id", input.brandId)
      .eq("idempotency_key", input.idempotencyKey)
      .maybeSingle();
    if (exErr) {
      throw new Error(`Failed to check artifact idempotency: ${exErr.message}`);
    }
    if (existing) {
      return {
        artifact: mapDbRowToAgentArtifact(existing as unknown as AgentArtifactDbRow),
        deduplicated: true,
      };
    }
  }

  const insertRow = {
    organization_id: input.organizationId,
    brand_id: input.brandId,
    run_id: input.runId ?? null,
    content_id: input.contentId ?? null,
    content_version_id: input.contentVersionId ?? null,
    parent_artifact_id: input.parentArtifactId ?? null,
    stage: input.stage,
    agent_role: input.agentRole,
    artifact_type: input.artifactType,
    status: input.status,
    version: input.version,
    schema_version: input.schemaVersion,
    policy_version: input.policyVersion ?? null,
    input_artifact_refs: input.inputArtifacts,
    payload: input.payload,
    provenance: input.provenance,
    model_receipt: input.modelReceipt ?? null,
    idempotency_key: input.idempotencyKey ?? null,
    actor_type: input.actorType,
    created_by: params.callerUserId ?? null,
  };

  const { data, error } = await params.db
    .from("agent_artifacts")
    .insert(insertRow)
    .select("*")
    .single();

  if (error) {
    // Handle concurrent unique idempotency_key collision gracefully
    if (error.code === "23505" && input.idempotencyKey) {
      const { data: concurrentRow, error: reReadErr } = await params.db
        .from("agent_artifacts")
        .select("*")
        .eq("brand_id", input.brandId)
        .eq("idempotency_key", input.idempotencyKey)
        .single();
      if (!reReadErr && concurrentRow) {
        return {
          artifact: mapDbRowToAgentArtifact(concurrentRow as unknown as AgentArtifactDbRow),
          deduplicated: true,
        };
      }
    }

    if (
      error.code === "42501" ||
      error.message.toLowerCase().includes("cross-tenant") ||
      error.message.toLowerCase().includes("permission denied") ||
      error.message.toLowerCase().includes("row-level security")
    ) {
      throw new ContractValidationError(
        `Forbidden: ${error.message}`,
        [error.message],
        403
      );
    }

    if (error.code === "23514" || error.code === "23503") {
      throw new ContractValidationError(
        `Artifact constraint rejected: ${error.message}`,
        [error.message],
        422
      );
    }

    throw new Error(`Failed to persist agent artifact: ${error.message}`);
  }

  return {
    artifact: mapDbRowToAgentArtifact(data as unknown as AgentArtifactDbRow),
    deduplicated: false,
  };
}

export async function listBrandAgentArtifacts(params: {
  db: SupabaseClient | null;
  isDemo: boolean;
  organizationId: string;
  brandId: string;
  runId?: string;
  contentId?: string;
  contentVersionId?: string;
  agentRole?: CanonicalAgentRole;
  artifactType?: CanonicalArtifactType;
  limit?: number;
}): Promise<PersistedAgentArtifactRecord[]> {
  const limit = Math.min(200, Math.max(1, params.limit ?? 50));

  if (params.isDemo || !params.db) {
    return Array.from(demoArtifactStore.values())
      .filter((a) => {
        if (a.organizationId !== params.organizationId || a.brandId !== params.brandId) return false;
        if (params.runId && a.runId !== params.runId) return false;
        if (params.contentId && a.contentId !== params.contentId) return false;
        if (params.contentVersionId && a.contentVersionId !== params.contentVersionId) return false;
        if (params.agentRole && a.agentRole !== params.agentRole) return false;
        if (params.artifactType && a.artifactType !== params.artifactType) return false;
        return true;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, limit);
  }

  let query = params.db
    .from("agent_artifacts")
    .select("*")
    .eq("organization_id", params.organizationId)
    .eq("brand_id", params.brandId)
    .order("created_at", { ascending: true })
    .limit(limit);

  if (params.runId) query = query.eq("run_id", params.runId);
  if (params.contentId) query = query.eq("content_id", params.contentId);
  if (params.contentVersionId) query = query.eq("content_version_id", params.contentVersionId);
  if (params.agentRole) query = query.eq("agent_role", params.agentRole);
  if (params.artifactType) query = query.eq("artifact_type", params.artifactType);

  const { data, error } = await query;
  if (error) {
    throw new Error(`Failed to load agent artifacts: ${error.message}`);
  }

  return (data ?? []).map((row) => mapDbRowToAgentArtifact(row as unknown as AgentArtifactDbRow));
}
