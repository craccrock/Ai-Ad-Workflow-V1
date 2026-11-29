-- Per-chunk avatar model: null = use the board's avatar model.
alter table public.avatar_chunks add column if not exists model text;
