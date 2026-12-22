// ============================================================
// Edge Function: mikrotik-reporte
// ------------------------------------------------------------
// Recibe, cada minuto, el estado que manda el PROPIO router MikroTik
// (script "helpdeskti-vivo"). El router sale hacia aqui: no hay que
// abrirle puertos ni guardar su contrasena.
//
// No hay JWT de usuario: la seguridad depende del token de la empresa
// (tabla mikrotik_tokens, el mismo del respaldo) y de que el serial ya
// este registrado en ESA empresa. "Verify JWT" va DESACTIVADO.
//
// Cuerpo: texto, una linea por dato. Todo se valida y se recorta aqui;
// nada de lo que llega se guarda tal cual.
//   s|clave|valor                                  dato del sistema
//   i|nombre|tipo|activa|deshab|rx|tx|vlan|padre   interfaz
//   a|interfaz|direccion                           IP asignada
//   h|clave|valor                                  huella: si cambia, alerta
// Las alertas, las caidas y el resumen del dia los calcula la base
// (funcion mikrotik_recibir).
// ============================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const MAX_CUERPO = 40_000;
const MAX_INTERFACES = 80;

const txt = (v: string | undefined, max = 80) => (v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const num = (v: string | undefined) => {
  const n = Number((v ?? "").trim());
  return (v ?? "").trim() !== "" && Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), Number.MAX_SAFE_INTEGER) : null;
};
// "35w1d00:47:19" (RouterOS 6) o "1w2d3h4m5s" (7) -> segundos.
function segundos(u: string): number | null {
  const g = (re: RegExp) => Number(u.match(re)?.[1] ?? 0);
  const hms = u.match(/(\d+):(\d+):(\d+)/);
  const base = g(/(\d+)w/) * 604800 + g(/(\d+)d/) * 86400;
  const t = hms ? +hms[1] * 3600 + +hms[2] * 60 + +hms[3] : g(/(\d+)h/) * 3600 + g(/(\d+)m/) * 60 + g(/(\d+)s/);
  return base + t || null;
}

const NUMERICAS = new Set(["cpu", "mem_libre", "mem_total", "dispositivos", "bloqueados", "lista_entrada", "lista_salida", "lista_total", "temperatura", "voltaje"]);
const TEXTOS = new Set(["modelo", "version", "uptime", "identidad"]);
const HUELLA = new Set(["usuarios", "servicios", "puertos", "dns", "tareas", "scripts", "proxy", "vpn", "firewall"]);

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Metodo no permitido." }, 405);
  try {
    const token = (req.headers.get("x-token") || "").trim();
    const serial = (req.headers.get("x-serial") || "").trim();
    if (!token || token.length > 200) return json({ error: "Token invalido." }, 401);
    if (!/^[A-Za-z0-9\/_-]{4,60}$/.test(serial)) return json({ error: "Serial invalido." }, 400);

    const cuerpo = await req.text();
    if (cuerpo.length > MAX_CUERPO) return json({ error: "Reporte demasiado grande." }, 413);

    const sistema: Record<string, string | number | null> = {};
    const interfaces: Record<string, unknown>[] = [];
    const direcciones: Record<string, string> = {};
    const huella: Record<string, string> = {};
    for (const linea of cuerpo.split("\n")) {
      const p = linea.split("|");
      if (p[0] === "s") {
        if (NUMERICAS.has(p[1])) sistema[p[1]] = num(p[2]);
        else if (TEXTOS.has(p[1])) sistema[p[1]] = txt(p[2]);
      } else if (p[0] === "h" && HUELLA.has(p[1])) {
        huella[p[1]] = txt(p.slice(2).join("|"), 1500);
      } else if (p[0] === "i" && p[1] && interfaces.length < MAX_INTERFACES) {
        interfaces.push({
          nombre: txt(p[1]), tipo: txt(p[2], 20) || null,
          activa: p[3] === "true", deshabilitada: p[4] === "true",
          rx_bps: num(p[5]), tx_bps: num(p[6]),
          vlan_id: txt(p[7], 6) || null, vlan_padre: txt(p[8]) || null,
        });
      } else if (p[0] === "a" && p[1] && !(txt(p[1]) in direcciones)) {
        direcciones[txt(p[1])] = txt(p[2], 45);
      }
    }
    if (interfaces.length === 0) return json({ error: "Reporte vacio." }, 400);
    sistema.uptime_s = segundos(String(sistema.uptime ?? ""));

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data, error } = await admin.rpc("mikrotik_recibir", {
      p_token: token, p_serial: serial, p_reporte: { sistema, interfaces, direcciones }, p_huella: huella,
    });
    if (error) { console.error(error.message); return json({ error: "No se pudo guardar." }, 500); }
    if (data === "token") return json({ error: "Token invalido o desactivado." }, 401);
    if (data === "router") return json({ error: "Ese router no esta registrado en esta empresa." }, 404);
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ error: "Error interno." }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
