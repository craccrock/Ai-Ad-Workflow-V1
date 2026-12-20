"use client";

import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Clapperboard, Download, ExternalLink, FolderOpen, ImagePlus, Loader2, Merge, Plus, RotateCw, Scissors, Sparkles, ThumbsDown, ThumbsUp, Trash2, TriangleAlert, Upload, Wand2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { LibraryPicker } from "@/components/library/library-picker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { NativeSelect, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/misc";
import { Segmented } from "@/components/ui/segmented";
import { ImageThumb } from "@/components/ui/thumb";
import { LEARNING_TAGS, type LearningTag } from "@/config/learning-tags";
import { getModel, models } from "@/config/models.config";
import { api, downloadFile, type ApiGeneration, type ApiMedia } from "@/lib/client-api";
import { estimateCost } from "@/lib/generation-params";
import { describeFailure, describeInFlight } from "@/lib/job-status";
import type { Beat, Media, Subject } from "@/lib/types";
import { ACCEPT, uploadMedia } from "@/lib/upload";
import { cn, formatUsd } from "@/lib/utils";
import { jumpToast } from "./jump-toast";
import { RefSlot } from "./ref-slot";

export type BeatPatch = Partial<Pick<Beat, "role" | "vo" | "image_prompt" | "video_prompt" | "video_model" | "video_duration" | "video_resolution" | "use_subject_lock" | "pose_media_id" | "setting_media_id" | "extra_media_ids" | "negative_prompt" | "shot_type" | "style" | "overlay_enabled" | "overlay_in" | "overlay_max">>;

/** The board's defaults for the video phase, shown as the fallback in each card. */
export type VideoDefaults = { model: string; duration: number; resolution: string | null };

/** Video models that can animate a still. */
export const videoModels = models.filter((m) => m.category === "video" && m.inputTypes.includes("image-to-video"));

type VideoModel = (typeof videoModels)[number];

/** The length and quality a clip really runs at: the requested ones when the model offers them, else the model's defaults. */
export function clipSettings(model: VideoModel, duration: number | null | undefined, resolution: string | null | undefined) {
  const o = model.options;
  return {
    duration: duration != null && o.durations?.includes(duration) ? duration : (o.defaultDuration ?? o.durations?.[0]),
    resolution: o.resolutions ? (resolution && o.resolutions.includes(resolution) ? resolution : (o.defaultResolution ?? o.resolutions[0])) : undefined,
  };
}

/** What one B-roll clip costs on this model at these settings (animated from a still, no audio), or null when unknown. */
export function clipCost(model: VideoModel | undefined, duration: number | null | undefined, resolution: string | null | undefined): number | null {
  if (!model) return null;
  try {
    const s = clipSettings(model, duration, resolution);
    return estimateCost(model, { prompt: "x", image_urls: [], reference_image_urls: [], reference_video_urls: [], reference_audio_urls: [], elements: [], settings: {}, duration: s.duration, resolution: s.resolution, generate_audio: false }, 1).perGeneration;
  } catch {
    return null;
  }
}

/** Picker label: the model's name plus what a clip costs at the length and quality it would run at. */
export function videoOptionLabel(model: VideoModel, duration: number | null | undefined, resolution: string | null | undefined): string {
  const name = model.tier ? `${model.name} ${model.tier}` : model.name;
  const cost = clipCost(model, duration, resolution);
  const s = clipSettings(model, duration, resolution);
  return cost != null ? `${name} · ${formatUsd(cost)}${s.duration ? ` for ${s.duration}s` : ""}` : name;
}

const isInFlight = (g?: ApiGeneration | null) => g?.status === "queued" || g?.status === "processing";

function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function Result({ gen, generating, kind }: { gen: ApiGeneration | null; generating: boolean; kind: "image" | "video" }) {
  const now = useNow(1000);
  if (generating && !gen) {
    return (
      <div className="shimmer flex h-full w-full flex-col items-center justify-center gap-2 text-cream-2">
        <Loader2 className="size-5 animate-spin text-gold" />
        <span className="text-xs uppercase tracking-[0.14em]">Submitting</span>
      </div>
    );
  }
  if (!gen) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center text-cream-2">
        {kind === "video" ? <Clapperboard className="size-5 text-muted" /> : <Sparkles className="size-5 text-muted" />}
        <span className="text-xs">{kind === "video" ? "No clip yet" : "No starter image yet"}</span>
      </div>
    );
  }
  if (isInFlight(gen)) {
    const { label, progress } = describeInFlight(gen, now);
    const s = Math.max(0, Math.floor((now - new Date(gen.created_at).getTime()) / 1000));
    return (
      <div className="shimmer flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center text-cream-2">
        <span className="text-xs uppercase tracking-[0.14em]">{label}</span>
        <span className="font-mono text-[11px] text-muted">{s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`}</span>
        {progress != null ? (
          <div className="h-1 w-24 overflow-hidden rounded-full bg-white/10">
            <div className="h-full rounded-full bg-gold/70 transition-[width] duration-1000 ease-linear" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        ) : null}
      </div>
    );
  }
  if (gen.status === "failed") {
    const { title, advice } = describeFailure(gen);
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-4 text-center">
        <TriangleAlert className="size-5 text-danger" />
        <p className="text-xs font-medium text-cream">{title}</p>
        <p className="text-[11px] leading-snug text-cream-2">{advice}</p>
      </div>
    );
  }
  if (!gen.result_url) {
    return <div className="flex h-full w-full items-center justify-center px-4 text-center text-[11px] text-cream-2">File removed after its retention window — press ↻ to make it again.</div>;
  }
  if (kind === "video" || gen.media_type === "video") {
    return <video src={gen.result_url} controls playsInline preload="metadata" className="h-full w-full bg-black object-contain" />;
  }
  return <ImageThumb src={gen.result_url} alt={gen.prompt ?? ""} sizes="(max-width: 640px) 100vw, 360px" className="object-contain" />;
}

/** An example image the editor attached to a reprompt: a library/upload row, or just a URL dropped in. */
export type ExampleImage = { url: string; media?: ApiMedia };

/** Turns a dropped/pasted string into an image URL we can show Claude (unwraps Next's /_next/image thumbnails). */
function imageUrlFromText(text: string): string | null {
  const t = text.trim().split(/\s+/)[0] ?? "";
  if (!/^https?:\/\//i.test(t)) return null;
  try {
    const u = new URL(t);
    if (u.pathname === "/_next/image") {
      const inner = u.searchParams.get("url");
      return inner && /^https?:\/\//i.test(inner) ? inner : null;
    }
    return u.toString();
  } catch {
    return null;
  }
}

/** The direction box under a prompt: Enter sends, Shift+Enter breaks a line, Esc closes. Drop, paste, pick or upload example images for Claude to look at. */
export function DirectionBox({
  open,
  busy,
  placeholder,
  attachment,
  userId,
  allowAddToRefs,
  onClose,
  onSubmit,
}: {
  open: boolean;
  busy: boolean;
  placeholder: string;
  attachment?: { url: string; label: string } | null;
  userId: string;
  /** Offer "also add these to the beat's reference images" (image prompts only). */
  allowAddToRefs?: boolean;
  onClose: () => void;
  onSubmit: (direction: string, attach: boolean, examples: ExampleImage[], addToRefs: boolean, fresh: boolean) => Promise<void>;
}) {
  const [direction, setDirection] = useState("");
  const [attach, setAttach] = useState(true);
  const [examples, setExamples] = useState<ExampleImage[]>([]);
  const [addToRefs, setAddToRefs] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [picker, setPicker] = useState(false);
  const [uploading, setUploading] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const MAX_EXAMPLES = 6;
  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);
  if (!open) return null;

  const addExample = (ex: ExampleImage) => setExamples((cur) => (cur.length >= MAX_EXAMPLES || cur.some((e) => e.url === ex.url) ? cur : [...cur, ex]));
  const uploadFiles = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    setUploading(true);
    try {
      for (const f of images.slice(0, MAX_EXAMPLES)) {
        const m = await uploadMedia(f, userId);
        addExample({ url: m.url, media: m });
      }
    } catch (e) {
      toast.error("Upload failed", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setUploading(false);
    }
  };
  const send = async () => {
    const d = direction.trim();
    if (!d || busy || uploading) return;
    await onSubmit(d, Boolean(attachment) && attach, examples, allowAddToRefs === true && addToRefs && examples.some((e) => e.media), fresh);
    setDirection("");
    setExamples([]);
    setAddToRefs(false);
    setFresh(false);
  };
  return (
    <div
      className="mt-2 rounded-[6px] border border-gold/40 bg-navy-2 p-2"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length) return void uploadFiles(files);
        const url = imageUrlFromText(e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain"));
        if (url) addExample({ url });
      }}
    >
      <label className="mb-1 block text-[10px] font-medium uppercase tracking-[0.08em] text-cream-2">Direction for the rewrite</label>
      <Textarea
        ref={ref}
        value={direction}
        onChange={(e) => setDirection(e.target.value)}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files ?? []);
          if (files.length) {
            e.preventDefault();
            void uploadFiles(files);
            return;
          }
          const url = imageUrlFromText(e.clipboardData.getData("text/plain"));
          if (url && /\.(png|jpe?g|webp|gif)(\?|$)/i.test(url)) {
            e.preventDefault();
            addExample({ url });
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
          if (e.key === "Escape") onClose();
        }}
        rows={3}
        disabled={busy}
        className="font-sans text-[12px]"
        placeholder={placeholder}
      />

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {examples.map((ex, i) => (
          <div key={ex.url} className="group relative h-16 w-12 overflow-hidden rounded-[4px] border border-hairline bg-navy" title={ex.media?.filename ?? ex.url}>
            <ImageThumb src={ex.url} alt="" sizes="64px" className="object-cover" />
            <span className="absolute bottom-0 left-0 bg-navy/80 px-1 font-mono text-[9px] text-cream-2">ex {i + 1}</span>
            {!busy ? (
              <button type="button" aria-label="Remove example" onClick={() => setExamples((cur) => cur.filter((e) => e.url !== ex.url))} className="absolute right-0.5 top-0.5 rounded-full bg-navy/80 p-0.5 text-cream-2 hover:text-cream">
                <X className="size-3" />
              </button>
            ) : null}
          </div>
        ))}
        {examples.length < MAX_EXAMPLES ? (
          <div className="flex items-center gap-2 text-[11px] text-cream-2">
            {uploading ? <Loader2 className="size-3.5 animate-spin text-gold" /> : <ImagePlus className="size-3.5 text-muted" />}
            <button type="button" disabled={busy || uploading} onClick={() => setPicker(true)} className="flex items-center gap-1 hover:text-cream disabled:opacity-50">
              <FolderOpen className="size-3.5" /> Library
            </button>
            <button type="button" disabled={busy || uploading} onClick={() => fileRef.current?.click()} className="flex items-center gap-1 hover:text-cream disabled:opacity-50">
              <Upload className="size-3.5" /> Upload
            </button>
            <span className="text-[10px] text-muted">or drop / paste an example image here</span>
          </div>
        ) : null}
      </div>
      {examples.length && allowAddToRefs && examples.some((e) => e.media) ? (
        <label className="mt-1.5 flex items-center gap-2 text-[11px] text-cream-2">
          <input type="checkbox" checked={addToRefs} disabled={busy} onChange={(e) => setAddToRefs(e.target.checked)} className="accent-gold" />
          Also add {examples.filter((e) => e.media).length === 1 ? "it" : "them"} to this beat&apos;s reference images, so the image model sees {examples.filter((e) => e.media).length === 1 ? "it" : "them"} too
        </label>
      ) : null}

      {attachment ? (
        <label className="mt-2 flex cursor-pointer items-center gap-2 rounded-[6px] border border-hairline bg-field/60 p-1.5 text-[11px] text-cream-2">
          <input type="checkbox" checked={attach} disabled={busy} onChange={(e) => setAttach(e.target.checked)} className="accent-gold" />
          <span className="relative h-10 w-7 shrink-0 overflow-hidden rounded-[3px] bg-navy">
            <ImageThumb src={attachment.url} alt="" sizes="40px" className="object-cover" />
          </span>
          <span>{attachment.label}</span>
        </label>
      ) : null}
      <label className="mt-2 flex cursor-pointer items-start gap-2 text-[11px] text-cream-2" title="Claude ignores the current prompt, the brain's edit note and the board's subject for this beat, and writes a new prompt from the voiceover, your direction and the attached references only.">
        <input type="checkbox" checked={fresh} disabled={busy} onChange={(e) => setFresh(e.target.checked)} className="mt-0.5 accent-gold" />
        <span>
          <span className="font-medium text-cream">Start from scratch</span> &mdash; forget the current prompt and the board subject; write only from the voiceover, my direction and the references
        </span>
      </label>
      <div className="mt-1.5 flex items-center justify-between">
        <span className="text-[10px] text-muted">Enter to send · Shift+Enter for a new line</span>
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="gold" size="sm" disabled={busy || uploading || !direction.trim()} onClick={() => void send()}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Wand2 className="size-3.5" />}
            {busy ? "Rewriting…" : "Reprompt"}
          </Button>
        </div>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept={ACCEPT.image}
        multiple
        className="hidden"
        onChange={(e) => {
          void uploadFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <LibraryPicker type="image" open={picker} onOpenChange={setPicker} onPick={(m) => addExample({ url: m.url, media: m })} title="Choose an example image for Claude" />
    </div>
  );
}

function LoadingBar() {
  return (
    <div className="mt-1 h-1 overflow-hidden rounded-full bg-navy-3">
      <div className="h-full w-1/3 animate-reprompt rounded-full bg-gold" />
    </div>
  );
}

/** Splits VO text into lines in a dialog; every non-empty line becomes its own beat. */
function SplitDialog({ open, onOpenChange, vo, onSplit }: { open: boolean; onOpenChange: (o: boolean) => void; vo: string; onSplit: (parts: string[]) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? <SplitDialogBody vo={vo} onSplit={onSplit} onOpenChange={onOpenChange} /> : null}
    </Dialog>
  );
}

function SplitDialogBody({ vo, onSplit, onOpenChange }: { vo: string; onSplit: (parts: string[]) => void; onOpenChange: (o: boolean) => void }) {
  const [text, setText] = useState(vo);
  const parts = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  return (
    <DialogContent title="Split this beat" description="Put each visual on its own line. Each line becomes a beat with the same references; the first keeps this beat's prompt and image.">
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} className="font-sans" />
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-xs text-cream-2">
          {parts.length} beat{parts.length === 1 ? "" : "s"}
        </span>
        <Button
          variant="gold"
          size="sm"
          disabled={parts.length < 2}
          onClick={() => {
            onSplit(parts);
            onOpenChange(false);
          }}
        >
          <Scissors /> Split into {parts.length}
        </Button>
      </div>
    </DialogContent>
  );
}

/** Prev/next through a beat's takes, plus a trash button that asks before deleting the one on screen for good. */
export function TakeNav({
  takes,
  current,
  onShow,
  onDelete,
  onThumbsDown,
  onThumbsUp,
  approved,
  label,
}: {
  takes: string[];
  current: string | null;
  onShow: (id: string) => void;
  onDelete?: (id: string) => Promise<void>;
  /** Mark the current take as bad, with a reason. Pure learning signal: nothing is deleted. */
  onThumbsDown?: (id: string, tag: LearningTag, note: string) => Promise<void>;
  /** Approve the current take ("this is what we're going for"), or take the approval back. Feeds the prompt writers. */
  onThumbsUp?: (id: string, on: boolean) => Promise<void>;
  /** Generation ids the editor has approved on this board. */
  approved?: Set<string>;
  label: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [flagging, setFlagging] = useState(false);
  const [tag, setTag] = useState<LearningTag>("other");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const i = current ? takes.indexOf(current) : -1;
  const canDelete = Boolean(onDelete) && i >= 0;
  const canFlag = Boolean(onThumbsDown) && i >= 0;
  const canApprove = Boolean(onThumbsUp) && i >= 0;
  const isApproved = Boolean(current && approved?.has(current));
  const [approving, setApproving] = useState(false);
  if (takes.length < 2 && !canDelete && !canFlag && !canApprove) return null;
  const toggleApprove = async () => {
    if (!onThumbsUp || !current || approving) return;
    setApproving(true);
    try {
      await onThumbsUp(current, !isApproved);
      if (!isApproved) toast.success("Approved", { description: "Saved as the standard. The prompt writers read it from now on.", duration: 2500 });
    } catch (e) {
      toast.error("Couldn't save that", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setApproving(false);
    }
  };
  const sendFlag = async () => {
    if (!onThumbsDown || !current) return;
    setSending(true);
    try {
      await onThumbsDown(current, tag, note.trim());
      setFlagging(false);
      setNote("");
      toast.success("Noted", { description: "Logged as a bad take so the writers learn from it.", duration: 2000 });
    } catch (e) {
      toast.error("Couldn't log that", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setSending(false);
    }
  };
  const confirmDelete = async () => {
    if (!onDelete || !current) return;
    setDeleting(true);
    try {
      await onDelete(current);
      setConfirming(false);
    } catch (e) {
      toast.error(`Couldn't delete the ${label}`, { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setDeleting(false);
    }
  };
  return (
    <div className="flex items-center justify-between text-[11px] text-cream-2">
      <button type="button" disabled={i <= 0} onClick={() => onShow(takes[i - 1])} className="rounded p-1 hover:text-cream disabled:opacity-30" aria-label={`Previous ${label}`}>
        <ChevronLeft className="size-4" />
      </button>
      <span className="flex items-center gap-1.5 font-mono">
        {label} {i + 1}/{takes.length}
        {canApprove ? (
          <button type="button" disabled={approving} onClick={() => void toggleApprove()} className={cn("rounded p-0.5", isApproved ? "text-gold" : "text-muted hover:text-gold")} title={isApproved ? `Approved. Click to take it back.` : `This ${label} is what we're going for: teach the writers with it`} aria-label={`Thumbs up this ${label}`} aria-pressed={isApproved}>
            <ThumbsUp className={cn("size-3.5", isApproved && "fill-gold/30")} />
          </button>
        ) : null}
        {canFlag ? (
          <button type="button" onClick={() => setFlagging(true)} className="rounded p-0.5 text-muted hover:text-gold" title={`Mark this ${label} as bad (with a reason) — it stays, the system learns`} aria-label={`Thumbs down this ${label}`}>
            <ThumbsDown className="size-3.5" />
          </button>
        ) : null}
        {canDelete ? (
          <button type="button" onClick={() => setConfirming(true)} className="rounded p-0.5 text-muted hover:text-danger" title={`Delete this ${label}`} aria-label={`Delete this ${label}`}>
            <Trash2 className="size-3.5" />
          </button>
        ) : null}
      </span>
      <button type="button" disabled={i < 0 || i >= takes.length - 1} onClick={() => onShow(takes[i + 1])} className="rounded p-1 hover:text-cream disabled:opacity-30" aria-label={`Next ${label}`}>
        <ChevronRight className="size-4" />
      </button>
      {canDelete ? (
        <Dialog open={confirming} onOpenChange={(o) => !deleting && setConfirming(o)}>
          <DialogContent title={`Delete ${label} ${i + 1} of ${takes.length}?`} description={`The ${label === "clip" ? "video" : "image"} file is removed for good. This can't be undone.`}>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" disabled={deleting} onClick={() => setConfirming(false)}>
                Keep it
              </Button>
              <Button variant="danger" size="sm" disabled={deleting} onClick={() => void confirmDelete()}>
                {deleting ? <Loader2 className="animate-spin" /> : <Trash2 />} Delete {label}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      {canFlag ? (
        <Dialog open={flagging} onOpenChange={(o) => !sending && setFlagging(o)}>
          <DialogContent title={`What's wrong with ${label} ${i + 1}?`} description="Nothing is deleted. The reason is logged against the prompt that made it, so the writers stop making the same mistake.">
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {LEARNING_TAGS.map((t) => (
                  <button key={t.value} type="button" onClick={() => setTag(t.value)} className={cn("rounded-[6px] border px-2 py-1 text-[11px]", tag === t.value ? "border-gold bg-gold/10 text-gold" : "border-hairline text-cream-2 hover:text-cream")}>
                    {t.label}
                  </button>
                ))}
              </div>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Optional: one line on what you saw (e.g. six fingers on the left hand, zoom went the wrong way)" className="font-sans text-[12px]" />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" disabled={sending} onClick={() => setFlagging(false)}>
                  Cancel
                </Button>
                <Button variant="gold" size="sm" disabled={sending} onClick={() => void sendFlag()}>
                  {sending ? <Loader2 className="animate-spin" /> : <ThumbsDown />} Log it
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

export function BeatCard({
  beat,
  index,
  total,
  subject,
  media,
  generation,
  generating,
  videoGeneration,
  animating,
  videoDefaults,
  userId,
  canEdit,
  onPatch,
  onMedia,
  onSplit,
  onMerge,
  onMove,
  onInsertAfter,
  onDelete,
  onGenerate,
  onReprompt,
  onShowGeneration,
  onAnimate,
  onRepromptVideo,
  onShowVideoGeneration,
  onDeleteTake,
  onUploadTake,
  onFeedback,
  onApprove,
  approved,
}: {
  beat: Beat;
  index: number;
  total: number;
  subject: Subject | null;
  media: Record<string, Media>;
  generation: ApiGeneration | null;
  generating: boolean;
  videoGeneration: ApiGeneration | null;
  animating: boolean;
  videoDefaults: VideoDefaults;
  userId: string;
  canEdit: boolean;
  onPatch: (patch: BeatPatch) => void;
  /** A newly chosen reference image, so the editor can cache the media row. */
  onMedia: (m: ApiMedia) => void;
  onSplit: (parts: string[]) => void;
  onMerge: () => void;
  onMove: (dir: -1 | 1) => void;
  onInsertAfter: () => void;
  onDelete: () => void;
  onGenerate: () => void;
  /** Ask the brain to rewrite the image prompt; resolves with the new prompt. */
  onReprompt: (direction: string, attachResult: boolean, exampleUrls: string[], fresh: boolean) => Promise<{ prompt: string; diagnosis?: string }>;
  /** Step through earlier takes; the editor fetches the generation and swaps it in. */
  onShowGeneration: (id: string) => void;
  onAnimate: () => void;
  onRepromptVideo: (direction: string, attachResult: boolean, exampleUrls: string[], fresh: boolean) => Promise<{ prompt: string; diagnosis?: string }>;
  onShowVideoGeneration: (id: string) => void;
  /** Deletes a take or clip for good (TakeNav asks first). */
  onDeleteTake: (id: string) => Promise<void>;
  /** Puts an image the editor made elsewhere on the beat as its current take. */
  onUploadTake: (media: ApiMedia) => Promise<void>;
  /** Thumbs-down on a take (image) or clip (video) with a reason tag. */
  onFeedback: (kind: "image" | "video", id: string, tag: LearningTag, note: string) => Promise<void>;
  onApprove: (kind: "image" | "video", id: string, on: boolean) => Promise<void>;
  approved: Set<string>;
}) {
  const [splitOpen, setSplitOpen] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [repromptOpen, setRepromptOpen] = useState(false);
  const [reprompting, setReprompting] = useState(false);
  const [videoPromptOpen, setVideoPromptOpen] = useState(false);
  const [videoRepromptOpen, setVideoRepromptOpen] = useState(false);
  const [videoReprompting, setVideoReprompting] = useState(false);
  /** Empty extra slots opened with "Add reference" that have no image yet. */
  const [pendingExtras, setPendingExtras] = useState(0);
  const ownFileRef = useRef<HTMLInputElement>(null);
  const [ownPicker, setOwnPicker] = useState(false);
  const [ownBusy, setOwnBusy] = useState(false);
  const [ownDrag, setOwnDrag] = useState(false);

  /** Use an image made outside the studio as this beat's take: upload the file (or pick it from the library). */
  async function applyOwnImage(source: File | ApiMedia) {
    setOwnBusy(true);
    try {
      const m = source instanceof File ? await uploadMedia(source, userId) : source;
      if (m.type !== "image") throw new Error("That file isn't an image");
      await onUploadTake(m);
    } catch (e) {
      toast.error("Couldn't use that image", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setOwnBusy(false);
    }
  }

  async function submitReprompt(direction: string, attach: boolean, examples: ExampleImage[], addToRefs: boolean, fresh: boolean) {
    setReprompting(true);
    try {
      const r = await onReprompt(direction, attach, examples.map((e) => e.url), fresh);
      if (addToRefs) {
        const ids = examples.map((e) => e.media).filter((m): m is ApiMedia => Boolean(m));
        ids.forEach(onMedia);
        const cur = beat.extra_media_ids ?? [];
        const next = [...cur, ...ids.map((m) => m.id).filter((id) => !cur.includes(id))].slice(0, 5);
        // Only the extras go in this patch; the editor applies it on top of the freshly rewritten prompt.
        if (next.length !== cur.length) onPatch({ extra_media_ids: next });
      }
      setRepromptOpen(false);
      setPromptOpen(true);
      jumpToast("Reprompt ready!", { elementId: `beat-${beat.id}-reroll`, where: `beat ${index + 1}`, description: r.diagnosis ? `Claude saw: ${r.diagnosis}` : undefined });
    } catch (e) {
      toast.error("Reprompt failed", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setReprompting(false);
    }
  }
  async function submitVideoReprompt(direction: string, attach: boolean, examples: ExampleImage[], _addToRefs: boolean, fresh: boolean) {
    setVideoReprompting(true);
    try {
      await onRepromptVideo(direction, attach, examples.map((e) => e.url), fresh);
      setVideoRepromptOpen(false);
      setVideoPromptOpen(true);
      jumpToast("Video prompt ready!", { elementId: `beat-${beat.id}-reanimate`, where: `beat ${index + 1}` });
    } catch (e) {
      toast.error("Reprompt failed", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setVideoReprompting(false);
    }
  }

  const broll = beat.role === "broll";
  const plan = beat.reference_plan ?? {};
  const takes = beat.generation_ids;
  const videoTakes = beat.video_generation_ids ?? [];
  const busy = generating || isInFlight(generation);
  const videoBusy = animating || isInFlight(videoGeneration);
  const subjectImage = subject?.media ?? null;
  const stillReady = generation?.status === "completed" && Boolean(generation.result_url);

  // Effective video settings for this card (its overrides, else the board's defaults), clamped to the model.
  const videoModelId = beat.video_model ?? videoDefaults.model;
  const videoModel = getModel(videoModelId) ?? videoModels[0];
  const durations = videoModel?.options.durations ?? [];
  const resolutions = videoModel?.options.resolutions ?? null;
  const videoDuration = beat.video_duration ?? videoDefaults.duration;
  const videoResolution = beat.video_resolution ?? videoDefaults.resolution;
  const thisClipCost = clipCost(videoModel, videoDuration, videoResolution);
  const thisClip = videoModel ? clipSettings(videoModel, videoDuration, videoResolution) : null;
  const defaultVideoModel = getModel(videoDefaults.model);

  const pick = (key: "pose_media_id" | "setting_media_id") => (m: ApiMedia | null) => {
    if (m) onMedia(m);
    onPatch({ [key]: m?.id ?? null });
  };
  const extras = beat.extra_media_ids ?? [];
  const MAX_EXTRAS = 5; // Nano Banana Pro takes 8 references on Kie: 3 fixed slots + 5 extras
  const setExtra = (i: number) => (m: ApiMedia | null) => {
    if (m) {
      onMedia(m);
      const next = [...extras];
      if (i < next.length) next[i] = m.id;
      else {
        next.push(m.id);
        setPendingExtras((n) => Math.max(0, n - 1));
      }
      onPatch({ extra_media_ids: next });
    } else if (i < extras.length) {
      onPatch({ extra_media_ids: extras.filter((_, j) => j !== i) });
    } else {
      setPendingExtras((n) => Math.max(0, n - 1));
    }
  };
  // Extras are numbered the way the image model receives them: after whichever of subject / pose / setting are filled.
  const fixedCount = (beat.use_subject_lock && subjectImage ? 1 : 0) + (beat.pose_media_id && media[beat.pose_media_id] ? 1 : 0) + (beat.setting_media_id && media[beat.setting_media_id] ? 1 : 0);

  return (
    <article className={cn("rounded-[8px] border bg-surface", broll ? "border-hairline" : "border-hairline/60 opacity-80")} id={`beat-${beat.id}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
        <span className="font-mono text-xs text-muted">#{index + 1}</span>
        <Segmented<Beat["role"]>
          size="sm"
          aria-label="Role"
          value={beat.role}
          onChange={(role) => canEdit && onPatch({ role })}
          options={[
            { value: "broll", label: "B-roll" },
            { value: "aroll", label: "A-roll" },
          ]}
        />
        {beat.style ? <Badge tone={beat.style === "ugc_real" ? "gold" : "default"}>{beat.style.replace("_", " ")}</Badge> : null}
        {beat.shot_type ? <span className="truncate text-[11px] text-cream-2">{beat.shot_type}</span> : null}
        {plan.mode && plan.mode !== "new" ? (
          <Badge tone={plan.mode === "reuse" ? "success" : "default"} title={plan.library_asset}>
            {plan.mode === "reuse" ? "Reuse library" : "Edit library"}
          </Badge>
        ) : null}
        <div className="ml-auto flex items-center gap-0.5">
          <Button variant="ghost" size="icon" title="Move up" disabled={!canEdit || index === 0} onClick={() => onMove(-1)}>
            <ArrowUp />
          </Button>
          <Button variant="ghost" size="icon" title="Move down" disabled={!canEdit || index === total - 1} onClick={() => onMove(1)}>
            <ArrowDown />
          </Button>
          <Button variant="ghost" size="icon" title="Split into several beats" disabled={!canEdit} onClick={() => setSplitOpen(true)}>
            <Scissors />
          </Button>
          <Button variant="ghost" size="icon" title="Merge with the next beat" disabled={!canEdit || index === total - 1} onClick={onMerge}>
            <Merge />
          </Button>
          <Button variant="ghost" size="icon" title="Add a beat after this one" disabled={!canEdit} onClick={onInsertAfter}>
            <Plus />
          </Button>
          <Button variant="ghost" size="icon" title="Delete beat" disabled={!canEdit} onClick={onDelete} className="hover:text-danger">
            <Trash2 />
          </Button>
        </div>
      </div>

      <div className="grid gap-4 p-3 lg:grid-cols-[1fr_200px]">
        <div className="min-w-0 space-y-3">
          <div>
            <label className="mb-1 block text-[10px] font-medium uppercase tracking-[0.08em] text-cream-2">Voiceover</label>
            <Textarea value={beat.vo} onChange={(e) => onPatch({ vo: e.target.value })} rows={2} readOnly={!canEdit} className="font-sans text-[13px]" placeholder="What is said over this shot" />
          </div>

          <div>
            <div className="mb-1 flex items-baseline justify-between">
              <label className="block text-[10px] font-medium uppercase tracking-[0.08em] text-cream-2">Image prompt</label>
              <div className="flex items-center gap-3">
                <button type="button" disabled={!canEdit || reprompting} onClick={() => setRepromptOpen((v) => !v)} className="flex items-center gap-1 text-[10px] text-gold hover:text-cream disabled:opacity-50">
                  <Wand2 className="size-3" /> Reprompt
                </button>
                <button type="button" onClick={() => setPromptOpen((v) => !v)} className="text-[10px] text-muted hover:text-cream">
                  {promptOpen ? "Collapse" : "Expand"}
                </button>
              </div>
            </div>
            <Textarea
              value={beat.image_prompt}
              onChange={(e) => onPatch({ image_prompt: e.target.value })}
              rows={promptOpen ? 10 : 3}
              readOnly={!canEdit}
              placeholder="Describe the starter image"
              className={cn("font-sans text-[12px] leading-relaxed", reprompting && "opacity-60")}
            />
            {reprompting ? <LoadingBar /> : null}
            <DirectionBox
              open={repromptOpen}
              busy={reprompting}
              placeholder="e.g. put her in a knit top in front of a full-height mirror in a bigger bathroom; remove the phone; make the prompt longer and more detailed — or: this gen has a fused hand and the wrong skin tone, fix the prompt so it can't happen again"
              attachment={stillReady ? { url: generation!.result_url!, label: `Show Claude this result (take ${takes.indexOf(generation!.id) + 1}) so it can see what went wrong` } : null}
              userId={userId}
              allowAddToRefs
              onClose={() => setRepromptOpen(false)}
              onSubmit={submitReprompt}
            />
            {plan.mode === "edit" && plan.edit_note ? <p className="mt-1 text-[11px] text-cream-2">Edit note: {plan.edit_note}</p> : null}
          </div>

          {broll ? (
            <div>
              <div className="mb-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cream-2">References</div>
              <div className="grid grid-cols-3 gap-2">
                <div className={cn("min-w-0", !beat.use_subject_lock && "opacity-50")}>
                  <div className="mb-1 flex items-center justify-between gap-1">
                    <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-cream-2">Subject</span>
                    <label className="flex items-center gap-1 text-[10px] text-muted">
                      <input type="checkbox" checked={beat.use_subject_lock} disabled={!canEdit} onChange={(e) => onPatch({ use_subject_lock: e.target.checked })} className="accent-gold" />
                      lock
                    </label>
                  </div>
                  <div className="relative aspect-[3/4] overflow-hidden rounded-[6px] border border-hairline bg-field">
                    {subjectImage ? (
                      <ImageThumb src={subjectImage.url} alt={subject?.name ?? "Subject"} sizes="160px" className="object-cover" />
                    ) : (
                      <div className="flex h-full items-center justify-center px-2 text-center text-[10px] text-muted">{subject ? "Subject has no base image" : "No subject lock on this board"}</div>
                    )}
                  </div>
                </div>
                <RefSlot label="Pose" hint={plan.pose_ref && !beat.pose_media_id ? `wanted: ${plan.pose_ref}` : undefined} media={beat.pose_media_id ? media[beat.pose_media_id] : null} userId={userId} onChange={pick("pose_media_id")} disabled={!canEdit} compact />
                <RefSlot label="Setting" hint={plan.setting_ref && !beat.setting_media_id ? plan.setting_ref : undefined} media={beat.setting_media_id ? media[beat.setting_media_id] : null} userId={userId} onChange={pick("setting_media_id")} disabled={!canEdit} compact />
                {extras.map((id, i) => (
                  <RefSlot key={`${id}-${i}`} label={`Image ${fixedCount + i + 1}`} media={media[id] ?? null} userId={userId} onChange={setExtra(i)} disabled={!canEdit} compact />
                ))}
                {Array.from({ length: pendingExtras }, (_, k) => (
                  <RefSlot key={`pending-${k}`} label={`Image ${fixedCount + extras.length + k + 1}`} media={null} userId={userId} onChange={setExtra(extras.length + k)} disabled={!canEdit} compact />
                ))}
              </div>
              {canEdit && extras.length + pendingExtras < MAX_EXTRAS ? (
                <button type="button" onClick={() => setPendingExtras((n) => n + 1)} className="mt-2 flex items-center gap-1 text-[11px] text-gold hover:text-cream">
                  <Plus className="size-3" /> Add reference image
                </button>
              ) : null}
              <p className="mt-1 text-[10px] text-muted">Images are sent to the model in this order; refer to them in the prompt as &ldquo;image 1&rdquo;, &ldquo;image 2&rdquo;&hellip; counting only the filled slots.</p>
            </div>
          ) : (
            <p className="text-[11px] text-muted">A-roll: no visual laid on top; she says this line in the Avatar timeline. Switch to B-roll if it needs its own shot.</p>
          )}

          {broll ? (
            <div className="border-t border-hairline pt-3">
              <div className="mb-1 flex items-baseline justify-between">
                <label className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cream-2">
                  <Clapperboard className="size-3" /> Video prompt
                </label>
                <div className="flex items-center gap-3">
                  <button type="button" disabled={!canEdit || videoReprompting} onClick={() => setVideoRepromptOpen((v) => !v)} className="flex items-center gap-1 text-[10px] text-gold hover:text-cream disabled:opacity-50">
                    <Wand2 className="size-3" /> {(beat.video_prompt?.trim().length ?? 0) >= 200 ? "Reprompt" : "Write with Claude"}
                  </button>
                  <button type="button" onClick={() => setVideoPromptOpen((v) => !v)} className="text-[10px] text-muted hover:text-cream">
                    {videoPromptOpen ? "Collapse" : "Expand"}
                  </button>
                </div>
              </div>
              <Textarea
                value={beat.video_prompt ?? ""}
                onChange={(e) => onPatch({ video_prompt: e.target.value })}
                rows={videoPromptOpen ? 10 : 3}
                readOnly={!canEdit}
                placeholder="How the starter image should move. Press “Write with Claude” to draft it from the VO and image prompt."
                className={cn("font-sans text-[12px] leading-relaxed", videoReprompting && "opacity-60")}
              />
              {videoReprompting ? <LoadingBar /> : null}
              <DirectionBox
                open={videoRepromptOpen}
                busy={videoReprompting}
                placeholder={(beat.video_prompt?.trim().length ?? 0) >= 200 ? "e.g. slower, she looks over her shoulder at the end; no camera movement; make it longer and more detailed" : "Optional direction, or just press Reprompt to draft it from the VO and image prompt"}
                attachment={stillReady ? { url: generation!.result_url!, label: "Show Claude the starter image so the motion matches what's in frame" } : null}
                userId={userId}
                onClose={() => setVideoRepromptOpen(false)}
                onSubmit={submitVideoReprompt}
              />

              <div className="mt-2 flex flex-wrap items-start gap-x-3 gap-y-2">
                <div className="min-w-[280px] flex-1">
                  <label className="mb-1 block text-[10px] uppercase tracking-[0.08em] text-muted">Model</label>
                  <NativeSelect value={beat.video_model ?? ""} disabled={!canEdit} onChange={(e) => onPatch({ video_model: e.target.value || null, video_duration: null, video_resolution: null })} className="text-[12px]">
                    <option value="">Board default · {defaultVideoModel ? videoOptionLabel(defaultVideoModel, videoDefaults.duration, videoDefaults.resolution) : videoDefaults.model}</option>
                    {videoModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {videoOptionLabel(m, videoDuration, videoResolution)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                {durations.length ? (
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-[0.08em] text-muted">Length</label>
                    <Segmented size="sm" value={durations.includes(videoDuration) ? String(videoDuration) : String(videoModel.options.defaultDuration ?? durations[0])} options={durations.map((d) => ({ value: String(d), label: `${d}s` }))} onChange={(v) => canEdit && onPatch({ video_duration: Number(v) })} />
                  </div>
                ) : null}
                {resolutions ? (
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-[0.08em] text-muted">Quality</label>
                    <Segmented size="sm" value={videoResolution && resolutions.includes(videoResolution) ? videoResolution : (videoModel.options.defaultResolution ?? resolutions[0])} options={resolutions.map((r) => ({ value: r }))} onChange={(v) => canEdit && onPatch({ video_resolution: v })} />
                  </div>
                ) : null}
              </div>
              {thisClipCost != null ? (
                <p className="mt-1.5 text-[11px] text-muted">
                  This clip: about <span className="text-cream">{formatUsd(thisClipCost)}</span>
                  {thisClip?.duration ? ` · ${thisClip.duration}s` : ""}
                  {thisClip?.resolution ? ` at ${thisClip.resolution}` : ""} on {videoModel.tier ? `${videoModel.name} ${videoModel.tier}` : videoModel.name}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <div
            className={cn("relative aspect-[9/16] overflow-hidden rounded-[6px] bg-[#18223d]", ownDrag && "ring-2 ring-gold")}
            onDragOver={(e) => {
              if (!canEdit || !e.dataTransfer.types.includes("Files")) return;
              e.preventDefault();
              setOwnDrag(true);
            }}
            onDragLeave={() => setOwnDrag(false)}
            onDrop={(e) => {
              setOwnDrag(false);
              const f = Array.from(e.dataTransfer.files).find((x) => x.type.startsWith("image/"));
              if (!canEdit || !f) return;
              e.preventDefault();
              void applyOwnImage(f);
            }}
          >
            <Result gen={generation} generating={generating || ownBusy} kind="image" />
            {generation?.result_url && generation.status === "completed" ? (
              <a href={generation.result_url} target="_blank" rel="noopener" className="absolute right-1.5 top-1.5 rounded-full bg-navy/80 p-1.5 text-cream-2 hover:text-cream" title="Open full size">
                <ExternalLink className="size-3.5" />
              </a>
            ) : null}
          </div>
          <TakeNav takes={takes} current={generation?.id ?? null} onShow={onShowGeneration} onDelete={canEdit && !busy ? onDeleteTake : undefined} onThumbsDown={canEdit ? (id, tag, note) => onFeedback("image", id, tag, note) : undefined} onThumbsUp={canEdit ? (id, on) => onApprove("image", id, on) : undefined} approved={approved} label="take" />
          {broll ? (
            <Button id={`beat-${beat.id}-reroll`} className="scroll-mt-24" variant={generation?.status === "completed" ? "outline" : "gold"} size="sm" disabled={!canEdit || busy || !beat.image_prompt.trim()} onClick={onGenerate}>
              {busy ? <Loader2 className="animate-spin" /> : generation ? <RotateCw /> : <Sparkles />}
              {busy ? "Generating…" : generation ? "Re-roll" : "Generate"}
            </Button>
          ) : null}
          {canEdit ? (
            <div className="grid grid-cols-2 gap-1.5" title="Made the image somewhere else? Put it on this beat as the current take. You can also drop a file onto the frame above.">
              <Button variant="outline" size="sm" disabled={ownBusy || busy} onClick={() => ownFileRef.current?.click()}>
                {ownBusy ? <Loader2 className="animate-spin" /> : <Upload />} My image
              </Button>
              <Button variant="outline" size="sm" disabled={ownBusy || busy} onClick={() => setOwnPicker(true)}>
                <FolderOpen /> Library
              </Button>
              <input
                ref={ownFileRef}
                type="file"
                accept={ACCEPT.image}
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void applyOwnImage(f);
                  e.target.value = "";
                }}
              />
              <LibraryPicker type="image" open={ownPicker} onOpenChange={setOwnPicker} onPick={(m) => void applyOwnImage(m)} title="Use a library image as this beat's take" />
            </div>
          ) : null}
          {generation?.status === "completed" && generation.result_url ? (
            <Button variant="ghost" size="sm" onClick={() => downloadFile(generation.result_url!, `beat-${index + 1}.png`)}>
              <Download /> Download
            </Button>
          ) : null}
          {generation?.cost_usd != null ? <span className="text-center font-mono text-[10px] text-muted">{formatUsd(generation.cost_usd)}</span> : null}

          {broll ? (
            <>
              <div className="mt-2 flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cream-2">
                <Clapperboard className="size-3" /> Clip
              </div>
              <div className="relative aspect-[9/16] overflow-hidden rounded-[6px] bg-[#18223d]">
                <Result gen={videoGeneration} generating={animating} kind="video" />
                {videoGeneration?.result_url && videoGeneration.status === "completed" ? (
                  <a href={videoGeneration.result_url} target="_blank" rel="noopener" className="absolute right-1.5 top-1.5 rounded-full bg-navy/80 p-1.5 text-cream-2 hover:text-cream" title="Open full size">
                    <ExternalLink className="size-3.5" />
                  </a>
                ) : null}
              </div>
              <TakeNav takes={videoTakes} current={videoGeneration?.id ?? null} onShow={onShowVideoGeneration} onDelete={canEdit && !videoBusy ? onDeleteTake : undefined} onThumbsDown={canEdit ? (id, tag, note) => onFeedback("video", id, tag, note) : undefined} onThumbsUp={canEdit ? (id, on) => onApprove("video", id, on) : undefined} approved={approved} label="clip" />
              <Button
                variant={videoGeneration?.status === "completed" ? "outline" : "gold"}
                size="sm"
                disabled={!canEdit || videoBusy || !stillReady || !beat.video_prompt?.trim()}
                title={!stillReady ? "Generate a starter image first" : !beat.video_prompt?.trim() ? "Write a video prompt first" : undefined}
                id={`beat-${beat.id}-reanimate`}
                onClick={onAnimate}
              >
                {videoBusy ? <Loader2 className="animate-spin" /> : videoGeneration ? <RotateCw /> : <Clapperboard />}
                {videoBusy ? "Animating…" : videoGeneration ? "Re-animate" : "Animate"}
              </Button>
              {videoGeneration?.status === "completed" && videoGeneration.result_url ? (
                <Button variant="ghost" size="sm" onClick={() => downloadFile(videoGeneration.result_url!, `beat-${index + 1}.mp4`)}>
                  <Download /> Download
                </Button>
              ) : null}
              {videoGeneration?.status === "completed" ? (
                <div className="mt-1 space-y-1.5 rounded-[6px] border border-hairline bg-field/40 p-2" title="How this clip is laid over the A-roll in the finished ad">
                  <label className="flex items-center gap-2 text-[11px] text-cream-2">
                    <input type="checkbox" checked={beat.overlay_enabled !== false} disabled={!canEdit} onChange={(e) => onPatch({ overlay_enabled: e.target.checked })} className="accent-gold" />
                    Lay over the A-roll
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[10px] uppercase tracking-[0.08em] text-muted">
                      Start at (s)
                      <input type="number" min={0} step={0.5} value={beat.overlay_in ?? 0} disabled={!canEdit} onChange={(e) => onPatch({ overlay_in: Math.max(0, Number(e.target.value) || 0) })} className="mt-0.5 h-7 w-full rounded-[4px] border border-input-border bg-field px-1.5 font-mono text-[11px] text-cream" />
                    </label>
                    <label className="text-[10px] uppercase tracking-[0.08em] text-muted">
                      Show for (s)
                      <input type="number" min={0.5} step={0.5} placeholder="line" value={beat.overlay_max ?? ""} disabled={!canEdit} onChange={(e) => onPatch({ overlay_max: e.target.value === "" ? null : Math.max(0.5, Number(e.target.value) || 0.5) })} className="mt-0.5 h-7 w-full rounded-[4px] border border-input-border bg-field px-1.5 font-mono text-[11px] text-cream" />
                    </label>
                  </div>
                </div>
              ) : null}
              {videoGeneration?.cost_usd != null ? <span className="text-center font-mono text-[10px] text-muted">{formatUsd(videoGeneration.cost_usd)}</span> : null}
            </>
          ) : null}
        </div>
      </div>

      <SplitDialog open={splitOpen} onOpenChange={setSplitOpen} vo={beat.vo} onSplit={onSplit} />
    </article>
  );
}

/** Fetches one generation by id (for stepping through takes). */
export function fetchGeneration(id: string) {
  return api<ApiGeneration>(`/api/generate/${id}`);
}
