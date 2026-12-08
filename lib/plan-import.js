// Importa la planificación que Claude deja en la "Bandeja de planificación" de Notion.
// Cada página de la bandeja trae un bloque de código JSON:
// { "items": [ { "id"?, "title", "format", "pillar", "stage", "recDate", "recTime", "date", "time",
//                "cta", "keyword", "notes", "scenes": [ { "voz","toma","k","ost","dur","st","mom","ord","rc" } ] } ] }
// - Con "id" de una pieza existente: actualiza solo los campos que vengan (las escenas se reemplazan).
// - Sin "id" (o con uno nuevo): crea la pieza.
// - "delete": ["id", ...] borra esas piezas de la app (y su copia en Notion).
import crypto from "node:crypto";
import { sb } from "./core.js";
import { notion, notionEnabled, removeItem } from "./notion-mirror.js";
import { STATES, CHECK, derive } from "./scenes.js";

const INBOX = () => process.env.NOTION_PLAN_DB || "4308c88fe427819ea5e1c5821299a457";
const FIELDS = ["title", "format", "pillar", "stage", "recDate", "recTime", "date", "time", "cta", "keyword", "notes", "platforms"];
const SCENE_FIELDS = ["voz", "toma", "k", "ost", "dur", "st", "mom", "ord", "rc"];
const uid = () => Date.now().toString(36) + crypto.randomBytes(4).toString("hex").slice(0, 5);

const plain = (rich) => (rich || []).map((t) => t.plain_text).join("");

async function pageJSON(pageId) {
  let text = "", cursor;
  do {
    const j = await notion(`/blocks/${pageId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`);
    for (const b of j.results) if (b.type === "code") text += plain(b.code.rich_text);
    cursor = j.has_more ? j.next_cursor : null;
  } while (cursor);
  if (!text.trim()) throw new Error("La página no trae un bloque de código con el JSON");
  return JSON.parse(text);
}

function cleanScene(x) {
  const s = {};
  for (const k of SCENE_FIELDS) if (x[k] !== undefined && x[k] !== null) s[k] = x[k];
  s.voz = String(s.voz || ""); s.toma = String(s.toma || ""); s.ost = String(s.ost || "");
  s.k = s.k || "A-roll"; s.dur = +s.dur || 5;
  s.st = STATES.includes(s.st) ? s.st : "pendiente";
  s.d = s.st === "grabada" || s.st === "falta_voz";
  return s;
}

async function applyItem(raw, existing) {
  const old = raw.id ? existing.get(raw.id) : null;
  const base = old ? { ...old } : {
    id: raw.id || uid(), title: "", format: "reel", platforms: ["ig", "fb"], pillar: "Autoridad", stage: "grabar",
    date: "", time: "", hook: "", script: "", cta: "", keyword: "", notes: "", metrics: {}, createdAt: Date.now(),
  };
  for (const k of FIELDS) if (raw[k] !== undefined) base[k] = raw[k];
  if (!base.checklist) base.checklist = (CHECK[base.format] || CHECK.reel).map((t) => ({ t, d: false }));
  if (Array.isArray(raw.scenes)) { base.scenes = raw.scenes.map(cleanScene); derive(base); }
  base.updatedAt = Date.now();
  const { id, ...data } = base;
  const { error } = await sb().from("items").upsert({ id, data, updated_at: new Date().toISOString() });
  if (error) throw error;
  existing.set(id, base);
  return old ? "updated" : "created";
}

export async function importPlans() {
  if (!notionEnabled()) return { skipped: true };
  const q = await notion(`/databases/${INBOX()}/query`, "POST", { filter: { property: "Estado", select: { equals: "Nuevo" } }, page_size: 20 });
  if (!q.results.length) return { plans: 0 };
  const { data, error } = await sb().from("items").select("id,data").limit(5000);
  if (error) throw error;
  const existing = new Map(data.map((r) => [r.id, { ...r.data, id: r.id }]));
  const out = [];
  for (const page of q.results) {
    try {
      const plan = await pageJSON(page.id);
      if (!Array.isArray(plan.items) && !Array.isArray(plan.delete)) throw new Error("El JSON no trae \"items\" ni \"delete\"");
      let created = 0, updated = 0, deleted = 0;
      for (const it of plan.items || []) (await applyItem(it, existing)) === "created" ? created++ : updated++;
      for (const id of plan.delete || []) {
        if (typeof id !== "string" || !existing.has(id)) continue;
        const { error } = await sb().from("items").delete().eq("id", id);
        if (error) throw error;
        existing.delete(id); deleted++;
        await removeItem(id).catch((e) => console.error("notion", e.message));
      }
      const msg = `${created} nuevas · ${updated} actualizadas · ${deleted} borradas · ${new Date().toISOString()}`;
      await notion(`/pages/${page.id}`, "PATCH", { properties: { Estado: { select: { name: "Importado" } }, Resultado: { rich_text: [{ type: "text", text: { content: msg } }] } } });
      out.push({ page: page.id, created, updated, deleted });
    } catch (e) {
      await notion(`/pages/${page.id}`, "PATCH", { properties: { Estado: { select: { name: "Error" } }, Resultado: { rich_text: [{ type: "text", text: { content: String(e.message).slice(0, 1900) } }] } } }).catch(() => {});
      out.push({ page: page.id, error: e.message });
    }
  }
  return { plans: out.length, out };
}
