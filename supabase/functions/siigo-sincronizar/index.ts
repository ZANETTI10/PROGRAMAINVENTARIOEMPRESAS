// ============================================================
// Edge Function: siigo-sincronizar
// ------------------------------------------------------------
// Trae de Siigo las facturas de venta (hechas en Siigo o desde Helpdesk)
// y las notas crédito, y se las entrega a siigo_procesar() en la base:
// ahí se guardan, pasan a Finanzas y crean o renuevan licencias.
// SOLO LEE de Siigo: nunca crea, cambia ni borra nada allá.
//
// Quién puede llamarla:
//  - La tarea programada, con la llave guardada en Vault (x-sync-token).
//  - El dueño, con su sesión (tabla fin_acceso).
// Las claves de Siigo viven solo en los secretos de Supabase.
//
// Body opcional: { desde, hasta } en AAAA-MM-DD (por defecto, los últimos 45 días).
// Siigo no incluye el propio día "hasta": pide un día de más.
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SIIGO_USERNAME = Deno.env.get("SIIGO_USERNAME") || "";
const SIIGO_ACCESS_KEY = Deno.env.get("SIIGO_ACCESS_KEY") || "";
const SIIGO_PARTNER_ID = Deno.env.get("SIIGO_PARTNER_ID") || "HelpdeskTISAGTech";
const SIIGO_API = "https://api.siigo.com";
const ORIGENES = ["https://admin.sagtech.com.co", "https://zanetti10.github.io"];

function cors(req: Request) {
  const origin = req.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGENES.includes(origin) ? origin : ORIGENES[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
  };
}
function json(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });
}

// ---------- Token de Siigo (en memoria del proceso) ----------
let tokenSiigo: { valor: string; vence: number } | null = null;

async function token(): Promise<string> {
  if (!SIIGO_USERNAME || !SIIGO_ACCESS_KEY) throw new Error("Falta la clave de Siigo en los secretos de Supabase.");
  if (tokenSiigo && Date.now() < tokenSiigo.vence) return tokenSiigo.valor;
  const r = await fetch(`${SIIGO_API}/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Partner-Id": SIIGO_PARTNER_ID },
    body: JSON.stringify({ username: SIIGO_USERNAME, access_key: SIIGO_ACCESS_KEY }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Siigo rechazó la clave (revisa usuario API y Access Key).");
  tokenSiigo = { valor: j.access_token, vence: Date.now() + Math.max(60, (Number(j.expires_in) || 3600) - 300) * 1000 };
  return tokenSiigo.valor;
}

// deno-lint-ignore no-explicit-any
async function siigo(metodo: string, ruta: string, cuerpo?: unknown): Promise<any> {
  const t = await token();
  const r = await fetch(`${SIIGO_API}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${t}`, "Partner-Id": SIIGO_PARTNER_ID },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await r.text();
  // deno-lint-ignore no-explicit-any
  let j: any = null;
  try { j = texto ? JSON.parse(texto) : null; } catch { j = { raw: texto.slice(0, 500) }; }
  if (!r.ok) {
    const msg = Array.isArray(j?.Errors) ? j.Errors.map((e: { Message?: string; Code?: string }) => e.Message || e.Code).join(" · ") : (j?.message || texto.slice(0, 300));
    throw new Error(`Siigo respondió ${r.status}: ${msg}`);
  }
  return j;
}

// Siigo a veces responde 5xx o 429 y al segundo intento funciona. Solo para lecturas.
// deno-lint-ignore no-explicit-any
async function leer(ruta: string): Promise<any> {
  for (let intento = 1; ; intento++) {
    try { return await siigo("GET", ruta); } catch (e) {
      if (intento >= 3 || !/respondió (5\d\d|429)/.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, intento * 1500));
    }
  }
}

// Recorre todas las páginas de un listado de Siigo.
// deno-lint-ignore no-explicit-any
async function listar(ruta: string, desde: string, hasta: string): Promise<any[]> {
  // deno-lint-ignore no-explicit-any
  const todo: any[] = [];
  for (let page = 1; page <= 60; page++) {
    const r = await leer(`${ruta}?date_start=${desde}${hasta ? `&date_end=${hasta}` : ""}&page=${page}&page_size=50`);
    const filas = r?.results || [];
    todo.push(...filas);
    const total = Number(r?.pagination?.total_results ?? todo.length);
    if (!filas.length || todo.length >= total) return todo;
  }
  throw new Error("Demasiadas páginas en Siigo; usa una fecha más reciente.");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Método no permitido." }, 405);
  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  // ---------- Solo la tarea programada o el dueño ----------
  const llave = req.headers.get("x-sync-token") || "";
  let permitido = false;
  if (llave) {
    const { data } = await admin.rpc("siigo_sync_token_ok", { p: llave });
    permitido = data === true;
  } else {
    const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    if (jwt) {
      const { data: u } = await admin.auth.getUser(jwt);
      if (u?.user) {
        const { data: acceso } = await admin.from("fin_acceso").select("user_id").eq("user_id", u.user.id).maybeSingle();
        permitido = !!acceso;
      }
    }
  }
  if (!permitido) return json(req, { error: "Sin permiso." }, 403);

  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try { body = await req.json(); } catch { /* sin cuerpo */ }
  const hace45 = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
  const desde = /^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(String(body?.desde || "")) ? String(body.desde) : hace45;
  const hasta = /^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(String(body?.hasta || "")) ? String(body.hasta) : "";

  try {
    const crudas = await listar("/v1/invoices", desde, hasta);
    const notasCrudas = await listar("/v1/credit-notes", desde, hasta);

    const facturas = crudas.map((f) => ({
      id: String(f.id),
      numero: String(f.name || `FV-${f.number}`),
      fecha: String(f.date).slice(0, 10),
      nit: String(f.customer?.identification || ""),
      total: Number(f.total) || 0,
      dian: f.stamp?.status || null,
      cufe: f.stamp?.cufe || null,
      anulada: f.annulled === true,
      // Siigo da la hora de Colombia sin zona.
      creada: f.metadata?.created ? String(f.metadata.created).replace(/Z$/, "").replace(/(\d)$/, "$1-05:00") : null,
      // deno-lint-ignore no-explicit-any
      items: (f.items || []).map((i: any) => ({
        descripcion: String(i.description || "").slice(0, 2000),
        cantidad: Number(i.quantity) || 1,
        total: Number(i.total ?? (Number(i.price) || 0) * (Number(i.quantity) || 1)) || 0,
      })),
    })).filter((f) => f.nit && f.fecha);
    const notas = notasCrudas.filter((n) => n.invoice?.id).map((n) => ({
      factura_id: String(n.invoice.id), numero: String(n.name || n.number), total: Number(n.total) || 0,
    }));

    // Datos de los clientes que todavía no se conocen.
    const { data: nits, error: en } = await admin.rpc("siigo_nits_sin_datos", { p_nits: [...new Set(facturas.map((f) => f.nit))] });
    if (en) throw new Error(en.message);
    const clientes: Record<string, string>[] = [];
    for (const nit of (nits || []) as string[]) {
      const r = await leer(`/v1/customers?identification=${encodeURIComponent(nit)}`);
      const c = (r?.results || [])[0];
      if (!c) continue;
      const ct = (c.contacts || [])[0] || {};
      clientes.push({
        nit,
        nombre: Array.isArray(c.name) ? c.name.filter(Boolean).join(" ") : String(c.name || nit),
        correo: ct.email || "",
        contacto: [ct.first_name, ct.last_name].filter(Boolean).join(" "),
      });
    }

    const { data, error } = await admin.rpc("siigo_procesar", { p_facturas: facturas, p_notas: notas, p_clientes: clientes });
    if (error) throw new Error(error.message);
    return json(req, { ok: true, desde, ...data });
  } catch (e) {
    const msg = ((e as Error).message || String(e)).slice(0, 500);
    await admin.from("siigo_sync").update({ ultimo_error: msg }).eq("id", 1);
    return json(req, { error: msg }, 400);
  }
});
