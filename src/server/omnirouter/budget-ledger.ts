/**
 * OR-R01 — Persistent Concurrency-Safe AI Budget Ledger
 *
 * Enforces pre-flight budget reservation and post-call cost reconciliation for
 * BOTH OpenRouter chat/generation requests and OpenRouter embedding requests.
 *
 * INVARIANTS:
 * - Never fails open when DB budget/ledger queries or RPCs are unavailable.
 * - Uses atomic PostgreSQL advisory-locked RPCs (`reserve_ai_budget` and
 *   `reconcile_ai_budget`) whenever a persistent Supabase service client is available.
 * - Uses synchronous atomic reservation tracking in isolated unit-test environments
 *   so concurrent requests cannot exceed OPENROUTER_ALPHA_BUDGET_USD.
 */

import { SupabaseClient } from "@supabase/supabase-js";
import { getServerEnv } from "../env.ts";
import { isLiveSupabaseConfigured } from "../supabase/client.ts";

export interface BudgetReservationRequest {
  organizationId?: string | null;
  brandId?: string | null;
  userId?: string | null;
  taskCode: string;
  requestType: "generation" | "embedding";
  modelId: string;
  estimatedCostUsd: number;
  maxRequestCostUsd?: number;
  zdrEnforced: boolean;
}

export interface BudgetReservationHandle {
  reservationId: string;
  reservedCostUsd: number;
  committedUsd: number;
  remainingUsd: number;
  budgetCapUsd: number;
  source: "database" | "in_memory";
}

export interface BudgetStatusSnapshot {
  budgetUsd: number;
  spentUsd: number;
  reservedUsd: number;
  remainingUsd: number;
  exceeded: boolean;
  source: "database" | "in_memory";
}

export class AiBudgetError extends Error {
  constructor(
    message: string,
    public readonly code: "BUDGET_EXCEEDED" | "BUDGET_LEDGER_UNAVAILABLE" | "BUDGET_RECONCILIATION_FAILED"
  ) {
    super(message);
    this.name = "AiBudgetError";
  }
}

export class AiBudgetLedger {
  private reconciledSpendUsd = 0;
  private pendingReservations = new Map<string, number>();

  constructor(private serviceClient?: SupabaseClient | null) {}

  public setServiceClient(client?: SupabaseClient | null): void {
    this.serviceClient = client;
  }

  public addSimulatedSpendForTest(amountUsd: number): void {
    this.reconciledSpendUsd += Math.max(0, amountUsd);
  }

  public resetForTest(): void {
    this.reconciledSpendUsd = 0;
    this.pendingReservations.clear();
  }

  public getInMemorySpentUsd(): number {
    return this.reconciledSpendUsd;
  }

  public getInMemoryReservedUsd(): number {
    let total = 0;
    for (const amt of this.pendingReservations.values()) {
      total += amt;
    }
    return total;
  }

  private hasDatabaseRpc(): boolean {
    return Boolean(this.serviceClient && typeof (this.serviceClient as any).rpc === "function");
  }

  private async readDbUsageSpentOrThrow(): Promise<number | null> {
    const fromFn = (this.serviceClient as any)?.from;
    if (typeof fromFn !== "function") {
      if (isLiveSupabaseConfigured()) {
        throw new AiBudgetError(
          "BUDGET_LEDGER_UNAVAILABLE: Persistent Supabase service client is required in live mode",
          "BUDGET_LEDGER_UNAVAILABLE"
        );
      }
      return null;
    }

    const query = this.serviceClient!.from("ai_usage_events").select("cost_usd");
    if (!query || typeof (query as any).then !== "function") {
      // Minimal stub in legacy unit test that only mocks .select().eq().single() on ai_models
      if (isLiveSupabaseConfigured()) {
        throw new AiBudgetError(
          "BUDGET_LEDGER_UNAVAILABLE: Unable to query ai_usage_events ledger in live mode",
          "BUDGET_LEDGER_UNAVAILABLE"
        );
      }
      return null;
    }

    const res = await (query as any);
    if (res?.error) {
      throw new AiBudgetError(
        `BUDGET_LEDGER_UNAVAILABLE: Failed to read ai_usage_events ledger (${res.error.message || "DB error"})`,
        "BUDGET_LEDGER_UNAVAILABLE"
      );
    }
    if (!Array.isArray(res?.data)) {
      if (isLiveSupabaseConfigured()) {
        throw new AiBudgetError(
          "BUDGET_LEDGER_UNAVAILABLE: Ledger returned invalid payload",
          "BUDGET_LEDGER_UNAVAILABLE"
        );
      }
      return null;
    }

    return res.data.reduce((sum: number, row: any) => sum + Math.max(0, Number(row?.cost_usd ?? 0)), 0);
  }

  /**
   * Reads current committed spend (reconciled + active reservations).
   * Fails closed if ledger queries error or are unavailable in live mode.
   */
  public async getBudgetStatus(): Promise<BudgetStatusSnapshot> {
    const env = getServerEnv();
    const budgetUsd = Number(env.OPENROUTER_ALPHA_BUDGET_USD ?? 5);

    if (this.hasDatabaseRpc()) {
      const { data: resRows, error: resErr } = await this.serviceClient!
        .from("ai_budget_reservations")
        .select("status, reserved_cost_usd, actual_cost_usd");
      if (resErr) {
        throw new AiBudgetError(
          `BUDGET_LEDGER_UNAVAILABLE: Cannot read ai_budget_reservations (${resErr.message})`,
          "BUDGET_LEDGER_UNAVAILABLE"
        );
      }

      const { data: usageRows, error: usageErr } = await this.serviceClient!
        .from("ai_usage_events")
        .select("cost_usd, budget_reservation_id");
      if (usageErr) {
        throw new AiBudgetError(
          `BUDGET_LEDGER_UNAVAILABLE: Cannot read ai_usage_events (${usageErr.message})`,
          "BUDGET_LEDGER_UNAVAILABLE"
        );
      }

      let reservedUsd = 0;
      let reconciledUsd = 0;
      for (const row of resRows ?? []) {
        if (row.status === "reserved") {
          reservedUsd += Math.max(0, Number(row.reserved_cost_usd ?? 0));
        } else if (row.status === "reconciled") {
          reconciledUsd += Math.max(0, Number(row.actual_cost_usd ?? row.reserved_cost_usd ?? 0));
        }
      }

      let unlinkedUsageUsd = 0;
      for (const row of usageRows ?? []) {
        if (!row.budget_reservation_id) {
          unlinkedUsageUsd += Math.max(0, Number(row.cost_usd ?? 0));
        }
      }

      const spentUsd = reconciledUsd + unlinkedUsageUsd;
      const committedUsd = spentUsd + reservedUsd;
      const remainingUsd = Math.max(0, budgetUsd - committedUsd);
      return {
        budgetUsd,
        spentUsd,
        reservedUsd,
        remainingUsd,
        exceeded: committedUsd >= budgetUsd,
        source: "database",
      };
    }

    const dbSpent = await this.readDbUsageSpentOrThrow();
    const spentUsd = Math.max(this.reconciledSpendUsd, dbSpent ?? 0);
    const reservedUsd = this.getInMemoryReservedUsd();
    const committedUsd = spentUsd + reservedUsd;
    return {
      budgetUsd,
      spentUsd,
      reservedUsd,
      remainingUsd: Math.max(0, budgetUsd - committedUsd),
      exceeded: committedUsd >= budgetUsd,
      source: "in_memory",
    };
  }

  /**
   * Atomically reserves estimated spend BEFORE executing a potentially paid request.
   * Fails closed on budget overrun, per-request cap overrun, or ledger unavailability.
   */
  public async reserve(req: BudgetReservationRequest): Promise<BudgetReservationHandle> {
    const env = getServerEnv();
    const budgetCapUsd = Number(env.OPENROUTER_ALPHA_BUDGET_USD ?? 5);
    const maxRequestCapUsd = Number(req.maxRequestCostUsd ?? env.OPENROUTER_MAX_REQUEST_COST_USD ?? 0.25);
    const est = Math.max(0, Number(req.estimatedCostUsd ?? 0));

    if (est > 0 && est > maxRequestCapUsd) {
      throw new AiBudgetError(
        `BUDGET_EXCEEDED: Estimated request cost ($${est.toFixed(6)}) exceeds single-request cap ($${maxRequestCapUsd.toFixed(4)})`,
        "BUDGET_EXCEEDED"
      );
    }

    if (this.hasDatabaseRpc()) {
      const { data, error } = await this.serviceClient!.rpc("reserve_ai_budget", {
        p_organization_id: req.organizationId ?? null,
        p_brand_id: req.brandId ?? null,
        p_user_id: req.userId ?? null,
        p_task_code: req.taskCode,
        p_request_type: req.requestType,
        p_model_id: req.modelId,
        p_estimated_cost_usd: est,
        p_budget_cap_usd: budgetCapUsd,
        p_zdr_enforced: req.zdrEnforced,
      });

      if (error) {
        const msg = error.message || "Budget reservation RPC failed";
        if (msg.includes("BUDGET_EXCEEDED")) {
          throw new AiBudgetError(msg, "BUDGET_EXCEEDED");
        }
        throw new AiBudgetError(`BUDGET_LEDGER_UNAVAILABLE: ${msg}`, "BUDGET_LEDGER_UNAVAILABLE");
      }

      if (!data?.reservation_id) {
        throw new AiBudgetError(
          "BUDGET_LEDGER_UNAVAILABLE: reserve_ai_budget RPC returned no reservation_id",
          "BUDGET_LEDGER_UNAVAILABLE"
        );
      }

      return {
        reservationId: String(data.reservation_id),
        reservedCostUsd: Number(data.reserved_cost_usd ?? est),
        committedUsd: Number(data.committed_usd ?? est),
        remainingUsd: Number(data.remaining_usd ?? Math.max(0, budgetCapUsd - est)),
        budgetCapUsd: Number(data.budget_cap_usd ?? budgetCapUsd),
        source: "database",
      };
    }

    if (isLiveSupabaseConfigured()) {
      throw new AiBudgetError(
        "BUDGET_LEDGER_UNAVAILABLE: Persistent reserve_ai_budget RPC is required in live mode",
        "BUDGET_LEDGER_UNAVAILABLE"
      );
    }

    // Fail closed if a mocked DB query errors
    const dbSpent = await this.readDbUsageSpentOrThrow();

    // Synchronous atomic check-and-reserve against concurrent in-process callers
    const spentUsd = Math.max(this.reconciledSpendUsd, dbSpent ?? 0);
    const reservedUsd = this.getInMemoryReservedUsd();
    const committedBefore = spentUsd + reservedUsd;

    if (est > 0 && (committedBefore + est > budgetCapUsd || committedBefore >= budgetCapUsd)) {
      throw new AiBudgetError(
        `BUDGET_EXCEEDED: Committed spend ($${committedBefore.toFixed(6)}) plus requested ($${est.toFixed(6)}) exceeds OPENROUTER_ALPHA_BUDGET_USD ($${budgetCapUsd.toFixed(2)})`,
        "BUDGET_EXCEEDED"
      );
    }

    const reservationId = crypto.randomUUID();
    this.pendingReservations.set(reservationId, est);
    const committedAfter = committedBefore + est;

    return {
      reservationId,
      reservedCostUsd: est,
      committedUsd: committedAfter,
      remainingUsd: Math.max(0, budgetCapUsd - committedAfter),
      budgetCapUsd,
      source: "in_memory",
    };
  }

  /**
   * Reconciles a pre-flight reservation with actual provider spend or releases
   * the hold when the request fails prior to billing.
   */
  public async reconcile(
    handle: BudgetReservationHandle,
    params: {
      status: "reconciled" | "released" | "failed";
      actualCostUsd: number;
      providerRequestId?: string;
      errorMessage?: string;
    }
  ): Promise<void> {
    const finalCost = params.status === "reconciled" ? Math.max(0, Number(params.actualCostUsd ?? 0)) : 0;

    if (handle.source === "database") {
      if (!this.hasDatabaseRpc()) {
        throw new AiBudgetError(
          "BUDGET_RECONCILIATION_FAILED: Missing database RPC client for reconciliation",
          "BUDGET_RECONCILIATION_FAILED"
        );
      }
      const { error } = await this.serviceClient!.rpc("reconcile_ai_budget", {
        p_reservation_id: handle.reservationId,
        p_status: params.status,
        p_actual_cost_usd: finalCost,
        p_provider_request_id: params.providerRequestId ?? null,
        p_error_message: params.errorMessage ?? null,
      });
      if (error) {
        throw new AiBudgetError(
          `BUDGET_RECONCILIATION_FAILED: ${error.message}`,
          "BUDGET_RECONCILIATION_FAILED"
        );
      }
      return;
    }

    this.pendingReservations.delete(handle.reservationId);
    if (params.status === "reconciled") {
      this.reconciledSpendUsd += finalCost;
    }
  }
}

const sharedLedger = new AiBudgetLedger();

export function getSharedAiBudgetLedger(serviceClient?: SupabaseClient | null): AiBudgetLedger {
  if (serviceClient) {
    sharedLedger.setServiceClient(serviceClient);
  }
  return sharedLedger;
}
