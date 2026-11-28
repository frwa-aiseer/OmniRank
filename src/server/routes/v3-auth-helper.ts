/**
 * Shared brand & organization authorization helper for V3.0 API routes.
 * Uses the canonical `authenticateRequest`, `tenancyRepo`, and user-scoped Supabase client.
 */

import { Request } from "express";
import { tenancyRepo } from "../auth/tenancy.ts";
import {
  createScopedUserSupabaseClient,
  getAdminSupabaseClient,
  isLiveSupabaseConfigured,
} from "../supabase/client.ts";

export { createScopedUserSupabaseClient, getAdminSupabaseClient, isLiveSupabaseConfigured };

export interface ResolvedBrandAuth {
  allowed: boolean;
  status: 200 | 401 | 403;
  error?: string;
  userId: string;
  token?: string;
  isDemo: boolean;
  organizationId: string;
  brandRole: string | null;
  orgRole: string | null;
}

export async function resolveBrandRouteAuth(
  req: Request,
  brandId: string,
  requiredBrandRoles?: Array<"strategist" | "writer" | "reviewer" | "viewer">
): Promise<ResolvedBrandAuth> {
  const ctx = req.securityContext;
  if (!ctx?.isAuthenticated || !ctx.userId) {
    return {
      allowed: false,
      status: 401,
      error: "Authentication required",
      userId: "",
      isDemo: !isLiveSupabaseConfigured(),
      organizationId: "",
      brandRole: null,
      orgRole: null,
    };
  }

  const isDemo = !isLiveSupabaseConfigured();
  const canAccess = await tenancyRepo.canAccessBrandAsync(brandId, ctx.userId, req.token, ctx.isServiceRole);
  if (!canAccess) {
    return {
      allowed: false,
      status: 403,
      error: "Forbidden: Not authorized for this brand",
      userId: ctx.userId,
      token: req.token,
      isDemo,
      organizationId: "",
      brandRole: null,
      orgRole: null,
    };
  }

  const organizationId =
    (await tenancyRepo.resolveBrandOrganizationAsync(brandId, req.token, ctx.isServiceRole)) || "";
  const brandRole = await tenancyRepo.getBrandRoleAsync(brandId, ctx.userId, req.token, ctx.isServiceRole);
  const orgRole = organizationId
    ? await tenancyRepo.getOrgRoleAsync(organizationId, ctx.userId, req.token, ctx.isServiceRole)
    : null;

  const isOrgAdmin = Boolean(ctx.isServiceRole) || orgRole === "owner" || orgRole === "admin";
  if (requiredBrandRoles && requiredBrandRoles.length > 0 && !isOrgAdmin) {
    if (!brandRole || !requiredBrandRoles.includes(brandRole as "strategist" | "writer" | "reviewer" | "viewer")) {
      return {
        allowed: false,
        status: 403,
        error: `Forbidden: Requires org admin or brand role in [${requiredBrandRoles.join(", ")}]`,
        userId: ctx.userId,
        token: req.token,
        isDemo,
        organizationId,
        brandRole,
        orgRole,
      };
    }
  }

  return {
    allowed: true,
    status: 200,
    userId: ctx.userId,
    token: req.token,
    isDemo,
    organizationId,
    brandRole,
    orgRole,
  };
}

export async function resolveOrgRouteAuth(
  req: Request,
  orgId: string,
  requiredOrgRoles?: Array<"owner" | "admin" | "member">
): Promise<{
  allowed: boolean;
  status: 200 | 401 | 403;
  error?: string;
  userId: string;
  token?: string;
  isDemo: boolean;
  orgRole: string | null;
}> {
  const ctx = req.securityContext;
  if (!ctx?.isAuthenticated || !ctx.userId) {
    return {
      allowed: false,
      status: 401,
      error: "Authentication required",
      userId: "",
      isDemo: !isLiveSupabaseConfigured(),
      orgRole: null,
    };
  }
  const isDemo = !isLiveSupabaseConfigured();
  const orgRole = await tenancyRepo.getOrgRoleAsync(orgId, ctx.userId, req.token, ctx.isServiceRole);
  const allowed =
    Boolean(ctx.isServiceRole) ||
    (Boolean(orgRole) &&
      (!requiredOrgRoles || requiredOrgRoles.includes(orgRole as "owner" | "admin" | "member")));

  return {
    allowed,
    status: allowed ? 200 : 403,
    error: allowed ? undefined : "Forbidden: Insufficient organization role",
    userId: ctx.userId,
    token: req.token,
    isDemo,
    orgRole,
  };
}
