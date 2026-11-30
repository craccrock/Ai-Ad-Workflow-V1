-- Library collections: one per product or ad angle (e.g. "Blepharitis"), so a board only pulls references made for it.
alter table public.media add column if not exists collection text;
alter table public.boards add column if not exists collection text;
create index if not exists media_collection_idx on public.media (collection) where collection is not null;

-- Everything in the library so far was made for the seborrheic keratosis ads.
update public.media set collection = 'Seborrheic keratosis' where folder is not null and collection is null;
update public.boards set collection = 'Blepharitis' where collection is null and title ilike '%blepharitis%';
update public.boards set collection = 'Seborrheic keratosis' where collection is null;
