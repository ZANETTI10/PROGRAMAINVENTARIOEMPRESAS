// ============================================================
// Edge Function: mikrotik-revision
// ------------------------------------------------------------
// Revisión de seguridad de los MikroTik de todas las empresas (o de uno).
// SOLO LECTURA: únicamente manda comandos "print"; el cliente de abajo
// rechaza cualquier otro. Solo la puede pedir un administrador.
//
// No se guardan claves, comunidades SNMP ni el código de los scripts: de
// estos últimos solo queda a qué sitios de internet se conectan.
// ============================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { analizar, type Config, type Fila } from "./analisis.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://admin.sagtech.com.co",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

class MikrotikApi {
  private conn: Deno.TcpConn | Deno.TlsConn;
  private buffer: Uint8Array<ArrayBufferLike> = new Uint8Array(0);

  private constructor(conn: Deno.TcpConn | Deno.TlsConn) {
    this.conn = conn;
  }

  static async conectar(host: string, puerto: number, ssl: boolean, timeoutMs = 7000): Promise<MikrotikApi> {
    const intento = ssl
      ? Deno.connectTls({ hostname: host, port: puerto })
      : Deno.connect({ hostname: host, port: puerto });

    const conn = await Promise.race([
      intento,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("No se pudo conectar (tiempo de espera agotado). Revisa la IP, el puerto y que el firewall lo permita.")), timeoutMs)
      ),
    ]);
    return new MikrotikApi(conn as Deno.TcpConn | Deno.TlsConn);
  }

  private codificarLongitud(len: number): Uint8Array {
    if (len < 0x80) return new Uint8Array([len]);
    if (len < 0x4000) {
      const l = len | 0x8000;
      return new Uint8Array([(l >> 8) & 0xff, l & 0xff]);
    }
    if (len < 0x200000) {
      const l = len | 0xc00000;
      return new Uint8Array([(l >> 16) & 0xff, (l >> 8) & 0xff, l & 0xff]);
    }
    if (len < 0x10000000) {
      const l = len | 0xe0000000;
      return new Uint8Array([(l >>> 24) & 0xff, (l >> 16) & 0xff, (l >> 8) & 0xff, l & 0xff]);
    }
    return new Uint8Array([0xf0, (len >>> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  }

  private async escribirPalabra(palabra: string) {
    const bytes = new TextEncoder().encode(palabra);
    const prefijo = this.codificarLongitud(bytes.length);
    const paquete = new Uint8Array(prefijo.length + bytes.length);
    paquete.set(prefijo, 0);
    paquete.set(bytes, prefijo.length);
    await this.conn.write(paquete);
  }

  private async enviarSentencia(palabras: string[]) {
    for (const p of palabras) await this.escribirPalabra(p);
    await this.conn.write(new Uint8Array([0]));
  }

  private concat(a: Uint8Array<ArrayBufferLike>, b: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike> {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }

  // Ojo: sin límite de tiempo aquí, si el puerto está abierto pero del
  // otro lado no habla el protocolo de la API (puerto equivocado, por
  // ejemplo el de WinBox) esta lectura se queda colgada para siempre —
  // eso frenaba TODO el dashboard, porque Promise.all espera a que
  // cada router termine. Por eso cada lectura tiene su propio tiempo
  // límite, aparte del de conectar() y del de comando().
  private async asegurarBytes(n: number, timeoutMs = 8000) {
    while (this.buffer.length < n) {
      const chunk = new Uint8Array(4096);
      const leidos = await Promise.race([
        this.conn.read(chunk),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("El router dejó de responder (puerto o protocolo incorrecto, probablemente).")), timeoutMs)
        ),
      ]);
      if (leidos === null) throw new Error("El router cerró la conexión inesperadamente.");
      this.buffer = this.concat(this.buffer, chunk.slice(0, leidos));
    }
  }

  private async leerByte(): Promise<number> {
    await this.asegurarBytes(1);
    const b = this.buffer[0];
    this.buffer = this.buffer.slice(1);
    return b;
  }

  private async leerBytes(n: number): Promise<Uint8Array<ArrayBufferLike>> {
    await this.asegurarBytes(n);
    const out = this.buffer.slice(0, n);
    this.buffer = this.buffer.slice(n);
    return out;
  }

  private async leerLongitud(): Promise<number> {
    const b0 = await this.leerByte();
    if ((b0 & 0x80) === 0) return b0;
    if ((b0 & 0xc0) === 0x80) {
      const b1 = await this.leerByte();
      return ((b0 & 0x3f) << 8) | b1;
    }
    if ((b0 & 0xe0) === 0xc0) {
      const b1 = await this.leerByte();
      const b2 = await this.leerByte();
      return ((b0 & 0x1f) << 16) | (b1 << 8) | b2;
    }
    if ((b0 & 0xf0) === 0xe0) {
      const b1 = await this.leerByte();
      const b2 = await this.leerByte();
      const b3 = await this.leerByte();
      return ((b0 & 0x0f) << 24) | (b1 << 16) | (b2 << 8) | b3;
    }
    const b1 = await this.leerByte();
    const b2 = await this.leerByte();
    const b3 = await this.leerByte();
    const b4 = await this.leerByte();
    return (b1 << 24) | (b2 << 16) | (b3 << 8) | b4;
  }

  private async leerPalabra(): Promise<string> {
    const len = await this.leerLongitud();
    if (len === 0) return "";
    const bytes = await this.leerBytes(len);
    return new TextDecoder().decode(bytes);
  }

  private async leerSentencia(): Promise<string[]> {
    const palabras: string[] = [];
    while (true) {
      const palabra = await this.leerPalabra();
      if (palabra === "") break;
      palabras.push(palabra);
    }
    return palabras;
  }

  // Única puerta para consultar: solo deja pasar comandos "print".
  leer(ruta: string, campos?: string): Promise<Fila[]> {
    if (!/^\/[a-z0-9\/-]+\/print$/.test(ruta)) throw new Error("Comando no permitido: esta revisión es de solo lectura.");
    return this.comando(campos ? [ruta, "=.proplist=" + campos] : [ruta], 15000);
  }

  private async comando(palabras: string[], timeoutMs = 9000): Promise<Fila[]> {
    await this.enviarSentencia(palabras);
    const filas: Fila[] = [];
    const limite = Date.now() + timeoutMs;
    let rechazo: string | null = null;

    while (true) {
      if (Date.now() > limite) throw new Error("El router no respondió a tiempo.");
      const sentencia = await this.leerSentencia();
      const tipo = sentencia[0];

      if (tipo === "!re") {
        const fila: Fila = {};
        for (const p of sentencia.slice(1)) {
          if (p.startsWith("=")) {
            const idx = p.indexOf("=", 1);
            if (idx > 0) fila[p.slice(1, idx)] = p.slice(idx + 1);
          }
        }
        filas.push(fila);
      } else if (tipo === "!done") {
        if (rechazo !== null) throw new Error(rechazo);
        return filas;
      } else if (tipo === "!trap") {
        // Después de un !trap el router manda igual su !done: hay que leerlo,
        // o el siguiente comando recibiría la respuesta de este.
        const msg = sentencia.find((p) => p.startsWith("=message="));
        rechazo = msg ? msg.slice("=message=".length) : "El router rechazó el comando.";
      } else if (tipo === "!fatal") {
        throw new Error("El router cerró la conexión: " + (sentencia[1] || ""));
      }
    }
  }

  async login(usuario: string, password: string) {
    await this.comando(["/login", "=name=" + usuario, "=password=" + password]);
  }

  cerrar() {
    try {
      this.conn.close();
    } catch (_e) {
      // ya estaba cerrada
    }
  }
}

async function revisar(r: Record<string, any>) {
  let api: MikrotikApi | null = null;
  try {
    api = await MikrotikApi.conectar(r.host, r.puerto, r.ssl);
    await api.login(r.usuario, r.password);
    const con = api;
    const fallidas: string[] = [];
    let cortado = false;
    // De a uno: comparten la misma conexión. Si uno no existe en esa versión
    // se anota y se sigue; si la conexión se cae, no se insiste.
    const leer = async (clave: string, ruta: string, campos?: string): Promise<Fila[]> => {
      if (cortado) { fallidas.push(clave); return []; }
      try {
        return await con.leer(ruta, campos);
      } catch (e) {
        fallidas.push(clave);
        if (/tiempo|dejó de responder|cerró/i.test(String((e as Error)?.message))) cortado = true;
        return [];
      }
    };
    const uno = async (clave: string, ruta: string, campos?: string) => (await leer(clave, ruta, campos))[0] || {};

    const c: Config = {
      recurso: await uno("recurso", "/system/resource/print"),
      identidad: (await uno("identidad", "/system/identity/print")).name || null,
      placa: await uno("placa", "/system/routerboard/print"),
      servicios: await leer("servicios", "/ip/service/print"),
      usuarios: await leer("usuarios", "/user/print"),
      filtro: await leer("filtro", "/ip/firewall/filter/print"),
      crudo: await leer("crudo", "/ip/firewall/raw/print"),
      nat: await leer("nat", "/ip/firewall/nat/print"),
      miembros: await leer("listas", "/interface/list/member/print"),
      direcciones: await leer("direcciones", "/ip/address/print"),
      rutas: await leer("rutas", "/ip/route/print"),
      dns: await uno("dns", "/ip/dns/print"),
      snmp: await uno("snmp", "/snmp/print"),
      comunidades: await leer("comunidades", "/snmp/community/print", "name,addresses,disabled"),
      socks: await uno("socks", "/ip/socks/print"),
      proxy: await uno("proxy", "/ip/proxy/print"),
      btest: await uno("btest", "/tool/bandwidth-server/print"),
      tareas: await leer("tareas", "/system/scheduler/print"),
      scripts: await leer("scripts", "/system/script/print"),
      pptp: await uno("pptp", "/interface/pptp-server/server/print"),
      l2tp: await uno("l2tp", "/interface/l2tp-server/server/print"),
      vlans: await leer("vlans", "/interface/vlan/print"),
      dhcp: await leer("dhcp", "/ip/dhcp-server/print"),
      colas: await leer("colas", "/queue/simple/print"),
      colasArbol: await leer("arbol", "/queue/tree/print"),
      log: await leer("log", "/log/print"),
      vpnUsuarios: (await leer("vpn", "/ppp/secret/print", "name")).length,
      fallidas,
    };
    if (fallidas.includes("recurso")) throw new Error("El router dejó de responder a mitad de la revisión.");
    return { conectado: true, ...analizar(c, r.wan_interface), error: null };
  } catch (e) {
    return { conectado: false, nivel: null, hallazgos: [], resumen: {}, error: String((e as Error)?.message || e).slice(0, 300) };
  } finally {
    api?.cerrar();
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    if (!token) return json({ error: "No autenticado." }, 401);
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data: quien, error: errQuien } = await admin.auth.getUser(token);
    if (errQuien || !quien?.user) return json({ error: "Sesión inválida." }, 401);
    const { data: perfil } = await admin.from("usuarios_perfil").select("rol").eq("id", quien.user.id).maybeSingle();
    if (perfil?.rol !== "admin") return json({ error: "Solo un administrador puede revisar los routers." }, 403);

    const body = await req.json().catch(() => ({}));
    let consulta = admin.from("mikrotik_routers").select("id, empresa_id, host, puerto, usuario, password, ssl, wan_interface").eq("via_agente", false);
    if (body.router_id) consulta = consulta.eq("id", String(body.router_id));
    const { data: routers, error } = await consulta;
    if (error) return json({ error: error.message }, 400);

    const limite = (r: Record<string, any>) => Promise.race([
      revisar(r),
      new Promise<Record<string, any>>((ok) => setTimeout(() => ok({ conectado: false, nivel: null, hallazgos: [], resumen: {}, error: "El router tardó más de 90 segundos." }), 90000)),
    ]);
    const filas = await Promise.all((routers || []).map(async (r) => ({ router_id: r.id, empresa_id: r.empresa_id, hecho_en: new Date().toISOString(), ...(await limite(r)) })));
    if (filas.length) {
      const { error: errGuardar } = await admin.from("mikrotik_revisiones").upsert(filas, { onConflict: "router_id" });
      if (errGuardar) return json({ error: errGuardar.message }, 400);
    }
    return json({ revisados: filas.length, sin_conexion: filas.filter((f) => !f.conectado).length });
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
