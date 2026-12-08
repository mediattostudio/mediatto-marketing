// Estados de cada toma (escena) de un guion. Compartido por el servidor.
// grabada   = toma y voz listas
// falta_voz = el clip ya está, falta grabar la voz
// pendiente = falta grabar la toma
// otro_panel = se graba cuando haya otro panel (🔁)
// otro_dia  = se graba otro día (⏳)
export const STATES = ["pendiente", "grabada", "falta_voz", "otro_panel", "otro_dia"];
export const ST_ICON = { pendiente: "○", grabada: "✓", falta_voz: "🎙", otro_panel: "🔁", otro_dia: "⏳" };

export const stOf = (s) => (STATES.includes(s?.st) ? s.st : s?.d ? "grabada" : "pendiente");
export const hasWork = (s) => !!((s.toma || "").trim() || (s.voz || "").trim());

export const CHECK = {
  reel: ["Guion aprobado", "Lista de tomas", "Grabar tomas", "B-roll de obra", "Edición", "Subtítulos", "Portada", "Caption + hashtags", "Programar"],
  carrusel: ["Copy por slide", "Diseño de slides", "Revisión de texto", "Caption + hashtags", "Programar"],
  post: ["Foto final", "Caption + hashtags", "Programar"],
  story: ["Secuencia escrita", "Grabar", "Stickers / CTA", "Publicar"],
};

// Mismo cálculo que syncDerived() en la app
export function derive(e) {
  const sc = e.scenes || [];
  if (!sc.length) return e;
  e.hook = sc[0].voz || "";
  e.vhook = sc[0].toma || "";
  e.script = sc.slice(1).map((x) => x.voz).filter(Boolean).join("\n\n");
  e.shots = sc.filter((x) => x.toma).map((x) => ({ t: x.toma, k: x.k, d: !!x.d }));
  return e;
}

// Resumen de lo que falta en una pieza
export function pendingOf(item) {
  const sc = (item.scenes || []).filter(hasWork);
  const c = { pendiente: 0, falta_voz: 0, otro_panel: 0, otro_dia: 0 };
  sc.forEach((s) => { const st = stOf(s); if (st in c) c[st]++; });
  const total = c.pendiente + c.falta_voz + c.otro_panel + c.otro_dia;
  return { ...c, total, scenes: sc };
}
