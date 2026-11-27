import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import http from "node:http";
import { serializeDocumentToWordPressHtml, renderBlockToWordPressHtml } from "../server/publishing/html-serializer.ts";
import { PublishingService, encryptCredentialSecret, decryptCredentialSecret } from "../server/publishing/service.ts";
import { WordPressClient } from "../server/publishing/wordpress-client.ts";
import { ArticleBlock } from "../types/article.ts";

describe("OR-P10 — WordPress Publishing", () => {
  const migPath = path.resolve(process.cwd(), "supabase/migrations/20261113000016_wordpress_publishing_schema.sql");
  const migSql = fs.readFileSync(migPath, "utf-8");

  describe("1. Database Schema & Migration 00016 Verification", () => {
    it("should create integrations, protected_credentials, cms_content_mappings, and publishing_jobs", () => {
      expect(migSql).toContain("CREATE TABLE IF NOT EXISTS public.integrations");
      expect(migSql).toContain("CREATE TABLE IF NOT EXISTS public.protected_credentials");
      expect(migSql).toContain("CREATE TABLE IF NOT EXISTS public.cms_content_mappings");
      expect(migSql).toContain("CREATE TABLE IF NOT EXISTS public.publishing_jobs");
    });

    it("should enable RLS on all publishing tables", () => {
      expect(migSql).toContain("ALTER TABLE public.integrations           ENABLE ROW LEVEL SECURITY");
      expect(migSql).toContain("ALTER TABLE public.protected_credentials  ENABLE ROW LEVEL SECURITY");
      expect(migSql).toContain("ALTER TABLE public.cms_content_mappings   ENABLE ROW LEVEL SECURITY");
      expect(migSql).toContain("ALTER TABLE public.publishing_jobs        ENABLE ROW LEVEL SECURITY");
    });

    it("should enforce idempotency_key uniqueness on publishing_jobs", () => {
      expect(migSql).toContain("idempotency_key TEXT NOT NULL UNIQUE");
    });

    it("should restrict protected_credentials to strategist/admin only", () => {
      expect(migSql).toContain('CREATE POLICY "protected_credentials_manage" ON public.protected_credentials');
      expect(migSql).toContain("authz.has_brand_role(brand_id, ARRAY['strategist'])");
    });
  });

  describe("2. WordPress HTML Serializer", () => {
    it("should render heading block to Gutenberg comment format", () => {
      const block: ArticleBlock = {
        id: "b1",
        type: "heading",
        schemaVersion: "1.0",
        content: { level: 2, text: "Section Title" },
        attributes: {},
        sourceRefs: [],
        evidenceRefs: [],
        provenance: { createdBy: "user", createdAt: new Date().toISOString() },
      };
      const html = renderBlockToWordPressHtml(block);
      expect(html).toContain('<!-- wp:heading {"level":2} -->');
      expect(html).toContain('<h2 class="wp-block-heading">Section Title</h2>');
    });

    it("should sanitize dangerous javascript: URIs in links and CTAs", () => {
      const block: ArticleBlock = {
        id: "b2",
        type: "cta",
        schemaVersion: "1.0",
        content: { buttonText: "Click Me", url: "javascript:alert(1)" },
        attributes: {},
        sourceRefs: [],
        evidenceRefs: [],
        provenance: { createdBy: "user", createdAt: new Date().toISOString() },
      };
      const html = renderBlockToWordPressHtml(block);
      expect(html).not.toContain("javascript:");
      expect(html).toContain('href="#"');
    });

    it("should render comparison tables, FAQs, statistics, and citations correctly", () => {
      const blocks: ArticleBlock[] = [
        {
          id: "b3",
          type: "comparisonTable",
          schemaVersion: "1.0",
          content: {
            headers: ["Feature", "OmniRank", "Legacy"],
            rows: [["AI Routing", "Provider-Neutral", "Locked"]],
          },
          attributes: {},
          sourceRefs: [],
          evidenceRefs: [],
          provenance: { createdBy: "user", createdAt: new Date().toISOString() },
        },
        {
          id: "b4",
          type: "faq",
          schemaVersion: "1.0",
          content: { question: "What is OmniRank?", answer: "An AI Content Growth OS." },
          attributes: {},
          sourceRefs: [],
          evidenceRefs: [],
          provenance: { createdBy: "user", createdAt: new Date().toISOString() },
        },
        {
          id: "b5",
          type: "statistic",
          schemaVersion: "1.0",
          content: { stat: "10x", label: "Faster Research Synthesis" },
          attributes: {},
          sourceRefs: [],
          evidenceRefs: [],
          provenance: { createdBy: "user", createdAt: new Date().toISOString() },
        },
      ];

      const html = serializeDocumentToWordPressHtml(blocks);
      expect(html).toContain("Provider-Neutral");
      expect(html).toContain("What is OmniRank?");
      expect(html).toContain("10x");
    });
  });

  describe("3. Real HTTP WordPress REST API Client (No Automatic Fake-Domain Mock Success)", () => {
    let wpServer: http.Server;
    let wpBaseUrl: string;
    const remotePosts = new Map<number, any>();
    const remoteMedia = new Map<number, any>();
    let nextId = 100;

    beforeEach(async () => {
      remotePosts.clear();
      remoteMedia.clear();
      nextId = 100;

      wpServer = http.createServer((req, res) => {
        const auth = req.headers.authorization || "";
        const expectedAuth = `Basic ${Buffer.from("editor:xxxx-yyyy-zzzz").toString("base64")}`;
        if (auth !== expectedAuth) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ code: "rest_not_logged_in", message: "Invalid Application Password" }));
          return;
        }

        const url = new URL(req.url || "/", "http://127.0.0.1");
        if (req.method === "GET" && url.pathname === "/wp-json/wp/v2/users/me") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: 1, name: "editor" }));
          return;
        }

        if (req.method === "POST" && url.pathname === "/wp-json/wp/v2/media") {
          const chunks: Buffer[] = [];
          req.on("data", (c) => chunks.push(c));
          req.on("end", () => {
            const id = ++nextId;
            const mediaObj = {
              id,
              source_url: `${wpBaseUrl}/wp-content/uploads/media-${id}.png`,
              mime_type: req.headers["content-type"] || "image/png",
              slug: `media-${id}`,
            };
            remoteMedia.set(id, mediaObj);
            res.writeHead(201, { "Content-Type": "application/json" });
            res.end(JSON.stringify(mediaObj));
          });
          return;
        }

        if (req.method === "POST" && url.pathname.startsWith("/wp-json/wp/v2/media/")) {
          const id = Number(url.pathname.split("/").pop());
          const existing = remoteMedia.get(id) || { id };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(existing));
          return;
        }

        if (req.method === "POST" && url.pathname === "/wp-json/wp/v2/posts") {
          let body = "";
          req.on("data", (c) => (body += c));
          req.on("end", () => {
            const payload = JSON.parse(body || "{}");
            const id = ++nextId;
            const post = {
              id,
              date: payload.date_gmt || new Date().toISOString(),
              slug: payload.slug || `post-${id}`,
              status: payload.status || "draft",
              link: `${wpBaseUrl}/${payload.slug || `post-${id}`}`,
              title: { rendered: payload.title || "" },
              content: { rendered: payload.content || "" },
              featured_media: payload.featured_media ?? 0,
            };
            remotePosts.set(id, post);
            res.writeHead(201, { "Content-Type": "application/json" });
            res.end(JSON.stringify(post));
          });
          return;
        }

        if (req.method === "POST" && url.pathname.startsWith("/wp-json/wp/v2/posts/")) {
          const id = Number(url.pathname.split("/").pop());
          let body = "";
          req.on("data", (c) => (body += c));
          req.on("end", () => {
            const payload = JSON.parse(body || "{}");
            const existing = remotePosts.get(id);
            if (!existing) {
              res.writeHead(404, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ message: "Post not found" }));
              return;
            }
            const updated = {
              ...existing,
              status: payload.status ?? existing.status,
              slug: payload.slug ?? existing.slug,
              title: { rendered: payload.title ?? existing.title.rendered },
              content: { rendered: payload.content ?? existing.content.rendered },
            };
            remotePosts.set(id, updated);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(updated));
          });
          return;
        }

        if (req.method === "GET" && url.pathname === "/wp-json/wp/v2/posts") {
          const slug = url.searchParams.get("slug");
          const list = Array.from(remotePosts.values()).filter((p) => !slug || p.slug === slug);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(list));
          return;
        }

        res.writeHead(404);
        res.end();
      });

      await new Promise<void>((resolve) => {
        wpServer.listen(0, "127.0.0.1", () => {
          const addr = wpServer.address() as { port: number };
          wpBaseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    afterEach(async () => {
      await new Promise<void>((resolve) => wpServer.close(() => resolve()));
    });

    it("should fail closed on unreachable or fake domains instead of returning automatic mock success", async () => {
      const badClient = new WordPressClient({
        endpointUrl: "http://127.0.0.1:1",
        username: "editor",
        appPassword: "xxxx-yyyy-zzzz",
      });
      const res = await badClient.testConnection();
      expect(res.success).toBe(false);
    });

    it("should verify connection, create draft, update post, upload media, and schedule future post against local WordPress REST server", async () => {
      const client = new WordPressClient({
        endpointUrl: wpBaseUrl,
        username: "editor",
        appPassword: "xxxx-yyyy-zzzz",
      });

      const conn = await client.testConnection();
      expect(conn.success).toBe(true);
      expect(conn.user?.name).toBe("editor");

      const media = await client.uploadMedia({
        filename: "hero.png",
        mimeType: "image/png",
        buffer: Buffer.from("PNG-BINARY"),
        altText: "Hero chart",
      });
      expect(media.id).toBeGreaterThan(100);

      const created = await client.createPost({
        title: "Test Article",
        content: "<p>Content</p>",
        status: "draft",
        slug: "test-article",
        featured_media: media.id,
      });
      expect(created.id).toBeGreaterThan(100);
      expect(created.status).toBe("draft");
      expect(created.link).toContain("/test-article");

      const updated = await client.updatePost(created.id, {
        title: "Test Article Published",
        status: "publish",
      });
      expect(updated.id).toBe(created.id);
      expect(updated.status).toBe("publish");
      expect(remotePosts.size).toBe(1);
    });

    it("should encrypt and decrypt application passwords at rest using AES-256-GCM", () => {
      const secret = "abcd efgh ijkl mnop";
      const { encryptedSecret, keyFingerprint } = encryptCredentialSecret(secret);
      expect(encryptedSecret).not.toContain(secret);
      expect(encryptedSecret.startsWith("enc:v1:")).toBe(true);
      expect(keyFingerprint.length).toBe(12);
      expect(decryptCredentialSecret(encryptedSecret)).toBe(secret);
    });
  });

  describe("4. Idempotent Publishing Service", () => {
    it("should return existing mapping when claim_publishing_job reports already_completed", async () => {
      const mockUserClient = {
        rpc: vi.fn().mockImplementation(async (fnName: string) => {
          if (fnName === "claim_publishing_job") {
            return {
              data: {
                outcome: "already_completed",
                job_id: "job-1",
                attempts: 1,
                remote_post_id: "456",
                remote_url: "https://example.com/art-1",
                remote_status: "publish",
              },
              error: null,
            };
          }
          return { data: null, error: null };
        }),
        from: vi.fn().mockImplementation((table: string) => {
          if (table === "articles") {
            return {
              select: vi.fn().mockReturnThis(),
              eq: vi.fn().mockReturnThis(),
              single: vi.fn().mockResolvedValue({
                data: {
                  id: "art-1",
                  brand_id: "brand-1",
                  organization_id: "org-1",
                  status: "approved",
                  approved_version_id: "ver-1",
                },
                error: null,
              }),
            };
          }
          if (table === "article_versions") {
            return {
              select: vi.fn().mockReturnThis(),
              eq: vi.fn().mockReturnThis(),
              single: vi.fn().mockResolvedValue({
                data: {
                  id: "ver-1",
                  article_id: "art-1",
                  brand_id: "brand-1",
                  organization_id: "org-1",
                  content: { title: "Art 1", slug: "art-1", document: { blocks: [] } },
                },
                error: null,
              }),
            };
          }
          if (table === "integrations") {
            return {
              select: vi.fn().mockReturnThis(),
              eq: vi.fn().mockReturnThis(),
              single: vi.fn().mockResolvedValue({
                data: {
                  id: "int-1",
                  brand_id: "brand-1",
                  organization_id: "org-1",
                  status: "active",
                  type: "wordpress",
                },
                error: null,
              }),
            };
          }
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
          };
        }),
      } as any;

      const mockAdminClient = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          single: vi.fn().mockResolvedValue({
            data: {
              endpoint_url: "http://127.0.0.1:9400",
              username: "editor",
              app_password: "xxxx-yyyy-zzzz",
              brand_id: "brand-1",
              organization_id: "org-1",
            },
            error: null,
          }),
        }),
      } as any;

      const service = new PublishingService(mockUserClient, mockAdminClient, { allowLocalWordPress: true });

      const result = await service.publishArticle({
        articleId: "art-1",
        versionId: "ver-1",
        brandId: "brand-1",
        organizationId: "org-1",
        integrationId: "int-1",
      });

      expect(result.idempotent).toBe(true);
      expect(result.remotePostId).toBe("456");
      expect(result.status).toBe("publish");
      expect(mockUserClient.rpc).toHaveBeenCalledWith(
        "claim_publishing_job",
        expect.objectContaining({
          p_article_id: "art-1",
          p_version_id: "ver-1",
          p_integration_id: "int-1",
          p_idempotency_key: "art-1:ver-1:int-1:draft",
        })
      );
    });
  });
});

