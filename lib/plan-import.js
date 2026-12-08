// Importa la planificación que Claude deja en la "Bandeja de planificación" de Notion.
// Cada página de la bandeja trae un bloque de código JSON:
// { "items": [ { "id"?, "title", "format", "pillar", "stage", "recDate", "recTime", "date", "time",
//                "cta", "keyword", "notes", "scenes": [ { "voz","toma","k","ost","dur","st","mom","ord","rc" } ] } ] }
// - Con "id" de una pieza existente: actualiza solo los campos que vengan (las escenas se reemplazan).
// - Sin "id" (o con uno nuevo): crea la pieza.
// - "delete": ["id", ...] borra esas piezas de la app (y su copia en Notion).
// - "schedule": { "date": "AAAA-MM-DD", "shots": [ { "id", "i", "toma", "mom", "ord" } ] }
//     arma el plan de grabación del día: marca qué tomas pendientes se graban esa fecha
//     (borra el plan anterior de todas las piezas en Grabar). No cambia guiones.
import crypto from "node:crypto";
import { sb } from "./core.js";
import { notion, notionEnabled, removeItem } from "./notion-mirror.js";
import { STATES, CHECK, derive, stOf, hasWork } from "./scenes.js";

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
  autoStage(base);
  base.updatedAt = Date.now();
  const { id, ...data } = base;
  const { error } = await sb().from("items").upsert({ id, data, updated_at: new Date().toISOString() });
  if (error) throw error;
  existing.set(id, base);
  return old ? "updated" : "created";
}

// Un reel en Grabar con todas sus tomas grabadas pasa solo a Editar
function autoStage(it) {
  const w = (it.scenes || []).filter(hasWork);
  if (it.stage === "grabar" && w.length && w.every((x) => stOf(x) === "grabada")) it.stage = "editar";
}

async function save(it) {
  it.updatedAt = Date.now();
  const { id, ...data } = it;
  const { error } = await sb().from("items").upsert({ id, data, updated_at: new Date().toISOString() });
  if (error) throw error;
}

const todayMty = () => new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
const shortDay = (d) => { const [y, m, dd] = d.split("-").map(Number); return `${dd}/${m}`; };
const CARRY = "0 · Quedó pendiente";

// Pasa a `date` las tomas planeadas para un día anterior que no se grabaron.
// Las que ya se grabaron dejan de estar en el plan.
function carryOver(it, date) {
  if (it.stage !== "grabar" || !Array.isArray(it.scenes)) return false;
  // cada escena puede tener su propia fecha (rd); si no, usa la de la pieza
  const late = (x) => x.mom && (x.rd || it.recDate) && (x.rd || it.recDate) < date;
  if (!it.scenes.some(late)) return false;
  let changed = false, n = 0;
  it.scenes = it.scenes.map((x) => {
    if (!late(x)) return x;
    changed = true;
    const from = x.rd || it.recDate;
    if (stOf(x) === "grabada") { const { mom, ord, ...y } = x; return y; }
    return { ...x, mom: x.mom.startsWith(CARRY) ? x.mom : `${CARRY} del ${shortDay(from)}`, ord: 10 + n++, ...(x.rd ? { rd: date } : {}) };
  });
  if (n && it.recDate && it.recDate < date) it.recDate = date;
  return changed;
}

// Corre en cada sincronización (cada 15 min): lo no grabado de días pasados pasa a hoy
export async function rolloverPlans() {
  const today = todayMty();
  const { data, error } = await sb().from("items").select("id,data").limit(5000);
  if (error) throw error;
  let moved = 0;
  for (const r of data) {
    const it = { ...r.data, id: r.id };
    if (carryOver(it, today)) { await save(it); moved++; }
  }
  return { moved };
}

const norm = (t) => String(t || "").trim().toLowerCase();
async function applySchedule(sch, existing) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sch?.date || "")) throw new Error("schedule.date debe ser AAAA-MM-DD");
  const shots = Array.isArray(sch.shots) ? sch.shots : [];
  const touched = new Set();
  // 1) lo que no se grabó del plan anterior pasa a esta fecha ("Quedó pendiente");
  //    lo que ya se grabó sale del plan
  for (const it of existing.values()) if (carryOver(it, sch.date)) touched.add(it.id);
  // 1b) "drop": tomas que NO se pasan a esta fecha
  for (const d of Array.isArray(sch.drop) ? sch.drop : []) {
    const it = existing.get(d.id);
    if (!it || !Array.isArray(it.scenes)) continue;
    const k = Number.isInteger(d.i) && it.scenes[d.i] ? d.i : it.scenes.findIndex((x) => norm(x.toma) === norm(d.toma) && x.mom);
    if (k >= 0 && it.scenes[k].mom) { const { mom, ord, rd, ...y } = it.scenes[k]; it.scenes[k] = y; touched.add(it.id); }
  }
  // 2) marca las tomas elegidas
  let ok = 0; const miss = [];
  for (const sh of shots) {
    const it = existing.get(sh.id);
    if (!it || !Array.isArray(it.scenes)) { miss.push(sh.toma || sh.id); continue; }
    let k = Number.isInteger(sh.i) && it.scenes[sh.i] && (!sh.toma || norm(it.scenes[sh.i].toma) === norm(sh.toma)) ? sh.i : -1;
    if (k < 0 && sh.toma) k = it.scenes.findIndex((x) => norm(x.toma) === norm(sh.toma) && stOf(x) !== "grabada");
    if (k < 0) { miss.push(sh.toma || `${sh.id}#${sh.i}`); continue; }
    it.scenes[k] = { ...it.scenes[k], mom: String(sh.mom || "Mañana"), ord: +sh.ord || 500 + ok, rd: sch.date };
    if (it.stage === "idea" || it.stage === "guion") it.stage = "grabar";
    it.recDate = sch.date; touched.add(it.id); ok++;
  }
  for (const id of touched) await save(existing.get(id));
  return { scheduled: ok, missing: miss };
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
      if (!Array.isArray(plan.items) && !Array.isArray(plan.delete) && !plan.schedule) throw new Error("El JSON no trae \"items\", \"delete\" ni \"schedule\"");
      let created = 0, updated = 0, deleted = 0;
      for (const it of plan.items || []) (await applyItem(it, existing)) === "created" ? created++ : updated++;
      for (const id of plan.delete || []) {
        if (typeof id !== "string" || !existing.has(id)) continue;
        const { error } = await sb().from("items").delete().eq("id", id);
        if (error) throw error;
        existing.delete(id); deleted++;
        await removeItem(id).catch((e) => console.error("notion", e.message));
      }
      let scheduled = 0, missing = [];
      if (plan.schedule) ({ scheduled, missing } = await applySchedule(plan.schedule, existing));
      const msg = `${scheduled ? `${scheduled} tomas para grabar el ${plan.schedule.date} · ` : ""}${created} nuevas · ${updated} actualizadas · ${deleted} borradas${missing.length ? ` · NO encontradas: ${missing.join(" | ")}` : ""} · ${new Date().toISOString()}`;
      await notion(`/pages/${page.id}`, "PATCH", { properties: { Estado: { select: { name: "Importado" } }, Resultado: { rich_text: [{ type: "text", text: { content: msg } }] } } });
      out.push({ page: page.id, created, updated, deleted, scheduled, missing });
    } catch (e) {
      await notion(`/pages/${page.id}`, "PATCH", { properties: { Estado: { select: { name: "Error" } }, Resultado: { rich_text: [{ type: "text", text: { content: String(e.message).slice(0, 1900) } }] } } }).catch(() => {});
      out.push({ page: page.id, error: e.message });
    }
  }
  return { plans: out.length, out };
}
