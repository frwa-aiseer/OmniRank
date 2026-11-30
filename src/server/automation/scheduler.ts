/**
 * OR-W01 V3.2 — Free-First Durable Recurring Scheduler
 *
 * Automatically enqueues and executes recurring workflows via PostgreSQL RPC
 * `enqueue_due_scheduled_workflows` + `executeWorkflowWorkerBatch`:
 *   - Daily idea discovery for each enabled brand
 *   - Due scheduled publication jobs
 *   - Scheduled Google analytics (GSC + GA4) synchronization
 *   - Website knowledge sitemap synchronization
 *
 * Complements `pg_cron` (when available on Supabase PostgreSQL) with a
 * server-side durable interval loop protected by PostgreSQL advisory locks,
 * deterministic bucket idempotency keys, and worker lease fencing (`lease_token`).
 */

import { getAdminSupabaseClient, isLiveSupabaseConfigured } from "../routes/v3-auth-helper.ts";
import { executeWorkflowWorkerBatch } from "../routes/automation-billing.ts";

export interface SchedulerTickResult {
  enqueued: number;
  processed: number;
  succeeded: number;
  failed: number;
  checkedAt: string;
}

let schedulerIntervalHandle: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;

export async function runRecurringSchedulerTick(options?: {
  brandIdFilter?: string;
  nowIso?: string;
  maxJobs?: number;
  workerId?: string;
}): Promise<SchedulerTickResult> {
  const checkedAt = options?.nowIso || new Date().toISOString();
  if (!isLiveSupabaseConfigured()) {
    return { enqueued: 0, processed: 0, succeeded: 0, failed: 0, checkedAt };
  }

  const adminDb = getAdminSupabaseClient();
  const { data: enqData, error: enqErr } = await adminDb.rpc("enqueue_due_scheduled_workflows", {
    p_brand_id: options?.brandIdFilter ?? null,
    p_now: checkedAt,
  });

  if (enqErr) {
    throw new Error(`Recurring scheduler enqueue failed: ${enqErr.message}`);
  }

  const enqueued = Number((enqData as { enqueued?: number } | null)?.enqueued ?? 0);
  const workerId = options?.workerId || `scheduler-worker-${process.pid}`;
  const batch = await executeWorkflowWorkerBatch(workerId, options?.maxJobs ?? 5, options?.brandIdFilter);

  return {
    enqueued,
    processed: batch.processed,
    succeeded: batch.succeeded,
    failed: batch.failed,
    checkedAt,
  };
}

export function startDurableRecurringScheduler(intervalMs = 30_000): { stop: () => void } {
  if (schedulerIntervalHandle) {
    return {
      stop: () => {
        if (schedulerIntervalHandle) {
          clearInterval(schedulerIntervalHandle);
          schedulerIntervalHandle = null;
        }
      },
    };
  }

  const runSafe = async () => {
    if (tickInFlight || !isLiveSupabaseConfigured()) return;
    tickInFlight = true;
    try {
      await runRecurringSchedulerTick();
    } catch (err) {
      console.warn("[OmniRank Scheduler] Tick warning:", (err as Error).message);
    } finally {
      tickInFlight = false;
    }
  };

  // Initial non-blocking wakeup + recurring interval
  setTimeout(() => void runSafe(), 2000).unref?.();
  schedulerIntervalHandle = setInterval(() => void runSafe(), Math.max(5_000, intervalMs));
  schedulerIntervalHandle.unref?.();

  return {
    stop: () => {
      if (schedulerIntervalHandle) {
        clearInterval(schedulerIntervalHandle);
        schedulerIntervalHandle = null;
      }
    },
  };
}
