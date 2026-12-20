"use client";

import { Clapperboard, Download, ExternalLink, Loader2, RotateCw, Wand2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NativeSelect, Textarea } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { avatarDurationFor, lineTooLong, speechSeconds, wordCount } from "@/config/avatar";
import type { LearningTag } from "@/config/learning-tags";
import type { ModelConfig } from "@/config/models.config";
import { downloadFile, type ApiGeneration } from "@/lib/client-api";
import type { AvatarChunk } from "@/lib/types";
import { cn, formatUsd } from "@/lib/utils";
import { DirectionBox, Result, TakeNav, type ExampleImage } from "./beat-card";
import { jumpToast } from "./jump-toast";

/** An avatar prompt shorter than this is not a written prompt yet (mirrors lib/boards-avatar). */
export const MIN_AVATAR_PROMPT_CHARS = 200;

export type ChunkPatch = Partial<Pick<AvatarChunk, "vo" | "duration" | "video_prompt" | "model">>;

/**
 * One chunk of the script in the Avatar tab: the line she speaks, the clip length, the talking-head prompt,
 * and the clip. Every clip is animated from the board's avatar still, so there is no image here.
 */
export function AvatarCard({
  chunk,
  index,
  model,
  boardModel,
  models,
  clipCost,
  generation,
  animating,
  avatarReady,
  userId,
  canEdit,
  onPatch,
  onAnimate,
  onReprompt,
  onShowGeneration,
  onDeleteTake,
  onFeedback,
  onApprove,
  approved,
}: {
  chunk: AvatarChunk;
  index: number;
  /** The model this chunk runs on: its own pick, else the board's. */
  model: ModelConfig;
  boardModel: ModelConfig;
  /** Avatar models the picker offers. */
  models: ModelConfig[];
  /** What a clip of this length costs on a given model at the board's quality, or null when unknown. */
  clipCost: (model: ModelConfig, duration: number) => number | null;
  generation: ApiGeneration | null;
  animating: boolean;
  avatarReady: boolean;
  userId: string;
  canEdit: boolean;
  onPatch: (patch: ChunkPatch) => void;
  onAnimate: () => void;
  onReprompt: (direction: string, exampleUrls: string[], fresh: boolean) => Promise<void>;
  onShowGeneration: (id: string) => void;
  onDeleteTake: (id: string) => Promise<void>;
  onFeedback: (id: string, tag: LearningTag, note: string) => Promise<void>;
  onApprove: (id: string, on: boolean) => Promise<void>;
  approved: Set<string>;
}) {
  const [repromptOpen, setRepromptOpen] = useState(false);
  const [reprompting, setReprompting] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);

  const durations = model.options.durations ?? [];
  const words = wordCount(chunk.vo);
  const seconds = speechSeconds(chunk.vo);
  const suggested = avatarDurationFor(chunk.vo, durations);
  const duration = chunk.duration && durations.includes(chunk.duration) ? chunk.duration : suggested;
  const tooLong = lineTooLong(chunk.vo, durations);
  const hasPrompt = (chunk.video_prompt?.trim().length ?? 0) >= MIN_AVATAR_PROMPT_CHARS;
  const busy = animating || generation?.status === "queued" || generation?.status === "processing";
  const takes = chunk.generation_ids ?? [];
  const nameOf = (m: ModelConfig) => (m.tier ? `${m.name} ${m.tier}` : m.name);
  /** Picker label: the model, the lengths it offers, and what this chunk's clip would cost on it. */
  const optionLabel = (m: ModelConfig) => {
    const ds = m.options.durations ?? [];
    const d = chunk.duration && ds.includes(chunk.duration) ? chunk.duration : avatarDurationFor(chunk.vo, ds);
    const cost = clipCost(m, d);
    const range = ds.length > 5 ? `${Math.min(...ds)}–${Math.max(...ds)}s` : ds.map((x) => `${x}s`).join("/");
    return `${nameOf(m)} · ${range}${cost != null ? ` · ${formatUsd(cost)} for ${d}s` : ""}`;
  };
  const thisCost = clipCost(model, duration);

  async function submitReprompt(direction: string, _attach: boolean, examples: ExampleImage[], _addToRefs: boolean, fresh: boolean) {
    setReprompting(true);
    try {
      await onReprompt(direction, examples.map((e) => e.url), fresh);
      setRepromptOpen(false);
      setPromptOpen(true);
      jumpToast("Avatar prompt ready!", { elementId: `chunk-${chunk.id}-reroll`, where: `chunk ${index + 1}` });
    } catch (e) {
      toast.error("Reprompt failed", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setReprompting(false);
    }
  }

  return (
    <article className="rounded-[8px] border border-hairline bg-surface" id={`chunk-${chunk.id}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
        <span className="font-mono text-xs text-muted">#{index + 1}</span>
        <span className="truncate text-[12px] text-cream-2">{chunk.vo.length > 90 ? `${chunk.vo.slice(0, 90)}…` : chunk.vo}</span>
        <span className={cn("ml-auto shrink-0 font-mono text-[11px]", tooLong ? "text-danger" : "text-muted")} title={tooLong ? "Too long to say inside the longest clip — move some words to the next chunk" : `${words} words, about ${seconds.toFixed(1)}s to say at quick UGC pace`}>
          {words} words · ~{seconds.toFixed(1)}s to say · {duration}s clip
        </span>
      </div>

      <div className="grid gap-4 p-3 md:grid-cols-[1fr_200px]">
        <div className="min-w-0 space-y-3">
          <div>
            <label className="mb-1 block text-[10px] font-medium uppercase tracking-[0.08em] text-cream-2">Line she speaks</label>
            <Textarea value={chunk.vo} readOnly={!canEdit} onChange={(e) => onPatch({ vo: e.target.value })} rows={2} className="font-sans text-[13px]" />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="text-[10px] uppercase tracking-[0.08em] text-muted">Model</label>
            <NativeSelect value={chunk.model ?? ""} disabled={!canEdit} onChange={(e) => onPatch({ model: e.target.value || null })} className="w-auto min-w-[320px] max-w-full flex-1 text-[12px]" title="The avatar model for this chunk only. Pick a different one when the line needs a length the board's model doesn't offer.">
              <option value="">Board default · {optionLabel(boardModel)}</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {optionLabel(m)}
                </option>
              ))}
            </NativeSelect>
            {thisCost != null ? <span className="text-[11px] text-muted">this clip: about <span className="text-cream">{formatUsd(thisCost)}</span></span> : null}
          </div>

          {durations.length ? (
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-[10px] uppercase tracking-[0.08em] text-muted">Clip length</label>
              <Segmented size="sm" value={String(duration)} options={durations.map((d) => ({ value: String(d), label: `${d}s` }))} onChange={(v) => canEdit && onPatch({ duration: Number(v) })} />
              {chunk.duration && chunk.duration !== suggested ? (
                <button type="button" className="text-[11px] text-gold hover:text-cream" onClick={() => onPatch({ duration: null })}>
                  Use suggested ({suggested}s)
                </button>
              ) : (
                <span className="text-[11px] text-muted">from the speaking time</span>
              )}
            </div>
          ) : null}

          <div className="border-t border-hairline pt-3">
            <div className="mb-1 flex items-baseline justify-between">
              <label className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-cream-2">
                <Clapperboard className="size-3" /> Avatar prompt
              </label>
              <div className="flex items-center gap-3">
                {canEdit ? (
                  <button type="button" disabled={reprompting || !avatarReady} title={!avatarReady ? "Add an avatar still first" : undefined} onClick={() => setRepromptOpen((o) => !o)} className="flex items-center gap-1 text-[11px] text-gold hover:text-cream disabled:opacity-50">
                    {reprompting ? <Loader2 className="size-3 animate-spin" /> : <Wand2 className="size-3" />} {hasPrompt ? "Reprompt" : "Write with Claude"}
                  </button>
                ) : null}
                {chunk.video_prompt ? (
                  <button type="button" onClick={() => setPromptOpen((o) => !o)} className="text-[11px] text-cream-2 hover:text-cream">
                    {promptOpen ? "Collapse" : "Expand"}
                  </button>
                ) : null}
              </div>
            </div>
            {reprompting ? (
              <div className="mb-2 h-1 overflow-hidden rounded-full bg-white/10">
                <div className="h-full w-1/3 rounded-full bg-gold/80 animate-reprompt" />
              </div>
            ) : null}
            <Textarea
              value={chunk.video_prompt ?? ""}
              readOnly={!canEdit}
              onChange={(e) => onPatch({ video_prompt: e.target.value })}
              rows={promptOpen ? 16 : 4}
              className="font-sans text-[12px] leading-relaxed"
              placeholder={hasPrompt ? undefined : "Press “Write with Claude” (or “Write avatar prompts” above) to draft the talking-head prompt for this line from the avatar still."}
            />
            <DirectionBox
              open={repromptOpen}
              busy={reprompting}
              userId={userId}
              placeholder="e.g. make her count the weeks on her fingers · softer, more vulnerable delivery · end on a small knowing smile"
              attachment={null}
              onClose={() => setRepromptOpen(false)}
              onSubmit={submitReprompt}
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="relative aspect-[9/16] overflow-hidden rounded-[6px] bg-[#18223d]">
            <Result gen={generation} generating={animating} kind="video" />
            {generation?.result_url && generation.status === "completed" ? (
              <a href={generation.result_url} target="_blank" rel="noopener" className="absolute right-1.5 top-1.5 rounded-full bg-navy/80 p-1.5 text-cream-2 hover:text-cream" title="Open full size">
                <ExternalLink className="size-3.5" />
              </a>
            ) : null}
          </div>
          <TakeNav takes={takes} current={generation?.id ?? null} onShow={onShowGeneration} onDelete={canEdit && !busy ? onDeleteTake : undefined} onThumbsDown={canEdit ? onFeedback : undefined} onThumbsUp={canEdit ? onApprove : undefined} approved={approved} label="clip" />
          <Button
            variant={generation?.status === "completed" ? "outline" : "gold"}
            size="sm"
            disabled={!canEdit || busy || !avatarReady || !hasPrompt || tooLong}
            title={!avatarReady ? "Add an avatar still first" : !hasPrompt ? "Write the avatar prompt first" : tooLong ? "Line too long for one clip" : undefined}
            id={`chunk-${chunk.id}-reroll`}
            onClick={onAnimate}
          >
            {busy ? <Loader2 className="animate-spin" /> : generation ? <RotateCw /> : <Clapperboard />}
            {busy ? "Generating…" : generation ? "Re-roll clip" : "Generate clip"}
          </Button>
          {generation?.status === "completed" && generation.result_url ? (
            <Button variant="ghost" size="sm" onClick={() => downloadFile(generation.result_url!, `avatar-${String(index + 1).padStart(2, "0")}.mp4`)}>
              <Download /> Download
            </Button>
          ) : null}
          {generation?.cost_usd != null ? <span className="text-center font-mono text-[10px] text-muted">{formatUsd(generation.cost_usd)}</span> : null}
        </div>
      </div>
    </article>
  );
}
