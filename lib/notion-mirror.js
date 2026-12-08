// Espejo de solo lectura de las piezas de contenido en una base de Notion.
// La app sigue siendo la fuente de verdad; Notion solo recibe una copia para que
// el asistente diario (Claude) pueda leer guiones y qué falta grabar.
// Variables en Vercel: NOTION_TOKEN y NOTION_CONTENT_DB. Si faltan, no hace nada.
import { sb } from "./core.js";
import { stOf, hasWork, ST_ICON, pendingOf } from "./scenes.js";

const API = "https://api.notion.com/v1";
const VERSION = "2022-06-28";
const TZ = "-06:00"; // Monterrey (sin horario de verano)

const STAGES = { idea: "Idea", guion: "Guion", grabar: "Grabar", editar: "Editar", listo: "Listo / programado", publicado: "Publicado" };
const FORMATS = { reel: "Reel", carrusel: "Carrusel", post: "Post", story: "Story" };
const NETS = { ig: "Instagram", fb: "Facebook", tiktok: "TikTok", yt: "YouTube" };
const PILLARS = ["Autoridad", "Autenticidad", "Crecimiento", "Creencia"];

export const notionEnabled = () => !!(process.env.NOTION_TOKEN && process.env.NOTION_CONTENT_DB);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function notion(path, method = "GET", body) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(API + path, {
      method,
      headers: {
        Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
        "Notion-Version": VERSION,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429) { await sleep(1000 * (Number(r.headers.get("retry-after")) || 1)); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Notion ${r.status}: ${j.message || "error"}`);
    return j;
  }
  throw new Error("Notion: demasiadas solicitudes");
}

// Notion acepta máx. 2000 caracteres por bloque de texto y 100 bloques por propiedad
function rt(text) {
  const s = String(text || "").trim();
  if (!s) return { rich_text: [] };
  const parts = [];
  for (let i = 0; i < s.length && parts.length < 100; i += 2000) parts.push({ type: "text", text: { content: s.slice(i, i + 2000) } });
  return { rich_text: parts };
}
const sel = (name) => ({ select: name ? { name } : null });
function dateProp(day, time) {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return { date: null };
  return { date: { start: /^\d{2}:\d{2}$/.test(time || "") ? `${day}T${time}:00${TZ}` : day } };
}

function scriptText(i) {
  if (i.script) return i.script;
  return (i.scenes || []).map((s, n) => (s.voz ? `${n + 1}. ${s.voz}` : "")).filter(Boolean).join("\n");
}
function shotsText(i) {
  const lines = (i.scenes || [])
    .filter((s) => s.toma)
    .map((s, n) => `${ST_ICON[stOf(s)]} ${n + 1}. [${s.k || "A-roll"}${s.dur ? ` · ${s.dur}s` : ""}]${s.mom ? ` (${s.mom})` : ""}${s.rd ? ` 🎥${s.rd}` : ""} ${s.toma}${s.ost ? ` — texto: ${s.ost}` : ""}`);
  if (!lines.length) (i.shots || []).forEach((sh) => lines.push(`${sh.d ? "✓" : "○"} [${sh.k || "A-roll"}] ${sh.t}`));
  return lines.join("\n");
}

/* ---------- una fila por reel en "Pendientes Mediatto" ---------- */
const PEND_DB = () => process.env.NOTION_PENDIENTES_DB || "4308c88fe42781449469fac470a89731";
const addDays = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const todayMty = () => new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);

// Qué pendiente le toca a cada reel según su etapa
function pendingSpec(item) {
  const t = String(item.title || "Sin título").slice(0, 170);
  const st = item.stage;
  if (st === "idea") return { title: `Hacer guion: ${t}`, done: false, notes: "" };
  if (st === "guion") return { title: `Terminar guion: ${t}`, done: false, notes: "" };
  if (st === "editar") return { title: `Editar: ${t}`, done: false, notes: "" };
  if (st === "grabar") {
    const p = pendingOf(item);
    const parts = [];
    if (p.pendiente) parts.push(`${p.pendiente} toma${p.pendiente > 1 ? "s" : ""}`);
    if (p.falta_voz) parts.push(`${p.falta_voz} voz${p.falta_voz > 1 ? "es" : ""}`);
    if (p.otro_panel) parts.push(`${p.otro_panel} en otro panel`);
    if (p.otro_dia) parts.push(`${p.otro_dia} otro día`);
    const list = p.scenes.filter((s) => stOf(s) !== "grabada")
      .map((s) => `${ST_ICON[stOf(s)]} ${stOf(s) === "falta_voz" ? `Voz: "${s.voz}"` : s.toma || s.voz}`).join("\n");
    return { title: `Grabar: ${t}`, done: p.scenes.length > 0 && p.total === 0, notes: parts.length ? `Faltan: ${parts.join(" · ")}\n${list}` : "" };
  }
  return { title: `Grabar: ${t}`, done: true, notes: "" }; // listo / publicado
}

async function upsertPending(item, known) {
  const spec = pendingSpec(item);
  let pageId = known?.pageId;
  if (known === undefined) {
    const found = await notion(`/databases/${PEND_DB()}/query`, "POST", { filter: { property: "ID app", rich_text: { equals: item.id } }, page_size: 1 });
    pageId = found.results[0]?.id;
  }
  if (!pageId && spec.done) return false; // nada que anotar
  const soon = item.date && item.date <= addDays(todayMty(), 2) && !spec.done;
  const props = {
    "Pendiente": { title: [{ type: "text", text: { content: spec.title } }] },
    "ID app": rt(item.id),
    "Estado": { status: { name: spec.done ? "Hecho" : "Por hacer" } },
    "Tipo": sel("Contenido"),
    "Prioridad": sel(soon ? "Alta" : "Media"),
    "Fecha": dateProp(item.stage === "grabar" ? item.recDate : item.date, ""),
    "Proyecto/Cliente": rt("App de marketing"),
    "Notas": rt(spec.done ? "Listo" : `${spec.notes}${item.date ? `${spec.notes ? "\n" : ""}Se publica ${item.date}` : ""}`),
  };
  if (pageId) await notion(`/pages/${pageId}`, "PATCH", { properties: props });
  else await notion(`/pages`, "POST", { parent: { database_id: PEND_DB() }, properties: props });
  return true;
}

async function listPendingRows() {
  const map = new Map();
  let cursor;
  do {
    const j = await notion(`/databases/${PEND_DB()}/query`, "POST", { filter: { property: "ID app", rich_text: { is_not_empty: true } }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    for (const p of j.results) {
      const id = p.properties["ID app"]?.rich_text?.map((t) => t.plain_text).join("") || "";
      if (id) map.set(id, { pageId: p.id, title: p.properties["Pendiente"]?.title?.map((t) => t.plain_text).join("") || "", done: p.properties["Estado"]?.status?.name === "Hecho" });
    }
    cursor = j.has_more ? j.next_cursor : null;
  } while (cursor);
  return map;
}

async function findPage(id) {
  const db = process.env.NOTION_CONTENT_DB;
  const j = await notion(`/databases/${db}/query`, "POST", { filter: { property: "ID app", rich_text: { equals: id } }, page_size: 1 });
  return j.results[0]?.id || null;
}

async function listPages() {
  const db = process.env.NOTION_CONTENT_DB;
  const map = new Map();
  let cursor;
  do {
    const j = await notion(`/databases/${db}/query`, "POST", { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    for (const p of j.results) {
      const id = p.properties["ID app"]?.rich_text?.map((t) => t.plain_text).join("") || "";
      const upd = p.properties["Actualizado en app"]?.date?.start || null;
      if (id) map.set(id, { pageId: p.id, updated: upd });
    }
    cursor = j.has_more ? j.next_cursor : null;
  } while (cursor);
  return map;
}

async function upsert(item, updatedAt, pageId) {
  const db = process.env.NOTION_CONTENT_DB;
  const properties = toProps(item, updatedAt);
  if (pageId) await notion(`/pages/${pageId}`, "PATCH", { properties });
  else await notion(`/pages`, "POST", { parent: { database_id: db }, properties });
}

// Al guardar una pieza desde la app
export async function mirrorItem(item) {
  if (!notionEnabled() || !item?.id) return { skipped: true };
  await upsert(item, Date.now(), await findPage(item.id));
  await upsertPending(item).catch((e) => console.error("pendientes", e.message));
  return { ok: true };
}

// Al borrar una pieza desde la app
export async function removeItem(id) {
  if (!notionEnabled() || !id) return { skipped: true };
  const pageId = await findPage(id);
  if (pageId) await notion(`/pages/${pageId}`, "PATCH", { archived: true });
  const pend = await notion(`/databases/${PEND_DB()}/query`, "POST", { filter: { property: "ID app", rich_text: { equals: id } }, page_size: 1 });
  if (pend.results[0]) await notion(`/pages/${pend.results[0].id}`, "PATCH", { archived: true });
  return { ok: true };
}

// Sincronización completa (cron diario): solo escribe lo que cambió
export async function syncAll({ budgetMs = 45000 } = {}) {
  if (!notionEnabled()) return { skipped: "Faltan NOTION_TOKEN / NOTION_CONTENT_DB" };
  const t0 = Date.now();
  const { data, error } = await sb().from("items").select("id,data,updated_at").limit(5000);
  if (error) throw error;
  const pages = await listPages();
  let written = 0, archived = 0, pending = 0;
  const ids = new Set();
  for (const r of data) {
    ids.add(r.id);
    const p = pages.get(r.id);
    const same = p?.updated && Math.abs(new Date(p.updated) - new Date(r.updated_at)) < 60000;
    if (same) continue;
    if (Date.now() - t0 > budgetMs) { pending++; continue; }
    await upsert({ ...r.data, id: r.id }, r.updated_at, p?.pageId);
    written++;
    await sleep(350); // límite de Notion: ~3 solicitudes por segundo
  }
  // Pendientes por etapa: crea o corrige la fila de cada reel que no coincida
  let pend = 0;
  const rows = await listPendingRows();
  for (const r of data) {
    if (Date.now() - t0 > budgetMs) { pending++; break; }
    const item = { ...r.data, id: r.id };
    const spec = pendingSpec(item);
    const row = rows.get(r.id);
    const changed = !row ? !spec.done : row.title !== spec.title || row.done !== spec.done || !!pages.get(r.id) && !(pages.get(r.id).updated && Math.abs(new Date(pages.get(r.id).updated) - new Date(r.updated_at)) < 60000);
    if (!changed) continue;
    if (await upsertPending(item, row || null)) { pend++; await sleep(350); }
  }
  for (const [id, row] of rows) if (!ids.has(id) && !row.done && Date.now() - t0 < budgetMs) { await notion(`/pages/${row.pageId}`, "PATCH", { archived: true }); }
  for (const [id, p] of pages) {
    if (ids.has(id) || Date.now() - t0 > budgetMs) continue;
    await notion(`/pages/${p.pageId}`, "PATCH", { archived: true });
    archived++;
    await sleep(350);
  }
  return { written, archived, pending, pend };
}
