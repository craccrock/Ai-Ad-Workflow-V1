// Dumps every board and everything written on it (beats, prompts, avatar chunks, subjects, settings, the learning log,
// library rows and generation records) to one dated JSON file outside the app, as a restore point.
// It copies database rows only: image and video files stay in Supabase storage.
//
//   node scripts/backup-boards.mjs [output-folder]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const env = {};
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].replace(/^"|"$/g, "");
}
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env.local");
const headers = { apikey: key, Authorization: `Bearer ${key}` };

async function table(name, order = "created_at") {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${url}/rest/v1/${name}?select=*&order=${order}.asc`, { headers: { ...headers, Range: `${from}-${from + 999}` } });
    if (!res.ok) throw new Error(`${name}: ${res.status} ${await res.text()}`);
    const page = await res.json();
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

const out = { taken_at: new Date().toISOString(), project: url, tables: {} };
for (const [name, order] of [
  ["boards", "created_at"],
  ["beats", "created_at"],
  ["avatar_chunks", "created_at"],
  ["subjects", "created_at"],
  ["app_settings", "key"],
  ["learning_events", "created_at"],
  ["media", "created_at"],
  ["generations", "created_at"],
  ["profiles", "created_at"],
]) {
  out.tables[name] = await table(name, order);
  console.log(`${name}: ${out.tables[name].length} rows`);
}

const dir = process.argv[2] || path.resolve("..", "backups");
mkdirSync(dir, { recursive: true });
const file = path.join(dir, `gen-studio-${out.taken_at.slice(0, 16).replace(/[:T]/g, "-")}.json`);
writeFileSync(file, JSON.stringify(out));
console.log(`saved ${file} (${(JSON.stringify(out).length / 1048576).toFixed(1)} MB)`);
