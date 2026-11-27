/**
 * OR-P10 / OR-R01 — WordPress REST API Client
 *
 * Interacts with a real WordPress REST API (including local WordPress Playground
 * via @wp-playground/cli in explicit test environments) using revocable Application Passwords.
 *
 * RULES:
 * - Credentials are kept strictly on the server and never returned to the client.
 * - Normal runtime paths NEVER return automatic mock success for fake domains.
 * - Every outbound request is validated against SSRF and unsafe redirects via
 *   `safeWordPressFetch` (local loopback allowed ONLY in explicit test environments).
 * - Supports idempotent post lookup by slug before creation, media upload, and future scheduling.
 */

import {
  EndpointValidationOptions,
  safeWordPressFetch,
  validateWordPressEndpointUrl,
} from "./endpoint-security.ts";

export interface WordPressCredentials {
  endpointUrl: string;    // e.g. https://blog.example.com or http://127.0.0.1:9400 (test only)
  username: string;
  appPassword: string;
}

export interface WordPressPostPayload {
  title: string;
  content: string;        // Sanitized Gutenberg/HTML
  status: "draft" | "publish" | "future" | "pending";
  slug?: string;
  date_gmt?: string;      // Required when status === 'future'
  categories?: number[];
  tags?: number[];
  featured_media?: number;
  featuredMediaId?: number;
}

export interface WordPressPostResponse {
  id: number;
  date: string;
  date_gmt?: string;
  slug: string;
  status: string;
  link: string;
  title: { rendered: string };
  content: { rendered: string };
}

export interface WordPressMediaUploadPayload {
  filename: string;
  mimeType: string;
  buffer: Buffer | Uint8Array;
  altText?: string;
  caption?: string;
}

export interface WordPressMediaResponse {
  id: number;
  source_url: string;
  mime_type: string;
  slug: string;
}

export class WordPressClient {
  constructor(
    private creds: WordPressCredentials,
    private securityOptions?: EndpointValidationOptions
  ) {}

  private getAuthHeader(): string {
    const cleanPass = this.creds.appPassword.replace(/\s+/g, "");
    const encoded = Buffer.from(`${this.creds.username}:${cleanPass}`).toString("base64");
    return `Basic ${encoded}`;
  }

  private cleanEndpoint(): string {
    return this.creds.endpointUrl.trim().replace(/\/+$/, "");
  }

  async validateEndpoint(): Promise<URL> {
    return validateWordPressEndpointUrl(this.cleanEndpoint(), this.securityOptions);
  }

  async testConnection(): Promise<{ success: boolean; user?: { id: number; name: string }; error?: string }> {
    const url = `${this.cleanEndpoint()}/wp-json/wp/v2/users/me`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);

      const res = await safeWordPressFetch(
        url,
        {
          method: "GET",
          headers: {
            Authorization: this.getAuthHeader(),
            Accept: "application/json",
          },
          signal: controller.signal,
        },
        this.securityOptions
      ).finally(() => clearTimeout(timer));

      if (!res.ok) {
        const text = await res.text();
        return { success: false, error: `WordPress responded with ${res.status}: ${text.slice(0, 200)}` };
      }

      const user = await res.json();
      return { success: true, user: { id: user.id, name: user.name } };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  }

  async findPostBySlug(slug: string, options?: { strict?: boolean }): Promise<WordPressPostResponse | null> {
    if (!slug) return null;
    const url = `${this.cleanEndpoint()}/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}&status=any`;
    try {
      const res = await safeWordPressFetch(
        url,
        {
          method: "GET",
          headers: {
            Authorization: this.getAuthHeader(),
            Accept: "application/json",
          },
        },
        this.securityOptions
      );
      if (!res.ok) {
        if (options?.strict) {
          const text = await res.text().catch(() => "");
          throw new Error(`Failed to query WordPress posts by slug (${res.status}): ${text.slice(0, 200)}`);
        }
        return null;
      }
      const posts = await res.json();
      if (Array.isArray(posts) && posts.length > 0) {
        return posts[0] as WordPressPostResponse;
      }
      return null;
    } catch (err: unknown) {
      if (options?.strict) {
        throw err;
      }
      return null;
    }
  }

  async createPost(payload: WordPressPostPayload): Promise<WordPressPostResponse> {
    const url = `${this.cleanEndpoint()}/wp-json/wp/v2/posts`;
    const wpBody: Record<string, unknown> = {
      title: payload.title,
      content: payload.content,
      status: payload.status,
    };
    if (payload.slug) wpBody.slug = payload.slug;
    if (payload.date_gmt) wpBody.date_gmt = payload.date_gmt;
    if (payload.categories) wpBody.categories = payload.categories;
    if (payload.tags) wpBody.tags = payload.tags;
    const mediaId = payload.featured_media ?? payload.featuredMediaId;
    if (mediaId !== undefined) wpBody.featured_media = mediaId;

    const res = await safeWordPressFetch(
      url,
      {
        method: "POST",
        headers: {
          Authorization: this.getAuthHeader(),
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(wpBody),
      },
      this.securityOptions
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to create post: ${res.status} ${errText.slice(0, 300)}`);
    }

    return await res.json();
  }

  async updatePost(remotePostId: string | number, payload: Partial<WordPressPostPayload>): Promise<WordPressPostResponse> {
    const url = `${this.cleanEndpoint()}/wp-json/wp/v2/posts/${remotePostId}`;
    const wpBody: Record<string, unknown> = {};
    if (payload.title !== undefined) wpBody.title = payload.title;
    if (payload.content !== undefined) wpBody.content = payload.content;
    if (payload.status !== undefined) wpBody.status = payload.status;
    if (payload.slug !== undefined) wpBody.slug = payload.slug;
    if (payload.date_gmt !== undefined) wpBody.date_gmt = payload.date_gmt;
    if (payload.categories !== undefined) wpBody.categories = payload.categories;
    if (payload.tags !== undefined) wpBody.tags = payload.tags;
    const mediaId = payload.featured_media ?? payload.featuredMediaId;
    if (mediaId !== undefined) wpBody.featured_media = mediaId;

    const res = await safeWordPressFetch(
      url,
      {
        method: "POST",
        headers: {
          Authorization: this.getAuthHeader(),
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(wpBody),
      },
      this.securityOptions
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to update post: ${res.status} ${errText.slice(0, 300)}`);
    }

    return await res.json();
  }

  async uploadMedia(payload: WordPressMediaUploadPayload): Promise<WordPressMediaResponse> {
    const url = `${this.cleanEndpoint()}/wp-json/wp/v2/media`;
    const safeName = payload.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const bodyBytes = Buffer.isBuffer(payload.buffer) ? payload.buffer : Buffer.from(payload.buffer);

    const res = await safeWordPressFetch(
      url,
      {
        method: "POST",
        headers: {
          Authorization: this.getAuthHeader(),
          "Content-Type": payload.mimeType || "application/octet-stream",
          "Content-Disposition": `attachment; filename="${safeName}"`,
          Accept: "application/json",
        },
        body: bodyBytes,
      },
      this.securityOptions
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to upload media: ${res.status} ${errText.slice(0, 300)}`);
    }

    const media = (await res.json()) as WordPressMediaResponse;

    if (payload.altText || payload.caption) {
      try {
        await safeWordPressFetch(
          `${this.cleanEndpoint()}/wp-json/wp/v2/media/${media.id}`,
          {
            method: "POST",
            headers: {
              Authorization: this.getAuthHeader(),
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              alt_text: payload.altText,
              caption: payload.caption,
            }),
          },
          this.securityOptions
        );
      } catch {
        // Best-effort metadata update after binary upload succeeds
      }
    }

    return media;
  }

  async getPosts(page = 1, perPage = 10): Promise<Array<{ id: number; title: string; link: string; status: string }>> {
    const url = `${this.cleanEndpoint()}/wp-json/wp/v2/posts?page=${page}&per_page=${perPage}`;
    const res = await safeWordPressFetch(
      url,
      {
        method: "GET",
        headers: {
          Authorization: this.getAuthHeader(),
          Accept: "application/json",
        },
      },
      this.securityOptions
    );

    if (!res.ok) throw new Error(`Failed to fetch posts: ${res.status}`);
    const posts: any[] = await res.json();
    return posts.map((p) => ({
      id: p.id,
      title: p.title?.rendered ?? "",
      link: p.link,
      status: p.status,
    }));
  }
}
