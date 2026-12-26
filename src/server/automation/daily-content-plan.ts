// Additive pure planner for the existing OmniRank worker engine.
// No I/O, secrets, provider calls or publication. Server computes tenant context.
import { createHash } from "node:crypto";
export type Platform = "linkedin" | "x" | "facebook" | "instagram";
export type Scope = { organizationId: string; brandId: string };
export type Source = Scope & { fingerprint: string; sourceUrl: string; approvedEvidence: boolean };
export type Target = Scope & { accountId: string; platform: Platform; active: boolean };
export type Approval = Scope & { accountId: string; platform: Platform; contentDigest: string; approvedBy: string; approvedAt: string };
export const WORKFLOW_TYPE = "daily_content_drafts";
export const STAGES = ["brand_context", "source_discovery", "evidence_review", "content_brief", "draft_copy", "visual_prompt", "brand_qc", "human_review"] as const;
export type Plan = Scope & { dateBucket: string; jobKey: string; drafts: { key: string; sourceFingerprint: string; accountId: string; platform: Platform; stages: readonly string[]; status: "draft"; publicationMode: "manual" }[]; maxAttempts: 3 };
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const assert = (ok: unknown, reason: string) => { if (!ok) throw new Error(reason); };
const sameScope = (a: Scope,b: Scope) => a.organizationId === b.organizationId && a.brandId === b.brandId;
const validId = (id: string) => typeof id === "string" && id.length > 0 && id.length <= 256;
const platforms = new Set(["linkedin", "x", "facebook", "instagram"]);
const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
export function planDailyContent(input: Scope & { dateBucket: string; brandRevision: string; sourceLimit: number; sources: Source[]; targets: Target[]; }): Plan {
  assert(validId(input.organizationId) && validId(input.brandId) && validId(input.brandRevision), "Missing trusted scope or Brand Brain revision");
  assert(validDate(input.dateBucket), "Invalid daily bucket");
  assert(Number.isInteger(input.sourceLimit) && input.sourceLimit >= 1 && input.sourceLimit <= 10, "Limit must be 1-10");
  assert(input.targets.length <= 10, "Too many targets");
  assert(input.sources.every(s => sameScope(input,s) && validId(s.fingerprint)), "Cross-tenant or invalid source");
  assert(input.targets.every(t => sameScope(input,t) && validId(t.accountId) && platforms.has(t.platform)), "Cross-tenant or invalid account");
  const seen = new Set<string>(); const targetSeen = new Set<string>();
  const sources = input.sources.filter(s => {
    if (!s.approvedEvidence || seen.has(s.fingerprint)) return false;
    try { if (new URL(s.sourceUrl).protocol !== "https:") return false; } catch { return false; }
    seen.add(s.fingerprint); return true;
  }).slice(0,input.sourceLimit);
  const targets = input.targets.filter(t => { if (!t.active || targetSeen.has(t.accountId)) return false; targetSeen.add(t.accountId); return true; });
  const scope = { organizationId: input.organizationId, brandId: input.brandId };
  // Stable per-brand daily run and per-source/account variant, independent of retry or model revision.
  const jobKey = digest([WORKFLOW_TYPE,scope.organizationId,scope.brandId,input.dateBucket]);
  const drafts = sources.flatMap(s => targets.map(t => ({
    key: digest([jobKey,s.fingerprint,t.platform,t.accountId]), sourceFingerprint: s.fingerprint,
    accountId:t.accountId, platform:t.platform, stages:STAGES, status:"draft" as const, publicationMode:"manual" as const,
  })));
  return { ...scope,dateBucket:input.dateBucket,jobKey,drafts,maxAttempts:3 };
}
// Only eligibility. Must not call provider. Approval stored server-side with content digest, account and platform.
export function assertPublishEligibility(input: Scope & { target: Target; contentDigest: string; approval?: Approval; status: string; autoPublishEnabled: boolean; providerCapabilityVerified: boolean; priorReceipt?: string; priorDispatchUnknown?: boolean }): void {
  const { target,approval } = input;
  assert(sameScope(input,target) && target.active, "Invalid account scope");
  assert(input.status === "approved" && input.autoPublishEnabled && input.providerCapabilityVerified, "Draft-only or unpublished approval/capability");
  assert(approval && sameScope(input,approval), "Missing scoped approval");
  assert(approval!.accountId === target.accountId && approval!.platform === target.platform && approval!.contentDigest === input.contentDigest, "Approval no longer matches exact content and account");
  assert(validId(approval!.approvedBy) && Number.isFinite(Date.parse(approval!.approvedAt)) && /^[a-f0-9]{64}$/.test(input.contentDigest), "Invalid approval metadata");
  assert(!input.priorReceipt && !input.priorDispatchUnknown, "Already published or ambiguous prior delivery; reconcile before retry");
}
