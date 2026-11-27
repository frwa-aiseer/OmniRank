import { SupabaseClient } from "@supabase/supabase-js";
import { 
  ResearchProject, ResearchQuestion, ResearchSource, 
  ResearchFinding, ContentBrief, ResearchMode, ResearchProjectStatus, ResearchQuestionStatus, ResearchSourceClassification, ResearchFindingSupportStatus,
  RESEARCH_MODE_CONFIGS
} from "../../types/research.ts";
import { createScopedUserSupabaseClient, isLiveSupabaseConfigured } from "../supabase/client.ts";

export interface IResearchRepository {
  getProjects(brandId: string): Promise<ResearchProject[]>;
  getProject(id: string, brandId: string): Promise<ResearchProject | null>;
  createManualProject(brandId: string, orgId: string, title: string, objective: string, mode: ResearchMode): Promise<ResearchProject>;
  handoffOpportunity(opportunityId: string, brandId: string): Promise<string>;
  listQuestions(projectId: string, brandId: string): Promise<ResearchQuestion[]>;
  addQuestion(projectId: string, brandId: string, orgId: string, text: string): Promise<ResearchQuestion>;
  updateQuestion(id: string, brandId: string, updates: Partial<{ status: ResearchQuestionStatus; questionText: string }>): Promise<ResearchQuestion>;
  listSources(projectId: string, brandId: string): Promise<ResearchSource[]>;
  addSource(projectId: string, brandId: string, orgId: string, payload: any): Promise<ResearchSource>;
  listFindings(projectId: string, brandId: string): Promise<ResearchFinding[]>;
  addFinding(projectId: string, brandId: string, orgId: string, text: string, questionId?: string, sourceRefs?: string[]): Promise<ResearchFinding>;
  reviewFinding(id: string, brandId: string, supportStatus: ResearchFindingSupportStatus, confidence: number, notes?: string): Promise<void>;
  getBriefForProject(projectId: string, brandId: string): Promise<ContentBrief | null>;
  saveBrief(projectId: string, brandId: string, orgId: string, briefData: Partial<ContentBrief>): Promise<ContentBrief>;
  reviewBrief(briefId: string, status: string, notes?: string): Promise<void>;
}

export function isMissingResearchSchemaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code?: unknown }).code) : "";
  return (
    code === "PGRST205" ||
    code === "PGRST204" ||
    code === "42P01" ||
    msg.includes("schema cache") ||
    (msg.includes("research_projects") && msg.includes("does not exist")) ||
    (msg.includes("relation") && msg.includes("does not exist"))
  );
}

export class ResearchRepository implements IResearchRepository {
  constructor(private client: SupabaseClient) {}

  // Projects
  async getProjects(brandId: string): Promise<ResearchProject[]> {
    const { data, error } = await this.client.from("research_projects").select("*").eq("brand_id", brandId);
    if (error) throw new Error(error.message);
    return data.map(this.mapProject);
  }

  async getProject(id: string, brandId: string): Promise<ResearchProject | null> {
    const { data, error } = await this.client.from("research_projects").select("*").eq("id", id).eq("brand_id", brandId).maybeSingle();
    if (error) throw new Error(error.message);
    return data ? this.mapProject(data) : null;
  }

  async createManualProject(brandId: string, orgId: string, title: string, objective: string, mode: ResearchMode): Promise<ResearchProject> {
    const { data, error } = await this.client.from("research_projects").insert({
      brand_id: brandId,
      organization_id: orgId,
      title,
      objective,
      mode,
      status: 'draft'
    }).select().single();
    if (error) throw new Error(error.message);
    return this.mapProject(data);
  }

  async handoffOpportunity(opportunityId: string, brandId: string): Promise<string> {
    const { data, error } = await this.client.rpc("handoff_opportunity_to_research", {
      p_opportunity_id: opportunityId,
      p_brand_id: brandId
    });
    if (error) throw new Error(error.message);
    return data;
  }

  // Questions
  async listQuestions(projectId: string, brandId: string): Promise<ResearchQuestion[]> {
    const { data, error } = await this.client.from("research_questions").select("*").eq("project_id", projectId).eq("brand_id", brandId);
    if (error) throw new Error(error.message);
    return data.map(this.mapQuestion);
  }

  async addQuestion(projectId: string, brandId: string, orgId: string, text: string): Promise<ResearchQuestion> {
    const { data, error } = await this.client.from("research_questions").insert({
      project_id: projectId, brand_id: brandId, organization_id: orgId,
      question_text: text, origin_type: 'user'
    }).select().single();
    if (error) throw new Error(error.message);
    return this.mapQuestion(data);
  }

  async updateQuestion(id: string, brandId: string, updates: Partial<{ status: ResearchQuestionStatus; questionText: string }>): Promise<ResearchQuestion> {
    const dbPayload: any = {};
    if (updates.status !== undefined) dbPayload.status = updates.status;
    if (updates.questionText !== undefined) dbPayload.question_text = updates.questionText;
    dbPayload.updated_at = new Date().toISOString();

    const { data, error } = await this.client.from("research_questions").update(dbPayload).eq("id", id).eq("brand_id", brandId).select().single();
    if (error) throw new Error(error.message);
    return this.mapQuestion(data);
  }

  // Sources
  async listSources(projectId: string, brandId: string): Promise<ResearchSource[]> {
    const { data, error } = await this.client.from("research_sources").select("*").eq("project_id", projectId).eq("brand_id", brandId);
    if (error) throw new Error(error.message);
    return data.map(this.mapSource);
  }

  async addSource(projectId: string, brandId: string, orgId: string, payload: any): Promise<ResearchSource> {
    const dbPayload = {
      project_id: projectId, brand_id: brandId, organization_id: orgId,
      classification: payload.classification,
      title: payload.title,
      url: payload.url,
      publisher: payload.publisher,
      publication_date: payload.publicationDate,
      trust_classification: payload.trustClassification || 'unverified',
      extracted_text: payload.extractedText,
      metadata: payload.metadata || {},
      knowledge_source_id: payload.knowledgeSourceId,
      knowledge_document_id: payload.knowledgeDocumentId,
      knowledge_chunk_id: payload.knowledgeChunkId,
      evidence_source_id: payload.evidenceSourceId,
      evidence_claim_id: payload.evidenceClaimId
    };

    // Clean undefined fields to avoid overriding with nulls incorrectly
    Object.keys(dbPayload).forEach(k => (dbPayload as any)[k] === undefined && delete (dbPayload as any)[k]);

    const { data, error } = await this.client.from("research_sources").insert(dbPayload).select().single();
    if (error) throw new Error(error.message);
    return this.mapSource(data);
  }

  // Findings
  async listFindings(projectId: string, brandId: string): Promise<ResearchFinding[]> {
    const { data, error } = await this.client.from("research_findings").select("*").eq("project_id", projectId).eq("brand_id", brandId);
    if (error) throw new Error(error.message);
    return data.map(this.mapFinding);
  }

  async addFinding(projectId: string, brandId: string, orgId: string, text: string, questionId?: string, sourceRefs: string[] = []): Promise<ResearchFinding> {
    const { data, error } = await this.client.from("research_findings").insert({
      project_id: projectId, brand_id: brandId, organization_id: orgId,
      question_id: questionId, finding_text: text, support_status: 'unsupported',
      source_references: sourceRefs
    }).select().single();
    if (error) throw new Error(error.message);
    return this.mapFinding(data);
  }

  async reviewFinding(id: string, brandId: string, supportStatus: ResearchFindingSupportStatus, confidence: number, notes?: string): Promise<void> {
    const { error } = await this.client.rpc("review_research_finding", {
      p_finding_id: id, p_support_status: supportStatus, p_confidence_score: confidence, p_notes: notes
    });
    if (error) throw new Error(error.message);
  }

  // Brief
  async getBriefForProject(projectId: string, brandId: string): Promise<ContentBrief | null> {
    const { data, error } = await this.client.from("content_briefs").select("*").eq("project_id", projectId).eq("brand_id", brandId).maybeSingle();
    if (error) throw new Error(error.message);
    return data ? this.mapBrief(data) : null;
  }

  async saveBrief(projectId: string, brandId: string, orgId: string, briefData: Partial<ContentBrief>): Promise<ContentBrief> {
    const dbPayload: any = {
      title: briefData.title,
      angle: briefData.angle,
      target_audience: briefData.targetAudience,
      search_intent: briefData.searchIntent,
      primary_objective: briefData.primaryObjective,
      target_keyword: briefData.targetKeyword,
      supporting_keywords: briefData.supportingKeywords,
      cta: briefData.cta,
      outline: briefData.outline,
      proposed_tables: briefData.proposedTables,
      proposed_visuals: briefData.proposedVisuals,
      faq_ideas: briefData.faqIdeas,
      source_selections: briefData.sourceSelections,
      unsupported_issues: briefData.unsupportedIssues,
      notes: briefData.notes,
      status: briefData.status,
      created_by: briefData.createdBy,
      updated_at: new Date().toISOString()
    };
    
    Object.keys(dbPayload).forEach(k => dbPayload[k] === undefined && delete dbPayload[k]);

    const { data: existing } = await this.client.from("content_briefs").select("id").eq("project_id", projectId).eq("brand_id", brandId).maybeSingle();
    
    let result;
    if (existing) {
      result = await this.client.from("content_briefs").update(dbPayload).eq("id", existing.id).select().single();
    } else {
      result = await this.client.from("content_briefs").insert({
        ...dbPayload, project_id: projectId, brand_id: brandId, organization_id: orgId
      }).select().single();
    }
    
    if (result.error) throw new Error(result.error.message);
    return this.mapBrief(result.data);
  }

  async reviewBrief(briefId: string, status: string, notes?: string): Promise<void> {
    const { error } = await this.client.rpc("review_content_brief", {
      p_brief_id: briefId, p_status: status, p_notes: notes
    });
    if (error) throw new Error(error.message);
  }

  private mapProject(row: any): ResearchProject {
    return {
      id: row.id,
      organizationId: row.organization_id,
      brandId: row.brand_id,
      opportunityId: row.opportunity_id ?? undefined,
      opportunityContext: row.opportunity_context ?? undefined,
      articleId: row.article_id ?? undefined,
      title: row.title,
      objective: row.objective,
      mode: row.mode,
      status: row.status,
      createdBy: row.created_by ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  private mapQuestion(row: any): ResearchQuestion {
    return {
      id: row.id, projectId: row.project_id, organizationId: row.organization_id, brandId: row.brand_id,
      questionText: row.question_text, status: row.status, originType: row.origin_type, originReference: row.origin_reference ?? undefined,
      orderIndex: row.order_index, createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  private mapSource(row: any): ResearchSource {
    return {
      id: row.id, projectId: row.project_id, organizationId: row.organization_id, brandId: row.brand_id,
      classification: row.classification, title: row.title, url: row.url ?? undefined, publisher: row.publisher ?? undefined,
      publicationDate: row.publication_date ?? undefined, trustClassification: row.trust_classification,
      extractedText: row.extracted_text ?? undefined, metadata: row.metadata,
      knowledgeSourceId: row.knowledge_source_id ?? undefined, knowledgeDocumentId: row.knowledge_document_id ?? undefined,
      knowledgeChunkId: row.knowledge_chunk_id ?? undefined, evidenceSourceId: row.evidence_source_id ?? undefined,
      evidenceClaimId: row.evidence_claim_id ?? undefined, createdAt: row.created_at
    };
  }

  private mapFinding(row: any): ResearchFinding {
    return {
      id: row.id, projectId: row.project_id, organizationId: row.organization_id, brandId: row.brand_id,
      questionId: row.question_id ?? undefined, findingText: row.finding_text, supportStatus: row.support_status,
      confidenceScore: row.confidence_score, sourceReferences: row.source_references ?? [],
      provenanceNotes: row.provenance_notes ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  private mapBrief(row: any): ContentBrief {
    return {
      id: row.id, projectId: row.project_id, organizationId: row.organization_id, brandId: row.brand_id,
      title: row.title, angle: row.angle, targetAudience: row.target_audience, searchIntent: row.search_intent,
      primaryObjective: row.primary_objective, targetKeyword: row.target_keyword ?? undefined,
      supportingKeywords: row.supporting_keywords ?? [], cta: row.cta ?? undefined, outline: row.outline ?? [],
      proposedTables: row.proposed_tables ?? [], proposedVisuals: row.proposed_visuals ?? [],
      faqIdeas: row.faq_ideas ?? [], sourceSelections: row.source_selections ?? [], unsupportedIssues: row.unsupported_issues ?? [],
      notes: row.notes ?? undefined, status: row.status, createdBy: row.created_by ?? undefined,
      createdAt: row.created_at, updatedAt: row.updated_at
    };
  }
}

export function getResearchRepository(client: SupabaseClient) {
  return new ResearchRepository(client);
}

// ============================================================================
// In-Memory (Demo Mode) Implementation
// Used ONLY when isLiveSupabaseConfigured() === false (development DEMO_MODE).
// ============================================================================

export class InMemoryResearchRepository implements IResearchRepository {
  private projects = new Map<string, ResearchProject>();
  private questions = new Map<string, ResearchQuestion>();
  private sources = new Map<string, ResearchSource>();
  private findings = new Map<string, ResearchFinding>();
  private briefs = new Map<string, ContentBrief>();

  async getProjects(brandId: string): Promise<ResearchProject[]> {
    return Array.from(this.projects.values())
      .filter((p) => p.brandId === brandId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getProject(id: string, brandId: string): Promise<ResearchProject | null> {
    const p = this.projects.get(id);
    return p && p.brandId === brandId ? p : null;
  }

  async createManualProject(
    brandId: string,
    orgId: string,
    title: string,
    objective: string,
    mode: ResearchMode = "standard"
  ): Promise<ResearchProject> {
    const now = new Date().toISOString();
    const project: ResearchProject = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      brandId,
      title,
      objective,
      mode: mode || "standard",
      status: "draft",
      createdAt: now,
      updatedAt: now,
    };
    this.projects.set(project.id, project);
    return project;
  }

  async handoffOpportunity(opportunityId: string, brandId: string): Promise<string> {
    const existing = Array.from(this.projects.values()).find(
      (p) =>
        p.opportunityId === opportunityId &&
        p.brandId === brandId &&
        p.status !== "completed" &&
        p.status !== "archived"
    );
    if (existing) return existing.id;

    const now = new Date().toISOString();
    const project: ResearchProject = {
      id: crypto.randomUUID(),
      organizationId: "11111111-1111-4000-8000-111111111111",
      brandId,
      opportunityId,
      opportunityContext: {
        opportunity_id: opportunityId,
        brand_id: brandId,
        organization_id: "11111111-1111-4000-8000-111111111111",
        handoff_at: now,
      },
      title: `Research Project (${opportunityId.slice(0, 8)})`,
      objective: "Gather evidence and construct brief",
      mode: "standard",
      status: "draft",
      createdAt: now,
      updatedAt: now,
    };
    this.projects.set(project.id, project);

    const seedQ: ResearchQuestion = {
      id: crypto.randomUUID(),
      projectId: project.id,
      organizationId: project.organizationId,
      brandId,
      questionText: `What core evidence supports this opportunity (${opportunityId.slice(0, 8)})?`,
      status: "pending",
      originType: "opportunity",
      originReference: opportunityId,
      orderIndex: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.questions.set(seedQ.id, seedQ);
    return project.id;
  }

  async listQuestions(projectId: string, brandId: string): Promise<ResearchQuestion[]> {
    return Array.from(this.questions.values())
      .filter((q) => q.projectId === projectId && q.brandId === brandId)
      .sort((a, b) => a.orderIndex - b.orderIndex || a.createdAt.localeCompare(b.createdAt));
  }

  async addQuestion(projectId: string, brandId: string, orgId: string, text: string): Promise<ResearchQuestion> {
    const project = await this.getProject(projectId, brandId);
    if (!project) throw new Error("Project not found for this brand");
    const existing = await this.listQuestions(projectId, brandId);
    const now = new Date().toISOString();
    const q: ResearchQuestion = {
      id: crypto.randomUUID(),
      projectId,
      organizationId: orgId || project.organizationId,
      brandId,
      questionText: text,
      status: "pending",
      originType: "user",
      orderIndex: existing.length,
      createdAt: now,
      updatedAt: now,
    };
    this.questions.set(q.id, q);
    return q;
  }

  async updateQuestion(
    id: string,
    brandId: string,
    updates: Partial<{ status: ResearchQuestionStatus; questionText: string }>
  ): Promise<ResearchQuestion> {
    const existing = this.questions.get(id);
    if (!existing || existing.brandId !== brandId) {
      throw new Error("Question not found");
    }
    const updated: ResearchQuestion = {
      ...existing,
      status: updates.status ?? existing.status,
      questionText: updates.questionText ?? existing.questionText,
      updatedAt: new Date().toISOString(),
    };
    this.questions.set(id, updated);
    return updated;
  }

  async listSources(projectId: string, brandId: string): Promise<ResearchSource[]> {
    return Array.from(this.sources.values())
      .filter((s) => s.projectId === projectId && s.brandId === brandId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async addSource(projectId: string, brandId: string, orgId: string, payload: any): Promise<ResearchSource> {
    const project = await this.getProject(projectId, brandId);
    if (!project) throw new Error("Project not found for this brand");
    const source: ResearchSource = {
      id: crypto.randomUUID(),
      projectId,
      organizationId: orgId || project.organizationId,
      brandId,
      classification: payload.classification || "authoritative_external",
      title: payload.title,
      url: payload.url,
      publisher: payload.publisher,
      publicationDate: payload.publicationDate,
      trustClassification: payload.trustClassification || "unverified",
      extractedText: payload.extractedText,
      metadata: payload.metadata || {},
      knowledgeSourceId: payload.knowledgeSourceId,
      knowledgeDocumentId: payload.knowledgeDocumentId,
      knowledgeChunkId: payload.knowledgeChunkId,
      evidenceSourceId: payload.evidenceSourceId,
      evidenceClaimId: payload.evidenceClaimId,
      createdAt: new Date().toISOString(),
    };
    this.sources.set(source.id, source);
    return source;
  }

  async listFindings(projectId: string, brandId: string): Promise<ResearchFinding[]> {
    return Array.from(this.findings.values())
      .filter((f) => f.projectId === projectId && f.brandId === brandId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async addFinding(
    projectId: string,
    brandId: string,
    orgId: string,
    text: string,
    questionId?: string,
    sourceRefs: string[] = []
  ): Promise<ResearchFinding> {
    const project = await this.getProject(projectId, brandId);
    if (!project) throw new Error("Project not found for this brand");
    for (const ref of sourceRefs) {
      const src = this.sources.get(ref);
      if (!src || src.projectId !== projectId) {
        throw new Error("Invalid or missing source reference in finding");
      }
    }
    const now = new Date().toISOString();
    const finding: ResearchFinding = {
      id: crypto.randomUUID(),
      projectId,
      organizationId: orgId || project.organizationId,
      brandId,
      questionId,
      findingText: text,
      supportStatus: "unsupported",
      confidenceScore: 0,
      sourceReferences: sourceRefs,
      createdAt: now,
      updatedAt: now,
    };
    this.findings.set(finding.id, finding);
    return finding;
  }

  async reviewFinding(
    id: string,
    brandId: string,
    supportStatus: ResearchFindingSupportStatus,
    confidence: number,
    notes?: string
  ): Promise<void> {
    const existing = this.findings.get(id);
    if (!existing || existing.brandId !== brandId) {
      throw new Error("Finding not found");
    }
    if (
      (supportStatus === "supported" || supportStatus === "partially_supported") &&
      existing.sourceReferences.length === 0
    ) {
      throw new Error("Supported finding must reference at least one research source");
    }
    this.findings.set(id, {
      ...existing,
      supportStatus,
      confidenceScore: Number.isFinite(confidence) ? Math.max(0, Math.min(100, confidence)) : existing.confidenceScore,
      provenanceNotes: notes ?? existing.provenanceNotes,
      updatedAt: new Date().toISOString(),
    });
  }

  async getBriefForProject(projectId: string, brandId: string): Promise<ContentBrief | null> {
    return (
      Array.from(this.briefs.values()).find((b) => b.projectId === projectId && b.brandId === brandId) || null
    );
  }

  async saveBrief(
    projectId: string,
    brandId: string,
    orgId: string,
    briefData: Partial<ContentBrief>
  ): Promise<ContentBrief> {
    const project = await this.getProject(projectId, brandId);
    if (!project) throw new Error("Project not found for this brand");
    const existing = await this.getBriefForProject(projectId, brandId);
    const now = new Date().toISOString();
    if (existing) {
      const updated: ContentBrief = {
        ...existing,
        title: briefData.title ?? existing.title,
        angle: briefData.angle ?? existing.angle,
        targetAudience: briefData.targetAudience ?? existing.targetAudience,
        searchIntent: briefData.searchIntent ?? existing.searchIntent,
        primaryObjective: briefData.primaryObjective ?? existing.primaryObjective,
        targetKeyword: briefData.targetKeyword ?? existing.targetKeyword,
        supportingKeywords: briefData.supportingKeywords ?? existing.supportingKeywords,
        cta: briefData.cta ?? existing.cta,
        outline: briefData.outline ?? existing.outline,
        proposedTables: briefData.proposedTables ?? existing.proposedTables,
        proposedVisuals: briefData.proposedVisuals ?? existing.proposedVisuals,
        faqIdeas: briefData.faqIdeas ?? existing.faqIdeas,
        sourceSelections: briefData.sourceSelections ?? existing.sourceSelections,
        unsupportedIssues: briefData.unsupportedIssues ?? existing.unsupportedIssues,
        notes: briefData.notes ?? existing.notes,
        status: briefData.status ?? existing.status,
        updatedAt: now,
      };
      this.briefs.set(updated.id, updated);
      return updated;
    }
    const created: ContentBrief = {
      id: crypto.randomUUID(),
      projectId,
      organizationId: orgId || project.organizationId,
      brandId,
      title: briefData.title ?? project.title,
      angle: briefData.angle ?? project.objective,
      targetAudience: briefData.targetAudience ?? "",
      searchIntent: briefData.searchIntent ?? "",
      primaryObjective: briefData.primaryObjective ?? project.objective,
      targetKeyword: briefData.targetKeyword,
      supportingKeywords: briefData.supportingKeywords ?? [],
      cta: briefData.cta,
      outline: briefData.outline ?? [],
      proposedTables: briefData.proposedTables ?? [],
      proposedVisuals: briefData.proposedVisuals ?? [],
      faqIdeas: briefData.faqIdeas ?? [],
      sourceSelections: briefData.sourceSelections ?? [],
      unsupportedIssues: briefData.unsupportedIssues ?? [],
      notes: briefData.notes,
      status: briefData.status ?? "draft",
      createdBy: briefData.createdBy,
      createdAt: now,
      updatedAt: now,
    };
    this.briefs.set(created.id, created);
    return created;
  }

  async reviewBrief(briefId: string, status: string, notes?: string): Promise<void> {
    const existing = this.briefs.get(briefId);
    if (!existing) throw new Error("Brief not found");
    const validStatuses = ["draft", "review", "approved", "rejected"];
    if (!validStatuses.includes(status)) {
      throw new Error(`Invalid brief status: ${status}`);
    }
    this.briefs.set(briefId, {
      ...existing,
      status: status as ContentBrief["status"],
      notes: notes ?? existing.notes,
      updatedAt: new Date().toISOString(),
    });
  }

  async prepareBrief(projectId: string, brandId: string, orgId: string): Promise<ContentBrief> {
    const project = await this.getProject(projectId, brandId);
    if (!project) throw new Error("Project not found");

    const config = RESEARCH_MODE_CONFIGS[project.mode as ResearchMode] || RESEARCH_MODE_CONFIGS.standard;
    const findings = await this.listFindings(projectId, brandId);
    const questions = await this.listQuestions(projectId, brandId);
    const sources = await this.listSources(projectId, brandId);

    const allowedSources =
      config.allowExternal === false
        ? sources.filter(
            (s) =>
              s.classification !== "search_result" &&
              s.classification !== "competitor" &&
              s.classification !== "weak" &&
              s.classification !== "authoritative_external"
          )
        : sources;

    const limitedSources = allowedSources.slice(0, config.maxSources);
    const limitedQuestions = questions.slice(0, config.maxQuestions);

    const supportedFindings = findings.filter(
      (f) => f.supportStatus === "supported" || f.supportStatus === "partially_supported"
    );
    const unsupportedFindings = findings.filter(
      (f) => f.supportStatus === "unsupported" || f.supportStatus === "conflicting"
    );
    const unsupportedIssues = unsupportedFindings.map((f) => f.findingText);

    if (config.requireMultipleSources) {
      for (const f of supportedFindings) {
        if (!f.sourceReferences || f.sourceReferences.length < 2) {
          unsupportedIssues.push(`Insufficient multi-source support for finding: ${f.findingText}`);
        }
      }
    }

    if (config.checkConflicts) {
      findings
        .filter((f) => f.supportStatus === "conflicting")
        .forEach((f) => {
          const msg = `Conflicting finding: ${f.findingText}`;
          if (!unsupportedIssues.includes(msg)) unsupportedIssues.push(msg);
        });
    }

    for (const q of limitedQuestions) {
      const isAnswered = supportedFindings.some((f) => f.questionId === q.id);
      if (!isAnswered) unsupportedIssues.push(`Unanswered question: ${q.questionText}`);
    }

    const outline = supportedFindings.map((f) => ({
      heading: f.findingText,
      sources: f.sourceReferences,
    }));

    const targetKeyword = project.opportunityContext?.target_keyword || "";
    const explicitIntentFinding = supportedFindings.find((f) =>
      f.findingText.toLowerCase().includes("search intent:")
    );
    const searchIntent = explicitIntentFinding ? explicitIntentFinding.findingText.split(":")[1]?.trim() || "" : "";

    unsupportedIssues.push("Missing Target Audience");
    if (!searchIntent) unsupportedIssues.push("Missing Search Intent");

    return this.saveBrief(projectId, brandId, orgId || project.organizationId, {
      title: project.title,
      angle: project.objective,
      targetAudience: "",
      searchIntent,
      primaryObjective: project.objective,
      targetKeyword,
      outline,
      unsupportedIssues,
      sourceSelections: limitedSources.map((s) => s.id),
      status: "draft",
    });
  }
}

let _demoResearchRepo: InMemoryResearchRepository | null = null;

export function getDemoResearchRepository(): InMemoryResearchRepository {
  if (!_demoResearchRepo) _demoResearchRepo = new InMemoryResearchRepository();
  return _demoResearchRepo;
}

export function getResearchRepositoryForRequest(accessToken?: string): IResearchRepository {
  if (isLiveSupabaseConfigured()) {
    if (!accessToken || accessToken === "demo-token" || accessToken.startsWith("test-token-")) {
      throw new Error("[Research Repo] Missing user access token for live operation. Access denied.");
    }
    return new ResearchRepository(createScopedUserSupabaseClient(accessToken));
  }
  return getDemoResearchRepository();
}
