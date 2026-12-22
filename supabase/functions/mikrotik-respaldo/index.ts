// ============================================================
// Edge Function: mikrotik-respaldo
// ------------------------------------------------------------
// Recibe el respaldo de configuracion que manda, por su cuenta, cada
// router MikroTik (script "helpdeskti-copia", cada 2 meses). El router
// nunca inicia sesion en la app: la seguridad depende del token de la
// empresa (tabla mikrotik_tokens). "Verify JWT" va DESACTIVADO.
//
// Los datos van en encabezados y el CUERPO es el texto del respaldo.
//
// RouterOS 6 no puede leer archivos de mas de 4 KB, asi que el router
// manda la configuracion por SECCIONES (X-Parte de X-Partes, X-Seccion)
// con un mismo X-Lote, y aqui se arma el archivo completo:
//   X-Estado: export  texto normal de /export
//   X-Estado: items   la seccion no cabia: llega regla por regla
//                     (clave TAB largo TAB valor) y se convierte en "add"
//   X-Estado: no      ese router no tiene esa seccion
// Cada respaldo completo queda en mikrotik_respaldos (los ultimos 12) y
// se marca si la configuracion cambio frente al anterior.
//
// El script viejo (un solo envio, sin X-Lote) se sigue aceptando, pero
// si llega vacio ya NO cuenta como respaldo.
// ============================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const MAX_PARTE = 200_000;
const MAX_TOTAL = 1_000_000;
const GUARDAR = 12;

const corto = (v: string | null, max: number) => (v ?? "").trim().slice(0, max) || null;

// ---------- Texto ----------

// El token del script no debe quedar escrito dentro del respaldo.
const sinToken = (t: string) => t.replace(/(:local token \\?")[^"\\]{8,}/g, "$1TOKEN_AQUI");

function limpiarExport(t: string): string {
  const lineas = t.replace(/\r/g, "").split("\n").filter((l) => !l.startsWith("#") && l.trim());
  return lineas.some((l) => !l.startsWith("/")) ? lineas.join("\n") : "";
}

const OMITIR = new Set([".id", ".nextid", "dynamic", "invalid", "bytes", "packets", "owner", "last-started", "run-count", "next-run", "running", "default", "inactive", "slave"]);
function valorRos(v: string): string {
  if (/^[A-Za-z0-9_.:\/!,+@%*-]+$/.test(v)) return v;
  return '"' + v.replace(/[\\"$?]/g, "\\$&").replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t") + '"';
}
// Cuerpo leido como latin1: un caracter = un byte, para que los largos cuadren.
export function armarItems(seccion: string, crudo: string): string {
  const salida: string[] = [];
  let pos = 0, actual: string[] = [];
  const cerrar = () => { if (actual.length) salida.push("add " + actual.join(" ")); actual = []; };
  while (pos < crudo.length) {
    if (crudo.startsWith("--\n", pos)) { cerrar(); pos += 3; continue; }
    const a = crudo.indexOf("\t", pos), b = crudo.indexOf("\t", a + 1);
    const largo = Number(crudo.slice(a + 1, b));
    if (a < 0 || b < 0 || !Number.isInteger(largo) || largo < 0) throw new Error("seccion danada: " + seccion);
    let clave = crudo.slice(pos, a), valor = crudo.slice(b + 1, b + 1 + largo);
    pos = b + 1 + largo + 1;
    if (clave.startsWith("[")) { clave = clave.slice(1); valor = valor.replace(/;/g, ","); }
    if (OMITIR.has(clave) || valor === "" || ((clave === "disabled" || clave === "log") && valor === "false")) continue;
    if (valor === "true") valor = "yes"; else if (valor === "false") valor = "no";
    actual.push(`${clave}=${valorRos(valor)}`);
  }
  cerrar();
  return salida.length ? seccion + "\n" + salida.join("\n") : "";
}
const aUtf8 = (latin: string) => {
  const b = Uint8Array.from(latin, (c) => c.charCodeAt(0));
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return latin; }
};

// ---------- Entrada ----------

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Metodo no permitido." }, 405);
  try {
    const h = (n: string) => req.headers.get(n);
    const token = (h("x-token") || "").trim();
    if (!token || token.length > 200) return json({ error: "Token invalido." }, 401);
    const serial = corto(h("x-serial"), 100);
    if (!serial) return json({ error: "Falta el serial del router (encabezado X-Serial)." }, 400);
    const identidad = corto(h("x-identidad"), 150), modelo = corto(h("x-modelo"), 100), version = corto(h("x-version"), 60);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: tk } = await admin.from("mikrotik_tokens").select("empresa_id, activo").eq("token", token).maybeSingle();
    if (!tk?.activo) return json({ error: "Token invalido o desactivado." }, 401);

    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length > MAX_PARTE) return json({ error: "Demasiado grande." }, 413);
    let latin = "";
    for (let i = 0; i < bytes.length; i += 8192) latin += String.fromCharCode(...bytes.subarray(i, i + 8192));

    const router = await buscarOCrear(admin, tk.empresa_id, serial, { identidad, modelo, version });
    const loteRouter = corto(h("x-lote"), 60);

    // ---- Script viejo: todo en un solo envio ----
    if (!loteRouter) {
      const texto = sinToken(aUtf8(latin));
      if (!limpiarExport(texto)) return json({ error: "El respaldo llego vacio. Instala el script nuevo desde la app." }, 422);
      const lote = "unico-" + new Date().toISOString();
      await admin.from("mikrotik_respaldos").insert({ router_id: router, empresa_id: tk.empresa_id, lote, version, partes: 1, recibidas: 1, contenido: texto });
      await terminar(admin, router, tk.empresa_id, lote, texto);
      return json({ ok: true });
    }

    // ---- Script nuevo: por secciones ----
    const parte = Number(h("x-parte")), partes = Number(h("x-partes"));
    const seccion = corto(h("x-seccion"), 60) || "/";
    const estado = h("x-estado") || "export";
    if (!Number.isInteger(parte) || !Number.isInteger(partes) || partes < 1 || partes > 200 || parte < 1 || parte > partes) return json({ error: "Parte invalida." }, 400);
    if (!/^\/[a-z0-9 -]*$/.test(seccion)) return json({ error: "Seccion invalida." }, 400);

    let texto = "";
    if (estado === "items") texto = aUtf8(armarItems(seccion, latin));
    else if (estado === "export") texto = limpiarExport(aUtf8(latin));
    texto = sinToken(texto);

    if (parte === 1) {
      const cabecera = `# Respaldo SAG Shield - ${identidad || ""} - ${modelo || ""} - RouterOS ${version || ""}\n# Serial ${serial}. Las claves NO vienen incluidas: hay que volver a ponerlas.\n`;
      const { error } = await admin.from("mikrotik_respaldos").upsert(
        { router_id: router, empresa_id: tk.empresa_id, lote: loteRouter, version, partes, recibidas: 1, completo: false, contenido: cabecera + (texto ? texto + "\n" : "") },
        { onConflict: "router_id,lote" });
      if (error) throw new Error(error.message);
      if (partes > 1) return json({ ok: true });
    }
    const { data: fila } = await admin.from("mikrotik_respaldos").select("id, contenido, recibidas").eq("router_id", router).eq("lote", loteRouter).maybeSingle();
    if (!fila) return json({ error: "Falta la primera parte." }, 409);
    let contenido = fila.contenido as string, recibidas = fila.recibidas as number;
    if (parte > 1) {
      if (contenido.length + texto.length > MAX_TOTAL) return json({ error: "Respaldo demasiado grande." }, 413);
      contenido += texto ? texto + "\n" : "";
      recibidas += 1;
      const { error } = await admin.from("mikrotik_respaldos").update({ contenido, recibidas }).eq("id", fila.id);
      if (error) throw new Error(error.message);
    }
    if (parte === partes) {
      if (recibidas === partes) await terminar(admin, router, tk.empresa_id, loteRouter, contenido);
      else await admin.from("alertas_red").insert({ empresa_id: tk.empresa_id, router_id: router, tipo: "respaldo", nivel: "media", titulo: "El backup llegó incompleto", detalle: `Llegaron ${recibidas} de ${partes} partes. Se conserva el backup anterior.` });
    }
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ error: "Error interno." }, 500);
  }
});

type Admin = ReturnType<typeof createClient<any>>;

async function buscarOCrear(admin: Admin, empresa: string, serial: string, d: { identidad: string | null; modelo: string | null; version: string | null }): Promise<string> {
  const datos = { identidad: d.identidad, modelo: d.modelo, routeros_version: d.version, actualizado_en: new Date().toISOString() };
  const { data: ya } = await admin.from("mikrotik_routers").select("id").eq("empresa_id", empresa).eq("serial", serial).maybeSingle();
  if (ya) { await admin.from("mikrotik_routers").update(datos).eq("id", ya.id); return ya.id; }
  // Primera vez: se registra solo. Queda "via agente" porque reporta el
  // mismo; nadie se le conecta desde la nube.
  const { data, error } = await admin.from("mikrotik_routers").insert({
    empresa_id: empresa, nombre: d.identidad || `MikroTik ${serial}`, host: "", puerto: 8729, usuario: "", password: "", ssl: true,
    wan_interface: "ether1", lan_interface: "bridge", via_agente: true, serial, origen: "script", ...datos,
  }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id;
}

async function terminar(admin: Admin, router: string, empresa: string, lote: string, contenido: string) {
  const base = contenido.split("\n").filter((l) => !l.startsWith("#")).join("\n");
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(base)))).map((b) => b.toString(16).padStart(2, "0")).join("");
  const { data: previo } = await admin.from("mikrotik_respaldos").select("hash").eq("router_id", router).eq("completo", true).neq("lote", lote).order("creado_en", { ascending: false }).limit(1).maybeSingle();
  const { error } = await admin.from("mikrotik_respaldos").update({ completo: true, hash, cambio: previo ? previo.hash !== hash : null }).eq("router_id", router).eq("lote", lote);
  if (error) throw new Error(error.message);
  await admin.from("mikrotik_routers").update({ respaldo_en: new Date().toISOString(), respaldo_config: contenido }).eq("id", router);
  const { data: viejos } = await admin.from("mikrotik_respaldos").select("id").eq("router_id", router).order("creado_en", { ascending: false }).range(GUARDAR, GUARDAR + 50);
  if (viejos?.length) await admin.from("mikrotik_respaldos").delete().in("id", viejos.map((v: { id: string }) => v.id));
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
