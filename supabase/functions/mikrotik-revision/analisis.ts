// ============================================================
// Análisis de seguridad de un MikroTik a partir de su configuración.
// Funciones puras (sin red ni base de datos) para poder probarlas.
//
// "Abierto a internet" se calcula siguiendo las reglas del firewall en
// orden, como lo haría el router con un equipo cualquiera de internet
// que abre una conexión nueva. Es una lectura de la configuración, no un
// escaneo: si una regla usa una condición que aquí no se entiende, el
// resultado se marca como "por confirmar".
// ============================================================

export type Fila = Record<string, string>;
export type Nivel = "critico" | "alto" | "medio" | "ok";
export type Hallazgo = { nivel: Nivel; titulo: string; detalle: string };

export type Config = {
  recurso: Fila; identidad: string | null; placa: Fila;
  servicios: Fila[]; usuarios: Fila[]; filtro: Fila[]; crudo: Fila[]; nat: Fila[];
  miembros: Fila[]; direcciones: Fila[]; rutas: Fila[]; dns: Fila; snmp: Fila; comunidades: Fila[];
  socks: Fila; proxy: Fila; btest: Fila; tareas: Fila[]; scripts: Fila[]; pptp: Fila; l2tp: Fila;
  vlans: Fila[]; dhcp: Fila[]; colas: Fila[]; colasArbol: Fila[]; log: Fila[]; vpnUsuarios: number;
  fallidas: string[];
};

const si = (v?: string) => v === "true" || v === "yes";

export function version(texto: string): number[] {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(texto || "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : [];
}
const menor = (a: number[], b: number[]) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
};
// Versiones con el arreglo, según mikrotik.com/supportsec (dic 2026).
export function fallas(v: number[]) {
  if (!v.length) return { ssh: false, web: false, tcp: false, vieja: false };
  const v6 = v[0] === 6;
  return {
    // CVE-2026-67279: comandos por SSH sin clave. Ya se usó en ataques reales.
    ssh: v6 ? menor(v, [6, 49, 21]) : menor(v, [7, 23, 4]) || (v[1] === 24 && v[2] < 2),
    // CVE-2026-84411: tomar el router por la página web (www / www-ssl).
    web: v6 ? menor(v, [6, 49, 23]) : menor(v, [7, 23, 8]),
    // CVE-2026-98432: reiniciarlo por cualquier puerto TCP abierto. Solo v7.
    tcp: !v6 && (menor(v, [7, 24, 6]) || (v[1] === 25 && v[2] < 1)),
    vieja: v6 ? menor(v, [6, 49, 24]) : menor(v, [7, 24, 6]),
  };
}

const ipNum = (ip: string) => {
  const p = ip.split(".").map(Number);
  return p.length === 4 && p.every((n) => n >= 0 && n <= 255) ? ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0 : null;
};
export function contiene(regla: string, ip: string): boolean {
  const n = ipNum(ip);
  if (n === null) return false;
  if (regla.includes("-")) {
    const [a, b] = regla.split("-").map(ipNum);
    return a !== null && b !== null && n >= a && n <= b;
  }
  const [red, bits = "32"] = regla.split("/");
  const r = ipNum(red);
  if (r === null) return false;
  if (Number(bits) === 0) return true;
  const mascara = (0xffffffff << (32 - Number(bits))) >>> 0;
  return ((n & mascara) >>> 0) === ((r & mascara) >>> 0);
}
export const esPrivada = (ip: string) =>
  ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "127.0.0.0/8"].some((r) => contiene(r, ip));

export function enPuertos(lista: string, puerto: number): boolean {
  return lista.split(",").some((p) => {
    const [a, b] = p.trim().split("-").map(Number);
    return b ? puerto >= a && puerto <= b : puerto === a;
  });
}

type Paquete = { proto: "tcp" | "udp"; puerto: number; destino: string | null; wan: string; natted: boolean };
type Veredicto = { abierto: boolean; duda: boolean };

const IGNORAR = new Set([".id", "chain", "action", "bytes", "packets", "comment", "log", "log-prefix", "dynamic", "disabled",
  "invalid", "jump-target", "reject-with", "address-list", "address-list-timeout", "to-addresses", "to-ports", "creation-time", ".nextid", ".about", "hw-offload"]);

// ¿La regla aplica a este paquete? "?" = usa algo que no sabemos evaluar.
function aplica(r: Fila, p: Paquete, listas: Map<string, Set<string>>): boolean | "?" {
  let duda = false;
  for (const [clave, crudo] of Object.entries(r)) {
    if (IGNORAR.has(clave) || crudo === "") continue;
    const no = crudo.startsWith("!");
    const v = no ? crudo.slice(1) : crudo;
    let ok: boolean | null = null;
    switch (clave) {
      case "protocol": ok = v === p.proto || v === (p.proto === "tcp" ? "6" : "17"); break;
      case "dst-port": case "port": ok = enPuertos(v, p.puerto); break;
      case "in-interface": ok = v === p.wan; break;
      case "in-interface-list": ok = v === "all" || !!listas.get(v)?.has(p.wan); break;
      case "connection-state": ok = v.split(",").includes("new"); break;
      case "connection-nat-state": ok = v.split(",").includes("dstnat") === p.natted && v !== "srcnat"; break;
      // Un equipo cualquiera de internet: no está en ninguna lista ni red puntual.
      case "src-address": ok = v === "0.0.0.0/0"; break;
      case "src-address-list": case "src-mac-address": ok = false; break;
      case "dst-address": ok = p.destino ? contiene(v, p.destino) : null; break;
      case "dst-address-type": ok = p.natted ? null : v.split(",").includes("local"); break;
      case "ipsec-policy": ok = v.endsWith("none"); break;
      case "fragment": case "hotspot": case "layer7-protocol": case "content": case "tls-host": case "p2p": case "tcp-flags": case "ipv4-options":
      case "connection-mark": case "packet-mark": case "routing-mark": case "src-port": case "psd": case "connection-bytes": case "connection-rate": ok = false; break;
      default: ok = null;
    }
    if (ok === null) { duda = true; continue; }
    if (ok === no) return false;
  }
  return duda ? "?" : true;
}

export function recorrer(reglas: Fila[], cadena: string, p: Paquete, listas: Map<string, Set<string>>, nivel = 0): Veredicto | null {
  let duda = false;
  for (const r of reglas) {
    if (r.chain !== cadena || si(r.disabled) || si(r.invalid)) continue;
    const a = aplica(r, p, listas);
    if (a === false) continue;
    const accion = r.action || "accept";
    if (accion === "jump") {
      const d = nivel < 6 ? recorrer(reglas, r["jump-target"], p, listas, nivel + 1) : null;
      if (d && a === true) return { abierto: d.abierto, duda: d.duda || duda };
      if (d) duda = true;
      continue;
    }
    if (accion === "return") { if (a === true) return null; duda = true; continue; }
    const cierra = ["drop", "reject", "tarpit"].includes(accion);
    if (!cierra && !["accept", "fasttrack-connection", "notrack"].includes(accion)) continue;
    if (accion === "notrack") continue;
    if (a === "?") { duda = true; continue; }
    return { abierto: !cierra, duda };
  }
  return duda ? { abierto: true, duda: true } : null;
}

export function listasInterfaz(miembros: Fila[]) {
  const m = new Map<string, Set<string>>();
  for (const x of miembros) {
    if (si(x.disabled)) continue;
    if (!m.has(x.list)) m.set(x.list, new Set());
    m.get(x.list)!.add(x.interface);
  }
  return m;
}

// Interfaces por donde sale a internet (ruta por defecto activa).
export function salidas(rutas: Fila[], configurada: string): string[] {
  const w = new Set<string>();
  for (const r of rutas) {
    if (r["dst-address"] !== "0.0.0.0/0" || si(r.disabled) || r.active !== "true") continue;
    const inmediata = r["immediate-gw"] || "";
    const via = / via\s+(.+?)(?:,|$)/.exec(r["gateway-status"] || "");
    if (inmediata.includes("%")) w.add(inmediata.split("%").pop()!);
    else if (via) w.add(via[1].trim());
    else if (r.gateway && ipNum(r.gateway) === null) w.add(r.gateway.replace(/^.*%/, ""));
    else if (inmediata && ipNum(inmediata) === null) w.add(inmediata);
  }
  if (!w.size && configurada) w.add(configurada);
  return [...w];
}

const SERVICIO: Record<string, string> = { api: "API sin cifrar", "api-ssl": "API cifrada", ftp: "FTP", ssh: "SSH", telnet: "Telnet", winbox: "WinBox", www: "Página web", "www-ssl": "Página web segura" };
const DELICADOS: Record<number, string> = { 3389: "Escritorio remoto", 445: "Carpetas compartidas", 139: "Carpetas compartidas", 1433: "Base de datos SQL Server", 1521: "Base de datos Oracle", 3306: "Base de datos MySQL", 3050: "Base de datos Firebird", 5432: "Base de datos PostgreSQL", 5900: "VNC", 23: "Telnet", 22: "SSH", 21: "FTP", 5985: "Administración de Windows" };

export function analizar(c: Config, wanConfigurada: string) {
  const v = version(c.recurso.version || "");
  const f = fallas(v);
  const listas = listasInterfaz(c.miembros);
  const wans = salidas(c.rutas, wanConfigurada);
  const h: Hallazgo[] = [];
  const poner = (nivel: Nivel, titulo: string, detalle: string) => h.push({ nivel, titulo, detalle });
  const ipDe = (w: string) => c.direcciones.find((d) => (d["actual-interface"] === w || d.interface === w) && !si(d.disabled))?.address?.split("/")[0] ?? null;
  const sinFiltro = c.fallidas.includes("filtro");

  const probar = (puerto: number, proto: "tcp" | "udp"): Veredicto => {
    let res: Veredicto = { abierto: false, duda: false };
    for (const wan of wans) {
      const p: Paquete = { proto, puerto, destino: ipDe(wan), wan, natted: false };
      const crudo = recorrer(c.crudo, "prerouting", p, listas);
      if (crudo && !crudo.abierto) continue;
      const d = recorrer(c.filtro, "input", p, listas) ?? { abierto: true, duda: false };
      if (d.abierto) res = { abierto: true, duda: res.abierto ? res.duda && d.duda : d.duda };
    }
    return sinFiltro ? { abierto: res.abierto, duda: true } : res;
  };

  // ---- Servicios de administración ----
  const vistos = new Set<string>();
  const servicios = c.servicios.filter((s) => !si(s.dynamic) && !vistos.has(s.name) && vistos.add(s.name)).map((s) => {
    const activo = !si(s.disabled);
    const permitidas = (s.address || "").split(",").map((x) => x.trim()).filter(Boolean);
    const limitado = permitidas.length > 0 && !permitidas.includes("0.0.0.0/0");
    const d = activo ? probar(Number(s.port), "tcp") : { abierto: false, duda: false };
    return { nombre: s.name, puerto: Number(s.port), activo, limitado, permitidas, abierto: d.abierto && !limitado, duda: d.duda };
  });
  const abiertos = servicios.filter((s) => s.abierto);
  const dudaTxt = (d: boolean) => (d ? " (por confirmar: hay reglas que no se pudieron evaluar)" : "");
  const abierto = (n: string) => abiertos.find((s) => s.nombre === n);

  if (abierto("ssh") && f.ssh) poner("critico", "SSH abierto a internet con una falla que permite entrar sin clave", `Puerto ${abierto("ssh")!.puerto}, RouterOS ${v.join(".")}. MikroTik confirma que esta falla (CVE-2026-67279) ya se usó en ataques${dudaTxt(abierto("ssh")!.duda)}.`);
  for (const n of ["www", "www-ssl"]) {
    if (abierto(n) && f.web) poner("critico", "Página web del router abierta a internet con una falla crítica", `${SERVICIO[n]}, puerto ${abierto(n)!.puerto}. Permite tomar el control del router (CVE-2026-84411)${dudaTxt(abierto(n)!.duda)}.`);
  }
  if (abierto("telnet")) poner("critico", "Telnet abierto a internet", `Puerto ${abierto("telnet")!.puerto}. La clave viaja sin cifrar${dudaTxt(abierto("telnet")!.duda)}.`);
  const otros = abiertos.filter((s) => s.nombre !== "telnet" && !(s.nombre === "ssh" && f.ssh) && !(s.nombre.startsWith("www") && f.web));
  if (otros.length) poner("alto", "Accesos de administración abiertos a cualquiera en internet", otros.map((s) => `${SERVICIO[s.nombre] || s.nombre} (${s.puerto})${s.duda ? " por confirmar" : ""}`).join(", ") + ".");
  if (f.tcp && abiertos.length) poner("alto", "Lo pueden reiniciar o tumbar desde internet", `RouterOS ${v.join(".")} con puertos abiertos (CVE-2026-98432).`);

  // ---- Otros servicios ----
  if (si(c.dns["allow-remote-requests"])) {
    const d = probar(53, "udp");
    if (d.abierto) poner("alto", "El DNS del router responde a internet", `Lo pueden usar para atacar a otros y consume el internet del cliente${dudaTxt(d.duda)}.`);
  }
  if (si(c.snmp.enabled)) {
    const d = probar(161, "udp");
    const publica = c.comunidades.some((x) => x.name === "public" && !si(x.disabled) && (!x.addresses || /(^|,)(0\.0\.0\.0\/0|::\/0)/.test(x.addresses)));
    if (d.abierto) poner(publica ? "alto" : "medio", "SNMP visible desde internet", (publica ? "Usa la comunidad que viene de fábrica: cualquiera lee datos del router" : "Conviene limitarlo a la red interna") + dudaTxt(d.duda) + ".");
  }
  if (si(c.socks.enabled)) poner("critico", "Tiene un proxy SOCKS encendido", "Casi nadie lo usa y es la señal más común de un MikroTik hackeado. Confirmar quién lo puso.");
  if (si(c.proxy.enabled)) poner("alto", "Tiene el proxy web encendido", "También lo usan los atacantes. Confirmar si alguien lo necesita.");
  if (si(c.btest.enabled) && probar(2000, "tcp").abierto) poner("medio", "Prueba de velocidad abierta a internet", "El bandwidth server responde por el puerto 2000; se puede apagar.");
  if (si(c.pptp.enabled)) poner("alto", "VPN PPTP encendida", "Es un tipo de VPN con cifrado ya roto. Conviene pasar a WireGuard o L2TP/IPsec.");

  // ---- Puertos publicados hacia equipos internos ----
  const publicados = c.nat.filter((r) => r.chain === "dstnat" && !si(r.disabled) && !si(r.dynamic) && ["dst-nat", "netmap"].includes(r.action)).flatMap((r) => {
    const deWan = (!r["in-interface"] || (r["in-interface"].startsWith("!") ? !wans.includes(r["in-interface"].slice(1)) : wans.includes(r["in-interface"])));
    const ln = r["in-interface-list"];
    const deLista = !ln || (ln.startsWith("!") ? !wans.some((w) => listas.get(ln.slice(1))?.has(w)) : ln === "all" || wans.some((w) => listas.get(ln)?.has(w)));
    if (!deWan || !deLista) return [];
    const origen = r["src-address"] || r["src-address-list"] || "";
    const limitado = !!origen && !origen.startsWith("!") && origen !== "0.0.0.0/0";
    const externo = r["dst-port"] || "todos";
    const interno = r["to-ports"] || externo;
    const destino = r["to-addresses"] || "";
    const primero = parseInt(interno, 10);
    const proto = r.protocol === "udp" ? "udp" as const : "tcp" as const;
    let d: Veredicto = { abierto: true, duda: false };
    if (primero) d = recorrer(c.filtro, "forward", { proto, puerto: primero, destino: destino.split("-")[0], wan: wans[0], natted: true }, listas) ?? d;
    const que = Object.entries(DELICADOS).filter(([p]) => interno !== "todos" && enPuertos(interno, Number(p))).map(([, n]) => n);
    return [{ externo, interno, destino, proto: r.protocol || "todos", limitado, abierto: d.abierto && !limitado, duda: d.duda, delicado: que, nota: r.comment || "" }];
  });
  const abiertosNat = publicados.filter((p) => p.abierto);
  const graves = abiertosNat.filter((p) => p.delicado.length || p.externo === "todos");
  const linea = (p: typeof publicados[number]) => `${p.externo} → ${p.destino}${p.interno !== p.externo ? ":" + p.interno : ""}${p.delicado.length ? " " + p.delicado.join("/") : ""}${p.nota ? ` (${p.nota})` : ""}`;
  if (graves.length) poner("critico", "Equipos internos delicados publicados a internet", graves.slice(0, 12).map(linea).join("; ") + ".");
  const normales = abiertosNat.filter((p) => !graves.includes(p));
  if (normales.length) poner("medio", `${normales.length} puerto(s) publicados hacia equipos internos`, normales.slice(0, 15).map(linea).join("; ") + (normales.length > 15 ? "…" : "") + ". Confirmar cuáles se usan.");

  // ---- Usuarios ----
  const usuarios = c.usuarios.map((u) => ({ nombre: u.name, grupo: u.group, activo: !si(u.disabled), limitado: !!u.address && u.address !== "0.0.0.0/0", ultimo: u["last-logged-in"] || null }));
  const totales = usuarios.filter((u) => u.activo && u.grupo === "full");
  if (totales.some((u) => u.nombre === "admin")) poner("medio", "El usuario \"admin\" sigue activo con todos los permisos", "Es el primero que prueban los atacantes. Mejor uno con otro nombre.");
  if (totales.length > 2) poner("medio", `${totales.length} usuarios con todos los permisos`, totales.map((u) => u.nombre).join(", ") + ". Confirmar que todos sigan siendo necesarios.");
  const intentos = c.log.filter((l) => /login failure/i.test(l.message || ""));
  if (intentos.length >= 5) poner(abiertos.length ? "alto" : "medio", `${intentos.length} intentos fallidos de entrar en el registro reciente`, `Último: ${intentos[intentos.length - 1].time || "?"}.`);

  // ---- Tareas que bajan o mandan cosas a internet (solo se guarda el sitio, no el código) ----
  const conexiones = [...c.tareas.map((t) => ({ t, tipo: "tarea", codigo: t["on-event"] })), ...c.scripts.map((t) => ({ t, tipo: "script", codigo: t.source }))]
    .filter(({ t }) => !si(t.disabled))
    .map(({ t, tipo, codigo }) => ({ tipo, nombre: t.name, sitios: [...new Set([...(codigo || "").matchAll(/(?:https?|s?ftp|tftp):\/\/(?:[^\s"'\/@]*@)?([^\/\s"'\\?:]+)/gi)].map((m) => m[1].toLowerCase()))] }))
    .filter((x) => x.sitios.length);
  const ajenas = conexiones.filter((x) => x.sitios.some((s) => !/(^|\.)supabase\.co$|(^|\.)sagtech\.com\.co$/.test(s)));
  if (ajenas.length) poner("alto", "Tareas que se conectan a sitios de internet", ajenas.map((x) => `${x.nombre} → ${x.sitios.join(", ")}`).join("; ") + ". Confirmar que las pusiste tú.");

  // ---- Protección general, versión y buenas prácticas ----
  const cierraEntrada = !sinFiltro && wans.length > 0 && !probar(64999, "tcp").abierto;
  if (!sinFiltro && !cierraEntrada) poner("alto", "El firewall no cierra lo que entra de internet", "Falta la regla final que bloquea todo lo que no esté permitido.");
  if (f.vieja) poner(f.ssh || f.web ? "alto" : "medio", "RouterOS desactualizado", `Tiene ${v.join(".")}. La versión estable de larga duración es ${v[0] === 6 ? "6.49.24" : "7.24.7"}.`);
  const qos = [...c.colas, ...c.colasArbol].filter((q) => !si(q.disabled)).length;

  const orden = { critico: 0, alto: 1, medio: 2, ok: 3 };
  h.sort((a, b) => orden[a.nivel] - orden[b.nivel]);
  return {
    nivel: (h[0]?.nivel ?? "ok") as Nivel,
    hallazgos: h,
    resumen: {
      identidad: c.identidad, modelo: c.recurso["board-name"] || c.placa.model || null, serial: c.placa["serial-number"] || null,
      version: c.recurso.version || null, encendido: c.recurso.uptime || null, cpu: Number(c.recurso["cpu-load"] ?? 0),
      wans, servicios, publicados, usuarios, conexiones,
      vlans: c.vlans.filter((x) => !si(x.disabled)).map((x) => `${x.name} (${x["vlan-id"]})`),
      redes: c.dhcp.filter((x) => !si(x.disabled)).length, colas: qos, dns: c.dns.servers || c.dns["dynamic-servers"] || null,
      l2tp: si(c.l2tp.enabled), vpn_usuarios: c.vpnUsuarios, reglas_filtro: c.filtro.filter((x) => !si(x.dynamic)).length,
      cierra_entrada: cierraEntrada, intentos_fallidos: intentos.length, no_leido: c.fallidas,
    },
  };
}
