"use client";

import { FolderInput, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label, NativeSelect } from "@/components/ui/input";
import { api } from "@/lib/client-api";
import { BusyBar } from "./progress";

type Collection = { name: string; images: number };
type Status = { total: number; remaining: number };

const NEW = "__new__";

/**
 * The board's library collection (one per product or ad angle): the splitter only offers this board references from
 * it, and approved takes are saved into it. Also saves the board's own images into the collection in one go.
 */
export function LibraryCollection({ boardId, value, canEdit, refreshKey, onChange }: { boardId: string; value: string | null; canEdit: boolean; refreshKey?: number; onChange: (collection: string | null) => Promise<void> | void }) {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef(false);

  const loadCollections = useCallback(() => api<{ collections: Collection[] }>("/api/library/collections").then((r) => setCollections(r.collections)), []);
  const loadStatus = useCallback(() => api<Status>(`/api/boards/${boardId}/library`).then(setStatus), [boardId]);

  useEffect(() => {
    loadCollections().catch(() => {});
  }, [loadCollections]);
  useEffect(() => {
    loadStatus().catch(() => {});
  }, [loadStatus, refreshKey, value]);

  async function pick(v: string) {
    if (v === NEW) {
      const name = window.prompt("Name the new collection (the product or ad angle, e.g. Blepharitis):")?.trim();
      if (!name) return;
      await onChange(name);
      setCollections((cur) => (cur.some((c) => c.name === name) ? cur : [...cur, { name, images: 0 }].sort((a, b) => a.name.localeCompare(b.name))));
      return;
    }
    await onChange(v || null);
  }

  async function saveImages() {
    if (!value || !status?.remaining) return;
    if (!window.confirm(`Save ${status.remaining} image${status.remaining === 1 ? "" : "s"} from this board into the "${value}" collection?\n\nEach one is copied into the library, looked at by Claude (one vision call per image, which uses Claude API credits), sorted into a folder by what it shows, and given a descriptive numbered name. It takes a few minutes.`)) return;
    stop.current = false;
    const total = status.remaining;
    setSaving({ done: 0, total });
    let saved = 0;
    const problems: string[] = [];
    try {
      for (let remaining = total; remaining > 0 && !stop.current; ) {
        const res = await api<{ saved: number; failed: string[]; total: number; remaining: number }>(`/api/boards/${boardId}/library`, { method: "POST", json: { limit: 6 } });
        saved += res.saved;
        problems.push(...res.failed);
        setSaving({ done: saved, total });
        setStatus({ total: res.total, remaining: res.remaining });
        // Nothing moved in this round: stop rather than loop forever on images that cannot be copied.
        if (!res.saved) break;
        remaining = res.remaining;
      }
      if (saved) toast.success(`${saved} image${saved === 1 ? "" : "s"} saved to "${value}"`, { description: problems.length ? `${problems.length} could not be copied (their files may have been cleaned up).` : "Sorted into folders and described. New boards in this collection can now reference them." });
      else toast.error("No images could be saved", { description: problems[0] ?? "Their files may have been cleaned up already." });
      void loadCollections().catch(() => {});
    } catch (e) {
      toast.error("Saving to the library stopped", { description: `${e instanceof Error ? e.message : String(e)} Press the button again to continue where it left off.` });
    } finally {
      setSaving(null);
      void loadStatus().catch(() => {});
    }
  }

  const known = collections.some((c) => c.name === value);
  const inLibrary = status ? status.total - status.remaining : 0;

  return (
    <div className="space-y-2 border-t border-hairline pt-4">
      <div>
        <Label className="mb-1.5">Library collection</Label>
        <NativeSelect value={value ?? ""} disabled={!canEdit || Boolean(saving)} onChange={(e) => void pick(e.target.value)}>
          <option value="">Whole library (no collection)</option>
          {value && !known ? <option value={value}>{value}</option> : null}
          {collections.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name} · {c.images} image{c.images === 1 ? "" : "s"}
            </option>
          ))}
          <option value={NEW}>+ New collection…</option>
        </NativeSelect>
        <p className="mt-1 text-[11px] leading-snug text-muted">{value ? `Split and Redo only offer this board references from "${value}", and approved takes are saved into it.` : "With no collection, the splitter is offered every reference in the library, whatever product it was made for."}</p>
      </div>
      {saving ? (
        <>
          <BusyBar label="Saving this board's images to the library" fraction={saving.total ? saving.done / saving.total : null} detail={`${saving.done} of ${saving.total} copied, described and filed`} />
          <Button variant="danger" size="sm" className="w-full" onClick={() => (stop.current = true)}>
            <Loader2 className="animate-spin" /> Stop after this batch
          </Button>
        </>
      ) : value && status?.total ? (
        <>
          <p className="text-[11px] text-muted">
            {inLibrary} of {status.total} of this board&apos;s images are in the library.
          </p>
          {status.remaining && canEdit ? (
            <Button variant="outline" size="sm" className="w-full" onClick={() => void saveImages()} title="Copies the image selected on each beat into this collection, with a description and a labelled folder">
              <FolderInput /> Save {status.remaining} image{status.remaining === 1 ? "" : "s"} to the library
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
