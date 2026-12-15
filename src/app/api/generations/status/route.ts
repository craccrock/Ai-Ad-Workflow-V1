import { z } from "zod";
import { handleRoute, HttpError, requireActor } from "@/lib/auth";
import { canView, serializeGeneration, syncGeneration } from "@/lib/generations";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Generation } from "@/lib/types";

export const maxDuration = 300;

const bodySchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(60) });

/**
 * POST /api/generations/status — { ids } checks many jobs in one request. Returns the full, fresh row for each one
 * the caller may see, so a board with 20 clips running polls once instead of 20 times (and needs no follow-up fetch).
 */
export async function POST(request: Request) {
  return handleRoute(async () => {
    const actor = await requireActor(request);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, "Invalid body", parsed.error.issues);
    const { data, error } = await createAdminClient().from("generations").select("*").in("id", parsed.data.ids);
    if (error) throw new HttpError(500, error.message);
    const rows = ((data ?? []) as Generation[]).filter((r) => canView(actor, r));
    const fresh = await Promise.all(rows.map((r) => syncGeneration(r).catch(() => r)));
    return Response.json({ generations: fresh.map((r) => serializeGeneration(r)) });
  });
}
