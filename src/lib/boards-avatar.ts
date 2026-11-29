import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { AVATAR_MODEL_IDS, AVATAR_SYLLABLES_PER_SECOND, avatarDurationFor, DEFAULT_AVATAR_MODEL, packParagraph, speechSeconds, wordCount } from "@/config/avatar";
import { getModel } from "@/config/models.config";
import { HttpError } from "@/lib/auth";
import { approvedExamplesBlock } from "@/lib/approved-examples";
import type { BrainOutput } from "@/lib/boards";
import { getSettings } from "@/lib/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { imageBlockFromUrl } from "@/lib/vision";
import type { AvatarChunk, Board, BoardWithBeats, Subject } from "@/lib/types";

/** The avatar model for a board, with a fallback for rows written before the avatar columns existed. */
export const avatarModelFor = (board: Pick<Board, "avatar_model">) => board.avatar_model || DEFAULT_AVATAR_MODEL;

/** The still every avatar clip is animated from: the board's avatar image, else the subject's base image. */
export function avatarStillUrl(full: Pick<BoardWithBeats, "avatar_media_id" | "media" | "subject">): string | null {
  const own = full.avatar_media_id ? full.media[full.avatar_media_id]?.url : null;
  return own ?? full.subject?.media?.url ?? null;
}

/** Effective clip settings for a chunk: its length override (else the shortest clip that fits), the board's model and quality. */
export function avatarSettingsFor(board: Board, chunk: Pick<AvatarChunk, "vo" | "duration" | "model">): { model: string; duration: number; resolution?: string } {
  // A chunk can carry its own model (picked on its card); anything unknown falls back to the board's.
  const modelId = chunk.model && (AVATAR_MODEL_IDS as readonly string[]).includes(chunk.model) && getModel(chunk.model) ? chunk.model : avatarModelFor(board);
  const o = getModel(modelId)?.options;
  const durations = o?.durations;
  let duration = chunk.duration && (!durations || durations.includes(chunk.duration)) ? chunk.duration : avatarDurationFor(chunk.vo, durations);
  if (durations && !durations.includes(duration)) duration = o?.defaultDuration ?? durations[0];
  let resolution = board.avatar_resolution ?? undefined;
  if (o?.resolutions) {
    if (!resolution || !o.resolutions.includes(resolution)) resolution = o.defaultResolution ?? o.resolutions[0];
  } else resolution = undefined;
  return { model: modelId, duration, resolution };
}

/** A prompt shorter than this is not a written talking-head prompt. */
export const MIN_AVATAR_PROMPT_CHARS = 200;
export const hasAvatarPrompt = (c: Pick<AvatarChunk, "video_prompt">) => (c.video_prompt?.trim().length ?? 0) >= MIN_AVATAR_PROMPT_CHARS;

export async function loadAvatarChunks(boardId: string): Promise<AvatarChunk[]> {
  const { data } = await createAdminClient().from("avatar_chunks").select("*").eq("board_id", boardId).order("position");
  return (data ?? []) as AvatarChunk[];
}

const anthropic = () => {
  if (!process.env.ANTHROPIC_API_KEY) throw new HttpError(503, "ANTHROPIC_API_KEY is not set — add it to the environment to use the avatar writer");
  return new Anthropic();
};

// ─── chunking ────────────────────────────────────────────────────────────────

/**
 * Cuts the WHOLE script into clip-sized chunks the avatar speaks in order, and replaces the board's chunk list.
 * Deterministic: paragraphs are packed sentence by sentence into as few clips as possible, using the calibrated
 * speaking pace (see config/avatar.ts), so a 9 s pair of lines becomes one 10 s clip, not two. Words are never
 * changed. Falls back to the storyboard beats' lines when the script box is empty.
 */
export async function chunkScript(board: Board, beatLines: string[]): Promise<{ chunks: AvatarChunk[]; usage: { input: number; output: number } }> {
  const model = getModel(avatarModelFor(board));
  const durations = model?.options.durations ?? [4, 6, 8, 10];

  const source = board.script.trim() || beatLines.map((l) => l.trim()).filter(Boolean).join("\n\n");
  if (!source) throw new HttpError(422, "Paste the script first");
  // Line and paragraph breaks in the script are layout, not pauses: the whole script is one stream of sentences,
  // packed into as few clips as will fit, so two short lines on separate lines still share one 10 s clip.
  const stream = source.replace(/\s+/g, " ").trim();
  const rows: Omit<AvatarChunk, "id" | "created_at">[] = [];
  for (const vo of packParagraph(stream, durations)) {
    rows.push({ board_id: board.id, position: rows.length, vo, duration: avatarDurationFor(vo, durations), video_prompt: null, generation_id: null, generation_ids: [] });
  }
  if (!rows.length) throw new HttpError(422, "Nothing to chunk");

  const admin = createAdminClient();
  const { error: delErr } = await admin.from("avatar_chunks").delete().eq("board_id", board.id);
  if (delErr) throw new HttpError(500, delErr.message);
  const { data, error } = await admin.from("avatar_chunks").insert(rows).select("*");
  if (error) throw new HttpError(500, error.message);
  await admin.from("boards").update({ updated_at: new Date().toISOString() }).eq("id", board.id);
  const chunks = ((data ?? []) as AvatarChunk[]).sort((a, b) => a.position - b.position);
  return { chunks, usage: { input: 0, output: 0 } };
}

// ─── prompt writing ──────────────────────────────────────────────────────────

/**
 * Pulls { id, prompt } pairs out of whatever shape the writer replied in. The asked-for shape is
 * {"beats":[{"id","video_prompt"}]}, but it sometimes answers with a bare array, one object per line, another list
 * name ("chunks", "prompts") or another prompt key, and none of those should cost the editor a failed run.
 */
function readAvatarReply(text: string): { id: string | null; prompt: string }[] {
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const candidates: unknown[] = [];
  const tryParse = (t: string) => {
    try {
      candidates.push(JSON.parse(t));
      return true;
    } catch {
      return false;
    }
  };
  const span = (open: string, close: string) => (body.indexOf(open) >= 0 && body.lastIndexOf(close) > body.indexOf(open) ? body.slice(body.indexOf(open), body.lastIndexOf(close) + 1) : "");
  const firstObj = body.indexOf("{");
  const firstArr = body.indexOf("[");
  const order = firstArr >= 0 && (firstObj < 0 || firstArr < firstObj) ? [span("[", "]"), span("{", "}")] : [span("{", "}"), span("[", "]")];
  if (!order.some((t) => t && tryParse(t))) {
    // One JSON object per line.
    for (const line of body.split(/\r?\n/)) {
      const t = line.trim().replace(/,$/, "");
      if (t.startsWith("{")) tryParse(t);
    }
  }
  const out: { id: string | null; prompt: string }[] = [];
  const take = (v: unknown, key?: string) => {
    if (typeof v === "string") {
      if (key && v.trim().length > 40) out.push({ id: key, prompt: v.trim() });
      return;
    }
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const prompt = [o.video_prompt, o.avatar_prompt, o.prompt, o.text].find((p): p is string => typeof p === "string" && p.trim().length > 0);
    if (prompt) {
      const id = [o.id, o.beat_id, o.chunk_id, key].find((x) => typeof x === "string" || typeof x === "number");
      out.push({ id: id == null ? null : String(id), prompt: prompt.trim() });
      return;
    }
    if (Array.isArray(v)) v.forEach((x) => take(x));
    else for (const [k, x] of Object.entries(o)) take(x, k);
  };
  candidates.forEach((c) => take(c));
  return out;
}

/**
 * Writes (or rewrites) the talking-head prompt for the given chunks in one Claude call, from the avatar still.
 * `direction`/`fresh` apply to every chunk in the batch (a single-chunk reprompt passes one chunk).
 */
export async function writeAvatarPrompts(
  board: Board,
  subject: Subject | null,
  allChunks: AvatarChunk[],
  targets: AvatarChunk[],
  avatarUrl: string,
  opts: { direction?: string; exampleUrls?: string[]; fresh?: boolean } = {},
): Promise<{ prompts: Record<string, string>; usage: { input: number; output: number }; failed: number }> {
  if (!targets.length) throw new HttpError(400, "No chunks to write prompts for");
  // Shared between several Claude calls running at once, so a long script finishes inside one request; each call
  // saves its own prompts, and every call still sees the neighbouring lines of its chunks.
  const groups: AvatarChunk[][] = [];
  for (let i = 0; i < targets.length; i += AVATAR_CHUNKS_PER_WRITER) groups.push(targets.slice(i, i + AVATAR_CHUNKS_PER_WRITER));
  const settled = await Promise.allSettled(groups.map((g) => writeAvatarBatch(board, subject, allChunks, g, avatarUrl, opts)));
  const prompts: Record<string, string> = {};
  const usage = { input: 0, output: 0 };
  let firstError: unknown = null;
  for (const r of settled) {
    if (r.status === "fulfilled") {
      Object.assign(prompts, r.value.prompts);
      usage.input += r.value.usage.input;
      usage.output += r.value.usage.output;
    } else firstError ??= r.reason;
  }
  if (!Object.keys(prompts).length) throw firstError ?? new HttpError(502, "Claude returned no avatar prompts");
  return { prompts, usage, failed: targets.length - Object.keys(prompts).length };
}

const AVATAR_CHUNKS_PER_WRITER = 5;

async function writeAvatarBatch(
  board: Board,
  subject: Subject | null,
  allChunks: AvatarChunk[],
  targets: AvatarChunk[],
  avatarUrl: string,
  opts: { direction?: string; exampleUrls?: string[]; fresh?: boolean } = {},
): Promise<{ prompts: Record<string, string>; usage: { input: number; output: number } }> {
  if (!targets.length) throw new HttpError(400, "No chunks to write prompts for");
  const settings = await getSettings();
  const brain = (board.brain_output ?? {}) as BrainOutput;
  const subjectLock = subject ? `${subject.name}: ${subject.base_prompt}`.trim() : brain.subject_lock || "(describe her from the still)";
  const model = getModel(avatarModelFor(board));
  const durations = model?.options.durations ?? [4, 6, 8, 10];

  const lines = targets.map((c) => {
    const k = allChunks.findIndex((x) => x.id === c.id);
    return JSON.stringify({
      id: c.id,
      vo: c.vo,
      words: wordCount(c.vo),
      speech_seconds_estimate: Math.round(speechSeconds(c.vo) * 10) / 10,
      duration_seconds: avatarSettingsFor(board, c).duration,
      previous_line: k > 0 ? allChunks[k - 1].vo : undefined,
      next_line: k >= 0 && k < allChunks.length - 1 ? allChunks[k + 1].vo : undefined,
      current_video_prompt: opts.fresh ? undefined : c.video_prompt || undefined,
      direction: opts.direction?.trim() || undefined,
      start_from_scratch: opts.fresh || undefined,
    });
  });
  const pronunciations = settings.board_pronunciations.trim() || "(none listed — still respell anything the voice is likely to get wrong)";
  const filled = settings.board_avatar_prompt
    .replace("{{SUBJECT_LOCK}}", subjectLock)
    .replace("{{DURATIONS}}", `${durations.join(", ")} (quick UGC pace: about ${AVATAR_SYLLABLES_PER_SECOND} syllables ≈ 3.9 words per second)`)
    .replace("{{BEATS}}", `\n${lines.join("\n")}`);
  // A custom template saved before the guide existed has no placeholder; append the block so the rule still applies.
  const system = filled.includes("{{PRONUNCIATIONS}}") ? filled.replace("{{PRONUNCIATIONS}}", `\n${pronunciations}`) : `${filled}\n\nPRONUNCIATIONS (respell these inside the quoted line so the voice says them right; CAPITALS = stressed syllable):\n${pronunciations}`;

  const content: Anthropic.ContentBlockParam[] = [];
  const still = await imageBlockFromUrl(avatarUrl);
  if (!still) throw new HttpError(502, "Couldn't load the avatar still to show Claude");
  content.push({ type: "text", text: "AVATAR STILL (the exact frame that gets animated):" }, still);
  let n = 0;
  for (const url of opts.exampleUrls ?? []) {
    const block = await imageBlockFromUrl(url);
    if (block) content.push({ type: "text", text: `EXAMPLE ${++n} from the editor (a look or energy to aim for; describe its qualities in words):` }, block);
  }
  content.push({ type: "text", text: "Produce the JSON for the BEATS." });

  const message = await anthropic()
    .messages.stream({ model: settings.board_brain_model, max_tokens: 64000, system: system + (await approvedExamplesBlock("chunk")), messages: [{ role: "user", content }] })
    .finalMessage();
  if (message.stop_reason === "refusal") throw new HttpError(502, "The brain declined these chunks");
  if (message.stop_reason === "max_tokens") throw new HttpError(502, "Too many chunks for one pass — try a smaller batch");
  const text = message.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("");
  const replies = readAvatarReply(text);
  const prompts: Record<string, string> = {};
  const wanted = new Set(targets.map((c) => c.id));
  for (const r of replies) if (r.id && wanted.has(r.id)) prompts[r.id] = r.prompt;
  // No usable ids (it numbered them, or left them out) but one prompt per chunk: they are in the order asked.
  if (!Object.keys(prompts).length && replies.length === targets.length) targets.forEach((c, i) => (prompts[c.id] = replies[i].prompt));
  if (!Object.keys(prompts).length) {
    console.error("avatar prompts: unreadable reply", JSON.stringify({ stop: message.stop_reason, chars: text.length, found: replies.length, head: text.slice(0, 600), tail: text.slice(-300) }));
    throw new HttpError(502, text.trim() ? `Claude replied, but not in a form the studio could read (${replies.length} prompts found for ${targets.length} chunks). Nothing was changed. Press Write avatar prompts again.` : "Claude returned an empty reply. Nothing was changed. Press Write avatar prompts again.", text.slice(0, 300));
  }

  const admin = createAdminClient();
  await Promise.all(Object.entries(prompts).map(([id, video_prompt]) => admin.from("avatar_chunks").update({ video_prompt }).eq("id", id)));
  await admin.from("boards").update({ updated_at: new Date().toISOString() }).eq("id", board.id);
  return { prompts, usage: { input: message.usage.input_tokens, output: message.usage.output_tokens } };
}
