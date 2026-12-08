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
    .map((s, n) => `${ST_ICON[stOf(s)]} ${n + 1}. [${s.k || "A-roll"}${s.dur ? ` · ${s.dur}s` : ""}]${s.mom ? ` (${s.mom})` : ""} ${s.toma}${s.ost ? ` — texto: ${s.ost}` : ""}`);
  if (!lines.length) (i.shots || []).forEach((sh) => lines.push(`${sh.d ? "✓" : "○"} [${sh.k || "A-roll"}] ${sh.t}`));
  return lines.join("\n");
}

/* ---------- una fila por reel en "Pendientes Mediatto" ---------- */
const PEND_DB = () => process.env.NOTION_PENDIENTES_DB || "4308c88fe42781449469fac470a89731";
const addDays = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const todayMty = () => new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);

async function upsertPending(item) {
  const p = pendingOf(item);
  const found = await notion(`/databases/${PEND_DB()}/query`, "POST", { filter: { property: "ID app", rich_text: { equals: item.id } }, page_size: 1 });
  const pageId = found.results[0]?.id;
  const done = item.stage === "publicado" || p.total === 0;
  if (!pageId && (done || !p.scenes.length)) return; // nada que anotar
  const parts = [];
  if (p.pendiente) parts.push(`${p.pendiente} toma${p.pendiente > 1 ? "s" : ""}`);
  if (p.falta_voz) parts.push(`${p.falta_voz} voz${p.falta_voz > 1 ? "es" : ""}`);
  if (p.otro_panel) parts.push(`${p.otro_panel} en otro panel`);
  if (p.otro_dia) parts.push(`${p.otro_dia} otro día`);
  const list = p.scenes.filter((s) => stOf(s) !== "grabada")
    .map((s) => `${ST_ICON[stOf(s)]} ${stOf(s) === "falta_voz" ? `Voz: "${s.voz}"` : s.toma || s.voz}`).join("\n");
  const soon = item.date && item.date <= addDays(todayMty(), 2) && item.stage !== "publicado";
  const props = {
    "Pendiente": { title: [{ type: "text", text: { content: `Grabar: ${String(item.title || "Sin título").slice(0, 180)}` } }] },
    "ID app": rt(item.id),
    "Estado": { status: { name: done ? "Hecho" : "Por hacer" } },
    "Tipo": sel("Contenido"),
    "Prioridad": sel(soon ? "Alta" : "Media"),
    "Fecha": dateProp(item.recDate, ""),
    "Proyecto/Cliente": rt("App de marketing"),
    "Notas": rt(done ? "Todo grabado" : `Faltan: ${parts.join(" · ")}${item.date ? ` · se publica ${item.date}` : ""}\n${list}`),
  };
  if (pageId) await notion(`/pages/${pageId}`, "PATCH", { properties: props });
  else await notion(`/pages`, "POST", { parent: { database_id: PEND_DB() }, properties: props });
}

function toProps(i, updatedAt) {
  const hook = [i.hook, i.vhook ? `(visual: ${i.vhook})` : ""].filter(Boolean).join(" ");
  const pending = (i.checklist || []).filter((c) => !c.d).map((c) => c.t).join(" · ");
  const nets = (Array.isArray(i.platforms) && i.platforms.length ? i.platforms : i.platform ? [i.platform] : [])
    .map((p) => NETS[p]).filter(Boolean);
  return {
    "Título": { title: [{ type: "text", text: { content: String(i.title || "Sin título").slice(0, 2000) } }] },
    "ID app": rt(i.id),
    "Formato": sel(FORMATS[i.format]),
    "Etapa": sel(STAGES[i.stage]),
    "Pilar": sel(PILLARS.includes(i.pillar) ? i.pillar : null),
    "Grabar": dateProp(i.recDate, i.recTime),
    "Publicar": dateProp(i.date, i.time),
    "Redes": { multi_select: nets.map((name) => ({ name })) },
    "Gancho": rt(hook),
    "Guion": rt(scriptText(i)),
    "Tomas": rt(shotsText(i)),
    "CTA": rt([i.cta, i.keyword ? `Keyword: ${i.keyword}` : ""].filter(Boolean).join(" — ")),
    "Checklist pendiente": rt(pending),
    "Notas": rt(i.notes),
    "Escenas JSON": rt(Array.isArray(i.scenes) && !["carrusel", "post"].includes(i.format)
      ? JSON.stringify(i.scenes.map((x) => { const o = { voz: x.voz || "", toma: x.toma || "", k: x.k, ost: x.ost || "", dur: x.dur, st: stOf(x) }; for (const k of ["rc", "mom", "ord"]) if (x[k] !== undefined && x[k] !== "") o[k] = x[k]; return o; }))
      : ""),
    "Actualizado en app": { date: { start: new Date(updatedAt || Date.now()).toISOString() } },
  };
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
  await upsertPending(item).catch((e) => console.error("pendientes", e.message));
}

// Al guardar una pieza desde la app
export async function mirrorItem(item) {
  if (!notionEnabled() || !item?.id) return { skipped: true };
  await upsert(item, Date.now(), await findPage(item.id));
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
  for (const [id, p] of pages) {
    if (ids.has(id) || Date.now() - t0 > budgetMs) continue;
    await notion(`/pages/${p.pageId}`, "PATCH", { archived: true });
    archived++;
    await sleep(350);
  }
  return { written, archived, pending };
}
