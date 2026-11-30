import { handleRoute, requireActor } from "@/lib/auth";
import { listCollections } from "@/lib/library-cards";

/** GET /api/library/collections — the library's collections (one per product or ad angle) and their image counts. */
export async function GET(request: Request) {
  return handleRoute(async () => {
    await requireActor(request);
    return Response.json({ collections: await listCollections() });
  });
}
