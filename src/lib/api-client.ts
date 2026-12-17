/**
 * Auto-generated-type-safe OmniRank API client powered by `openapi-fetch`
 * and `src/types/generated/api.types.ts` (generated from `openapi/omnirank.openapi.json`).
 *
 * Re-generate types after changing `src/shared/api-schemas.ts` via:
 *   bun run gen:api-client
 */

import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "../types/generated/api.types.ts";

export type { paths as OmniRankApiPaths } from "../types/generated/api.types.ts";

export interface OmniRankApiClientOptions {
  baseUrl?: string;
  getAccessToken?: () => Promise<string | null | undefined> | string | null | undefined;
  fetch?: typeof globalThis.fetch;
}

export function createOmniRankApiClient(options: OmniRankApiClientOptions = {}) {
  const client = createClient<paths>({
    baseUrl: options.baseUrl ?? "",
    fetch: options.fetch,
  });

  if (options.getAccessToken) {
    const authMiddleware: Middleware = {
      async onRequest({ request }) {
        const token = await options.getAccessToken?.();
        if (token) {
          request.headers.set("Authorization", `Bearer ${token}`);
        }
        return request;
      },
    };
    client.use(authMiddleware);
  }

  return client;
}
