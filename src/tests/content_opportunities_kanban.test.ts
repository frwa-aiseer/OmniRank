import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import articleRouter from "../server/routes/article.ts";
import { tenancyRepo } from "../server/auth/tenancy.ts";
import {
  KANBAN_STAGES,
  extractDraftMeta,
  getAdjacentStages,
  getStageForArticleStatus,
  getSubStatusLabel,
  slugifyTitle,
} from "../lib/opportunities/kanban.ts";
import { Article, ArticleStatus } from "../types/article.ts";

describe("Content Opportunities Kanban — Stage Mapping & Metadata Utilities", () => {
  it("maps every ArticleStatus into Ideation, In Progress, Scheduled, or Published and excludes archived", () => {
    const cases: Array<[ArticleStatus, string | null]> = [
      ["idea", "ideation"],
      ["researching", "in_progress"],
      ["brief", "in_progress"],
      ["drafting", "in_progress"],
      ["ai_review", "in_progress"],
      ["human_review", "in_progress"],
      ["approved", "in_progress"],
      ["scheduled", "scheduled"],
      ["published", "published"],
      ["monitoring", "published"],
      ["refresh_recommended", "published"],
      ["archived", null],
    ];

    for (const [status, expectedStage] of cases) {
      expect(getStageForArticleStatus(status)).toBe(expectedStage);
    }
  });

  it("orders Kanban columns as Ideation, In Progress, Scheduled, and Published", () => {
    expect(KANBAN_STAGES.map((s) => s.label)).toEqual([
      "Ideation",
      "In Progress",
      "Scheduled",
      "Published",
    ]);

    const firstAdj = getAdjacentStages("ideation");
    expect(firstAdj.prev).toBeNull();
    expect(firstAdj.next?.id).toBe("in_progress");

    const midAdj = getAdjacentStages("in_progress");
    expect(midAdj.prev?.id).toBe("ideation");
    expect(midAdj.next?.id).toBe("scheduled");

    const schedAdj = getAdjacentStages("scheduled");
    expect(schedAdj.prev?.id).toBe("in_progress");
    expect(schedAdj.next?.id).toBe("published");

    const lastAdj = getAdjacentStages("published");
    expect(lastAdj.prev?.id).toBe("scheduled");
    expect(lastAdj.next).toBeNull();
  });

  it("extracts draft card metadata and falls back to seo.primaryKeyword", () => {
    const article: Article = {
      id: "00000000-0000-4000-8000-000000000100",
      organizationId: "11111111-1111-4000-8000-111111111111",
      brandId: "33333333-3333-4000-8000-333333333331",
      schemaVersion: "1.0",
      status: "brief",
      title: "Kubernetes Zero-Downtime Rollouts",
      slug: "kubernetes-zero-downtime-rollouts",
      locale: "en",
      seo: { primaryKeyword: "kubernetes zero downtime" },
      geo: {},
      metadata: {
        summary: "Step-by-step rollout playbook",
        priority: "HIGH",
        contentType: "Guide",
        targetDate: "2026-12-10",
      },
      sources: [],
      relationships: [],
      createdBy: "00000000-0000-4000-8000-000000000001",
      createdAt: "2026-11-25T10:00:00Z",
      updatedAt: "2026-11-25T10:00:00Z",
    };

    const meta = extractDraftMeta(article);
    expect(meta.targetKeyword).toBe("kubernetes zero downtime");
    expect(meta.priority).toBe("high");
    expect(meta.contentType).toBe("Guide");
    expect(meta.summary).toBe("Step-by-step rollout playbook");
    expect(meta.targetDate).toBe("2026-12-10");
    expect(getSubStatusLabel("brief")).toBe("Brief ready");
    expect(slugifyTitle("  Zero-Downtime K8s & CI/CD Guide! ")).toBe("zero-downtime-k8s-cicd-guide");
  });
});

describe("Content Opportunities Kanban — Article API Workflow Contract", () => {
  let server: Server;
  let baseUrl: string;

  const BRAND_ACME = "33333333-3333-4000-8000-333333333331";
  const BRAND_FOREIGN = "33333333-3333-4000-8000-333333333333";
  const OWNER_ID = "00000000-0000-4000-8000-000000000001";
  const WRITER_ID = "00000000-0000-4000-8000-000000000091";
  const VIEWER_ID = "00000000-0000-4000-8000-000000000092";
  const OUTSIDER_ID = "00000000-0000-4000-8000-000000000099";

  beforeAll(async () => {
    // Register Writer and Viewer on BRAND_ACME using service context
    tenancyRepo.addBrandMember(
      { userId: OWNER_ID, isAuthenticated: true, isServiceRole: true },
      BRAND_ACME,
      WRITER_ID,
      "writer"
    );
    tenancyRepo.addBrandMember(
      { userId: OWNER_ID, isAuthenticated: true, isServiceRole: true },
      BRAND_ACME,
      VIEWER_ID,
      "viewer"
    );

    const app = express();
    app.use(express.json());
    app.use("/api/articles", articleRouter);

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("creates a draft card with metadata and moves it from Ideation to Published as Strategist/Owner", async () => {
    const createRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer test-token-${OWNER_ID}`,
      },
      body: JSON.stringify({
        title: "Enterprise Multi-Cloud FinOps Playbook",
        slug: "enterprise-multi-cloud-finops-playbook",
        status: "idea",
        metadata: {
          targetKeyword: "multi-cloud finops",
          priority: "high",
          contentType: "Guide",
          summary: "Cost governance across AWS and GCP",
        },
      }),
    });

    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.article.status).toBe("idea");
    expect(created.article.metadata.targetKeyword).toBe("multi-cloud finops");
    expect(created.article.metadata.priority).toBe("high");
    expect(created.article.seo.primaryKeyword).toBe("multi-cloud finops");

    const articleId = created.article.id;

    // Move across Kanban stages all the way to Published
    const stages: ArticleStatus[] = ["researching", "drafting", "human_review", "approved", "published"];
    for (const nextStatus of stages) {
      const patchRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME}/${articleId}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer test-token-${OWNER_ID}`,
        },
        body: JSON.stringify({ status: nextStatus }),
      });
      expect(patchRes.status).toBe(200);
      const updated = await patchRes.json();
      expect(updated.article.status).toBe(nextStatus);
    }

    // Update draft card details via PATCH /:brandId/:articleId without altering tenant fields
    const editRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME}/${articleId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer test-token-${OWNER_ID}`,
      },
      body: JSON.stringify({
        title: "Enterprise Multi-Cloud FinOps Playbook (2026)",
        organizationId: "99999999-9999-4000-8000-999999999999",
        brandId: BRAND_FOREIGN,
        metadata: {
          priority: "medium",
          targetKeyword: "cloud finops strategy",
        },
      }),
    });

    expect(editRes.status).toBe(200);
    const edited = await editRes.json();
    expect(edited.article.title).toBe("Enterprise Multi-Cloud FinOps Playbook (2026)");
    expect(edited.article.metadata.priority).toBe("medium");
    expect(edited.article.brandId).toBe(BRAND_ACME);
    expect(edited.article.organizationId).toBe("11111111-1111-4000-8000-111111111111");
  });

  it("enforces role boundaries: Writer can draft & submit for review, but cannot approve or publish", async () => {
    const createRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer test-token-${WRITER_ID}`,
      },
      body: JSON.stringify({
        title: "Observability Benchmarks 2026",
        slug: "observability-benchmarks-2026",
        status: "drafting",
      }),
    });
    expect(createRes.status).toBe(201);
    const { article } = await createRes.json();

    // Writer CAN move to human_review
    const toReview = await fetch(`${baseUrl}/api/articles/${BRAND_ACME}/${article.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer test-token-${WRITER_ID}`,
      },
      body: JSON.stringify({ status: "human_review" }),
    });
    expect(toReview.status).toBe(200);

    // Writer CANNOT approve or publish
    for (const forbiddenStatus of ["approved", "scheduled", "published"]) {
      const denied = await fetch(`${baseUrl}/api/articles/${BRAND_ACME}/${article.id}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer test-token-${WRITER_ID}`,
        },
        body: JSON.stringify({ status: forbiddenStatus }),
      });
      expect(denied.status).toBe(403);
    }
  });

  it("enforces read-only Viewer and blocks cross-brand / invalid status mutations", async () => {
    // Viewer cannot create drafts
    const viewerCreate = await fetch(`${baseUrl}/api/articles/${BRAND_ACME}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer test-token-${VIEWER_ID}`,
      },
      body: JSON.stringify({ title: "Unauthorized Draft", slug: "unauthorized" }),
    });
    expect(viewerCreate.status).toBe(403);

    // Invalid status returns 400
    const badStatus = await fetch(`${baseUrl}/api/articles/${BRAND_ACME}/00000000-0000-4000-8000-000000000999/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer test-token-${OWNER_ID}`,
      },
      body: JSON.stringify({ status: "not_a_real_stage" }),
    });
    expect(badStatus.status).toBe(400);

    // Outsider cannot access or mutate foreign brand
    const outsiderRes = await fetch(`${baseUrl}/api/articles/${BRAND_ACME}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer test-token-${OUTSIDER_ID}`,
      },
    });
    expect(outsiderRes.status).toBe(403);
  });
});
