import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { getServerEnv } from "../env.ts";
import { isLiveSupabaseConfigured, getAdminSupabaseClient, createScopedUserSupabaseClient } from "../supabase/client.ts";

export interface StorageUploadResult {
  key: string;
  bucket: string;
  sizeBytes: number;
  contentType: string;
  etag?: string;
  publicUrl?: string;
  adapter: "live_supabase_storage" | "live_cloudflare_r2" | "local_dev_storage";
}

export interface StorageObjectResult {
  key: string;
  body: Buffer;
  contentType: string;
  metadata?: Record<string, string>;
  sizeBytes: number;
}

/**
 * Validates that a tenant-scoped storage key never traverses directories
 * or breaks out of its tenant boundary when a tenant prefix is used.
 */
export function validateTenantStorageKey(
  key: string,
  expectedTenant?: { organizationId?: string; brandId?: string }
): void {
  if (!key || typeof key !== "string" || key.includes("..") || key.startsWith("/")) {
    throw new Error(`Invalid storage key format: '${key}'`);
  }
  if (expectedTenant?.organizationId && expectedTenant?.brandId) {
    const requiredPrefix = `tenants/${expectedTenant.organizationId}/brands/${expectedTenant.brandId}/`;
    if (!key.startsWith(requiredPrefix)) {
      throw new Error(
        `Tenant isolation violation: Storage key '${key}' does not match required tenant prefix '${requiredPrefix}'`
      );
    }
  }
}

/**
 * SupabaseStorageAdapter
 * Free-first Alpha primary object storage implementation backed by private Supabase Storage buckets.
 * Enforces tenant-scoped object paths and signed download URLs without requiring Cloudflare R2 credentials.
 */
export class SupabaseStorageAdapter {
  private bucketName: string;

  constructor(bucketName = "omnirank-private-assets") {
    this.bucketName = bucketName;
  }

  private getClient(accessToken?: string) {
    if (accessToken) {
      return createScopedUserSupabaseClient(accessToken);
    }
    return getAdminSupabaseClient();
  }

  async upload(params: {
    key: string;
    body: Buffer | Uint8Array | string;
    contentType: string;
    metadata?: Record<string, string>;
    accessToken?: string;
  }): Promise<StorageUploadResult> {
    validateTenantStorageKey(params.key, {
      organizationId: params.metadata?.organizationId,
      brandId: params.metadata?.brandId,
    });

    const buffer = Buffer.isBuffer(params.body)
      ? params.body
      : typeof params.body === "string"
      ? Buffer.from(params.body, "utf-8")
      : Buffer.from(params.body);

    const client = this.getClient(params.accessToken);
    const { data, error } = await client.storage
      .from(this.bucketName)
      .upload(params.key, buffer, {
        contentType: params.contentType,
        upsert: true,
      });

    if (error) {
      throw new Error(`Failed to upload object to Supabase Storage (${this.bucketName}): ${error.message}`);
    }

    return {
      key: data?.path || params.key,
      bucket: this.bucketName,
      sizeBytes: buffer.byteLength,
      contentType: params.contentType,
      etag: (data as any)?.id || `sb-etag-${Date.now()}`,
      adapter: "live_supabase_storage",
    };
  }

  async retrieve(key: string, accessToken?: string): Promise<StorageObjectResult> {
    validateTenantStorageKey(key);
    const client = this.getClient(accessToken);
    const { data, error } = await client.storage.from(this.bucketName).download(key);
    if (error || !data) {
      throw new Error(`Failed to retrieve object from Supabase Storage (${this.bucketName}): ${error?.message || "Not found"}`);
    }
    const arrayBuffer = await data.arrayBuffer();
    const bodyBuffer = Buffer.from(arrayBuffer);
    return {
      key,
      body: bodyBuffer,
      contentType: data.type || "application/octet-stream",
      sizeBytes: bodyBuffer.byteLength,
    };
  }

  async delete(key: string, accessToken?: string): Promise<boolean> {
    validateTenantStorageKey(key);
    const client = this.getClient(accessToken);
    const { error } = await client.storage.from(this.bucketName).remove([key]);
    if (error) {
      throw new Error(`Failed to delete object from Supabase Storage (${this.bucketName}): ${error.message}`);
    }
    return true;
  }

  async getSignedDownloadUrl(key: string, expiresInSeconds = 3600, accessToken?: string): Promise<string> {
    validateTenantStorageKey(key);
    const client = this.getClient(accessToken);
    const { data, error } = await client.storage
      .from(this.bucketName)
      .createSignedUrl(key, expiresInSeconds);
    if (error || !data?.signedUrl) {
      throw new Error(`Failed to create signed URL in Supabase Storage: ${error?.message || "No URL returned"}`);
    }
    return data.signedUrl;
  }
}

/**
 * LocalDevStorageAdapter
 * Clearly labeled in-memory object storage adapter for local development and testing
 * when Cloudflare R2 credentials are not provided.
 */
export class LocalDevStorageAdapter {
  private store: Map<string, { body: Buffer; contentType: string; metadata?: Record<string, string> }> = new Map();

  async upload(params: {
    key: string;
    body: Buffer | Uint8Array | string;
    contentType: string;
    metadata?: Record<string, string>;
  }): Promise<StorageUploadResult> {
    const buffer = Buffer.isBuffer(params.body)
      ? params.body
      : typeof params.body === "string"
      ? Buffer.from(params.body, "utf-8")
      : Buffer.from(params.body);

    this.store.set(params.key, {
      body: buffer,
      contentType: params.contentType,
      metadata: params.metadata
    });

    return {
      key: params.key,
      bucket: "local-dev-bucket",
      sizeBytes: buffer.byteLength,
      contentType: params.contentType,
      etag: `local-etag-${params.key.replace(/[^a-zA-Z0-9]/g, "")}-${Date.now()}`,
      adapter: "local_dev_storage"
    };
  }

  async retrieve(key: string): Promise<StorageObjectResult> {
    const item = this.store.get(key);
    if (!item) {
      throw new Error(`[LocalDevStorage] Object not found for key: ${key}`);
    }
    return {
      key,
      body: item.body,
      contentType: item.contentType,
      metadata: item.metadata,
      sizeBytes: item.body.byteLength
    };
  }

  async delete(key: string): Promise<boolean> {
    return this.store.delete(key);
  }

  async getSignedDownloadUrl(key: string, _expiresInSeconds = 3600): Promise<string> {
    if (!this.store.has(key)) {
      throw new Error(`[LocalDevStorage] Object not found for key: ${key}`);
    }
    return `/api/storage/local-file/${encodeURIComponent(key)}`;
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  clear(): void {
    this.store.clear();
  }
}

/**
 * R2StorageService
 * S3-compatible Cloudflare R2 object storage adapter.
 * Uses AWS S3 client against Cloudflare R2 endpoint when credentials are configured,
 * with explicit fallback to LocalDevStorageAdapter when credentials are absent.
 */
export class R2StorageService {
  private accountId?: string;
  private accessKeyId?: string;
  private secretAccessKey?: string;
  private bucketName: string;
  private s3Client: S3Client | null = null;
  private supabaseAdapter: SupabaseStorageAdapter;
  private localAdapter: LocalDevStorageAdapter = new LocalDevStorageAdapter();

  constructor() {
    const env = getServerEnv();
    this.accountId = env.R2_ACCOUNT_ID;
    this.accessKeyId = env.R2_ACCESS_KEY_ID;
    this.secretAccessKey = env.R2_SECRET_ACCESS_KEY;
    this.bucketName = env.R2_BUCKET_NAME || "omnirank-private-assets";
    this.supabaseAdapter = new SupabaseStorageAdapter(this.bucketName);

    if (this.isConfigured()) {
      this.s3Client = new S3Client({
        region: "auto",
        endpoint: `https://${this.accountId}.r2.cloudflarestorage.com`,
        credentials: {
          accessKeyId: this.accessKeyId!,
          secretAccessKey: this.secretAccessKey!
        }
      });
    }
  }

  isConfigured(): boolean {
    return Boolean(
      this.accountId &&
      this.accessKeyId &&
      this.secretAccessKey &&
      this.accountId !== "placeholder-r2-account"
    );
  }

  isSupabaseStorageActive(): boolean {
    return !this.isConfigured() && isLiveSupabaseConfigured();
  }

  getAdapterName(): "live_supabase_storage" | "live_cloudflare_r2" | "local_dev_storage" {
    if (this.isConfigured()) return "live_cloudflare_r2";
    if (this.isSupabaseStorageActive()) return "live_supabase_storage";
    return "local_dev_storage";
  }

  async verifyLiveConnection(): Promise<{ verified: boolean; message: string }> {
    if (this.isSupabaseStorageActive()) {
      try {
        const client = getAdminSupabaseClient();
        const { error } = await client.storage.listBuckets();
        if (error) {
          return {
            verified: false,
            message: `Supabase Storage verification failed: ${error.message}`
          };
        }
        return {
          verified: true,
          message: `Successfully connected to live Supabase Storage bucket: ${this.bucketName}`
        };
      } catch (err: any) {
        return {
          verified: false,
          message: `Supabase Storage verification failed: ${err.message}`
        };
      }
    }

    if (!this.isConfigured() || !this.s3Client) {
      return {
        verified: false,
        message: "Live storage credentials not configured. Using local development storage adapter."
      };
    }

    try {
      await this.s3Client.send(new HeadBucketCommand({ Bucket: this.bucketName }));
      return {
        verified: true,
        message: `Successfully connected to live Cloudflare R2 bucket: ${this.bucketName}`
      };
    } catch (err: any) {
      return {
        verified: false,
        message: `Cloudflare R2 bucket head verification failed: ${err.message}`
      };
    }
  }

  async uploadObject(params: {
    key: string;
    body: Buffer | Uint8Array | string;
    contentType: string;
    metadata?: Record<string, string>;
    accessToken?: string;
  }): Promise<StorageUploadResult> {
    validateTenantStorageKey(params.key, {
      organizationId: params.metadata?.organizationId,
      brandId: params.metadata?.brandId,
    });

    const buffer = Buffer.isBuffer(params.body)
      ? params.body
      : typeof params.body === "string"
      ? Buffer.from(params.body, "utf-8")
      : Buffer.from(params.body);

    if (this.isSupabaseStorageActive()) {
      return await this.supabaseAdapter.upload(params);
    }

    if (!this.isConfigured() || !this.s3Client) {
      return await this.localAdapter.upload(params);
    }

    try {
      const command = new PutObjectCommand({
        Bucket: this.bucketName,
        Key: params.key,
        Body: buffer,
        ContentType: params.contentType,
        Metadata: params.metadata
      });

      const response = await this.s3Client.send(command);

      return {
        key: params.key,
        bucket: this.bucketName,
        sizeBytes: buffer.byteLength,
        contentType: params.contentType,
        etag: response.ETag,
        adapter: "live_cloudflare_r2"
      };
    } catch (err: any) {
      // If live R2 fails, log warning and do not pretend success
      throw new Error(`Failed to upload object to Cloudflare R2: ${err.message}`);
    }
  }

  async retrieveObject(key: string, accessToken?: string): Promise<StorageObjectResult> {
    validateTenantStorageKey(key);
    if (this.isSupabaseStorageActive()) {
      return await this.supabaseAdapter.retrieve(key, accessToken);
    }
    if (!this.isConfigured() || !this.s3Client) {
      return await this.localAdapter.retrieve(key);
    }

    try {
      const command = new GetObjectCommand({
        Bucket: this.bucketName,
        Key: key
      });
      const response = await this.s3Client.send(command);
      const streamToBuffer = async (stream: any): Promise<Buffer> => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      };

      const bodyBuffer = await streamToBuffer(response.Body);
      return {
        key,
        body: bodyBuffer,
        contentType: response.ContentType || "application/octet-stream",
        metadata: response.Metadata,
        sizeBytes: bodyBuffer.byteLength
      };
    } catch (err: any) {
      throw new Error(`Failed to retrieve object from Cloudflare R2: ${err.message}`);
    }
  }

  async deleteObject(key: string, accessToken?: string): Promise<boolean> {
    validateTenantStorageKey(key);
    if (this.isSupabaseStorageActive()) {
      return await this.supabaseAdapter.delete(key, accessToken);
    }
    if (!this.isConfigured() || !this.s3Client) {
      return await this.localAdapter.delete(key);
    }

    try {
      const command = new DeleteObjectCommand({
        Bucket: this.bucketName,
        Key: key
      });
      await this.s3Client.send(command);
      return true;
    } catch (err: any) {
      throw new Error(`Failed to delete object from Cloudflare R2: ${err.message}`);
    }
  }

  async getSignedDownloadUrl(key: string, expiresInSeconds = 3600, accessToken?: string): Promise<string> {
    validateTenantStorageKey(key);
    if (this.isSupabaseStorageActive()) {
      return await this.supabaseAdapter.getSignedDownloadUrl(key, expiresInSeconds, accessToken);
    }
    if (!this.isConfigured() || !this.s3Client) {
      return await this.localAdapter.getSignedDownloadUrl(key, expiresInSeconds);
    }

    try {
      const command = new GetObjectCommand({
        Bucket: this.bucketName,
        Key: key
      });
      return await getSignedUrl(this.s3Client, command, { expiresIn: expiresInSeconds });
    } catch (err: any) {
      throw new Error(`Failed to generate signed URL for Cloudflare R2 object: ${err.message}`);
    }
  }
}

export const r2Storage = new R2StorageService();
