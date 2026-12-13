import { describe, it, expect } from "vitest";
import {
  getTaskComplexity,
  resolveOpenRouterCandidateChain,
  OPENROUTER_ROUTING,
} from "../omnirouter/router.ts";
import { buildOrchestrationPlan, type OpenRouterCatalogModel } from "../ai-modules/orchestration.ts";
import { extractBlockPreviewText } from "../../components/views/ArticleEditorView.tsx";

describe("Complexity-Based Model Routing & Live QA Regressions", () => {
  describe("OmniRouter complexity-based model switching", () => {
    it("classifies simple vs complex tasks accurately", () => {
      expect(getTaskComplexity("classification")).toBe("simple");
      expect(getTaskComplexity("keyword_clustering")).toBe("simple");
      expect(getTaskComplexity("seo_audit")).toBe("simple");
      expect(getTaskComplexity("block_rewrite")).toBe("simple");

      expect(getTaskComplexity("research_synthesis")).toBe("complex");
      expect(getTaskComplexity("content_brief")).toBe("complex");
      expect(getTaskComplexity("article_draft")).toBe("complex");
      expect(getTaskComplexity("fact_check")).toBe("complex");
      expect(getTaskComplexity("evidence_check")).toBe("complex");
    });

    it("never includes paid models in free_only mode even for complex quality tasks", () => {
      const chain = resolveOpenRouterCandidateChain({
        taskCode: "article_draft",
        quality: "quality",
        costMode: "free_only",
        allowPaidFallback: false,
      });
      expect(chain.length).toBeGreaterThan(0);
      expect(chain.every((c) => !c.isPaid)).toBe(true);
      expect(chain[0].modelId).toBe("openrouter/free");
    });

    it("differentiates paid fallback by complexity in economy_within_budget balanced mode", () => {
      const simpleChain = resolveOpenRouterCandidateChain({
        taskCode: "seo_audit",
        quality: "balanced",
        costMode: "economy_within_budget",
        allowPaidFallback: true,
      });
      const complexChain = resolveOpenRouterCandidateChain({
        taskCode: "article_draft",
        quality: "balanced",
        costMode: "economy_within_budget",
        allowPaidFallback: true,
      });

      expect(simpleChain[0].modelId).toBe("openrouter/free");
      expect(simpleChain[simpleChain.length - 1].modelId).toBe("openai/gpt-4o-mini");

      expect(complexChain[0].modelId).toBe("openrouter/free");
      expect(complexChain[complexChain.length - 1].modelId).toBe("google/gemini-2.5-flash");
      expect(OPENROUTER_ROUTING.article_draft.quality.paidFallback).toBe("anthropic/claude-3.5-haiku");
    });

    it("promotes complex quality tasks to anthropic/claude-3.5-haiku in quality_within_budget while keeping simple/economy tasks lightweight", () => {
      const complexDraft = resolveOpenRouterCandidateChain({
        taskCode: "article_draft",
        quality: "quality",
        costMode: "quality_within_budget",
        allowPaidFallback: true,
      });
      const economyResearch = resolveOpenRouterCandidateChain({
        taskCode: "research_synthesis",
        quality: "economy",
        costMode: "quality_within_budget",
        allowPaidFallback: true,
      });
      const simpleAudit = resolveOpenRouterCandidateChain({
        taskCode: "seo_audit",
        quality: "quality",
        costMode: "quality_within_budget",
        allowPaidFallback: true,
      });

      // Complex quality task upgrades to specialist model first, with free fallback
      expect(complexDraft[0].modelId).toBe("anthropic/claude-3.5-haiku");
      expect(complexDraft[0].isPaid).toBe(true);
      expect(complexDraft[1].modelId).toBe("openrouter/free");

      // Economy stage and simple tasks stay fast/free-first
      expect(economyResearch[0].modelId).toBe("openrouter/free");
      expect(simpleAudit[0].modelId).toBe("openrouter/free");
    });

    it("assigns distinct specialist models across multi_agent pipeline stages in quality_within_budget mode", () => {
      const catalog: OpenRouterCatalogModel[] = [
        {
          id: "openrouter/free",
          name: "OpenRouter Free",
          contextLength: 131072,
          promptPricePerMillion: 0,
          completionPricePerMillion: 0,
          isFree: true,
          supportsStructuredOutputs: true,
          supportsTools: true,
          zdrCompatible: true,
          recommendedFor: ["research"],
        },
        {
          id: "openai/gpt-4o-mini",
          name: "GPT-4o Mini",
          contextLength: 128000,
          promptPricePerMillion: 0.15,
          completionPricePerMillion: 0.6,
          isFree: false,
          supportsStructuredOutputs: true,
          supportsTools: true,
          zdrCompatible: true,
          recommendedFor: ["audit"],
        },
        {
          id: "anthropic/claude-3.5-haiku",
          name: "Claude 3.5 Haiku",
          contextLength: 200000,
          promptPricePerMillion: 0.8,
          completionPricePerMillion: 4.0,
          isFree: false,
          supportsStructuredOutputs: true,
          supportsTools: true,
          zdrCompatible: true,
          recommendedFor: ["drafting"],
        },
      ];

      const plan = buildOrchestrationPlan({
        executionMode: "multi_agent",
        costMode: "quality_within_budget",
        availableModels: catalog,
      });

      expect(plan.steps).toHaveLength(3);
      expect(plan.steps[0]).toMatchObject({ role: "researcher", model: "openrouter/free" });
      expect(plan.steps[1]).toMatchObject({ role: "writer", model: "anthropic/claude-3.5-haiku" });
      expect(plan.steps[2]).toMatchObject({ role: "reviewer", model: "openai/gpt-4o-mini" });
      expect(plan.selectedModels).toHaveLength(3);
    });
  });

  describe("ArticleEditorView BlockNote table-block preview safety (AI tab crash fix)", () => {
    it("extracts inline text from standard heading and paragraph blocks", () => {
      expect(
        extractBlockPreviewText(
          { type: "paragraph", content: [{ text: "FinOps cost allocation" }] },
          30
        )
      ).toBe("FinOps cost allocation");
    });

    it("handles BlockNote table blocks with object tableContent without throwing", () => {
      const tableBlock = {
        type: "table",
        content: {
          type: "tableContent",
          rows: [
            {
              cells: [
                [{ type: "text", text: "Metric" }],
                [{ type: "text", text: "Baseline" }],
                [{ type: "text", text: "Target" }],
              ],
            },
          ],
        },
      };
      expect(() => extractBlockPreviewText(tableBlock, 30)).not.toThrow();
      expect(extractBlockPreviewText(tableBlock, 30)).toBe("Table: Metric | Baseline | Tar");
    });

    it("handles image blocks with caption and undefined content safely", () => {
      expect(
        extractBlockPreviewText(
          { type: "image", content: undefined, props: { caption: "Workflow Architecture Diagram" } },
          30
        )
      ).toBe("Workflow Architecture Diagram");
    });
  });
});
