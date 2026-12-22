// ============================================================
// Edge Function: shield-lista
// ------------------------------------------------------------
// Entrega a cada router, por paginas, la lista de redes maliciosas que
// debe bloquear (script "helpdeskti-shield"). La lista es la DROP de
// Spamhaus (gratuita): se baja maximo una vez al dia y se guarda en
// shield_lista. Al router solo le llegan direcciones, nunca comandos:
// asi, aunque alguien alterara esta lista, no podria darle ordenes.
//
// Seguridad: token de la empresa (encabezado X-Token). "Verify JWT" va
// DESACTIVADO porque quien llama es el router.
// ============================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const FUENTE = "https://www.spamhaus.org/drop/drop_v4.json";
const POR_PAGINA = 180; // cada pagina debe caber en 4 KB (limite de RouterOS 6)
const MAX_HORAS = 22;

const aNumero = (ip: string) => ip.split(".").reduce((t, o) => t * 256 + Number(o), 0);
function valida(red: string): { ini: number; fin: number } | null {
  const m = red.match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
  if (!m || m[1].split(".").some((o) => Number(o) > 255)) return null;
  const bits = Number(m[2]);
  if (bits < 9 || bits > 32) return null; // nada tan grande como un /8
  const tam = 2 ** (32 - bits), ini = Math.floor(aNumero(m[1]) / tam) * tam;
  return { ini, fin: ini + tam - 1 };
}
// Nunca bloquear redes privadas, locales ni los DNS que usan los clientes.
const INTOCABLES = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "224.0.0.0/3",
  "8.8.8.0/24", "8.8.4.0/24", "1.1.1.0/24", "1.0.0.0/24", "9.9.9.0/24"].map((r) => {
    const [ip, b] = r.split("/"); const tam = 2 ** (32 - Number(b)); return { ini: aNumero(ip), fin: aNumero(ip) + tam - 1 };
  });

Deno.serve(async (req) => {
  if (req.method !== "GET") return texto("metodo", 405);
  try {
    const token = (req.headers.get("x-token") || "").trim();
    const pagina = Number(req.headers.get("x-pagina") || "1");
    if (!token || token.length > 200) return texto("token", 401);
    if (!Number.isInteger(pagina) || pagina < 1 || pagina > 200) return texto("pagina", 400);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: tk } = await admin.from("mikrotik_tokens").select("activo").eq("token", token).maybeSingle();
    if (!tk?.activo) return texto("token", 401);

    if (pagina === 1) await refrescar(admin);

    const desde = (pagina - 1) * POR_PAGINA;
    const { data, count, error } = await admin.from("shield_lista")
      .select("red", { count: "exact" }).order("red").range(desde, desde + POR_PAGINA - 1);
    if (error) { console.error(error.message); return texto("error", 500); }
    const total = count ?? 0;
    return texto(`paginas|${Math.ceil(total / POR_PAGINA)}|${total}\n` + (data || []).map((f) => f.red).join("\n") + "\n");
  } catch (e) {
    console.error(e);
    return texto("error", 500);
  }
});

async function refrescar(admin: ReturnType<typeof createClient>) {
  const { data: ultima } = await admin.from("shield_lista").select("actualizado_en").order("actualizado_en", { ascending: false }).limit(1).maybeSingle();
  if (ultima && Date.now() - new Date(ultima.actualizado_en as string).getTime() < MAX_HORAS * 3600e3) return;
  try {
    const r = await fetch(FUENTE, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("fuente " + r.status);
    const redes = new Set<string>();
    for (const linea of (await r.text()).split("\n")) {
      if (!linea.trim()) continue;
      let cidr = "";
      try { cidr = JSON.parse(linea).cidr ?? ""; } catch { continue; }
      const v = valida(cidr);
      if (v && !INTOCABLES.some((x) => v.ini <= x.fin && v.fin >= x.ini)) redes.add(cidr);
    }
    // Si llega algo raro (muy corta o enorme) se conserva la lista anterior.
    if (redes.size < 300 || redes.size > 6000) throw new Error("tamano inesperado: " + redes.size);
    const ahora = new Date().toISOString();
    const { error } = await admin.from("shield_lista").upsert([...redes].map((red) => ({ red, actualizado_en: ahora })), { onConflict: "red" });
    if (error) throw new Error(error.message);
    await admin.from("shield_lista").delete().lt("actualizado_en", ahora);
  } catch (e) {
    console.error("No se pudo actualizar la lista:", e);
  }
}

function texto(cuerpo: string, status = 200) {
  return new Response(cuerpo, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
