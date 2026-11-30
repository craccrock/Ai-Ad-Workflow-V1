import { z } from "zod";
import { handleRoute, HttpError, requireActor } from "@/lib/auth";
import { canEditBoard, getBoardForActor, loadBoardWithBeats } from "@/lib/boards";
import { promoteWinner, renumberCollection } from "@/lib/library-cards";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 300;

const bodySchema = z.object({
  /** How many images to copy and describe in this call; the client loops until none remain. */
  limit: z.number().int().min(1).max(12).default(6),
});

/** The take selected on each beat that has a finished image, with whether the library already holds a copy. */
async function candidates(boardId: string, board: Awaited<ReturnType<typeof getBoardForActor>>) {
  const full = await loadBoardWithBeats(board);
  const picks = full.beats
    .filter((b) => b.generation_id)
    .map((b) => ({ beat: b, gen: full.generations[b.generation_id!] }))
    .filter((p) => p.gen?.status === "completed" && p.gen.result_url && p.gen.media_type === "image");
  const ids = picks.map((p) => p.gen.id);
  const { data } = ids.length ? await createAdminClient().from("media").select("source_generation_id").in("source_generation_id", ids) : { data: [] };
  const have = new Set(((data ?? []) as { source_generation_id: string }[]).map((m) => m.source_generation_id));
  return { picks, pending: picks.filter((p) => !have.has(p.gen.id)), boardId };
}

/** GET /api/boards/:id/library — how many of this board's images are in the library, and how many are not yet. */
export async function GET(request: Request, ctx: RouteContext<"/api/boards/[boardId]/library">) {
  return handleRoute(async () => {
    const actor = await requireActor(request);
    const { boardId } = await ctx.params;
    const board = await getBoardForActor(actor, boardId);
    const { picks, pending } = await candidates(boardId, board);
    return Response.json({ total: picks.length, remaining: pending.length, collection: board.collection ?? null });
  });
}

/**
 * POST /api/boards/:id/library — copies the next few of the board's selected images into its library collection.
 * Each copy is its own file (the weekly cleanup of generated outputs never touches it), gets a vision card, and is
 * filed under "<collection> - <shot type>" with a descriptive, numbered name.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/boards/[boardId]/library">) {
  return handleRoute(async () => {
    const actor = await requireActor(request);
    const { boardId } = await ctx.params;
    const board = await getBoardForActor(actor, boardId);
    if (!canEditBoard(actor, board)) throw new HttpError(403, "Only the board's owner or an admin can save its images to the library");
    if (!board.collection) throw new HttpError(422, "Pick a library collection for this board first");
    const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Invalid body", parsed.error.issues);

    const { picks, pending } = await candidates(boardId, board);
    const batch = pending.slice(0, parsed.data.limit);
    const failed: string[] = [];
    let saved = 0;
    const queue = [...batch];
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let p = queue.shift(); p; p = queue.shift()) {
          try {
            const m = await promoteWinner({ userId: actor.profile.id, generationId: p.gen.id, label: p.beat.vo, prompt: p.beat.image_prompt, boardId, reason: "board_import", collection: board.collection });
            if (m) saved += 1;
            else failed.push(p.beat.vo.slice(0, 60));
          } catch (e) {
            failed.push(`${p.beat.vo.slice(0, 60)}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }),
    );
    await renumberCollection(board.collection);
    return Response.json({ saved, failed, total: picks.length, remaining: pending.length - saved });
  });
}
