import { isAuthed, safeEqual } from "../lib/core.js";
import { syncMeta, syncTikTok } from "../lib/providers.js";
import { syncAll as syncNotion } from "../lib/notion-mirror.js";
import { importPlans, rolloverPlans } from "../lib/plan-import.js";

// POST desde la app (botón "Actualizar") o GET del cron diario de Vercel
export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  const cronOk = process.env.CRON_SECRET && safeEqual(req.headers.authorization, `Bearer ${process.env.CRON_SECRET}`);
  if (!cronOk && !isAuthed(req)) return res.status(401).json({ error: "No autorizado" });
  // Primero entra la planificación nueva de la bandeja de Notion
  const rollover = await rolloverPlans().catch((e) => ({ error: e.message }));
  const plan = await importPlans().catch((e) => ({ error: e.message }));
  // ?only=plan → botón "Traer planificación" de la app: no toca redes
  if (req.query?.only === "plan") {
    const notion = await syncNotion({ budgetMs: 40000 }).catch((e) => ({ error: e.message }));
    return res.json({ rollover, plan, notion, at: Date.now() });
  }
  const [meta, tiktok, notion] = await Promise.all([
    syncMeta().catch((e) => ({ error: e.message })),
    syncTikTok().catch((e) => ({ error: e.message })),
    syncNotion().catch((e) => ({ error: e.message })),
  ]);
  res.json({ rollover, plan, meta, tiktok, notion, at: Date.now() });
}
