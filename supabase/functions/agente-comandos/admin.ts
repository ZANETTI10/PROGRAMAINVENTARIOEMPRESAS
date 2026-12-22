// Usuario "Admin" de soporte en cada equipo: a quién se le pide crearlo y
// cómo se guarda lo que responde. La base lo guarda cifrado.

export type Equipo = {
  id: string; serial: string | null; usuario_admin: string | null; password_admin_cifrada: string | null;
  admin_estado: string | null; admin_en: string | null; carpeta_protegida: boolean | null;
};
export const CAMPOS_EQUIPO = "id, serial, usuario_admin, password_admin_cifrada, admin_estado, admin_en, carpeta_protegida";

const GENERICO = /^(to be filled by o\.?e\.?m\.?|default string|system serial number|chassis serial number|not specified|not applicable|none|n\/?a|n\/?t|no aplica|0+|1234567890?|x+|-+)$/i;
export function serialReal(v: unknown): string {
  const s = v ? String(v).trim() : "";
  return s.length >= 4 && !GENERICO.test(s) ? s : "";
}

// Mismo nombre de red pero otro serial = otro computador que heredó el
// nombre: a esa ficha no se le guarda nada.
// deno-lint-ignore no-explicit-any
function otroEquipo(e: Equipo, body: any): boolean {
  const a = serialReal(e.serial).toUpperCase(), b = serialReal(body.serial).toUpperCase();
  return a !== b && !!a;
}

// Usuario o clave que alguien digitó en la app (no los creó el agente).
const escritoAMano = (e: Equipo) => e.admin_estado !== "creado" && !!(e.usuario_admin || e.password_admin_cifrada);

// Los agentes viejos no mandan admin_existe: a ellos no se les pide nada.
// deno-lint-ignore no-explicit-any
export async function decidirAdmin(admin: any, e: Equipo, body: any): Promise<boolean> {
  if (otroEquipo(e, body)) return false;
  const anotar = async (estado: string) => {
    if (e.admin_estado !== estado) await admin.from("equipos").update({ admin_estado: estado, admin_en: new Date().toISOString(), admin_detalle: null }).eq("id", e.id);
    return false;
  };
  if (body.es_dominio === true) return await anotar("dominio");
  if (body.admin_existe === true) return e.admin_estado === "creado" ? false : await anotar("ya_existia");
  if (body.admin_existe !== false || escritoAMano(e)) return false;
  // Si falló, se vuelve a intentar al día siguiente.
  if (e.admin_estado === "error" && e.admin_en && Date.now() - new Date(e.admin_en).getTime() < 24 * 3600000) return false;
  return true; // no existe, o existía y formatearon el equipo
}

// deno-lint-ignore no-explicit-any
export async function guardarAdmin(admin: any, e: Equipo, body: any): Promise<{ cuerpo: unknown; estado: number }> {
  if (otroEquipo(e, body)) return { cuerpo: { guardado: false }, estado: 200 };
  const ahora = new Date().toISOString();
  if (body.estado === "error") {
    // Se deshace solo lo que se guardó en este mismo intento.
    const reciente = e.admin_estado === "creado" && !!e.admin_en && Date.now() - new Date(e.admin_en).getTime() < 10 * 60000;
    const deshacer = body.revertir === true && reciente ? { usuario_admin: null, password_admin_cifrada: null } : {};
    await admin.from("equipos").update({ ...deshacer, admin_estado: "error", admin_en: ahora, admin_detalle: String(body.detalle || "").slice(0, 300) }).eq("id", e.id);
    return { cuerpo: { ok: true }, estado: 200 };
  }
  const valor = String(body.clave || "");
  if (body.estado !== "creado" || body.usuario !== "Admin" || !/^([A-Z][a-z][2-9][a-z]-){3}[A-Z][a-z][2-9][a-z]$/.test(valor)) {
    return { cuerpo: { error: "Datos no válidos." }, estado: 400 };
  }
  if (escritoAMano(e)) return { cuerpo: { guardado: false }, estado: 200 };
  const { data: fila, error } = await admin.from("equipos")
    .update({ usuario_admin: "Admin", password_admin: valor, admin_estado: "creado", admin_en: ahora, admin_detalle: null })
    .eq("id", e.id).select("password_admin, password_admin_cifrada").maybeSingle();
  if (error) return { cuerpo: { error: "No se pudo guardar." }, estado: 400 };
  // Solo se confirma si quedó cifrada de verdad.
  return { cuerpo: { guardado: !!fila?.password_admin_cifrada && !fila.password_admin }, estado: 200 };
}
