// ============================================================
// Edge Function: siigo-facturar  (SOLO EL DUEÑO)
// ------------------------------------------------------------
// Emite en Siigo Nube las facturas que Arrow APROBÓ en Finanzas,
// las envía al correo de facturación correcto de cada cliente y
// verifica el estado DIAN.
//
// Seguridad:
//  - Requiere sesión real (JWT) y que el usuario esté en fin_acceso.
//  - Las claves de Siigo viven SOLO en los secretos de Supabase
//    (SIIGO_USERNAME, SIIGO_ACCESS_KEY). Nunca se devuelven al navegador.
//  - Los valores salen de la base de datos (borrador aprobado), nunca
//    del navegador: no hay precio editable desde afuera.
//  - Bloqueo anti-duplicado: el borrador pasa de 'aprobado' a 'emitiendo'
//    en una sola operación; si ya no está 'aprobado', no se emite.
//  - Máximo 30 emisiones por día.
//  - Todo queda en la tabla auditoria.
//
// Acciones (body JSON):
//   { accion: "estado" }                    -> ¿hay credenciales? ¿config lista?
//   { accion: "catalogos" }                 -> tipos de documento, formas de pago y vendedores
//   { accion: "guardar_config", documento_id, vendedor_id, pago_id, ... }
//   { accion: "emitir", borrador_id }       -> emite UNA factura aprobada
//   { accion: "verificar", factura_id }     -> consulta DIAN y correo en Siigo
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

const MESES = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];

function hoyBogota(): string {
  const d = new Date(Date.now() - 5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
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

function json(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Método no permitido." }, 405);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  // ---------- Solo el dueño ----------
  const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "");
  if (!jwt) return json(req, { error: "No autenticado." }, 401);
  const { data: u, error: eu } = await admin.auth.getUser(jwt);
  if (eu || !u?.user) return json(req, { error: "Sesión inválida." }, 401);
  const { data: acceso } = await admin.from("fin_acceso").select("user_id").eq("user_id", u.user.id).maybeSingle();
  if (!acceso) return json(req, { error: "Sin permiso." }, 403);

  const auditar = (accion: string, id: string | null, detalle: Record<string, unknown>) =>
    admin.from("auditoria").insert({ usuario_id: u.user.id, usuario: u.user.email, accion, tabla: "siigo", registro_id: id, detalle });

  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try { body = await req.json(); } catch { return json(req, { error: "Cuerpo inválido." }, 400); }
  const accion = String(body.accion || "");

  try {
    // ---------- estado ----------
    if (accion === "estado") {
      const { data: cfg } = await admin.from("fin_siigo_config").select("*").eq("id", 1).maybeSingle();
      const credenciales = !!(SIIGO_USERNAME && SIIGO_ACCESS_KEY);
      let conexion: string | null = null;
      if (credenciales) {
        try { await token(); conexion = "ok"; } catch (e) { conexion = (e as Error).message; }
      }
      return json(req, {
        credenciales,
        conexion,
        config_lista: !!(cfg?.documento_id && cfg?.vendedor_id && cfg?.pago_id),
        config: cfg ? { documento_nombre: cfg.documento_nombre, vendedor_nombre: cfg.vendedor_nombre, pago_nombre: cfg.pago_nombre, producto_codigo: cfg.producto_codigo } : null,
      });
    }

    // ---------- catálogos (para configurar) ----------
    if (accion === "catalogos") {
      const [docs, pagos, usuarios] = await Promise.all([
        siigo("GET", "/v1/document-types?type=FV"),
        siigo("GET", "/v1/payment-types?document_type=FV"),
        siigo("GET", "/v1/users?page_size=100"),
      ]);
      return json(req, {
        documentos: (docs || []).filter((d: { active?: boolean }) => d.active !== false).map((d: { id: number; code: string; name: string; electronic_type?: string }) => ({ id: d.id, nombre: `${d.code} - ${d.name}`, electronica: d.electronic_type || null })),
        pagos: (pagos || []).filter((p: { active?: boolean }) => p.active !== false).map((p: { id: number; name: string }) => ({ id: p.id, nombre: p.name })),
        vendedores: ((usuarios?.results) || usuarios || []).filter((s: { active?: boolean }) => s.active !== false).map((s: { id: number; first_name?: string; last_name?: string; username?: string }) => ({ id: s.id, nombre: [s.first_name, s.last_name].filter(Boolean).join(" ") || s.username })),
      });
    }

    // ---------- guardar configuración ----------
    if (accion === "guardar_config") {
      const entero = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
      const cambios: Record<string, unknown> = {
        documento_id: entero(body.documento_id), vendedor_id: entero(body.vendedor_id), pago_id: entero(body.pago_id),
        documento_nombre: String(body.documento_nombre || "").slice(0, 120) || null,
        vendedor_nombre: String(body.vendedor_nombre || "").slice(0, 120) || null,
        pago_nombre: String(body.pago_nombre || "").slice(0, 120) || null,
        actualizado_en: new Date().toISOString(),
      };
      if (!cambios.documento_id || !cambios.vendedor_id || !cambios.pago_id) return json(req, { error: "Elige documento, vendedor y forma de pago." }, 400);
      const { error } = await admin.from("fin_siigo_config").update(cambios).eq("id", 1);
      if (error) throw error;
      await auditar("siigo_config", null, cambios);
      return json(req, { ok: true });
    }

    // ---------- emitir una factura aprobada ----------
    if (accion === "emitir") {
      const borradorId = String(body.borrador_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(borradorId)) return json(req, { error: "Borrador inválido." }, 400);

      const { data: cfg } = await admin.from("fin_siigo_config").select("*").eq("id", 1).maybeSingle();
      if (!cfg?.documento_id || !cfg?.vendedor_id || !cfg?.pago_id) return json(req, { error: "Falta configurar Siigo (documento, vendedor y forma de pago)." }, 400);

      const inicioDia = `${hoyBogota()}T05:00:00Z`;
      const { count } = await admin.from("fin_borradores").select("id", { count: "exact", head: true }).gte("emitido_en", inicioDia);
      if ((count || 0) >= 30) return json(req, { error: "Límite de 30 facturas por día alcanzado (protección)." }, 429);

      // Bloqueo anti-duplicado: solo uno puede pasar de 'aprobado' a 'emitiendo'.
      const { data: tomado } = await admin.from("fin_borradores")
        .update({ estado: "emitiendo", error: null }).eq("id", borradorId).eq("estado", "aprobado").select("*").maybeSingle();
      if (!tomado) return json(req, { error: "Este borrador no está aprobado o ya se está emitiendo." }, 409);

      const liberar = async (msg: string) => {
        await admin.from("fin_borradores").update({ estado: "aprobado", error: msg.slice(0, 2000) }).eq("id", borradorId);
        await auditar("siigo_emitir_error", borradorId, { error: msg.slice(0, 500) });
      };

      try {
        const { data: cli } = await admin.from("fin_clientes").select("*").eq("id", tomado.cliente_id).single();
        const { data: lineas } = await admin.from("fin_borrador_lineas").select("*").eq("borrador_id", borradorId);
        if (!lineas?.length) throw new Error("El borrador no tiene líneas.");
        if (!cli?.nit || !cli?.correo_facturacion) throw new Error("Al cliente le falta NIT o correo de facturación.");

        const ya = await admin.from("fin_facturas").select("id").eq("cliente_id", cli.id).eq("mes_servicio", tomado.mes_servicio).neq("estado", "anulada");
        const soloBase = lineas.some((l: { es_base: boolean }) => l.es_base);
        if (soloBase && (ya.data || []).length) throw new Error("Ese cliente ya tiene factura de este mes (se evitó un duplicado).");

        const items = lineas.map((l: { descripcion: string; cantidad: number; valor_unitario: number }) => ({
          code: cfg.producto_codigo,
          description: String(l.descripcion).slice(0, 300),
          quantity: Number(l.cantidad),
          price: Number(l.valor_unitario),
        }));
        if (items.some((i: { quantity: number; price: number }) => !(i.quantity > 0) || !(i.price >= 0))) throw new Error("Hay una línea con cantidad o valor inválido.");
        const total = items.reduce((t: number, i: { quantity: number; price: number }) => t + i.quantity * i.price, 0);
        if (!(total > 0)) throw new Error("El total debe ser mayor a 0.");

        const hoy = hoyBogota();
        const factura = await siigo("POST", "/v1/invoices", {
          document: { id: cfg.documento_id },
          date: hoy,
          customer: { identification: String(cli.nit), branch_office: 0 },
          seller: cfg.vendedor_id,
          observations: cfg.observaciones,
          items,
          payments: [{ id: cfg.pago_id, value: Math.round(total * 100) / 100, due_date: hoy }],
          stamp: { send: true },
          mail: { send: false }, // el correo se manda abajo, al correo de facturación correcto
        });

        const numero = factura?.name || `${factura?.prefix || "FV"}-${factura?.number}`;
        const { data: nueva, error: ef } = await admin.from("fin_facturas").insert({
          cliente_id: cli.id, numero, fecha: hoy, mes_servicio: tomado.mes_servicio, total: factura?.total ?? total,
          correo_enviado_a: cli.correo_facturacion, estado: "aprobada", siigo_id: factura?.id,
          dian_estado: factura?.stamp?.status || null, cufe: factura?.stamp?.cufe || null,
          notas: "Emitida desde Helpdesk TI",
        }).select("id").single();
        if (ef) throw new Error("La factura SÍ se creó en Siigo (" + numero + ") pero no se pudo guardar en la app: " + ef.message);

        await admin.from("fin_borradores").update({ estado: "emitido", factura_id: nueva.id, siigo_id: factura?.id, emitido_en: new Date().toISOString(), error: null }).eq("id", borradorId);
        const cargos = lineas.map((l: { cargo_id: string | null }) => l.cargo_id).filter(Boolean);
        if (cargos.length) await admin.from("fin_cargos").update({ estado: "facturado", factura_id: nueva.id }).in("id", cargos);

        // Enviar al correo de facturación registrado (no al que Siigo tenga por defecto)
        let correo = "enviado";
        try {
          await siigo("POST", `/v1/invoices/${factura.id}/mail`, { mail_to: cli.correo_facturacion });
        } catch (e) { correo = "error: " + (e as Error).message.slice(0, 200); }
        await admin.from("fin_facturas").update({ correo_estado: correo }).eq("id", nueva.id);

        await auditar("siigo_emitir", borradorId, { numero, total, cliente: cli.nombre_siigo, correo: cli.correo_facturacion, dian: factura?.stamp?.status || null, envio: correo });
        return json(req, { ok: true, numero, total, dian: factura?.stamp?.status || null, correo });
      } catch (e) {
        const msg = (e as Error).message || String(e);
        // Si Siigo ya creó la factura, NO se libera para no duplicarla.
        if (msg.startsWith("La factura SÍ se creó")) {
          await admin.from("fin_borradores").update({ estado: "error", error: msg.slice(0, 2000) }).eq("id", borradorId);
          await auditar("siigo_emitir_error", borradorId, { error: msg.slice(0, 500) });
        } else {
          await liberar(msg);
        }
        return json(req, { error: msg }, 400);
      }
    }

    // ---------- verificar DIAN y correo ----------
    if (accion === "verificar") {
      const facturaId = String(body.factura_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(facturaId)) return json(req, { error: "Factura inválida." }, 400);
      const { data: f } = await admin.from("fin_facturas").select("id, siigo_id, numero").eq("id", facturaId).maybeSingle();
      if (!f?.siigo_id) return json(req, { error: "Esa factura no se emitió desde la app." }, 400);
      const s = await siigo("GET", `/v1/invoices/${encodeURIComponent(f.siigo_id)}`);
      const dian = s?.stamp?.status || null;
      const correo = s?.mail?.status || null;
      await admin.from("fin_facturas").update({ dian_estado: dian, cufe: s?.stamp?.cufe || null, ...(correo ? { correo_estado: correo } : {}) }).eq("id", f.id);
      return json(req, { numero: f.numero, dian, correo, errores: s?.stamp?.errors || null });
    }

    return json(req, { error: "Acción no válida." }, 400);
  } catch (e) {
    return json(req, { error: (e as Error).message || String(e) }, 400);
  }
});
