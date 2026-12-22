// ============================================================
// Helpdesk TI — lógica de la app (usa Supabase como backend)
// ============================================================

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let sesion = null;
let perfil = null; // { rol: 'admin' | 'tecnico', nombre }
let empresas = [];
let empresaInvActual = null;
let empresaCredActual = null;
// Empresa "recordada" entre Inventario, Contraseñas y Monitoreo: elegirla
// en cualquiera de esas tres vistas la deja lista en las otras dos, para
// no tener que reelegirla cada vez que se cambia de pestaña revisando el
// mismo cliente.
let empresaSeleccionadaGlobal = null;

const $ = (id) => document.getElementById(id);

function toast(msg, isError) {
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast visible" + (isError ? " error" : "");
  setTimeout(() => { t.className = "toast"; }, 3500);
}

// ------------------------------------------------------------
// Auth
// ------------------------------------------------------------

async function init() {
  const { data } = await sb.auth.getSession();
  if (data.session) {
    await entrarApp(data.session);
  } else {
    mostrarLogin();
  }
}

function mostrarLogin() {
  $("loginWrap").style.display = "flex";
  $("appShell").classList.remove("visible");
}

async function entrarApp(session) {
  sesion = session;

  const { data: perfilData, error } = await sb
    .from("usuarios_perfil")
    .select("rol, nombre")
    .eq("id", session.user.id)
    .maybeSingle();

  if (error) {
    console.error(error);
  }
  perfil = perfilData || { rol: "tecnico", nombre: session.user.email };
  window.miUsuarioId = session.user.id;

  $("loginWrap").style.display = "none";
  $("appShell").classList.add("visible");
  $("userEmail").textContent = emailAUsuario(session.user.email);
  $("rolBadge").textContent = perfil.rol === "admin" ? "administrador" : "técnico";

  const nombrePersonal = (perfil.nombre || emailAUsuario(session.user.email) || "MI").toString().toUpperCase();
  $("navPersonalLabel").textContent = nombrePersonal + " PERSONAL";
  $("personalTitulo").textContent = nombrePersonal + " PERSONAL";
  $("personalNombre").value = perfil.nombre || "";

  $("navEquipo").style.display = perfil.rol === "admin" ? "flex" : "none";
  // Finanzas: solo el usuario dueño (tabla fin_acceso). La base lo exige igual con RLS.
  $("navFinanzas").style.display = "none";
  $("navMisPend").style.display = "none";
  $("navLicencias").style.display = "none";
  sb.rpc("fin_es_dueno").then(({ data }) => {
    window.finEsDueno = data === true;
    $("navFinanzas").style.display = window.finEsDueno ? "flex" : "none";
    $("navMisPend").style.display = window.finEsDueno ? "flex" : "none";
    $("navLicencias").style.display = window.finEsDueno ? "flex" : "none";
    if (window.finEsDueno && typeof cargarLicencias === "function") cargarLicencias();
    if (typeof cargarInicio === "function") cargarInicio();
  });
  $("btnSincronizarHoraTodos").style.display = perfil.rol === "admin" ? "inline-block" : "none";

  await cargarEmpresas();
  await cargarPersonal();
  if (perfil.rol === "admin") await cargarUsuarios();
  cargarDashboard();
  cargarTecnicosLista();
  cancelarEdicionReporte();
  cargarReportesPorDia();
  cargarEquiposRevision();
  cargarPendientes();
  cargarRecordatorios();
}

function usuarioAEmail(valor) {
  valor = valor.trim();
  if (!valor) return valor;
  return valor.includes("@") ? valor : `${valor}@${USUARIO_DOMINIO}`;
}

// Para mostrar en pantalla: si es del dominio interno, muestra solo el
// nombre de usuario en vez del correo falso completo.
function emailAUsuario(email) {
  if (!email) return "";
  const sufijo = "@" + USUARIO_DOMINIO;
  return email.endsWith(sufijo) ? email.slice(0, -sufijo.length) : email;
}

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginError").textContent = "";
  $("loginBtn").disabled = true;
  const email = usuarioAEmail($("loginEmail").value);
  const password = $("loginPassword").value;

  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  $("loginBtn").disabled = false;

  if (error) {
    $("loginError").textContent = "Correo o contraseña incorrectos.";
    return;
  }
  await entrarApp(data.session);
});

$("logoutBtn").addEventListener("click", async () => {
  await sb.auth.signOut();
  sesion = null;
  perfil = null;
  window.finEsDueno = false;
  if (window.finReset) window.finReset();
  mostrarLogin();
});

// ------------------------------------------------------------
// Navegación entre vistas
// ------------------------------------------------------------

document.querySelectorAll(".nav-btn[data-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-btn[data-view]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    $("view-" + btn.dataset.view).classList.add("active");
    sincronizarSelectorEmpresaAlCambiarDeVista(btn.dataset.view);
  });
});

// Config de qué select y qué variable "actual" tiene cada una de las tres
// vistas que comparten la empresa seleccionada.
const VISTAS_CON_EMPRESA = {
  inventario: { select: "invEmpresaSelect", actual: () => empresaInvActual },
  credenciales: { select: "credEmpresaSelect", actual: () => empresaCredActual },
  monitoreo: { select: "monEmpresaSelect", actual: () => empresaMonitoreoActual },
  reportes: { select: "repEmpresaSelect", actual: () => empresaRepActual },
};

// Deja la misma empresa marcada en los otros dos selects (sin disparar su
// carga todavía — eso solo pasa si de verdad se entra a esa vista).
function sincronizarEmpresaGlobal(id) {
  empresaSeleccionadaGlobal = id || null;
  Object.values(VISTAS_CON_EMPRESA).forEach((cfg) => {
    const sel = $(cfg.select);
    if (sel && sel.value !== (id || "")) sel.value = id || "";
  });
}

// Al entrar a Inventario/Contraseñas/Monitoreo, si ya hay una empresa
// "recordada" de otra de las tres vistas y esta todavía no la tiene
// cargada, la selecciona y dispara su carga — así no toca repetir el
// mismo clic en cada pestaña para revisar al mismo cliente.
function sincronizarSelectorEmpresaAlCambiarDeVista(vista) {
  const cfg = VISTAS_CON_EMPRESA[vista];
  if (!cfg || !empresaSeleccionadaGlobal || cfg.actual() === empresaSeleccionadaGlobal) return;
  const sel = $(cfg.select);
  if (!sel) return;
  sel.value = empresaSeleccionadaGlobal;
  sel.dispatchEvent(new Event("change"));
}

// ------------------------------------------------------------
// Dashboard general — resumen del estado de TODAS las empresas de un
// vistazo (usa la misma Edge Function "mikrotik-estado", en modo
// liviano con { todas: true }, que consulta todos los routers en
// paralelo entre sí sin medir tráfico de cada interfaz, para que sea
// rápido aunque haya muchas empresas).
// ------------------------------------------------------------

$("btnActualizarDashboard").addEventListener("click", cargarDashboard);
$("btnSincronizarHoraTodos").addEventListener("click", () => sincronizarHoraTodos($("btnSincronizarHoraTodos")));

// Guarda lo último que cargó el Dashboard (con los id de cada router) para
// que "Sincronizar hora en todos" pueda recorrer todos los routers sin
// tener que pedirlos de nuevo por separado.
let ultimoDashboardItems = [];

// Auto-actualización del Dashboard: revisa todo solo cada 3 minutos, y
// solo mientras la pestaña Dashboard esté realmente abierta (si el
// técnico está en Inventario o Monitoreo, no tiene sentido seguir
// golpeando todos los routers de fondo). La preferencia (activado o no)
// se recuerda entre visitas con localStorage.
let autoRefreshDashTimer = null;

function vistaDashboardActiva() {
  return $("view-dashboard")?.classList.contains("active");
}

function aplicarAutoRefreshDash() {
  if (autoRefreshDashTimer) { clearInterval(autoRefreshDashTimer); autoRefreshDashTimer = null; }
  if (!$("chkAutoActualizarDash").checked) return;
  autoRefreshDashTimer = setInterval(() => {
    if (vistaDashboardActiva() && !$("btnActualizarDashboard").disabled) cargarDashboard();
  }, 3 * 60 * 1000);
}

$("chkAutoActualizarDash").addEventListener("change", () => {
  try { localStorage.setItem("autoActualizarDash", $("chkAutoActualizarDash").checked ? "1" : "0"); } catch (_e) { /* ignorar */ }
  aplicarAutoRefreshDash();
});

try {
  $("chkAutoActualizarDash").checked = localStorage.getItem("autoActualizarDash") === "1";
} catch (_e) { /* ignorar */ }
aplicarAutoRefreshDash();

async function cargarDashboard() {
  cargarEquiposStale(); // aparte, no bloquea el resto si falla
  $("btnActualizarDashboard").disabled = true;
  $("btnActualizarDashboard").textContent = "Actualizando…";
  $("dashMensaje").style.display = "none";

  const [{ data, error }, serversRes] = await Promise.all([
    sb.functions.invoke("mikrotik-estado", { body: { todas: true } }),
    sb.functions.invoke("mikrotik-servidores", { body: { accion: "verificar_todo" } }),
  ]);

  $("btnActualizarDashboard").disabled = false;
  $("btnActualizarDashboard").textContent = "Actualizar estado";

  if (error || data?.error) {
    $("dashMensaje").style.display = "block";
    $("dashMensaje").textContent = "Error: " + (data?.error || error.message);
    $("dashGrid").innerHTML = "";
    return;
  }

  // Solo las empresas marcadas para el Dashboard (se eligen con "⚙ Elegir empresas").
  const ocultasDash = new Set(empresas.filter((e) => e.en_dashboard === false).map((e) => e.id));
  let items = (data.empresas || []).filter((it) => !ocultasDash.has(it.empresa_id));

  // Estado de los servidores vigilados de cada empresa: esto SÍ hizo
  // ping en vivo a cada uno (vía el router de esa empresa) justo ahora,
  // no es el último dato guardado — por eso "Actualizar estado" también
  // actualiza si un servidor está encendido o apagado, no solo el router.
  const servidoresPorEmpresa = new Map();
  (serversRes.data?.empresas || []).forEach((emp) => {
    const lista = emp.servidores || [];
    if (lista.length === 0) return;
    const entry = { total: lista.length, enLinea: 0, caidos: 0, sinDatos: 0 };
    lista.forEach((s) => { if (s.en_linea) entry.enLinea++; else entry.caidos++; });
    servidoresPorEmpresa.set(emp.empresa_id, entry);
  });
  items = items.map((item) => ({ ...item, servidores: servidoresPorEmpresa.get(item.empresa_id) || null }));

  if (items.length === 0) {
    $("dashMensaje").style.display = "block";
    $("dashMensaje").textContent = "Todavía no hay empresas registradas.";
    $("dashGrid").innerHTML = "";
    $("dashResumen").style.display = "none";
    return;
  }

  // Las que necesitan atención primero, luego advertencias, luego las
  // que están bien, y al final las que no tienen router — así lo grave
  // se ve de una vez arriba, sin tener que bajar a buscarlo entre las
  // demás empresas (el orden alfabético que trae el servidor se
  // conserva dentro de cada grupo, gracias a que sort() es estable).
  const RANGO_NIVEL_DASH = { alerta: 0, advertencia: 1, ok: 2, sinRouter: 3 };
  items = items.slice().sort((a, b) => RANGO_NIVEL_DASH[estadoEmpresaDash(a).nivel] - RANGO_NIVEL_DASH[estadoEmpresaDash(b).nivel]);

  // Guarda, por empresa, desde cuándo está en su nivel actual — así cada
  // tarjeta puede mostrar "así desde hace X" en vez de solo el estado de
  // ahora mismo. Si esto falla por lo que sea, el Dashboard sigue
  // funcionando igual, simplemente sin ese dato esta vez.
  try {
    const niveles = items.map((item) => ({ empresa_id: item.empresa_id, nivel: estadoEmpresaDash(item).nivel }));
    const { data: nivelesResp } = await sb.functions.invoke("mikrotik-servidores", {
      body: { accion: "registrar_niveles", niveles },
    });
    const desdePorEmpresa = new Map((nivelesResp?.niveles || []).map((n) => [n.empresa_id, n.cambiado_en]));
    items = items.map((item) => ({ ...item, nivelDesde: desdePorEmpresa.get(item.empresa_id) || null }));
  } catch (_e) {
    // sin historial esta vez, no es grave
  }

  ultimoDashboardItems = items;

  $("dashResumen").style.display = "grid";
  const resumen = pintarResumenDashboard(items);
  $("dashResumen").innerHTML = resumen.html;

  // Punto rojo en el botón "Dashboard" del menú: así, aunque estés en
  // otra pestaña (Inventario, Monitoreo, etc.), ves de un vistazo que
  // hay algo grave por revisar sin tener que entrar a mirar.
  $("navDashboardAlerta").style.display = resumen.alerta > 0 ? "block" : "none";

  $("dashGrid").innerHTML = items.map(pintarDashCard).join("");
  $("dashActualizado").style.display = "inline";
  $("dashActualizado").innerHTML = '<span class="dash-live-dot"></span>Actualizado a las ' + new Date().toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" });

  $("dashGrid").querySelectorAll("[data-dash-empresa]").forEach((el) => {
    el.addEventListener("click", () => abrirDetalleDashboard(el.dataset.dashEmpresa, el.dataset.dashNombre));
  });

  $("dashGrid").querySelectorAll("[data-reiniciar-router]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      reiniciarRouter(b.dataset.reiniciarRouter, b.dataset.reiniciarNombre, b.dataset.reiniciarEmpresa, b);
    });
  });

  $("dashGrid").querySelectorAll("[data-hora-router]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      sincronizarHoraRouter(b.dataset.horaRouter, b.dataset.horaNombre, b);
    });
  });
}

// Calcula el estado de una empresa para el Dashboard (nivel + conteos) a
// partir de lo que devuelve "mikrotik-estado" — la usan la franja de
// resumen, cada tarjeta y el orden en que se muestran las tarjetas, para
// que los tres coincidan siempre entre sí. Los hallazgos con fuente
// "registro" son líneas del log (pueden ser viejas y ya resueltas) — no
// cuentan para el nivel/color, solo los de fuente "estado" (lo que está
// pasando ahora mismo).
function estadoEmpresaDash(item) {
  const routers = item.routers || [];
  const srvCaidos = item.servidores ? item.servidores.caidos : 0;
  if (routers.length === 0) return { nivel: "sinRouter", alertas: 0, advertencias: 0, fuera: 0, eventosLog: 0, srvCaidos };

  let alertas = 0, advertencias = 0, fuera = 0, eventosLog = 0;
  routers.forEach((r) => {
    if (!r || !r.conectado) { fuera++; return; }
    (r.diagnostico || []).forEach((d) => {
      if (d.fuente === "registro") { eventosLog++; return; }
      if (d.nivel === "alerta") alertas++; else advertencias++;
    });
  });

  // Un servidor vigilado que dejó de responder es tan grave como un
  // router caído, así que también sube la tarjeta a "necesita atención"
  // (no se queda solo como una insignia informativa aparte).
  let nivel = "ok";
  if (fuera > 0 || alertas > 0 || srvCaidos > 0) nivel = "alerta";
  else if (advertencias > 0) nivel = "advertencia";

  return { nivel, alertas, advertencias, fuera, eventosLog, srvCaidos };
}

// Franja de resumen arriba del grid: cuenta cuántas empresas están bien,
// cuántas tienen advertencias, cuántas necesitan atención y cuántas no
// tienen router — para que de un vistazo, antes de leer tarjeta por
// tarjeta, ya se sepa qué tan grave está la cosa en general.
function pintarResumenDashboard(items) {
  let ok = 0, advertencia = 0, alerta = 0, sinRouter = 0;
  items.forEach((item) => {
    const nivel = estadoEmpresaDash(item).nivel;
    if (nivel === "alerta") alerta++;
    else if (nivel === "advertencia") advertencia++;
    else if (nivel === "sinRouter") sinRouter++;
    else ok++;
  });

  const html = `
    <div class="dash-resumen-item dr-ok"><div class="dr-icon">✓</div><span class="dr-num">${ok}</span><span class="dr-label">En buen estado</span></div>
    <div class="dash-resumen-item dr-warn"><div class="dr-icon">⚠️</div><span class="dr-num">${advertencia}</span><span class="dr-label">Con advertencias</span></div>
    <div class="dash-resumen-item dr-bad"><div class="dr-icon">⛔</div><span class="dr-num">${alerta}</span><span class="dr-label">Necesitan atención</span></div>
    <div class="dash-resumen-item dr-muted"><div class="dr-icon">○</div><span class="dr-num">${sinRouter}</span><span class="dr-label">Sin router</span></div>`;

  return { html, ok, advertencia, alerta, sinRouter };
}

// Equipos (de cualquier empresa) que tienen el agente instalado pero
// llevan mas de 5 dias sin reportarse — suele ser porque se formatearon,
// se dieron de baja o ya no estan en la empresa. Se muestra aparte del
// resto del Dashboard porque sale de la tabla "equipos", no de los
// routers. Los que ya se marcaron "inactivo" (dado de baja) no vuelven
// a salir aqui.
async function cargarEquiposStale() {
  const wrap = $("dashEquiposStaleWrap");
  const lista = $("dashEquiposStaleLista");
  if (!wrap || !lista) return;

  const limite = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await sb
    .from("equipos")
    .select("id, nombre_red, serial, tipo_equipo, actualizado_en, empresas(nombre)")
    .eq("origen", "agente")
    .eq("inactivo", false)
    .lt("actualizado_en", limite)
    .order("actualizado_en", { ascending: true });

  const ocultasDash = new Set(empresas.filter((e) => e.en_dashboard === false).map((e) => e.nombre));
  const filas = (data || []).filter((r) => !ocultasDash.has(r.empresas?.nombre));
  if (error || filas.length === 0) { wrap.style.display = "none"; lista.innerHTML = ""; return; }

  wrap.style.display = "block";
  $("dashEquiposStaleTitulo").innerHTML = `⚠️ ${filas.length} equipo${filas.length === 1 ? "" : "s"} sin reportarse hace más de 5 días`;
  lista.innerHTML = filas.map((r) => `
    <div class="dash-stale-item">
      <div>
        <strong>${escapeHtml(r.nombre_red || r.serial || "Equipo")}</strong>
        <span class="sub"> — ${escapeHtml(r.empresas?.nombre || "")}</span>
        <br><span class="pill pill-bad" style="margin-top:4px;">Sin reportar ${escapeHtml(formatearHaceTiempo(r.actualizado_en))}</span>
      </div>
      <div class="dash-stale-acc">
        <button class="icon-btn" type="button" data-stale-ver="${escapeAttr(r.id)}">Ver equipo</button>
        <button class="icon-btn danger" type="button" data-stale-baja="${escapeAttr(r.id)}" data-stale-nombre="${escapeAttr(r.nombre_red || r.serial || "este equipo")}">Dar de baja</button>
      </div>
    </div>`).join("");

  lista.querySelectorAll("[data-stale-ver]").forEach((b) => {
    b.addEventListener("click", async () => {
      const { data: equipoFresco, error: errFresco } = await sb.from("equipos").select("*").eq("id", b.dataset.staleVer).maybeSingle();
      if (errFresco || !equipoFresco) { toast("No se pudo abrir el equipo: " + (errFresco?.message || "no encontrado"), true); return; }
      abrirDetalleEquipo(equipoFresco);
    });
  });
  lista.querySelectorAll("[data-stale-baja]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!confirm(`¿Dar de baja "${b.dataset.staleNombre}"?\n\nDeja de salir aquí y en el resumen de Inventario. Se puede reactivar después.`)) return;
      b.disabled = true;
      const { error: errBaja } = await sb.from("equipos").update({
        inactivo: true, inactivo_motivo: "Dado de baja desde el Dashboard (sin reportarse)", inactivo_en: new Date().toISOString(),
      }).eq("id", b.dataset.staleBaja);
      if (errBaja) { b.disabled = false; toast("No se pudo dar de baja: " + errBaja.message, true); return; }
      toast("Equipo dado de baja.");
      cargarEquiposStale();
    });
  });
}

// Manda la orden de reinicio a un router MikroTik (Edge Function
// "mikrotik-config", acción "reiniciar" — solo el admin puede, la propia
// función lo valida del lado del servidor). Se usa tanto desde las
// tarjetas del Dashboard como desde la tabla de routers en Monitoreo.
async function reiniciarRouter(id, nombre, empresaNombre, boton) {
  const nombreRouter = nombre || "este router";
  const aviso = `¿Reiniciar "${nombreRouter}"${empresaNombre ? " (" + empresaNombre + ")" : ""}?\n\nTodos los equipos conectados a esa red van a perder internet por 1-2 minutos mientras vuelve a encender.`;
  if (!confirm(aviso)) return;

  const textoOriginal = boton.textContent;
  boton.disabled = true;
  boton.textContent = "⏳";

  const { data, error } = await sb.functions.invoke("mikrotik-config", {
    body: { accion: "reiniciar", id },
  });

  boton.disabled = false;
  boton.textContent = textoOriginal;

  if (error || data?.error) {
    toast("Error al reiniciar: " + (data?.error || error.message), true);
    return;
  }
  toast(`Reiniciando "${nombreRouter}"… vuelve a estar en línea en 1-2 minutos.`);
}

// Pone la hora de Colombia (zona horaria Bogotá + sincronización NTP) en un
// solo router. A diferencia de reiniciar, esto no corta internet a nadie —
// por eso no pide confirmación cuando es un solo router.
async function sincronizarHoraRouter(id, nombre, boton) {
  const textoOriginal = boton.textContent;
  boton.disabled = true;
  boton.textContent = "⏳";

  const { data, error } = await sb.functions.invoke("mikrotik-config", {
    body: { accion: "sincronizar_hora", id },
  });

  boton.disabled = false;
  boton.textContent = textoOriginal;

  if (error || data?.error) {
    toast(`Error al poner la hora en "${nombre || "el router"}": ` + (data?.error || error.message), true);
    return false;
  }
  toast(`Hora de Colombia configurada en "${nombre || "el router"}".`);
  return true;
}

// Hace lo mismo que sincronizarHoraRouter pero en todos los routers que el
// Dashboard tenga cargados en ese momento (uno por uno, para no saturar).
// Al final muestra un resumen de cuántos quedaron bien y cuáles fallaron.
async function sincronizarHoraTodos(boton) {
  const routers = [];
  ultimoDashboardItems.forEach((item) => {
    (item.routers || []).forEach((r) => {
      if (r && r.id) routers.push({ id: r.id, nombre: r.identidad || r.nombre || item.empresa_nombre, empresa: item.empresa_nombre });
    });
  });

  if (routers.length === 0) {
    toast("No hay routers cargados. Da clic primero en \"Actualizar estado\".", true);
    return;
  }

  if (!confirm(`¿Poner la hora de Colombia (zona horaria + sincronización automática) en los ${routers.length} routers del Dashboard?\n\nNo corta internet a nadie, pero se conecta a cada router uno por uno y puede tardar un momento.`)) return;

  const textoOriginal = boton.textContent;
  boton.disabled = true;

  let ok = 0;
  const fallos = [];
  for (let i = 0; i < routers.length; i++) {
    const r = routers[i];
    boton.textContent = `Sincronizando… (${i + 1}/${routers.length})`;
    const { data, error } = await sb.functions.invoke("mikrotik-config", {
      body: { accion: "sincronizar_hora", id: r.id },
    });
    if (error || data?.error) fallos.push(`${r.empresa} - ${r.nombre}: ${data?.error || error.message}`);
    else ok++;
  }

  boton.disabled = false;
  boton.textContent = textoOriginal;

  if (fallos.length === 0) {
    toast(`Listo: hora de Colombia puesta en los ${ok} routers.`);
  } else {
    toast(`${ok} routers quedaron bien, ${fallos.length} fallaron: ${fallos.join(" | ")}`, true);
  }
}

// Franja chiquita debajo de cada router del Dashboard con el estado de
// Internet (WAN), WiFi (antenas del router, si tiene) y LAN — para ver
// de un vistazo cuál de los tres está fallando, sin tener que entrar a
// Monitoreo a revisar interfaz por interfaz.
function pintarRedMiniPillsDash(r) {
  const pill = (clase, texto) => `<span class="dash-net-pill ${clase}">${texto}</span>`;

  const internet = (r.wan && !r.wan.error)
    ? pill(r.wan.activa ? "dash-net-ok" : "dash-net-bad", "🌐 Internet")
    : pill("dash-net-bad", "🌐 Internet");

  // Las antenas que el técnico dejó deshabilitadas a propósito (no todas
  // las "wlan" de un router están en uso) no cuentan como una falla — si
  // ninguna está en uso es simplemente "WiFi apagado", no una alarma roja.
  const wifi = (() => {
    if (!r.wifi) return pill("dash-net-muted", "📶 Sin WiFi");
    const enUso = r.wifi.total - r.wifi.deshabilitadas;
    if (enUso === 0) return pill("dash-net-muted", "📶 WiFi apagado");
    return pill(r.wifi.activas === enUso ? "dash-net-ok" : "dash-net-bad", `📶 WiFi ${r.wifi.activas}/${enUso}`);
  })();

  const lan = (r.lan && !r.lan.error)
    ? pill(r.lan.activa ? "dash-net-ok" : "dash-net-bad", "🏠 LAN")
    : pill("dash-net-bad", "🏠 LAN");

  return `<div class="dash-net-row">${internet}${wifi}${lan}</div>`;
}

function pintarDashCard(item) {
  const routers = item.routers || [];
  const srv = item.servidores;

  if (routers.length === 0) {
    return `
      <div class="dash-card dash-sin-router" data-dash-empresa="${item.empresa_id}" data-dash-nombre="${escapeAttr(item.empresa_nombre)}">
        <div class="dash-card-top"><h4>${escapeHtml(item.empresa_nombre)}</h4><span class="pill">Sin router</span></div>
        <div class="dash-card-sub">No tiene un router MikroTik configurado todavía.</div>
      </div>`;
  }

  const { nivel, alertas, advertencias, fuera, eventosLog } = estadoEmpresaDash(item);

  const estadoClase = nivel === "alerta" ? "pill-bad" : (nivel === "advertencia" ? "pill-warn" : "pill-ok");
  const estadoTxt = fuera > 0
    ? `${fuera} de ${routers.length} sin conexión`
    : (nivel === "ok" ? "En buen estado" : `${alertas + advertencias} hallazgo${(alertas + advertencias) > 1 ? "s" : ""}`);

  const badges = [];
  if (alertas > 0) badges.push(`<span class="pill pill-bad">⛔ ${alertas}</span>`);
  if (advertencias > 0) badges.push(`<span class="pill pill-warn">⚠️ ${advertencias}</span>`);
  if (badges.length === 0 && fuera === 0) badges.push(`<span class="pill pill-ok">✓ En buen estado</span>`);
  if (eventosLog > 0) badges.push(`<span class="pill" title="Líneas del log del router, pueden ser de hace días">📋 ${eventosLog} en el log</span>`);
  if (srv && srv.total > 0) {
    if (srv.caidos > 0) {
      badges.push(`<span class="pill pill-bad">🖥️ ${srv.caidos}/${srv.total} servidor${srv.total > 1 ? "es" : ""} caído${srv.caidos > 1 ? "s" : ""}</span>`);
    } else if (srv.enLinea > 0) {
      badges.push(`<span class="pill pill-ok">🖥️ ${srv.enLinea}/${srv.total} servidor${srv.total > 1 ? "es" : ""} encendido${srv.enLinea > 1 ? "s" : ""}</span>`);
    } else {
      badges.push(`<span class="pill pill-warn">🖥️ servidores sin revisar</span>`);
    }
  }

  // Fila por router: punto verde/rojo + nombre + mini-stats (CPU/RAM/temp)
  // cuando está conectado, para ver salud del equipo sin entrar a Monitoreo.
  const routerRows = routers.map((r) => {
    if (!r || !r.conectado) {
      return `
        <div class="dash-router-row">
          <span class="dash-router-dot dot-off"></span>
          <span class="dash-router-name">${escapeHtml(r?.nombre || "Router")}</span>
          <span class="dash-router-info">Sin conexión</span>
        </div>`;
    }
    const cpu = r.sistema?.cpu_carga;
    const ramLibre = r.sistema?.memoria_libre, ramTotal = r.sistema?.memoria_total;
    const ramPct = (ramLibre != null && ramTotal) ? Math.round(100 - (ramLibre / ramTotal) * 100) : null;
    const temp = r.salud?.temperature;
    const stats = [];
    if (ramPct != null) stats.push(`RAM ${ramPct}%`);
    if (temp) stats.push(`${temp}°C`);
    // Aro tipo "gauge" para el CPU — más rápido de leer de un vistazo que
    // un número suelto, y le da ese aire de panel de control.
    const cpuRing = (cpu != null)
      ? `<span class="cpu-ring" style="--pct:${cpu};--ring-color:${cpu >= 80 ? "var(--danger)" : cpu >= 50 ? "var(--warn)" : "var(--accent)"}"><span class="cpu-ring-val">${cpu}</span></span>`
      : "";
    const nombreRouter = r.identidad || r.nombre || "Router";
    // Reiniciar es una acción real sobre el equipo del cliente (corta la
    // red 1-2 min) — solo se ofrece al admin, y solo si el router está
    // conectado ahora mismo (si no, no hay cómo mandarle el comando).
    const btnReiniciar = (perfil?.rol === "admin")
      ? `<button class="icon-btn dash-router-reboot" data-reiniciar-router="${r.id}" data-reiniciar-nombre="${escapeAttr(nombreRouter)}" data-reiniciar-empresa="${escapeAttr(item.empresa_nombre)}" title="Reiniciar router">⟲</button>`
      : "";
    const btnHora = (perfil?.rol === "admin")
      ? `<button class="icon-btn dash-router-reboot" data-hora-router="${r.id}" data-hora-nombre="${escapeAttr(nombreRouter)}" title="Poner hora de Colombia">🕒</button>`
      : "";
    return `
      <div class="dash-router-row">
        <span class="dash-router-dot dot-on"></span>
        <span class="dash-router-name">${escapeHtml(nombreRouter)}</span>
        <span class="dash-router-info">${stats.join(" · ") || "En línea"}</span>
        ${cpuRing}
        ${btnHora}
        ${btnReiniciar}
      </div>
      ${pintarRedMiniPillsDash(r)}`;
  }).join("");

  const desdeHtml = item.nivelDesde ? `<span class="dash-since">${formatearDesdeCuando(item.nivelDesde)}</span>` : "";

  return `
    <div class="dash-card dash-${nivel}" data-dash-empresa="${item.empresa_id}" data-dash-nombre="${escapeAttr(item.empresa_nombre)}">
      <div class="dash-card-top"><h4>${escapeHtml(item.empresa_nombre)}</h4><span class="pill ${estadoClase}">${estadoTxt}</span></div>
      <div class="dash-card-sub">${routers.length} router${routers.length > 1 ? "es" : ""} configurado${routers.length > 1 ? "s" : ""}</div>
      ${desdeHtml}
      <div class="dash-routers">${routerRows}</div>
      <div class="dash-badges">${badges.join("")}</div>
    </div>`;
}

// "hace 2 h" ya trae el "hace" incorporado (formatearHaceTiempo, más
// abajo en el archivo) — "desde hace 2 h" es la forma natural en
// español de decir "lleva 2 h así", por eso se combinan directo.
function formatearDesdeCuando(iso) {
  if (!iso) return "";
  const txt = formatearHaceTiempo(iso);
  return txt === "justo ahora" ? "Cambió justo ahora" : `Así desde ${txt}`;
}

function irAMonitoreoDesdeDashboard(empresaId) {
  // Se marca como "empresa recordada" ANTES del clic de navegación: así,
  // el propio cambio de vista (sincronizarSelectorEmpresaAlCambiarDeVista)
  // ya deja esta empresa seleccionada y cargada en Monitoreo, sin repetir
  // esa lógica acá. Solo falta disparar la verificación en vivo.
  empresaSeleccionadaGlobal = empresaId;
  $("navMonitoreo").click();
  setTimeout(() => $("btnVerificarMonitoreo").click(), 60);
}

// ------------------------------------------------------------
// Detalle de una empresa SIN salir del Dashboard: clic en cualquier
// tarjeta abre este modal, que consulta el router en vivo (igual que
// "Verificar ahora" en Monitoreo) y pinta exactamente lo mismo que ahí
// (pintarRouterEstado, pintarServidoresAgrupadosConRouters) — Editar y
// Monitoreo siguen viviendo en su pestaña, acá es solo para ver sin
// tener que cambiar de pantalla cada vez.
// ------------------------------------------------------------

async function abrirDetalleDashboard(empresaId, empresaNombre) {
  $("dashDetalleOverlay").dataset.empresaId = empresaId;
  $("dashDetalleTitulo").textContent = empresaNombre || "";
  $("dashDetalleBody").innerHTML = '<div class="dash-modal-cargando">Consultando…</div>';
  $("dashDetalleOverlay").classList.add("abierto");

  const [estadoResp, servidoresResp, routersResp] = await Promise.all([
    sb.functions.invoke("mikrotik-estado", { body: { empresa_id: empresaId } }),
    sb.functions.invoke("mikrotik-servidores", { body: { accion: "verificar", empresa_id: empresaId } }),
    sb.functions.invoke("mikrotik-servidores", { body: { accion: "listar_routers", empresa_id: empresaId } }),
  ]);

  // Si mientras se esperaba la respuesta ya se cerró este modal o se
  // abrió el de otra empresa, no pisar lo que esté mostrando ahora.
  if ($("dashDetalleOverlay").dataset.empresaId !== empresaId) return;

  const { data, error } = estadoResp;
  if (error || data?.error) {
    $("dashDetalleBody").innerHTML = `<div class="error-msg">Error: ${escapeHtml(data?.error || error.message)}</div>`;
    return;
  }

  const routersDetalleHtml = (data.routers && data.routers.length)
    ? data.routers.map(pintarRouterEstado).join("")
    : '<p class="empty-state">Esta empresa todavía no tiene un router MikroTik configurado.</p>';

  const routersLista = (!routersResp?.error && routersResp.data?.routers)
    ? routersResp.data.routers
    : (data.routers || []).map((r) => ({ id: r.id, nombre: r.nombre }));

  const srvData = servidoresResp?.data;
  let serversHtml = "";
  if (!servidoresResp?.error && srvData && !srvData.error && srvData.servidores && srvData.servidores.length > 0) {
    const listaServidores = srvData.servidores.map((s) => ({ id: s.id, nombre: s.nombre, ip: s.ip, router_id: s.router_id, estado: s }));
    serversHtml = `
      <div class="card mon-card" style="margin-top:14px;">
        <h3>Servidores vigilados</h3>
        ${pintarServidoresAgrupadosConRouters(listaServidores, routersLista)}
      </div>`;
  }

  $("dashDetalleBody").innerHTML = routersDetalleHtml + serversHtml +
    '<button class="btn-secondary" style="width:auto; margin-top:16px;" id="btnDashDetalleIrMonitoreo" type="button">Ir a Monitoreo (configurar / agregar) →</button>';

  $("btnDashDetalleIrMonitoreo")?.addEventListener("click", () => {
    cerrarDetalleDashboard();
    irAMonitoreoDesdeDashboard(empresaId);
  });
}

function cerrarDetalleDashboard() {
  $("dashDetalleOverlay").classList.remove("abierto");
  $("dashDetalleOverlay").dataset.empresaId = "";
}

$("btnCerrarDashDetalle").addEventListener("click", cerrarDetalleDashboard);
$("dashDetalleOverlay").addEventListener("click", (e) => {
  if (e.target === $("dashDetalleOverlay")) cerrarDetalleDashboard();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("dashDetalleOverlay").classList.contains("abierto")) cerrarDetalleDashboard();
});

// Delegación para "ver todas las interfaces" dentro del modal — el
// listener equivalente de Monitoreo solo escucha dentro de #monResultado.
$("dashDetalleBody").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-toggle-interfaces]");
  if (!btn) return;
  const lista = document.getElementById(btn.dataset.toggleInterfaces);
  if (!lista) return;
  const abierto = lista.classList.toggle("abierto");
  btn.classList.toggle("abierto", abierto);
  const etiqueta = btn.dataset.toggleLabel || "todas las interfaces";
  const cuenta = btn.dataset.toggleCount;
  btn.innerHTML = `<span class="chev">▾</span> ${abierto ? "Ocultar" : "Ver"} ${etiqueta}${cuenta ? ` (${cuenta})` : ""}`;
});

// ------------------------------------------------------------
// Empresas
// ------------------------------------------------------------

async function cargarEmpresas() {
  const { data, error } = await sb.from("empresas").select("*").order("nombre");
  if (error) { toast("No se pudo cargar empresas: " + error.message, true); return; }
  empresas = data || [];

  // Contadores para la tabla de empresas
  const [{ data: eq }, credRes] = await Promise.all([
    sb.from("equipos").select("empresa_id"),
    sb.from("credenciales").select("empresa_id"),
  ]);
  const cred = credRes.data || [];

  const contarEq = (id) => (eq || []).filter((r) => r.empresa_id === id).length;
  const contarCred = (id) => cred.filter((r) => r.empresa_id === id).length;

  if ($("statEmpresas")) $("statEmpresas").textContent = empresas.length;
  if ($("statEquipos")) $("statEquipos").textContent = (eq || []).length;
  if ($("statCredenciales")) $("statCredenciales").textContent = cred.length;

  const tbody = $("tablaEmpresas");
  tbody.innerHTML = "";
  empresas.forEach((emp) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(emp.nombre)}</td>
      <td>${emp.horario_atencion ? escapeHtml(emp.horario_atencion) : "<span class=\"sub\">Sin definir</span>"}</td>
      <td>${emp.contrato_fijo ? "<span class=\"pill\">Fijo</span>" : "<span class=\"sub\">Por servicio</span>"}</td>
      <td><span class="pill">${contarEq(emp.id)}</span></td>
      <td><span class="pill">${contarCred(emp.id)}</span></td>
      <td class="actions-cell">
        ${perfil.rol === "admin" ? `<button class="icon-btn" data-editar-empresa="${emp.id}">Editar</button><button class="icon-btn danger" data-borrar-empresa="${emp.id}">Borrar</button>` : ""}
      </td>`;
    tbody.appendChild(tr);
    tr.dataset.empresaJson = JSON.stringify(emp);
  });
  $("empresasEmpty").style.display = empresas.length ? "none" : "block";

  document.querySelectorAll("[data-editar-empresa]").forEach((b) => {
    b.addEventListener("click", () => {
      const emp = JSON.parse(b.closest("tr").dataset.empresaJson);
      empresaEditandoId = emp.id;
      $("nuevaEmpresaNombre").value = emp.nombre || "";
      $("nuevaEmpresaHorario").value = emp.horario_atencion || "";
      $("nuevaEmpresaContratoFijo").checked = !!emp.contrato_fijo;
      $("empresaFormTitulo").textContent = "Editar empresa";
      $("btnCrearEmpresa").textContent = "Guardar cambios";
      $("btnCancelarEdicionEmpresa").style.display = "inline-block";
      $("nuevaEmpresaNombre").focus();
    });
  });

  document.querySelectorAll("[data-borrar-empresa]").forEach((b) => {
    b.addEventListener("click", () => borrarEmpresa(b.dataset.borrarEmpresa));
  });

  // Poblar selects
  const opciones = `<option value="">Selecciona…</option>` +
    empresas.map((e) => `<option value="${e.id}">${escapeHtml(e.nombre)}</option>`).join("");
  $("invEmpresaSelect").innerHTML = opciones;
  $("credEmpresaSelect").innerHTML = opciones;
  $("monEmpresaSelect").innerHTML = opciones;
  const ocasionales = empresas.find((e) => e.es_ocasionales);
  $("repEmpresaSelect").innerHTML = `<option value="">Selecciona…</option>` +
    empresas.filter((e) => !e.es_ocasionales).map((e) => `<option value="${e.id}">${escapeHtml(e.nombre)}</option>`).join("") +
    (ocasionales ? `<option value="${ocasionales.id}">➕ Cliente o sitio nuevo (no está en la lista)</option>` : "");

  const opcionesPend = empresas.map((e) => `<option value="${e.id}">${escapeHtml(e.nombre)}</option>`).join("");
  $("pendEmpresa").innerHTML = `<option value="">General (sin empresa)</option>` + opcionesPend;
  const filtroPendAnterior = $("pendFiltroEmpresa").value || "todas";
  $("pendFiltroEmpresa").innerHTML = `<option value="todas">Todas las empresas</option><option value="general">General (sin empresa)</option>` + opcionesPend;
  $("pendFiltroEmpresa").value = filtroPendAnterior;

  $("empresaFormCard").style.display = perfil.rol === "admin" ? "block" : "none";
  $("btnElegirEmpresasDash").style.display = perfil.rol === "admin" ? "" : "none";
  if ($("dashElegirPanel").style.display !== "none") pintarElegirEmpresasDash();
}

// ---- Elegir qué empresas salen en el Dashboard (solo admin) ----
$("btnElegirEmpresasDash").addEventListener("click", () => {
  const panel = $("dashElegirPanel");
  const abrir = panel.style.display === "none";
  panel.style.display = abrir ? "block" : "none";
  if (abrir) pintarElegirEmpresasDash();
});

function pintarElegirEmpresasDash() {
  $("dashElegirLista").innerHTML = empresas.map((e) => `
    <label><input type="checkbox" data-dash-elegir="${escapeAttr(e.id)}" ${e.en_dashboard === false ? "" : "checked"} />
      ${escapeHtml(e.es_ocasionales ? e.nombre + " (clientes ocasionales)" : e.nombre)}</label>`).join("");
  $("dashElegirLista").querySelectorAll("[data-dash-elegir]").forEach((chk) => {
    chk.addEventListener("change", async () => {
      chk.disabled = true;
      const { error } = await sb.from("empresas").update({ en_dashboard: chk.checked }).eq("id", chk.dataset.dashElegir);
      chk.disabled = false;
      if (error) { chk.checked = !chk.checked; toast("No se pudo guardar: " + error.message, true); return; }
      const emp = empresas.find((x) => x.id === chk.dataset.dashElegir);
      if (emp) emp.en_dashboard = chk.checked;
      toast(chk.checked ? "Ahora sale en el Dashboard" : "Ya no sale en el Dashboard");
      if (ultimoDashboardItems.length) cargarDashboard();
    });
  });
}

let empresaEditandoId = null;

$("btnCrearEmpresa").addEventListener("click", async () => {
  const nombre = $("nuevaEmpresaNombre").value.trim();
  const horario_atencion = $("nuevaEmpresaHorario").value.trim() || null;
  const contrato_fijo = $("nuevaEmpresaContratoFijo").checked;
  if (!nombre) { toast("Escribe el nombre de la empresa.", true); return; }
  const { error } = empresaEditandoId
    ? await sb.from("empresas").update({ nombre, horario_atencion, contrato_fijo }).eq("id", empresaEditandoId)
    : await sb.from("empresas").insert({ nombre, horario_atencion, contrato_fijo });
  if (error) { toast("Error al " + (empresaEditandoId ? "actualizar" : "crear") + ": " + error.message, true); return; }
  toast(empresaEditandoId ? "Empresa actualizada." : "Empresa agregada.");
  cancelarEdicionEmpresa();
  await cargarEmpresas();
});

function cancelarEdicionEmpresa() {
  empresaEditandoId = null;
  $("nuevaEmpresaNombre").value = "";
  $("nuevaEmpresaHorario").value = "";
  $("nuevaEmpresaContratoFijo").checked = false;
  $("empresaFormTitulo").textContent = "Nueva empresa";
  $("btnCrearEmpresa").textContent = "Agregar";
  $("btnCancelarEdicionEmpresa").style.display = "none";
}
$("btnCancelarEdicionEmpresa").addEventListener("click", cancelarEdicionEmpresa);

async function borrarEmpresa(id) {
  const { error } = await sb.from("empresas").delete().eq("id", id);
  if (error) { toast("Error al borrar: " + error.message, true); return; }
  toast("Empresa eliminada.");
  await cargarEmpresas();
}

// ------------------------------------------------------------
// Inventario
// ------------------------------------------------------------

$("invEmpresaSelect").addEventListener("change", async (e) => {
  cancelarEdicionEquipo();
  empresaInvActual = e.target.value || null;
  sincronizarEmpresaGlobal(empresaInvActual);
  // El comando mostrado trae el token de la empresa anterior: se
  // esconde al cambiar de empresa para no instalar sin querer el
  // agente de una empresa en el equipo de otra.
  $("agenteComandoWrap").style.display = "none";
  $("agenteComando").value = "";
  await cargarEquipos();
});

const CAMPOS_EQUIPO = [
  ["tipoEquipo", "eqTipo"], ["nombreRed", "eqNombreRed"], ["sitio", "eqSitio"],
  ["responsable", "eqResponsable"], ["referencia", "eqReferencia"], ["serial", "eqSerial"],
  ["procesador", "eqProcesador"], ["memoriaRam", "eqRam"], ["tipoMemoria", "eqTipoMemoria"],
  ["discoDuro", "eqDisco"], ["tipoDisco", "eqTipoDisco"], ["licenciaSo", "eqLicenciaSO"],
  ["tipoLicencia", "eqTipoLicencia"], ["usuarioAdmin", "eqUsuarioAdmin"], ["passwordAdmin", "eqPasswordAdmin"],
  ["comentarios", "eqComentarios"], ["registradoPor", "eqRegistradoPor"],
];
// Nombre de columna real en la base de datos para cada campo del
// formulario — se usa tanto para guardar (insertar/actualizar) como
// para rellenar el formulario al editar un equipo existente.
const CAMPOS_EQUIPO_DB = {
  tipoEquipo: "tipo_equipo", nombreRed: "nombre_red", sitio: "sitio", responsable: "responsable",
  referencia: "referencia", serial: "serial", procesador: "procesador", memoriaRam: "memoria_ram",
  tipoMemoria: "tipo_memoria", discoDuro: "disco_duro", tipoDisco: "tipo_disco", licenciaSo: "licencia_so",
  tipoLicencia: "tipo_licencia", usuarioAdmin: "usuario_admin", passwordAdmin: "password_admin",
  comentarios: "comentarios", registradoPor: "registrado_por",
};

let equipoEditandoId = null;
const equiposSeleccionadosCombinar = new Set();

// Los campos de renting (codigo, proveedor, fechas) solo tienen sentido
// si el equipo es de renting -- se muestran/ocultan segun la casilla,
// en vez de dejarlos siempre visibles aunque no apliquen.
function actualizarVisibilidadCamposRenting() {
  const mostrar = $("eqEsRenting").checked;
  document.querySelectorAll(".campo-renting").forEach((el) => { el.style.display = mostrar ? "" : "none"; });
}
$("eqEsRenting").addEventListener("change", actualizarVisibilidadCamposRenting);

$("btnGuardarEquipo").addEventListener("click", async () => {
  $("equipoError").textContent = "";
  if (!empresaInvActual) { $("equipoError").textContent = "Selecciona una empresa primero."; return; }

  const valores = {};
  CAMPOS_EQUIPO.forEach(([campo, id]) => { valores[campo] = $(id).value.trim(); });

  if (!valores.tipoEquipo) { $("equipoError").textContent = "Selecciona el tipo de equipo."; return; }
  if (!valores.nombreRed && !valores.serial) {
    $("equipoError").textContent = "Ingresa al menos el nombre de red o el serial.";
    return;
  }

  const registro = { empresa_id: empresaInvActual };
  CAMPOS_EQUIPO.forEach(([campo]) => { registro[CAMPOS_EQUIPO_DB[campo]] = valores[campo]; });
  if (!registro.registrado_por) registro.registrado_por = sesion.user.email;
  registro.es_renting = $("eqEsRenting").checked;
  registro.codigo_renting = registro.es_renting ? $("eqCodigoRenting").value.trim() : "";
  registro.renting_proveedor = registro.es_renting ? $("eqRentingProveedor").value.trim() : "";
  registro.renting_inicio = registro.es_renting ? ($("eqRentingInicio").value || null) : null;
  registro.renting_fin = registro.es_renting ? ($("eqRentingFin").value || null) : null;
  registro.es_servidor = $("eqEsServidor").checked;

  // ¿Ya hay otro equipo con este serial en la empresa? Se pregunta antes de
  // crear un repetido: lo normal es actualizar el que ya existe.
  let destinoId = equipoEditandoId;
  const claveSerial = serialClave(registro.serial);
  const yaExiste = claveSerial && equiposInvCache.find((r) => r.id !== equipoEditandoId && serialClave(r.serial) === claveSerial);
  if (yaExiste) {
    const nombreExiste = yaExiste.nombre_red || yaExiste.responsable || "otro equipo";
    if (equipoEditandoId) {
      if (!confirm(`El serial ${registro.serial} ya lo tiene "${nombreExiste}". Si guardas así quedan dos equipos con el mismo serial (luego puedes unirlos). ¿Guardar de todas formas?`)) return;
    } else {
      if (!confirm(`Ya existe un equipo con el serial ${registro.serial}: "${nombreExiste}".\n\nAceptar = actualizar ese equipo con estos datos (no se crea otro).\nCancelar = no guardar.`)) return;
      destinoId = yaExiste.id;
      // Solo se escriben los campos que se llenaron, para no borrar lo que ya tenía.
      Object.keys(registro).forEach((k) => { if (registro[k] === "" || registro[k] === null || registro[k] === false) delete registro[k]; });
    }
  }

  const { error } = destinoId
    ? await sb.from("equipos").update(registro).eq("id", destinoId)
    : await sb.from("equipos").insert(registro);

  if (error) { $("equipoError").textContent = "Error al guardar: " + error.message; return; }

  toast(destinoId ? "Equipo actualizado." : "Equipo guardado.");
  cancelarEdicionEquipo();
  await cargarEquipos();
  await cargarEmpresas();
});

function cancelarEdicionEquipo() {
  equipoEditandoId = null;
  CAMPOS_EQUIPO.forEach(([, id]) => { if (id !== "eqRegistradoPor") $(id).value = ""; });
  $("eqEsRenting").checked = false;
  $("eqEsServidor").checked = false;
  $("eqCodigoRenting").value = "";
  $("eqRentingProveedor").value = "";
  $("eqRentingInicio").value = "";
  $("eqRentingFin").value = "";
  actualizarVisibilidadCamposRenting();
  $("equipoFormTitulo").textContent = "✍️ Registrar un equipo a mano";
  $("btnGuardarEquipo").textContent = "Guardar equipo";
  $("btnCancelarEdicionEquipo").style.display = "none";
  $("equipoError").textContent = "";
}
$("btnCancelarEdicionEquipo").addEventListener("click", cancelarEdicionEquipo);

// Estado del agente en este equipo: en linea / sin reportar hace rato,
// mas el disco libre si viene reportado. Los equipos cargados a mano
// (origen distinto de "agente") no tienen estado de conexion, solo
// se marcan como "Manual".
function estadoAgenteEquipoHtml(r) {
  if (r.origen !== "agente") return `<span class="pill">Manual</span>`;
  if (r.inactivo) return `<span class="pill">Dado de baja</span>`;

  const minutos = r.actualizado_en ? (Date.now() - new Date(r.actualizado_en).getTime()) / 60000 : Infinity;
  let html;
  if (minutos <= 7 * 60) {
    html = `<span class="pill pill-ok">● En linea</span>`;
  } else if (minutos <= 48 * 60) {
    html = `<span class="pill pill-warn">Sin reportar ${formatearHaceTiempo(r.actualizado_en)}</span>`;
  } else {
    html = `<span class="pill pill-bad">Sin reportar ${formatearHaceTiempo(r.actualizado_en)}</span>`;
  }

  const pct = parseInt(r.disco_libre_pct, 10);
  if (!isNaN(pct)) {
    const clase = pct < 10 ? "pill-bad" : (pct < 20 ? "pill-warn" : "pill");
    html += ` <span class="pill ${clase}">Disco libre ${pct}%</span>`;
  }
  // Semáforo de seguridad (lo arma seguridad.js con lo que reporta el agente).
  if (typeof pillSeguridadHtml === "function") html += pillSeguridadHtml(r);
  return html;
}

// El agente reporta solo cada 6 horas sin que nadie abra la app, asi
// que mientras se esta viendo Inventario se refresca la tabla sola
// cada 30s -- si no, un equipo recien instalado parece que "no se
// guardo" hasta que alguien le de F5 a mano.
let autoRefreshInvTimer = null;
function vistaInventarioActiva() {
  return $("view-inventario")?.classList.contains("active");
}
autoRefreshInvTimer = setInterval(() => {
  if (vistaInventarioActiva() && empresaInvActual) cargarEquipos();
}, 30 * 1000);

// Resumen de salud del inventario de una empresa: de un vistazo, antes
// de revisar equipo por equipo, cuántos están bien, cuántos con
// advertencia, cuántos necesitan atención y cuántos no tienen agente
// instalado (por eso no hay dato "vivo" para evaluarlos). Mismo criterio
// que usa la fila para pintar el estado, para que la franja de arriba y
// la tabla de abajo siempre cuenten la misma historia.
function estadoEquipoInventario(r) {
  if (r.origen !== "agente") return "manual";
  if (r.inactivo) return "inactivo";
  const minutos = r.actualizado_en ? (Date.now() - new Date(r.actualizado_en).getTime()) / 60000 : Infinity;
  const disco = parseFloat(r.disco_libre_pct);
  const discoValido = !Number.isNaN(disco);
  if (minutos > 48 * 60 || (discoValido && disco < 10)) return "critico";
  if (minutos > 7 * 60 || (discoValido && disco < 20)) return "advertencia";
  return "en_linea";
}

function pintarResumenInventario(data) {
  const el = $("inventarioResumen");
  if (!data || !data.length) { el.style.display = "none"; return; }

  let ok = 0, advertencia = 0, critico = 0, manual = 0;
  data.forEach((r) => {
    const estado = estadoEquipoInventario(r);
    if (estado === "inactivo") return; // dado de baja: no cuenta en el resumen
    if (estado === "critico") critico++;
    else if (estado === "advertencia") advertencia++;
    else if (estado === "manual") manual++;
    else ok++;
  });

  el.innerHTML = `
    <div class="dash-resumen-item dr-ok"><div class="dr-icon">✓</div><span class="dr-num">${ok}</span><span class="dr-label">En línea</span></div>
    <div class="dash-resumen-item dr-warn"><div class="dr-icon">⚠️</div><span class="dr-num">${advertencia}</span><span class="dr-label">Con advertencia</span></div>
    <div class="dash-resumen-item dr-bad"><div class="dr-icon">⛔</div><span class="dr-num">${critico}</span><span class="dr-label">Necesitan atención</span></div>
    <div class="dash-resumen-item dr-muted"><div class="dr-icon">○</div><span class="dr-num">${manual}</span><span class="dr-label">Sin agente</span></div>`;
  el.style.display = "grid";
}

// ------------------------------------------------------------
// Lista de equipos: se carga una vez y se pinta en tarjetas (por defecto)
// o en la tabla completa, con buscador y filtros por estado. Así se ve
// rápido qué equipo es de quién y cuál hay que revisar, sin tener que
// recorrer una tabla de 20 columnas hacia el lado.
// ------------------------------------------------------------
let equiposInvCache = [];
let filtroInv = "activos";
let vistaInv = (() => { try { return localStorage.getItem("hd-vista-inventario") || "tarjetas"; } catch (e) { return "tarjetas"; } })();

// Seriales que traen algunos equipos armados o que se escriben a mano
// cuando no hay serial: no sirven para saber si dos equipos son el mismo.
const SERIAL_GENERICO = /^(to be filled by o\.?e\.?m\.?|default string|system serial number|chassis serial number|not specified|not applicable|none|n\/?a|n\/?t|no aplica|no tiene|sin serial|0+|1234567890?|x+|-+)$/i;
function serialClave(v) {
  const t = String(v || "").trim().replace(/\s+/g, " ");
  if (t.length < 4 || SERIAL_GENERICO.test(t)) return null;
  return t.toUpperCase();
}
const ultimaVezEquipo = (r) => new Date(r.actualizado_en || r.created_at || 0).getTime();

// Grupos de equipos con el mismo serial dentro de la empresa. El que se
// queda es el que esté activo y haya reportado más recientemente.
function gruposRepetidos(lista) {
  const porSerial = new Map();
  (lista || []).forEach((r) => {
    const k = serialClave(r.serial);
    if (!k) return;
    if (!porSerial.has(k)) porSerial.set(k, []);
    porSerial.get(k).push(r);
  });
  return [...porSerial.entries()].filter(([, g]) => g.length > 1).map(([serial, g]) => {
    const orden = [...g].sort((a, b) => (Number(!!a.inactivo) - Number(!!b.inactivo)) || (ultimaVezEquipo(b) - ultimaVezEquipo(a)));
    return { serial, queda: orden[0], salen: orden.slice(1) };
  });
}

function iconoEquipo(r) {
  const t = String(r.tipo_equipo || "").toLowerCase();
  if (r.es_servidor || /servidor|server/.test(t)) return "🗄️";
  if (/impres/.test(t)) return "🖨️";
  if (/router|switch|red|access|antena/.test(t)) return "📡";
  if (/port[aá]til|laptop|notebook/.test(t)) return "💻";
  if (/celular|tel[eé]fono|tablet/.test(t)) return "📱";
  return "🖥️";
}

function coincideBusquedaInv(r, q) {
  if (!q) return true;
  const texto = [r.nombre_red, r.responsable, r.serial, r.ip_local, r.referencia, r.sitio, r.usuario_sesion, r.procesador, r.tipo_equipo, r.codigo_renting, r.comentarios]
    .filter(Boolean).join(" ").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return q.split(/\s+/).every((p) => texto.includes(p));
}
function pasaFiltroInv(r, filtro) {
  const e = estadoEquipoInventario(r);
  if (filtro === "inactivo") return e === "inactivo";
  if (e === "inactivo") return false;
  if (filtro === "atencion") return e === "critico" || e === "advertencia";
  if (filtro === "en_linea") return e === "en_linea";
  if (filtro === "manual") return e === "manual";
  return true; // activos
}
const PESO_ESTADO_INV = { critico: 0, advertencia: 1, en_linea: 2, manual: 3, inactivo: 4 };

async function cargarEquipos() {
  if (!empresaInvActual) {
    equiposInvCache = [];
    $("tablaEquipos").innerHTML = ""; $("gridEquipos").innerHTML = "";
    $("invDuplicados").style.display = "none"; $("invSinCoincidencias").style.display = "none";
    $("equiposEmpty").style.display = "block"; $("equiposEmpty").textContent = "Selecciona una empresa arriba."; $("inventarioResumen").style.display = "none";
    return;
  }

  const { data, error } = await sb
    .from("equipos").select("*")
    .eq("empresa_id", empresaInvActual)
    .order("created_at", { ascending: false });

  if (error) { toast("Error al cargar equipos: " + error.message, true); $("inventarioResumen").style.display = "none"; return; }

  equiposInvCache = data || [];
  $("equiposEmpty").style.display = equiposInvCache.length ? "none" : "block";
  $("equiposEmpty").textContent = "Sin equipos para esta empresa todavía.";
  pintarResumenInventario(equiposInvCache);

  // Los ids marcados para combinar que ya no existen en esta carga (se
  // borraron, o se cambio de empresa) no deben seguir contando.
  const idsEnEstaTabla = new Set(equiposInvCache.map((r) => r.id));
  Array.from(equiposSeleccionadosCombinar).forEach((id) => { if (!idsEnEstaTabla.has(id)) equiposSeleccionadosCombinar.delete(id); });

  pintarDuplicadosInv();
  pintarEquiposInv();
}

function pintarEquiposInv() {
  const q = ($("invBuscar").value || "").trim().normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  // Cuántos hay en cada filtro (con la búsqueda aplicada)
  const buscados = equiposInvCache.filter((r) => coincideBusquedaInv(r, q));
  document.querySelectorAll("#invFiltros [data-filtro]").forEach((b) => {
    b.classList.toggle("activo", b.dataset.filtro === filtroInv);
    b.querySelector("span").textContent = buscados.filter((r) => pasaFiltroInv(r, b.dataset.filtro)).length;
  });
  document.querySelectorAll("[data-vista-inv]").forEach((b) => b.classList.toggle("activo", b.dataset.vistaInv === vistaInv));

  const repetidos = new Set(gruposRepetidos(equiposInvCache).flatMap((g) => [g.queda.id, ...g.salen.map((x) => x.id)]));
  const lista = buscados.filter((r) => pasaFiltroInv(r, filtroInv))
    .sort((a, b) => (PESO_ESTADO_INV[estadoEquipoInventario(a)] - PESO_ESTADO_INV[estadoEquipoInventario(b)])
      || String(a.nombre_red || a.responsable || "").localeCompare(String(b.nombre_red || b.responsable || ""), "es"));

  $("invSinCoincidencias").style.display = equiposInvCache.length && !lista.length ? "block" : "none";
  $("gridEquipos").style.display = vistaInv === "tarjetas" ? "" : "none";
  $("invTablaWrap").style.display = vistaInv === "tabla" ? "" : "none";

  const acciones = (r) => `
        <button class="icon-btn" type="button" data-detalle-equipo="${r.id}">Detalle</button>
        <button class="icon-btn" type="button" data-editar-equipo="${r.id}">Editar</button>
        ${perfil.rol === "admin" ? `<button class="icon-btn danger" type="button" data-borrar-equipo="${r.id}">Borrar</button>` : ""}`;
  const chk = (r) => `<input type="checkbox" class="chk-combinar-equipo" data-id="${r.id}" ${equiposSeleccionadosCombinar.has(r.id) ? "checked" : ""} title="Marcar para combinar con otro equipo" />`;

  if (vistaInv === "tarjetas") {
    const dato = (t, v, mono) => (v ? `<dt>${t}</dt><dd${mono ? ' class="mono"' : ""} title="${escapeAttr(v)}">${escapeHtml(v)}</dd>` : "");
    $("gridEquipos").innerHTML = lista.map((r) => {
      const ram = [r.memoria_ram, r.tipo_memoria].filter(Boolean).join(" ");
      const disco = [r.disco_duro, r.tipo_disco].filter(Boolean).join(" ");
      return `<article class="eq-card e-${estadoEquipoInventario(r)}${repetidos.has(r.id) ? " e-repetido" : ""}">
        <div class="eq-card-head">
          <div class="eq-card-icono" aria-hidden="true">${iconoEquipo(r)}</div>
          <div class="eq-card-titulo"><b>${escapeHtml(r.nombre_red || r.serial || "Equipo sin nombre")}</b><small>${escapeHtml(r.responsable || r.usuario_sesion || "Sin responsable")}${r.sitio ? " · " + escapeHtml(r.sitio) : ""}</small></div>
          ${chk(r)}
        </div>
        <div class="eq-card-estado">${estadoAgenteEquipoHtml(r)}${repetidos.has(r.id) ? ' <span class="pill pill-warn">Serial repetido</span>' : ""}${r.es_renting ? ` <span class="pill">${r.codigo_renting ? escapeHtml(r.codigo_renting) : "Renting"}</span>` : ""}</div>
        <dl class="eq-card-datos">
          ${dato("Tipo", r.tipo_equipo)}${dato("Modelo", r.referencia)}${dato("Serial", r.serial, true)}
          ${dato("Procesador", r.procesador)}${dato("RAM", ram)}${dato("Disco", disco)}${dato("IP", r.ip_local, true)}
        </dl>
        <div class="eq-card-acciones">${acciones(r)}</div>
      </article>`;
    }).join("");
    $("tablaEquipos").innerHTML = "";
  } else {
    $("gridEquipos").innerHTML = "";
    $("tablaEquipos").innerHTML = lista.map((r) => `<tr>
      <td>${chk(r)}</td>
      <td>${estadoAgenteEquipoHtml(r)}${repetidos.has(r.id) ? ' <span class="pill pill-warn">Serial repetido</span>' : ""}</td>
      <td>${fmtFecha(r.created_at)}</td><td>${escapeHtml(r.tipo_equipo)}</td>
      <td>${escapeHtml(r.nombre_red)}</td><td>${escapeHtml(r.sitio)}</td>
      <td>${escapeHtml(r.responsable)}</td><td>${escapeHtml(r.referencia)}</td>
      <td>${escapeHtml(r.serial)}</td><td>${escapeHtml(r.procesador)}</td>
      <td>${escapeHtml(r.memoria_ram)}</td><td>${escapeHtml(r.tipo_memoria)}</td>
      <td>${escapeHtml(r.disco_duro)}</td><td>${escapeHtml(r.tipo_disco)}</td>
      <td>${escapeHtml(r.licencia_so)}</td><td>${escapeHtml(r.tipo_licencia)}</td>
      <td>${r.es_renting ? `<span class="pill">${r.codigo_renting ? escapeHtml(r.codigo_renting) : "Renting"}</span>` : ""}</td>
      <td>${escapeHtml(r.comentarios)}</td><td>${escapeHtml(r.registrado_por)}</td>
      <td class="actions-cell">${acciones(r)}</td></tr>`).join("");
  }
  actualizarBotonCombinarEquipos();
}

const equipoInvPorId = (id) => equiposInvCache.find((x) => x.id === id);

function editarEquipoInv(r) {
  equipoEditandoId = r.id;
  CAMPOS_EQUIPO.forEach(([campo, id]) => { $(id).value = r[CAMPOS_EQUIPO_DB[campo]] || ""; });
  $("eqEsRenting").checked = !!r.es_renting;
  $("eqEsServidor").checked = !!r.es_servidor;
  $("eqCodigoRenting").value = r.codigo_renting || "";
  $("eqRentingProveedor").value = r.renting_proveedor || "";
  $("eqRentingInicio").value = r.renting_inicio || "";
  $("eqRentingFin").value = r.renting_fin || "";
  actualizarVisibilidadCamposRenting();
  $("equipoFormTitulo").textContent = "✏️ Editar equipo";
  $("equipoFormBox").open = true;
  $("btnGuardarEquipo").textContent = "Guardar cambios";
  $("btnCancelarEdicionEquipo").style.display = "inline-block";
  $("equipoError").textContent = "";
  $("equipoFormTitulo").scrollIntoView({ behavior: "smooth", block: "start" });
}

// Un solo manejador para tarjetas y tabla (los botones se vuelven a pintar
// con cada búsqueda o filtro).
["gridEquipos", "tablaEquipos"].forEach((idCont) => {
  $(idCont).addEventListener("click", async (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.detalleEquipo) { const r = equipoInvPorId(b.dataset.detalleEquipo); if (r) abrirDetalleEquipo(r); return; }
    if (b.dataset.editarEquipo) { const r = equipoInvPorId(b.dataset.editarEquipo); if (r) editarEquipoInv(r); return; }
    if (b.dataset.borrarEquipo) {
      const r = equipoInvPorId(b.dataset.borrarEquipo);
      if (!confirm(`¿Borrar "${(r && (r.nombre_red || r.serial)) || "este equipo"}" del inventario?`)) return;
      const { error } = await sb.from("equipos").delete().eq("id", b.dataset.borrarEquipo);
      if (error) { toast("Error al borrar: " + error.message, true); return; }
      if (equipoEditandoId === b.dataset.borrarEquipo) cancelarEdicionEquipo();
      await cargarEquipos();
      await cargarEmpresas();
    }
  });
  $(idCont).addEventListener("change", (ev) => {
    const c = ev.target.closest(".chk-combinar-equipo");
    if (!c) return;
    if (c.checked) equiposSeleccionadosCombinar.add(c.dataset.id);
    else equiposSeleccionadosCombinar.delete(c.dataset.id);
    actualizarBotonCombinarEquipos();
  });
});
$("invBuscar").addEventListener("input", pintarEquiposInv);
document.querySelectorAll("#invFiltros [data-filtro]").forEach((b) => b.addEventListener("click", () => { filtroInv = b.dataset.filtro; pintarEquiposInv(); }));
document.querySelectorAll("[data-vista-inv]").forEach((b) => b.addEventListener("click", () => {
  vistaInv = b.dataset.vistaInv;
  try { localStorage.setItem("hd-vista-inventario", vistaInv); } catch (e) { /* sin almacenamiento */ }
  pintarEquiposInv();
}));

// ------------------------------------------------------------
// Equipos repetidos (mismo serial): se avisa arriba de la lista y, antes
// de unirlos, se muestra cuál se queda (el activo que reportó más
// reciente) y cuáles se borran. Al unir, el que se queda se completa con
// los datos que le falten y recibe los reportes, pendientes e historial
// de los repetidos (función unir_equipos en la base de datos).
// ------------------------------------------------------------
function pintarDuplicadosInv() {
  const cont = $("invDuplicados");
  const grupos = gruposRepetidos(equiposInvCache);
  if (!grupos.length) { cont.style.display = "none"; cont.innerHTML = ""; return; }
  const sobran = grupos.reduce((s, g) => s + g.salen.length, 0);
  const desc = (r) => `${escapeHtml(r.nombre_red || "(sin nombre)")} · ${escapeHtml(r.responsable || "sin responsable")} · ${r.origen === "agente" ? "último reporte " + escapeHtml(formatearHaceTiempo(r.actualizado_en)) : "cargado a mano " + escapeHtml(fmtFecha(r.created_at))}${r.inactivo ? " · dado de baja" : ""}`;
  const esAdmin = perfil.rol === "admin";
  cont.innerHTML = `
    <div class="inv-dup-head">
      <span><b>⚠️ ${sobran === 1 ? "Hay 1 equipo repetido" : `Hay ${sobran} equipos repetidos`}</b> (mismo serial). ${esAdmin ? "Revisa y une: se queda el más actual." : "Un administrador puede unirlos."}</span>
      ${esAdmin ? `<div style="display:flex; gap:8px;"><button class="btn-secondary" style="width:auto; margin:0;" type="button" id="btnVerRepetidos">Revisar</button><button class="btn-primary" style="width:auto; margin:0;" type="button" id="btnUnirTodosRepetidos">Unir todos</button></div>` : ""}
    </div>
    <div id="invDupLista" style="display:none;">
      ${grupos.map((g, i) => `<div class="inv-dup-grupo">
        <h5>Serial ${escapeHtml(g.serial)}</h5>
        <ul><li class="queda">${desc(g.queda)}</li>${g.salen.map((r) => `<li class="sale">${desc(r)}</li>`).join("")}</ul>
        ${esAdmin ? `<button class="btn-secondary" style="width:auto; margin:0;" type="button" data-unir-grupo="${i}">Unir este</button>` : ""}
      </div>`).join("")}
    </div>`;
  cont.style.display = "block";
  if (!esAdmin) return;
  $("btnVerRepetidos").addEventListener("click", () => {
    const l = $("invDupLista"); const abrir = l.style.display === "none";
    l.style.display = abrir ? "block" : "none"; $("btnVerRepetidos").textContent = abrir ? "Ocultar" : "Revisar";
  });
  cont.querySelectorAll("[data-unir-grupo]").forEach((b) => b.addEventListener("click", () => unirGruposRepetidos([grupos[+b.dataset.unirGrupo]])));
  $("btnUnirTodosRepetidos").addEventListener("click", () => unirGruposRepetidos(grupos));
}

async function unirGruposRepetidos(grupos) {
  const sobran = grupos.reduce((s, g) => s + g.salen.length, 0);
  const lineas = grupos.map((g) => `• ${g.serial}: se queda "${g.queda.nombre_red || g.queda.responsable || "equipo"}" y se borra${g.salen.length > 1 ? "n" : ""} ${g.salen.length}`).join("\n");
  if (!confirm(`Se van a unir los equipos repetidos:\n\n${lineas}\n\nEl que se queda conserva sus datos, se completa con lo que le falte y recibe los reportes e historial de los otros. Se borra${sobran > 1 ? "n" : ""} ${sobran} registro${sobran > 1 ? "s" : ""}. ¿Continuar?`)) return;
  let borrados = 0;
  for (const g of grupos) {
    const { data, error } = await sb.rpc("unir_equipos", { p_principal: g.queda.id, p_otros: g.salen.map((r) => r.id) });
    if (error) { toast("Error al unir " + g.serial + ": " + error.message, true); break; }
    borrados += data || 0;
  }
  if (borrados) toast(`Listo: se unieron los repetidos y se borraron ${borrados} registro${borrados > 1 ? "s" : ""} viejo${borrados > 1 ? "s" : ""}.`);
  equiposSeleccionadosCombinar.clear();
  cancelarEdicionEquipo();
  await cargarEquipos();
  await cargarEmpresas();
}

// ------------------------------------------------------------
// Combinar equipos duplicados: pasa cuando el agente crea un equipo
// nuevo en vez de actualizar uno que ya se habia cargado a mano,
// porque el nombre de red/serial no coincidian exactamente. En vez de
// dejar dos filas para el mismo equipo fisico, se marcan las dos (la
// casilla de la izquierda) y se combinan en una sola: se completan los
// campos vacios de una con los datos de la otra y se borra el
// duplicado.
// ------------------------------------------------------------
function actualizarBotonCombinarEquipos() {
  const boton = $("btnCombinarEquipos");
  const n = equiposSeleccionadosCombinar.size;
  boton.disabled = n !== 2;
  boton.textContent = n === 2 ? "Combinar los 2 seleccionados" : `Combinar seleccionados (${n}/2)`;
}

function resumenEquipoParaElegir(r) {
  const partes = [r.nombre_red, r.serial, r.tipo_equipo].filter(Boolean);
  const origen = r.origen === "agente" ? "agente automático" : "cargado a mano";
  return `${partes.join(" / ") || "(sin nombre ni serial)"} — ${origen}, ${fmtFecha(r.created_at)}`;
}

$("btnCombinarEquipos").addEventListener("click", async () => {
  if (equiposSeleccionadosCombinar.size !== 2) return;
  const [idA, idB] = Array.from(equiposSeleccionadosCombinar);
  const rA = equipoInvPorId(idA);
  const rB = equipoInvPorId(idB);
  if (!rA || !rB) { toast("No se encontraron los dos equipos marcados, recarga e intenta de nuevo.", true); return; }

  // Se queda automáticamente el más reciente de los dos (sin preguntar
  // nada) y se borra el viejo -- pero antes, se copian al que se queda
  // los campos que tenga vacíos y el viejo sí tenía (código de renting,
  // responsable, sitio, comentarios, etc.), para no perder ese dato
  // solo por haber quedado en el registro que se borra.
  const principal = new Date(rA.created_at) >= new Date(rB.created_at) ? rA : rB;
  const secundario = principal === rA ? rB : rA;

  const CAMPOS_COMBINABLES = [
    ...Object.values(CAMPOS_EQUIPO_DB),
    "es_renting", "codigo_renting", "renting_proveedor", "renting_inicio", "renting_fin",
    "ip_local", "usuario_sesion", "ultimo_reinicio", "windows_activado", "antivirus_estado",
  ]; // ya incluye usuario_admin/password_admin via CAMPOS_EQUIPO_DB
  const cambios = {};
  CAMPOS_COMBINABLES.forEach((col) => {
    const vacioEnPrincipal = principal[col] === null || principal[col] === undefined || principal[col] === "" || principal[col] === false;
    const tieneValorEnSecundario = secundario[col] !== null && secundario[col] !== undefined && secundario[col] !== "" && secundario[col] !== false;
    if (vacioEnPrincipal && tieneValorEnSecundario) cambios[col] = secundario[col];
  });

  if (!confirm(`Se va a quedar el más reciente: "${resumenEquipoParaElegir(principal)}", y se va a borrar: "${resumenEquipoParaElegir(secundario)}". ¿Continuar?`)) return;

  if (Object.keys(cambios).length) {
    const { error: errUpdate } = await sb.from("equipos").update(cambios).eq("id", principal.id);
    if (errUpdate) { toast("Error al combinar: " + errUpdate.message, true); return; }
  }
  const { error: errDelete } = await sb.from("equipos").delete().eq("id", secundario.id);
  if (errDelete) { toast("Error al borrar el duplicado: " + errDelete.message, true); return; }

  equiposSeleccionadosCombinar.clear();
  if (equipoEditandoId === secundario.id || equipoEditandoId === principal.id) cancelarEdicionEquipo();
  toast("Listo: se quedó el más reciente y se borró el duplicado.");
  await cargarEquipos();
});

// ------------------------------------------------------------
// Panel de detalle de un equipo: todo lo que no cabe (o no se ve bien)
// en la tabla, agrupado por tema, mas el historial de disco libre que
// va guardando cada reporte del agente.
// ------------------------------------------------------------

function fmtFechaCorta(iso) {
  if (!iso) return "";
  const d = new Date(iso + (iso.length <= 10 ? "T00:00:00" : ""));
  return d.toLocaleDateString("es-CO", { year: "numeric", month: "2-digit", day: "2-digit" });
}

function fmtMonto(n) {
  if (n === null || n === undefined || n === "") return "";
  return Number(n).toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
}

function datoHtml(etiqueta, valor) {
  return `<div class="dato"><span class="et">${escapeHtml(etiqueta)}</span>${valor ? escapeHtml(valor) : "—"}</div>`;
}

function construirDetalleEquipoHtml(r) {
  const esDelAgente = r.origen === "agente";
  const seccionConexion = `
    <div class="equipo-detalle-seccion">
      <h4>Estado y conexión</h4>
      <div style="margin-bottom:10px;">${estadoAgenteEquipoHtml(r)}</div>
      <div class="equipo-detalle-grid">
        ${datoHtml("IP local", r.ip_local)}
        ${datoHtml("Usuario con sesión iniciada", r.usuario_sesion)}
        ${datoHtml("Último reinicio", r.ultimo_reinicio ? fmtFecha(r.ultimo_reinicio) : "")}
        ${datoHtml("Último reporte del agente", esDelAgente ? fmtFecha(r.actualizado_en) : "")}
      </div>
    </div>`;

  const seccionIdentificacion = `
    <div class="equipo-detalle-seccion">
      <h4>Identificación</h4>
      <div class="equipo-detalle-grid">
        ${datoHtml("Tipo de equipo", r.tipo_equipo)}
        ${datoHtml("Nombre de red", r.nombre_red)}
        ${datoHtml("Sitio / Ubicación", r.sitio)}
        ${datoHtml("Responsable", r.responsable)}
        ${datoHtml("Referencia", r.referencia)}
        ${datoHtml("Serial", r.serial)}
      </div>
    </div>`;

  const seccionHardware = `
    <div class="equipo-detalle-seccion">
      <h4>Hardware</h4>
      <div class="equipo-detalle-grid">
        ${datoHtml("Procesador", r.procesador)}
        ${datoHtml("Memoria RAM", r.memoria_ram)}
        ${datoHtml("Tipo de memoria", r.tipo_memoria)}
        ${datoHtml("Disco duro", r.disco_duro)}
        ${datoHtml("Tipo de disco", r.tipo_disco)}
      </div>
    </div>`;

  const seccionSistema = `
    <div class="equipo-detalle-seccion">
      <h4>Sistema y licencia</h4>
      <div class="equipo-detalle-grid">
        ${datoHtml("Sistema operativo", r.licencia_so)}
        ${datoHtml("Windows activado", r.windows_activado)}
        ${datoHtml("Antivirus", r.antivirus_estado)}
        ${datoHtml("Tipo de licencia", r.tipo_licencia)}
      </div>
    </div>`;

  const seccionAcceso = (r.usuario_admin || r.password_admin_cifrada) ? `
    <div class="equipo-detalle-seccion">
      <h4>Acceso (administrador local)</h4>
      <div class="equipo-detalle-grid">
        ${datoHtml("Usuario", r.usuario_admin)}
        <div class="dato pw-cell">
          <span class="et">Contraseña</span>
          <span class="pw-value" data-pw-tabla="equipos" data-pw-id="${escapeAttr(r.id)}">${r.password_admin_cifrada ? "••••••••" : "—"}</span>
          ${r.password_admin_cifrada ? '<button class="reveal-btn" data-toggle-pw type="button">ver</button>' : ""}
        </div>
      </div>
    </div>` : "";

  const seccionRenting = r.es_renting ? `
    <div class="equipo-detalle-seccion">
      <h4>Renting</h4>
      <div class="equipo-detalle-grid">
        ${datoHtml("Código de renting", r.codigo_renting)}
        ${datoHtml("Proveedor", r.renting_proveedor)}
        ${datoHtml("Inicio del contrato", r.renting_inicio ? fmtFechaCorta(r.renting_inicio) : "")}
        ${datoHtml("Fin del contrato", r.renting_fin ? fmtFechaCorta(r.renting_fin) : "")}
      </div>
    </div>` : "";

  const seccionRegistro = `
    <div class="equipo-detalle-seccion">
      <h4>Comentarios y registro</h4>
      <div class="equipo-detalle-grid">
        ${datoHtml("Registrado por", r.registrado_por)}
        ${datoHtml("Fecha de registro", fmtFecha(r.created_at))}
      </div>
      ${r.comentarios ? `<div class="dato" style="margin-top:10px;"><span class="et">Comentarios</span>${escapeHtml(r.comentarios)}</div>` : ""}
    </div>`;

  const seccionBaja = r.inactivo ? `
    <div class="equipo-detalle-seccion">
      <h4>Dado de baja</h4>
      <p class="sub" style="margin:0 0 8px;">Marcado como dado de baja${r.inactivo_en ? " el " + fmtFecha(r.inactivo_en) : ""}.${r.inactivo_motivo ? " Motivo: " + escapeHtml(r.inactivo_motivo) : ""}</p>
      <button class="btn-secondary" style="width:auto;" data-reactivar-equipo type="button">Reactivar (ya no está dado de baja)</button>
    </div>` : `
    <div class="equipo-detalle-seccion">
      <h4>Dado de baja</h4>
      <p class="sub" style="margin:0 0 8px;">Si este equipo se formateó, se vendió o ya no es de la empresa, márcalo aquí para que deje de salir en las alertas de "sin reportarse".</p>
      <textarea id="equipoDetalleBajaMotivo" rows="2" style="width:100%; background:var(--bg); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:8px;" placeholder="Motivo (opcional): se formateó, se vendió, cambio de equipo, etc."></textarea>
      <div style="margin-top:8px;">
        <button class="btn-secondary" style="width:auto;" data-marcar-baja type="button">Marcar como dado de baja</button>
      </div>
    </div>`;

  const seccionSeguridad = typeof seccionSeguridadHtml === "function" ? seccionSeguridadHtml(r) : "";

  return seccionConexion + seccionSeguridad + seccionIdentificacion + seccionHardware + seccionSistema + seccionAcceso + seccionRenting + seccionRegistro + seccionBaja;
}

const ACCIONES_REMOTAS = {
  forzar_reporte: "Revisar ahora (actualizar reporte)",
  liberar_memoria: "Liberar memoria",
  limpiar_temporales: "Limpiar temporales",
  reiniciar_explorer: "Reiniciar Explorer",
  reiniciar_equipo: "Reiniciar equipo",
};
const CONFIRMACIONES_ACCION_REMOTA = {
  forzar_reporte: "¿Pedirle a este equipo que revise su estado (disco, antivirus, seguridad) y mande el reporte ya mismo, en vez de esperar al próximo reporte automático? Se ejecuta la próxima vez que el equipo consulte (hasta 15 min).",
  liberar_memoria: "¿Liberar memoria RAM en este equipo? Se ejecuta la próxima vez que el equipo consulte (hasta 15 min).",
  limpiar_temporales: "¿Limpiar archivos temporales y vaciar la papelera de este equipo? Se ejecuta la próxima vez que el equipo consulte (hasta 15 min).",
  reiniciar_explorer: "¿Reiniciar el Explorador de Windows (barra de tareas/escritorio) de este equipo? Se ejecuta la próxima vez que el equipo consulte (hasta 15 min).",
  reiniciar_equipo: "¿Reiniciar este equipo por completo?\n\nLe va a aparecer un aviso en pantalla con 5 minutos de cuenta regresiva antes de reiniciar, para que la persona que lo esté usando pueda guardar lo que tenga abierto.\n\nSe ejecuta la próxima vez que el equipo consulte (hasta 15 min).",
};

function seccionAccionesRemotasHtml(r) {
  if (r.origen !== "agente") {
    return '<div class="equipo-detalle-seccion"><h4>Acciones remotas</h4><p class="empty-state">Solo disponible en equipos con el agente automático instalado.</p></div>';
  }
  const botones = Object.entries(ACCIONES_REMOTAS).map(([accion, etiqueta]) => {
    const estiloExtra = accion === "reiniciar_equipo" ? " border-color:var(--danger); color:var(--danger);" : "";
    return `<button class="btn-secondary" style="width:auto;${estiloExtra}" data-queue-comando="${accion}" type="button">${etiqueta}</button>`;
  }).join("");
  return `
    <div class="equipo-detalle-seccion">
      <h4>Acciones remotas</h4>
      <p class="sub" style="margin:0 0 10px;">Se ejecutan la próxima vez que el equipo consulte — hasta 15 minutos, no son instantáneas.</p>
      <div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px;">${botones}</div>

      <div style="margin-top:4px; padding-top:14px; border-top:1px solid var(--border);">
        <p class="sub" style="margin:0 0 8px;">Script personalizado (PowerShell) — corre TAL CUAL lo escribas, con permisos de administrador en este equipo.</p>
        <textarea id="scriptPersonalizadoTexto" rows="5" style="width:100%; font-family:monospace; font-size:0.85rem; background:var(--bg); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:8px;" placeholder="Ej: Get-Service -Name wuauserv | Restart-Service"></textarea>
        <div style="margin-top:8px;">
          <button class="btn-secondary" style="width:auto; border-color:var(--danger); color:var(--danger);" data-ejecutar-script type="button">Ejecutar script en este equipo</button>
        </div>
      </div>

      <div id="equipoDetalleComandosLista" style="margin-top:14px;"><div class="dash-modal-cargando">Cargando…</div></div>
    </div>`;
}

async function abrirDetalleEquipo(r) {
  $("equipoDetalleOverlay").dataset.equipoId = r.id;
  $("equipoDetalleTitulo").textContent = r.nombre_red || r.serial || "Equipo";
  $("equipoDetalleBody").innerHTML = construirDetalleEquipoHtml(r) + seccionAccionesRemotasHtml(r) +
    '<div class="equipo-detalle-seccion"><h4>Historial de disco libre</h4><div class="dash-modal-cargando">Cargando…</div></div>';
  $("equipoDetalleOverlay").classList.add("abierto");

  const [historialResp, comandosResp] = await Promise.all([
    sb.from("equipos_historial").select("creado_en, disco_libre_pct").eq("equipo_id", r.id).order("creado_en", { ascending: false }).limit(15),
    sb.from("equipos_comandos").select("accion, estado, creado_en, ejecutado_en, resultado, creado_por").eq("equipo_id", r.id).order("creado_en", { ascending: false }).limit(5),
  ]);

  // Si mientras se esperaba la respuesta ya se cerró este modal o se
  // abrió el de otro equipo, no pisar lo que esté mostrando ahora.
  if ($("equipoDetalleOverlay").dataset.equipoId !== r.id) return;

  const { data, error } = historialResp;
  const historialHtml = (!error && data && data.length)
    ? `<ul class="equipo-detalle-historial">${data.map((h) => `<li>${fmtFecha(h.creado_en)} — ${h.disco_libre_pct != null && h.disco_libre_pct !== "" ? h.disco_libre_pct + "% libre" : "sin dato"}</li>`).join("")}</ul>`
    : '<p class="empty-state">Sin historial todavía — se va llenando solo con cada reporte del agente.</p>';

  const seccionHistorial = `<div class="equipo-detalle-seccion"><h4>Historial de disco libre (últimos reportes)</h4>${historialHtml}</div>`;
  $("equipoDetalleBody").innerHTML = construirDetalleEquipoHtml(r) + seccionAccionesRemotasHtml(r) + seccionHistorial;

  const comandosLista = $("equipoDetalleComandosLista");
  if (comandosLista) {
    const { data: comandos, error: errComandos } = comandosResp;
    comandosLista.innerHTML = (!errComandos && comandos && comandos.length)
      ? `<ul class="equipo-detalle-historial">${comandos.map((c) => {
          const estadoTxt = c.estado === "pendiente" ? "pendiente" : (c.estado === "ejecutado" ? "listo" : "error");
          const clase = c.estado === "pendiente" ? "pill-warn" : (c.estado === "ejecutado" ? "pill-ok" : "pill-bad");
          return `<li><span class="pill ${clase}">${estadoTxt}</span> ${escapeHtml(ACCIONES_REMOTAS[c.accion] || (typeof ACCIONES_SEGURIDAD !== "undefined" && ACCIONES_SEGURIDAD[c.accion]) || c.accion)}${c.creado_por === "Respuesta automática" ? " (automática)" : ""} — ${fmtFecha(c.creado_en)}${c.resultado ? ` — ${escapeHtml(c.resultado)}` : ""}</li>`;
        }).join("")}</ul>`
      : '<p class="empty-state">Sin acciones mandadas todavía.</p>';
  }

  if (typeof cargarAmenazasEquipo === "function") cargarAmenazasEquipo(r.id);
}

function cerrarDetalleEquipo() {
  $("equipoDetalleOverlay").classList.remove("abierto");
  $("equipoDetalleOverlay").dataset.equipoId = "";
}

// Las contraseñas viven cifradas en la base de datos. "ver" las pide una por
// una (queda registrado quién la vio) y se vuelven a ocultar solas a los 30 s.
async function alternarPassword(btn) {
  const span = btn.previousElementSibling;
  if (!span) return;
  if (span.dataset.shown === "1") {
    clearTimeout(Number(span.dataset.timer || 0));
    span.textContent = "••••••••"; span.dataset.shown = "0"; btn.textContent = "ver";
    return;
  }
  btn.disabled = true;
  const { data, error } = await sb.rpc("ver_password", { p_tabla: span.dataset.pwTabla, p_id: span.dataset.pwId });
  btn.disabled = false;
  if (error) { toast("No se pudo mostrar: " + error.message, true); return; }
  span.textContent = data || "(vacía)";
  span.dataset.shown = "1";
  btn.textContent = "ocultar";
  span.dataset.timer = String(setTimeout(() => { if (span.dataset.shown === "1") alternarPassword(btn); }, 30000));
}

$("equipoDetalleBody").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-toggle-pw]");
  if (!btn) return;
  alternarPassword(btn);
});

$("equipoDetalleBody").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-queue-comando]");
  if (!btn) return;
  const accion = btn.dataset.queueComando;
  const equipoId = $("equipoDetalleOverlay").dataset.equipoId;
  if (!equipoId) return;
  if (!confirm(CONFIRMACIONES_ACCION_REMOTA[accion] || "¿Ejecutar esta acción en el equipo?")) return;

  btn.disabled = true;
  const { data: sesionData } = await sb.auth.getSession();
  const { error } = await sb.from("equipos_comandos").insert({
    equipo_id: equipoId,
    accion,
    creado_por: sesionData?.session?.user?.email || null,
  });
  if (error) { toast("Error al mandar la acción: " + error.message, true); btn.disabled = false; return; }
  toast("Acción en cola — se ejecuta la próxima vez que el equipo consulte.");

  const { data: equipoFresco } = await sb.from("equipos").select("*").eq("id", equipoId).maybeSingle();
  if (equipoFresco && $("equipoDetalleOverlay").dataset.equipoId === equipoId) abrirDetalleEquipo(equipoFresco);
});

$("equipoDetalleBody").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-marcar-baja]");
  if (!btn) return;
  const equipoId = $("equipoDetalleOverlay").dataset.equipoId;
  if (!equipoId) return;
  if (!confirm("¿Marcar este equipo como dado de baja?\n\nVa a dejar de salir en la alerta de \"sin reportarse\" del Dashboard y en el resumen de Inventario. Lo puedes reactivar después si hace falta.")) return;

  const motivo = ($("equipoDetalleBajaMotivo")?.value || "").trim();
  btn.disabled = true;
  const { error } = await sb.from("equipos").update({
    inactivo: true,
    inactivo_motivo: motivo || null,
    inactivo_en: new Date().toISOString(),
  }).eq("id", equipoId);
  btn.disabled = false;
  if (error) { toast("Error al marcar como dado de baja: " + error.message, true); return; }
  toast("Equipo marcado como dado de baja.");

  const { data: equipoFresco } = await sb.from("equipos").select("*").eq("id", equipoId).maybeSingle();
  if (equipoFresco && $("equipoDetalleOverlay").dataset.equipoId === equipoId) abrirDetalleEquipo(equipoFresco);
  cargarEquiposStale();
  if (vistaInventarioActiva() && empresaInvActual) cargarEquipos();
});

$("equipoDetalleBody").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-reactivar-equipo]");
  if (!btn) return;
  const equipoId = $("equipoDetalleOverlay").dataset.equipoId;
  if (!equipoId) return;

  btn.disabled = true;
  const { error } = await sb.from("equipos").update({
    inactivo: false,
    inactivo_motivo: null,
    inactivo_en: null,
  }).eq("id", equipoId);
  btn.disabled = false;
  if (error) { toast("Error al reactivar: " + error.message, true); return; }
  toast("Equipo reactivado.");

  const { data: equipoFresco } = await sb.from("equipos").select("*").eq("id", equipoId).maybeSingle();
  if (equipoFresco && $("equipoDetalleOverlay").dataset.equipoId === equipoId) abrirDetalleEquipo(equipoFresco);
  cargarEquiposStale();
  if (vistaInventarioActiva() && empresaInvActual) cargarEquipos();
});

$("equipoDetalleBody").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-ejecutar-script]");
  if (!btn) return;
  const equipoId = $("equipoDetalleOverlay").dataset.equipoId;
  if (!equipoId) return;

  const contenido = $("scriptPersonalizadoTexto").value;
  if (!contenido || !contenido.trim()) { toast("Escribe el script antes de ejecutarlo.", true); return; }
  if (!confirm("¿Ejecutar este script en este equipo?\n\nSe va a correr TAL CUAL lo que escribiste arriba, con permisos de administrador, la próxima vez que el equipo consulte (hasta 15 min). No hay deshacer — revísalo bien antes de confirmar.\n\n¿Seguro?")) return;

  btn.disabled = true;
  const { data: sesionData } = await sb.auth.getSession();
  const { error } = await sb.from("equipos_comandos").insert({
    equipo_id: equipoId,
    accion: "script_personalizado",
    script_contenido: contenido,
    creado_por: sesionData?.session?.user?.email || null,
  });
  btn.disabled = false;
  if (error) { toast("Error al mandar el script: " + error.message, true); return; }
  toast("Script en cola — se ejecuta la próxima vez que el equipo consulte.");

  const { data: equipoFresco } = await sb.from("equipos").select("*").eq("id", equipoId).maybeSingle();
  if (equipoFresco && $("equipoDetalleOverlay").dataset.equipoId === equipoId) abrirDetalleEquipo(equipoFresco);
});

$("btnCerrarEquipoDetalle").addEventListener("click", cerrarDetalleEquipo);
$("equipoDetalleOverlay").addEventListener("click", (e) => {
  if (e.target === $("equipoDetalleOverlay")) cerrarDetalleEquipo();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("equipoDetalleOverlay").classList.contains("abierto")) cerrarDetalleEquipo();
});

// ------------------------------------------------------------
// Agente automático de inventario: genera (o reutiliza, si ya hay
// una activa) el token de instalación de la empresa seleccionada y
// arma el comando de PowerShell listo para pegar en el equipo del
// cliente. El token solo sirve para que ESE equipo se anote en el
// inventario de ESA empresa (ver supabase/functions/agente-inventario).
// ------------------------------------------------------------
$("btnGenerarComandoAgente").addEventListener("click", async () => {
  if (!empresaInvActual) { toast("Selecciona una empresa primero.", true); return; }
  const boton = $("btnGenerarComandoAgente");
  boton.disabled = true;
  try {
    const { data: existente, error: errBuscar } = await sb
      .from("equipos_tokens")
      .select("token")
      .eq("empresa_id", empresaInvActual)
      .eq("activo", true)
      .limit(1)
      .maybeSingle();
    if (errBuscar) { toast("Error al buscar el token: " + errBuscar.message, true); return; }

    let token = existente?.token;
    if (!token) {
      token = crypto.randomUUID().replace(/-/g, "");
      const { data: sesionData } = await sb.auth.getSession();
      const { error: errCrear } = await sb.from("equipos_tokens").insert({
        empresa_id: empresaInvActual,
        token,
        creado_por: sesionData?.session?.user?.email || null,
      });
      if (errCrear) { toast("Error al generar el token: " + errCrear.message, true); return; }
    }

    const comando = `$env:HDESKTI_TOKEN="${token}"; irm https://zanetti10.github.io/PROGRAMAINVENTARIOEMPRESAS/agente/instalar.ps1 | iex`;
    $("agenteComando").value = comando;
    $("agenteComandoWrap").style.display = "block";
    toast(existente ? "Ya había un comando activo para esta empresa — aquí está." : "Comando generado.");
  } finally {
    boton.disabled = false;
  }
});

$("btnCopiarComandoAgente").addEventListener("click", async () => {
  const texto = $("agenteComando").value;
  if (!texto) return;
  try {
    await navigator.clipboard.writeText(texto);
    toast("Comando copiado.");
  } catch {
    $("agenteComando").select();
    toast("No se pudo copiar automático — está seleccionado, usa Ctrl+C.", true);
  }
});

// ------------------------------------------------------------
// Respaldo mensual automático de MikroTik: genera (o reutiliza) el
// token de la empresa seleccionada en Monitoreo y arma el script de
// RouterOS listo para pegar en el router. Ese script se autoregistra
// solo (por su serial) y manda su respaldo cada 4 semanas — ver
// agente/mikrotik-respaldo.rsc y la función "mikrotik-respaldo".
// ------------------------------------------------------------
const PLANTILLA_SCRIPT_RESPALDO_MIKROTIK = `/system script add name="helpdeskti-respaldo" source={
  :local token "TOKEN_AQUI";
  :local urlBase "https://jkeqpwzricshyibqyose.supabase.co/functions/v1/mikrotik-respaldo";
  :local apikey "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImprZXFwd3pyaWNzaHlpYnF5b3NlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg4OTEyMTYsImV4cCI6MjEwNDQ2NzIxNn0.PvylLQ1jhmMKyJZTj6EnwSrWcsXdMnUmOs9bhs9TXJA";
  :local archivoBase "helpdeskti-respaldo";
  /export file=$archivoBase;
  :delay 2s;
  :local archivo ($archivoBase . ".rsc");
  :local contenido [/file get [/file find name=$archivo] contents];
  :local identidad [/system identity get name];
  :local modelo "desconocido";
  :local serial "desconocido";
  :do {
    :set modelo [/system routerboard get model];
    :set serial [/system routerboard get serial-number];
  } on-error={};
  :local version [/system resource get version];
  :local headers "apikey:$apikey,Content-Type:text/plain,X-Token:$token,X-Identidad:$identidad,X-Serial:$serial,X-Modelo:$modelo,X-Version:$version";
  /tool fetch url=$urlBase http-method=post http-data=$contenido http-header-field=$headers output=none;
  /file remove [/file find name=$archivo];
}
/system script run helpdeskti-respaldo
/system scheduler add name="helpdeskti-respaldo" interval=4w start-time=startup on-event=helpdeskti-respaldo`;

$("btnGenerarTokenRespaldo").addEventListener("click", async () => {
  if (!empresaMonitoreoActual) { toast("Selecciona una empresa primero.", true); return; }
  const boton = $("btnGenerarTokenRespaldo");
  boton.disabled = true;
  try {
    const { data, error } = await sb.functions.invoke("mikrotik-config", {
      body: { accion: "generar_token_respaldo", empresa_id: empresaMonitoreoActual },
    });
    if (error || data?.error) { toast("Error al generar el token: " + (data?.error || error.message), true); return; }

    const script = PLANTILLA_SCRIPT_RESPALDO_MIKROTIK.replace("TOKEN_AQUI", data.token);
    $("respaldoScript").value = script;
    $("respaldoScriptWrap").style.display = "block";
    toast(data.reutilizado ? "Ya había un token activo para esta empresa — aquí está el script." : "Token generado.");
  } finally {
    boton.disabled = false;
  }
});

$("btnCopiarRespaldoScript").addEventListener("click", async () => {
  const texto = $("respaldoScript").value;
  if (!texto) return;
  try {
    await navigator.clipboard.writeText(texto);
    toast("Script copiado.");
  } catch {
    $("respaldoScript").select();
    toast("No se pudo copiar automático — está seleccionado, usa Ctrl+C.", true);
  }
});

$("btnExportarInventario").addEventListener("click", async () => {
  if (!empresaInvActual) { toast("Selecciona una empresa primero.", true); return; }
  const { data, error } = await sb.from("equipos").select("*").eq("empresa_id", empresaInvActual).order("created_at");
  if (error) { toast("Error al exportar: " + error.message, true); return; }
  const nombreEmpresa = empresas.find((e) => e.id === empresaInvActual)?.nombre || "empresa";

  const filas = (data || []).map((r) => ({
    Fecha: fmtFecha(r.created_at), "Tipo de Equipo": r.tipo_equipo, "Nombre de red": r.nombre_red,
    Sitio: r.sitio, Responsable: r.responsable, Referencia: r.referencia, Serial: r.serial,
    Procesador: r.procesador, "Memoria RAM": r.memoria_ram, "Tipo de memoria": r.tipo_memoria,
    "Disco duro": r.disco_duro, "Tipo de disco": r.tipo_disco, "Disco libre %": r.disco_libre_pct,
    "Sistema operativo": r.licencia_so, "Windows activado": r.windows_activado, Antivirus: r.antivirus_estado,
    "Tipo de licencia": r.tipo_licencia, "IP local": r.ip_local, "Usuario con sesión": r.usuario_sesion,
    "Último reinicio": r.ultimo_reinicio ? fmtFecha(r.ultimo_reinicio) : "",
    Renting: r.es_renting ? "Sí" : "No", "Código de renting": r.codigo_renting,
    "Proveedor renting": r.renting_proveedor, "Inicio renting": r.renting_inicio, "Fin renting": r.renting_fin,
    Comentarios: r.comentarios, "Registrado por": r.registrado_por,
  }));
  exportarExcel(filas, `Inventario - ${nombreEmpresa}.xlsx`, "Inventario");
});

// ------------------------------------------------------------
// Credenciales de empresas (visibles para todo el equipo; solo el
// admin puede borrarlas)
// ------------------------------------------------------------

$("credEmpresaSelect").addEventListener("change", async (e) => {
  cancelarEdicionCred();
  empresaCredActual = e.target.value || null;
  sincronizarEmpresaGlobal(empresaCredActual);
  await cargarCredenciales();
});

let credEditandoId = null;

$("btnGuardarCredencial").addEventListener("click", async () => {
  $("credencialError").textContent = "";
  if (!empresaCredActual) { $("credencialError").textContent = "Selecciona una empresa primero."; return; }
  const servicio = $("credServicio").value.trim();
  if (!servicio) { $("credencialError").textContent = "Indica a qué servicio pertenece (ej: correo, router)."; return; }

  const registro = {
    empresa_id: empresaCredActual,
    servicio,
    usuario: $("credUsuario").value.trim(),
    notas: $("credNotas").value.trim(),
  };
  const passwordNueva = $("credPassword").value;
  if (!credEditandoId || passwordNueva) registro.password = passwordNueva;

  const { error } = credEditandoId
    ? await sb.from("credenciales").update(registro).eq("id", credEditandoId)
    : await sb.from("credenciales").insert(registro);
  if (error) { $("credencialError").textContent = "Error al guardar: " + error.message; return; }

  toast(credEditandoId ? "Credencial actualizada." : "Credencial guardada.");
  cancelarEdicionCred();
  await cargarCredenciales();
  await cargarEmpresas();
});

function cancelarEdicionCred() {
  credEditandoId = null;
  $("credServicio").value = ""; $("credUsuario").value = ""; $("credPassword").value = ""; $("credNotas").value = "";
  $("credPassword").placeholder = "";
  $("credPassword").type = "password";
  $("credFormTitulo").textContent = "Nueva contraseña";
  $("btnGuardarCredencial").textContent = "Guardar";
  $("credencialError").textContent = "";
  $("credFormBox").style.display = "none";
}

$("btnNuevaCredencial").addEventListener("click", () => {
  if (!empresaCredActual) { toast("Selecciona una empresa primero.", true); return; }
  cancelarEdicionCred();
  $("credFormBox").style.display = "block";
  $("credServicio").focus();
});
$("btnCredOjo").addEventListener("click", () => {
  $("credPassword").type = $("credPassword").type === "password" ? "text" : "password";
});
$("btnCredGenerar").addEventListener("click", () => {
  const letras = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%*-_";
  const bytes = crypto.getRandomValues(new Uint32Array(16));
  $("credPassword").value = Array.from(bytes, (n) => letras[n % letras.length]).join("");
  $("credPassword").type = "text";
});

function iconoCredencial(servicio) {
  const s = (servicio || "").toLowerCase();
  if (/correo|mail|outlook|gmail/.test(s)) return "✉️";
  if (/wi-?fi|wifi/.test(s)) return "📶";
  if (/router|mikrotik|fortigate|firewall|red/.test(s)) return "🌐";
  if (/servidor|server|nas|vpn/.test(s)) return "🖥️";
  if (/hosting|dominio|cpanel|web/.test(s)) return "🌍";
  if (/c[aá]mara|nvr|dvr/.test(s)) return "📹";
  if (/365|office|microsoft|teams/.test(s)) return "🟦";
  if (/impresora/.test(s)) return "🖨️";
  return "🔑";
}

// Copia la contraseña sin mostrarla en pantalla (también queda registrado).
async function copiarPassword(tabla, id, btn) {
  btn.disabled = true;
  const { data, error } = await sb.rpc("ver_password", { p_tabla: tabla, p_id: id });
  btn.disabled = false;
  if (error) { toast("No se pudo copiar: " + error.message, true); return; }
  try { await navigator.clipboard.writeText(data || ""); toast("Contraseña copiada. Pégala donde la necesites."); }
  catch (_e) { toast("Tu navegador no dejó copiar. Usa \"ver\".", true); }
}

let credencialesCache = [];
$("btnCancelarEdicionCred").addEventListener("click", cancelarEdicionCred);

async function cargarCredenciales() {
  credencialesCache = [];
  if (!empresaCredActual) { pintarCredenciales(); return; }
  const { data, error } = await sb
    .from("credenciales").select("id, empresa_id, servicio, usuario, notas, created_at, password_cifrada")
    .eq("empresa_id", empresaCredActual)
    .order("servicio", { ascending: true });
  if (error) { toast("Error al cargar contraseñas: " + error.message, true); return; }
  credencialesCache = (data || []).map((r) => ({ ...r, tiene_password: !!r.password_cifrada, password_cifrada: undefined }));
  pintarCredenciales();
}

function pintarCredenciales() {
  const cont = $("listaCredenciales");
  const vacio = $("credencialesEmpty");
  cont.innerHTML = "";
  if (!empresaCredActual) { vacio.style.display = "block"; vacio.textContent = "Selecciona una empresa arriba."; return; }
  const q = ($("credBuscar").value || "").trim().toLowerCase();
  const filas = q ? credencialesCache.filter((r) => [r.servicio, r.usuario, r.notas].some((v) => (v || "").toLowerCase().includes(q))) : credencialesCache;
  vacio.style.display = filas.length ? "none" : "block";
  vacio.textContent = q ? "Nada coincide con la búsqueda." : "Sin contraseñas para esta empresa todavía. Toca \"+ Nueva contraseña\".";
  cont.innerHTML = filas.map((r) => `
    <div class="cred-item">
      <div class="cred-top"><span class="cred-icono">${iconoCredencial(r.servicio)}</span><span class="cred-servicio">${escapeHtml(r.servicio)}</span></div>
      ${r.usuario ? `<div class="cred-fila"><span class="cf-et">Usuario</span><span class="cf-val">${escapeHtml(r.usuario)}</span><button class="icon-btn" type="button" data-copiar-usuario="${escapeAttr(r.id)}">Copiar</button></div>` : ""}
      <div class="cred-fila"><span class="cf-et">Contraseña</span>
        <span class="cf-val pw-value" data-pw-tabla="credenciales" data-pw-id="${escapeAttr(r.id)}">${r.tiene_password ? "••••••••" : "—"}</span>
        ${r.tiene_password ? `<button class="reveal-btn" data-toggle-pw type="button">ver</button><button class="icon-btn" type="button" data-copiar-pw="${escapeAttr(r.id)}">Copiar</button>` : ""}
      </div>
      ${r.notas ? `<div class="cred-notas">${escapeHtml(r.notas)}</div>` : ""}
      <div class="cred-acc">
        <button class="icon-btn" type="button" data-editar-cred="${escapeAttr(r.id)}">Editar</button>
        ${perfil.rol === "admin" ? `<button class="icon-btn danger" type="button" data-borrar-cred="${escapeAttr(r.id)}">Borrar</button>` : ""}
      </div>
    </div>`).join("");
}

$("credBuscar").addEventListener("input", pintarCredenciales);

$("listaCredenciales").addEventListener("click", async (e) => {
  const ver = e.target.closest("[data-toggle-pw]");
  if (ver) { alternarPassword(ver); return; }
  const cp = e.target.closest("[data-copiar-pw]");
  if (cp) { copiarPassword("credenciales", cp.dataset.copiarPw, cp); return; }
  const cu = e.target.closest("[data-copiar-usuario]");
  if (cu) {
    const r = credencialesCache.find((x) => x.id === cu.dataset.copiarUsuario);
    try { await navigator.clipboard.writeText(r?.usuario || ""); toast("Usuario copiado."); } catch (_e) { toast("No se pudo copiar.", true); }
    return;
  }
  const ed = e.target.closest("[data-editar-cred]");
  if (ed) {
    const r = credencialesCache.find((x) => x.id === ed.dataset.editarCred);
    if (!r) return;
    credEditandoId = r.id;
    $("credServicio").value = r.servicio || "";
    $("credUsuario").value = r.usuario || "";
    $("credPassword").value = "";
    $("credPassword").placeholder = r.tiene_password ? "Deja en blanco para no cambiarla" : "";
    $("credNotas").value = r.notas || "";
    $("credFormTitulo").textContent = "Editar: " + (r.servicio || "contraseña");
    $("btnGuardarCredencial").textContent = "Guardar cambios";
    $("credencialError").textContent = "";
    $("credFormBox").style.display = "block";
    $("credFormBox").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const bo = e.target.closest("[data-borrar-cred]");
  if (bo) {
    if (!confirm("¿Borrar esta contraseña? No se puede deshacer.")) return;
    const { error } = await sb.from("credenciales").delete().eq("id", bo.dataset.borrarCred);
    if (error) { toast("Error al borrar: " + error.message, true); return; }
    if (credEditandoId === bo.dataset.borrarCred) cancelarEdicionCred();
    await cargarCredenciales();
    await cargarEmpresas();
  }
});

$("btnExportarCredenciales").addEventListener("click", async () => {
  if (!empresaCredActual) { toast("Selecciona una empresa primero.", true); return; }
  const { data, error } = await sb.from("credenciales").select("*").eq("empresa_id", empresaCredActual).order("created_at");
  if (error) { toast("Error al exportar: " + error.message, true); return; }
  const nombreEmpresa = empresas.find((e) => e.id === empresaCredActual)?.nombre || "empresa";

  const filas = (data || []).map((r) => ({
    Servicio: r.servicio, Usuario: r.usuario, Contraseña: r.password_cifrada ? "(cifrada — ver en la app)" : "", Notas: r.notas,
  }));
  exportarExcel(filas, `Credenciales - ${nombreEmpresa}.xlsx`, "Credenciales");
});

// ------------------------------------------------------------
// Reportes de trabajo (bitácora de visitas/soportes, presenciales o
// remotos). Visibles para todo el equipo; el técnico queda registrado
// automáticamente a partir de la sesión — no se escribe a mano.
// ------------------------------------------------------------

let empresaRepActual = null;
let reporteEditandoId = null;
let equiposDeEmpresaRep = [];
let repFotosExistentes = [];

async function cargarEquiposParaReporte(empresaId) {
  const sel = $("repEquipo");
  equiposDeEmpresaRep = [];
  if (!sel) return;
  if (!empresaId) { sel.innerHTML = `<option value="">Sin equipo específico</option>`; return; }
  const { data, error } = await sb
    .from("equipos")
    .select("id, nombre_red, tipo_equipo, responsable")
    .eq("empresa_id", empresaId)
    .eq("inactivo", false)
    .order("nombre_red");
  if (error) { console.error(error); return; }
  equiposDeEmpresaRep = data || [];
  cargarSugerenciasUsuarioReporte(empresaId);
  sel.innerHTML = `<option value="">Sin equipo específico</option>` + equiposDeEmpresaRep
    .map((e) => `<option value="${e.id}">${escapeHtml(e.nombre_red || e.responsable || e.tipo_equipo || "Equipo")}</option>`)
    .join("");
}

// Sugerencias para "¿A quién le ayudaste?": responsables de los equipos de
// la empresa + personas que ya aparecen en reportes anteriores.
async function cargarSugerenciasUsuarioReporte(empresaId) {
  const dl = $("repUsuarioLista");
  if (!dl || !empresaId) return;
  const nombres = new Set(equiposDeEmpresaRep.map((e) => (e.responsable || "").trim()).filter(Boolean));
  const { data } = await sb.from("reportes_trabajo").select("usuario_area").eq("empresa_id", empresaId)
    .not("usuario_area", "is", null).order("fecha", { ascending: false }).limit(200);
  (data || []).forEach((r) => { const n = (r.usuario_area || "").trim(); if (n) nombres.add(n); });
  dl.innerHTML = [...nombres].sort((x, y) => x.localeCompare(y, "es"))
    .map((n) => `<option value="${escapeAttr(n)}"></option>`).join("");
}

// Clientes ocasionales: un sitio o empresa que no está en la lista se
// guarda con su nombre en el reporte, sin crear una empresa nueva.
function esEmpresaOcasionales(id) {
  return !!empresas.find((e) => e.id === id && e.es_ocasionales);
}
function cobroReporte() {
  return document.querySelector('input[name="repCobro"]:checked')?.value || "contrato";
}
// En empresas de contrato fijo no existe "Pendiente facturar" (los repuestos sí se cobran, en el paso 7).
function actualizarOpcionesCobro() {
  const fijo = esEmpresaContratoFijo(empresaRepActual);
  $("repCobroOpcionCobrar").style.display = fijo ? "none" : "";
  if (fijo && cobroReporte() === "cobrar") ponerCobroReporte("contrato");
  $("repCobroAyuda").textContent = fijo
    ? "Esta empresa tiene contrato fijo: el soporte ya está incluido. Si llevaste repuesto, regístralo en el paso 7."
    : 'Si es un trabajo extra, persona o sitio nuevo, marca "Pendiente facturar". Arrow pone el valor.';
}

function ponerCobroReporte(v) {
  const r = document.querySelector(`input[name="repCobro"][value="${v}"]`);
  if (r) r.checked = true;
}

async function actualizarCampoClienteOcasional() {
  const es = esEmpresaOcasionales(empresaRepActual);
  if (!reporteEditandoId) ponerCobroReporte(es ? "cobrar" : "contrato");
  actualizarOpcionesCobro();
  cargarProveedoresRepuestos();
  $("repClienteOcasionalWrap").style.display = es ? "" : "none";
  if (!es) { $("repClienteOcasional").value = ""; return; }
  const { data } = await sb.from("reportes_trabajo").select("cliente_ocasional")
    .eq("empresa_id", empresaRepActual).not("cliente_ocasional", "is", null).limit(300);
  const nombres = [...new Set((data || []).map((r) => (r.cliente_ocasional || "").trim()).filter(Boolean))]
    .sort((x, y) => x.localeCompare(y, "es"));
  $("repClienteOcasionalLista").innerHTML = nombres.map((n) => `<option value="${escapeAttr(n)}"></option>`).join("");
}

// ---- Repuestos del reporte (sin valores; la plata la pone Arrow en Finanzas) ----
function filaRepuestoHtml(d = {}) {
  return `
    <div class="rep-repuesto" data-repuesto-id="${escapeAttr(d.id || "")}">
      <div><label>Repuesto</label><input class="rp-desc" maxlength="150" placeholder="Ej: Unidad fusora HP, disco SSD 480GB" value="${escapeAttr(d.descripcion || "")}" /></div>
      <div><label>Cantidad</label><input class="rp-cant" type="number" min="1" max="1000" step="1" inputmode="numeric" value="${escapeAttr(d.cantidad ?? 1)}" /></div>
      <div class="rep-rp-sum"><label>¿Quién lo puso?</label>
        <select class="rp-sum">
          <option value="nosotros" ${d.suministra !== "cliente" ? "selected" : ""}>Lo suministramos nosotros</option>
          <option value="cliente" ${d.suministra === "cliente" ? "selected" : ""}>Lo puso el cliente</option>
        </select></div>
      <div class="rep-rp-prov" ${d.suministra === "cliente" ? 'style="visibility:hidden;"' : ""}><label>¿Dónde se compró?</label><input class="rp-prov" list="repProveedoresLista" maxlength="120" placeholder="Ej: Compuservicios, Mercado Libre" value="${escapeAttr(d.proveedor || "")}" /></div>
      <button class="icon-btn danger rep-quitar" type="button" title="Quitar repuesto" aria-label="Quitar repuesto">✕</button>
    </div>`;
}

function agregarFilaRepuesto(d) {
  $("repRepuestosLista").insertAdjacentHTML("beforeend", filaRepuestoHtml(d));
}

function mostrarRepuestos(si) {
  document.querySelector(`input[name="repLlevoRepuesto"][value="${si ? "si" : "no"}"]`).checked = true;
  $("repRepuestosWrap").style.display = si ? "" : "none";
  if (si && !$("repRepuestosLista").children.length) agregarFilaRepuesto();
}

function limpiarRepuestos() {
  $("repRepuestosLista").innerHTML = "";
  mostrarRepuestos(false);
}

document.querySelectorAll('input[name="repLlevoRepuesto"]').forEach((r) =>
  r.addEventListener("change", () => mostrarRepuestos(r.value === "si" && r.checked)));
$("btnRepAgregarRepuesto").addEventListener("click", () => agregarFilaRepuesto());
$("repRepuestosLista").addEventListener("click", (e) => {
  if (!e.target.closest(".rep-quitar")) return;
  e.target.closest(".rep-repuesto").remove();
  if (!$("repRepuestosLista").children.length) mostrarRepuestos(false);
});
$("repRepuestosLista").addEventListener("change", (e) => {
  if (!e.target.classList.contains("rp-sum")) return;
  const prov = e.target.closest(".rep-repuesto").querySelector(".rep-rp-prov");
  prov.style.visibility = e.target.value === "cliente" ? "hidden" : "";
});

// Lee y valida los repuestos del formulario. Lanza Error con un mensaje claro.
function leerRepuestos() {
  if (document.querySelector('input[name="repLlevoRepuesto"]:checked')?.value !== "si") return [];
  return [...$("repRepuestosLista").querySelectorAll(".rep-repuesto")].map((f, i) => {
    const descripcion = f.querySelector(".rp-desc").value.trim();
    const cantidad = Number(f.querySelector(".rp-cant").value);
    const suministra = f.querySelector(".rp-sum").value === "cliente" ? "cliente" : "nosotros";
    const proveedor = suministra === "nosotros" ? f.querySelector(".rp-prov").value.trim() : "";
    if (!descripcion) throw new Error(`Escribe qué repuesto fue (repuesto ${i + 1}).`);
    if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 1000) throw new Error(`La cantidad del repuesto ${i + 1} debe ser mayor a 0.`);
    if (suministra === "nosotros" && !proveedor) throw new Error(`Escribe dónde se compró el repuesto ${i + 1}.`);
    return { id: f.dataset.repuestoId || null, descripcion, cantidad, suministra, proveedor: proveedor || null };
  });
}

// Guarda los repuestos de un reporte: actualiza los que ya existían, crea los nuevos y borra los quitados.
async function guardarRepuestosReporte(reporteId, repuestos) {
  const { data: actuales } = await sb.from("reportes_repuestos").select("id").eq("reporte_id", reporteId);
  const quedan = new Set(repuestos.filter((r) => r.id).map((r) => r.id));
  const borrar = (actuales || []).map((x) => x.id).filter((id) => !quedan.has(id));
  if (borrar.length) {
    const { error } = await sb.from("reportes_repuestos").delete().in("id", borrar);
    if (error) throw error;
  }
  for (const r of repuestos) {
    const fila = { reporte_id: reporteId, descripcion: r.descripcion, cantidad: r.cantidad, suministra: r.suministra, proveedor: r.proveedor };
    const { error } = r.id
      ? await sb.from("reportes_repuestos").update(fila).eq("id", r.id)
      : await sb.from("reportes_repuestos").insert(fila);
    if (error) throw error;
  }
}

async function cargarProveedoresRepuestos() {
  const { data } = await sb.from("reportes_repuestos").select("proveedor").not("proveedor", "is", null).limit(500);
  const nombres = [...new Set((data || []).map((r) => (r.proveedor || "").trim()).filter(Boolean))].sort((x, y) => x.localeCompare(y, "es"));
  $("repProveedoresLista").innerHTML = nombres.map((n) => `<option value="${escapeAttr(n)}"></option>`).join("");
}

// Al elegir un equipo, si todavía no se escribió a quién se ayudó, se
// propone el responsable de ese equipo.
$("repEquipo").addEventListener("change", () => {
  const eq = equiposDeEmpresaRep.find((x) => x.id === $("repEquipo").value);
  if (eq?.responsable && !$("repUsuarioArea").value.trim()) $("repUsuarioArea").value = eq.responsable;
});

function horaActual() {
  const d = new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}
function fechaLocalHoy() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

// Pendientes que se pueden vincular a un reporte: los de esta empresa y
// los "generales" (sin empresa). Se incluyen tambien los ya hechos (se
// marcan como "(hecho)") para que, al editar un reporte viejo, el que
// tenia elegido siga apareciendo en la lista.
async function cargarPendientesParaReporte(empresaId) {
  const sel = $("repPendiente");
  if (!sel) return;
  if (!empresaId) { sel.innerHTML = `<option value="">Ninguno</option>`; return; }
  const { data, error } = await sb
    .from("pendientes")
    .select("id, titulo, hecho")
    .or(`empresa_id.eq.${empresaId},empresa_id.is.null`)
    .order("hecho")
    .order("fecha_vencimiento", { ascending: true, nullsFirst: false });
  if (error) { console.error(error); return; }
  sel.innerHTML = `<option value="">Ninguno</option>` + (data || [])
    .map((p) => `<option value="${p.id}">${p.hecho ? "(hecho) " : ""}${escapeHtml(p.titulo)}</option>`)
    .join("");
}

function actualizarVisibilidadMarcarPendiente() {
  const mostrar = !!$("repPendiente")?.value;
  document.querySelectorAll(".campo-pendiente-marcar").forEach((el) => { el.style.display = mostrar ? "" : "none"; });
}
$("repPendiente").addEventListener("change", actualizarVisibilidadMarcarPendiente);

function esEmpresaContratoFijo(empresaId) {
  return !!empresas.find((e) => e.id === empresaId)?.contrato_fijo;
}

function actualizarVisibilidadPendientePago() {
  // Los cobros se manejan en Finanzas (solo el dueño): estos campos ya no se muestran.
  const mostrar = false;
  document.querySelectorAll(".campo-pendiente-pago").forEach((el) => { el.style.display = mostrar ? "" : "none"; });
  if (!mostrar) $("repMontoPendiente").value = "";
}

$("repEmpresaSelect").addEventListener("change", async (e) => {
  cancelarEdicionReporte();
  empresaRepActual = e.target.value || null;
  actualizarCampoClienteOcasional();
  sincronizarEmpresaGlobal(empresaRepActual);
  actualizarVisibilidadPendientePago();
  await cargarEquiposParaReporte(empresaRepActual);
  await cargarPendientesParaReporte(empresaRepActual);
  await cargarReportes();
});

$("btnGuardarReporte").addEventListener("click", async () => {
  $("reporteError").textContent = "";
  if (!empresaRepActual) { $("reporteError").textContent = "Selecciona una empresa primero."; return; }
  const fecha = $("repFecha").value || fechaLocalHoy();
  const horaInicio = $("repHoraInicio").value || horaActual();
  const descripcion = $("repDescripcion").value.trim();
  const tecnico = $("repTecnico").value.trim() || perfil?.nombre || emailAUsuario(sesion?.user?.email) || "";
  const usuarioAyudado = $("repUsuarioArea").value.trim();
  const clienteOcasional = esEmpresaOcasionales(empresaRepActual) ? $("repClienteOcasional").value.trim() : "";
  if (esEmpresaOcasionales(empresaRepActual) && !clienteOcasional) { $("reporteError").textContent = "Escribe el nombre del sitio o empresa."; $("repClienteOcasional").focus(); return; }
  if (!usuarioAyudado) { $("reporteError").textContent = "Escribe a quién le ayudaste (nombre y área)."; $("repUsuarioArea").focus(); return; }
  if (!descripcion) { $("reporteError").textContent = "Cuenta qué pasó."; $("repDescripcion").focus(); return; }
  if (!tecnico) { $("reporteError").textContent = "Indica qué técnico atendió el caso (en Más detalles)."; return; }
  let repuestos;
  try { repuestos = leerRepuestos(); } catch (e) { $("reporteError").textContent = e.message; return; }

  const pendienteVinculado = $("repPendiente").value || null;
  const marcarPendienteHecho = $("repMarcarPendienteHecho").checked;
  const facturarPendiente = $("repPendienteFacturar")?.checked || false;
  let pendienteIdFinal = pendienteVinculado;
  if (facturarPendiente) {
    const { data: nuevoPend, error: errPend } = await sb.from("pendientes")
      .insert({ empresa_id: empresaRepActual, titulo: `Facturar visita del ${fecha}`, descripcion: `Técnico: ${tecnico}`, categoria: "facturacion", prioridad: "media" })
      .select("id").single();
    if (errPend) { $("reporteError").textContent = "Error al crear el pendiente de facturación: " + errPend.message; return; }
    pendienteIdFinal = nuevoPend.id;
  }

  const registro = {
    empresa_id: empresaRepActual,
    equipo_id: $("repEquipo").value || null,
    pendiente_id: pendienteIdFinal,
    fecha,
    tipo: $("repTipo").value,
    hora_inicio: horaInicio,
    hora_fin: $("repHoraFin").value || null,
    usuario_area: usuarioAyudado,
    cliente_ocasional: clienteOcasional || null,
    cobro: cobroReporte(),
    numero_contacto: $("repNumeroContacto").value.trim() || null,
    descripcion,
    solucion: $("repSolucion").value.trim() || null,
    recomendaciones: $("repRecomendaciones").value.trim() || null,
  };
  registro.tecnico_nombre = tecnico;
  if (!reporteEditandoId) registro.creado_por = sesion?.user?.email || null;

  const botonGuardar = $("btnGuardarReporte");
  const archivos = [...($("repFotos").files || [])];
  botonGuardar.disabled = true;
  const textoBotonOriginal = botonGuardar.textContent;
  try {
    if (archivos.length) {
      botonGuardar.textContent = "Subiendo fotos…";
      const urls = [];
      for (const archivo of archivos) {
        const ruta = `${empresaRepActual}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${archivo.name}`;
        const { error: errSubir } = await sb.storage.from("reportes-fotos").upload(ruta, archivo);
        if (errSubir) { $("reporteError").textContent = "Error al subir una foto: " + errSubir.message; return; }
        const { data: pub } = sb.storage.from("reportes-fotos").getPublicUrl(ruta);
        if (pub?.publicUrl) urls.push(pub.publicUrl);
      }
      registro.fotos = [...repFotosExistentes, ...urls];
    } else if (reporteEditandoId) {
      registro.fotos = repFotosExistentes.length ? repFotosExistentes : null;
    }

    botonGuardar.textContent = "Guardando…";
    const { data: guardado, error } = reporteEditandoId
      ? await sb.from("reportes_trabajo").update(registro).eq("id", reporteEditandoId).select("id").single()
      : await sb.from("reportes_trabajo").insert(registro).select("id").single();
    if (error) { $("reporteError").textContent = "Error al guardar: " + error.message; return; }
    try {
      await guardarRepuestosReporte(guardado?.id || reporteEditandoId, repuestos);
    } catch (e) {
      $("reporteError").textContent = "El reporte se guardó, pero hubo un error con los repuestos: " + e.message;
      return;
    }

    toast(reporteEditandoId ? "Reporte actualizado." : "Reporte guardado.");
    if (!facturarPendiente && pendienteVinculado && marcarPendienteHecho) {
      await sb.from("pendientes").update({ hecho: true, completado_en: new Date().toISOString() }).eq("id", pendienteVinculado);
    }
    cancelarEdicionReporte();
    await cargarReportes();
    await cargarReportesPorDia();
    await cargarEquiposRevision();
    await cargarPendientes();
  } finally {
    botonGuardar.disabled = false;
    botonGuardar.textContent = textoBotonOriginal;
  }
});

function cancelarEdicionReporte() {
  reporteEditandoId = null;
  if (typeof ponerCobroReporte === "function") ponerCobroReporte(esEmpresaOcasionales(empresaRepActual) ? "cobrar" : "contrato");
  if ($("repClienteOcasional")) $("repClienteOcasional").value = "";
  if ($("repRepuestosLista")) limpiarRepuestos();
  $("repFecha").value = fechaLocalHoy();
  $("repTipo").value = "presencial";
  $("repHoraInicio").value = horaActual();
  $("repHoraFin").value = "";
  $("repTecnico").value = perfil?.nombre || emailAUsuario(sesion?.user?.email) || "";
  $("repEquipo").value = "";
  $("repPendiente").value = "";
  actualizarVisibilidadMarcarPendiente();
  $("repUsuarioArea").value = "";
  $("repNumeroContacto").value = "";
  $("repPendienteFacturar").checked = false;
  $("repMontoPendiente").value = "";
  $("repDescripcion").value = "";
  $("repSolucion").value = "";
  $("repRecomendaciones").value = "";
  $("repFotos").value = "";
  $("repFotosPreview").innerHTML = "";
  repFotosExistentes = [];
  actualizarVisibilidadPendientePago();
  $("repFormTitulo").textContent = "Nuevo reporte";
  $("btnGuardarReporte").textContent = "Guardar reporte";
  $("btnCancelarEdicionReporte").style.display = "none";
  $("reporteError").textContent = "";
}
$("btnCancelarEdicionReporte").addEventListener("click", cancelarEdicionReporte);

// Reportes ya hechos: tarjetas agrupadas por día, con buscador y "Ver más".
let reportesCache = [];
let reportesMostrando = 15;

async function cargarReportes() {
  reportesCache = [];
  reportesMostrando = 15;
  if (!empresaRepActual) { pintarListaReportes(); return; }

  const { data, error } = await sb
    .from("reportes_trabajo").select("*, equipos(nombre_red, tipo_equipo, responsable), pendientes(titulo), reportes_repuestos(id, descripcion, cantidad, suministra, proveedor)")
    .eq("empresa_id", empresaRepActual)
    .order("fecha", { ascending: false })
    .order("hora_inicio", { ascending: false })
    .limit(500);

  if (error) { toast("Error al cargar reportes: " + error.message, true); return; }
  reportesCache = data || [];
  pintarListaReportes();
}

function etiquetaDiaReporte(fecha) {
  const hoy = fechaLocalHoy();
  const ayer = new Date(Date.now() - 864e5);
  ayer.setMinutes(ayer.getMinutes() - ayer.getTimezoneOffset());
  if (fecha === hoy) return "Hoy";
  if (fecha === ayer.toISOString().slice(0, 10)) return "Ayer";
  const d = new Date(fecha + "T12:00:00");
  const txt = d.toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long" });
  return txt.charAt(0).toUpperCase() + txt.slice(1);
}

function pintarListaReportes() {
  const cont = $("listaReportes");
  const vacio = $("reportesEmpty");
  const verMas = $("btnRepVerMas");
  cont.innerHTML = "";
  verMas.style.display = "none";
  if (!empresaRepActual) { vacio.style.display = "block"; vacio.textContent = "Selecciona una empresa arriba."; return; }

  const q = ($("repBuscar").value || "").trim().toLowerCase();
  const soloCobrar = $("repSoloCobrar")?.checked;
  const base = soloCobrar ? reportesCache.filter((r) => r.cobro === "cobrar") : reportesCache;
  const filtrados = q
    ? base.filter((r) => [r.usuario_area, r.cliente_ocasional, r.descripcion, r.solucion, r.tecnico_nombre, r.equipos?.nombre_red, ...(r.reportes_repuestos || []).map((p) => p.descripcion + " " + (p.proveedor || ""))]
        .some((v) => (v || "").toLowerCase().includes(q)))
    : base;

  if (!filtrados.length) {
    vacio.style.display = "block";
    vacio.textContent = q ? "No hay reportes que coincidan con la búsqueda." : "Todavía no hay reportes aquí.";
    return;
  }
  vacio.style.display = "none";

  const visibles = filtrados.slice(0, reportesMostrando);
  let diaActual = null;
  let html = "";
  visibles.forEach((r) => {
    if (r.fecha !== diaActual) { diaActual = r.fecha; html += `<div class="rep-dia">${escapeHtml(etiquetaDiaReporte(r.fecha))}</div>`; }
    const horario = r.hora_inicio ? r.hora_inicio.slice(0, 5) + (r.hora_fin ? " – " + r.hora_fin.slice(0, 5) : "") : "";
    const nombreEquipo = r.equipos ? (r.equipos.nombre_red || r.equipos.responsable || r.equipos.tipo_equipo) : null;
    const fotos = Array.isArray(r.fotos) ? r.fotos : [];
    const extras = [
      r.numero_contacto ? "Tel: " + escapeHtml(r.numero_contacto) : "",
      nombreEquipo ? "Equipo: " + escapeHtml(nombreEquipo) : "",
      r.pendientes?.titulo ? "Pendiente: " + escapeHtml(r.pendientes.titulo) : "",
    ].filter(Boolean).join(" · ");
    html += `
      <div class="rep-item">
        <div class="rep-item-top">
          <div>
            <div class="rep-quien">${escapeHtml(r.usuario_area || "Sin persona")}${r.cliente_ocasional ? ` <span class="rep-sitio">· ${escapeHtml(r.cliente_ocasional)}</span>` : ""}</div>
            <div class="rep-meta">${r.tipo === "remoto" ? "Remoto" : "Presencial"}${horario ? " · " + horario : ""} · ${escapeHtml(r.tecnico_nombre || "—")}
              ${r.cobro === "cobrar" ? ' <span class="pill pill-cobrar">💲 Pendiente facturar</span>' : r.cobro === "sin_cobro" ? ' <span class="pill">No se cobra</span>' : ""}</div>
          </div>
          <div class="rep-item-acc">
            <button class="icon-btn" data-editar-reporte="${escapeAttr(r.id)}">Editar</button>
            ${perfil.rol === "admin" ? `<button class="icon-btn danger" data-borrar-reporte="${escapeAttr(r.id)}">Borrar</button>` : ""}
          </div>
        </div>
        <div class="rep-que">${escapeHtml(r.descripcion)}</div>
        ${r.solucion ? `<div class="rep-como">✓ ${escapeHtml(r.solucion)}</div>` : ""}
        ${(r.reportes_repuestos || []).map((p) => `<div class="rep-extra">🔧 ${escapeHtml(p.descripcion)} ×${escapeHtml(p.cantidad)} · ${p.suministra === "cliente" ? "lo puso el cliente" : "lo suministramos" + (p.proveedor ? " (comprado en " + escapeHtml(p.proveedor) + ")" : "")}</div>`).join("")}
        ${r.recomendaciones ? `<div class="rep-extra">Recomendación: ${escapeHtml(r.recomendaciones)}</div>` : ""}
        ${extras ? `<div class="rep-extra">${extras}</div>` : ""}
        ${fotos.length ? `<div class="rep-fotos">${fotos.map((u) => `<a href="${escapeAttr(u)}" target="_blank" rel="noopener"><img src="${escapeAttr(u)}" alt="foto del reporte" /></a>`).join("")}</div>` : ""}
      </div>`;
  });
  cont.innerHTML = html;

  if (filtrados.length > visibles.length) {
    verMas.style.display = "block";
    verMas.textContent = `Ver más reportes (${filtrados.length - visibles.length} más)`;
  }

  cont.querySelectorAll("[data-editar-reporte]").forEach((b) => {
    b.addEventListener("click", () => editarReporte(reportesCache.find((x) => x.id === b.dataset.editarReporte)));
  });
  cont.querySelectorAll("[data-borrar-reporte]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!confirm("¿Borrar este reporte?")) return;
      const { error } = await sb.from("reportes_trabajo").delete().eq("id", b.dataset.borrarReporte);
      if (error) { toast("Error al borrar: " + error.message, true); return; }
      if (reporteEditandoId === b.dataset.borrarReporte) cancelarEdicionReporte();
      await cargarReportes();
      await cargarReportesPorDia();
      await cargarEquiposRevision();
    });
  });
}

$("repSoloCobrar").addEventListener("change", () => { reportesMostrando = 15; pintarListaReportes(); });
$("repBuscar").addEventListener("input", () => { reportesMostrando = 15; pintarListaReportes(); });
$("btnRepVerMas").addEventListener("click", () => { reportesMostrando += 15; pintarListaReportes(); });

async function editarReporte(r) {
  if (!r) return;
  reporteEditandoId = r.id;
  $("repFecha").value = r.fecha || "";
  $("repTipo").value = r.tipo || "presencial";
  $("repHoraInicio").value = r.hora_inicio ? r.hora_inicio.slice(0, 5) : "";
  $("repHoraFin").value = r.hora_fin ? r.hora_fin.slice(0, 5) : "";
  $("repTecnico").value = r.tecnico_nombre || "";
  await cargarEquiposParaReporte(empresaRepActual);
  $("repEquipo").value = r.equipo_id || "";
  await cargarPendientesParaReporte(empresaRepActual);
  $("repPendiente").value = r.pendiente_id || "";
  actualizarVisibilidadMarcarPendiente();
  $("repUsuarioArea").value = r.usuario_area || "";
  $("repClienteOcasional").value = r.cliente_ocasional || "";
  ponerCobroReporte(r.cobro || "contrato");
  actualizarOpcionesCobro();
  $("repRepuestosLista").innerHTML = "";
  (r.reportes_repuestos || []).forEach((rp) => agregarFilaRepuesto(rp));
  mostrarRepuestos((r.reportes_repuestos || []).length > 0);
  $("repNumeroContacto").value = r.numero_contacto || "";
  $("repPendienteFacturar").checked = false;
  $("repDescripcion").value = r.descripcion || "";
  $("repSolucion").value = r.solucion || "";
  $("repRecomendaciones").value = r.recomendaciones || "";
  $("repFotos").value = "";
  repFotosExistentes = Array.isArray(r.fotos) ? r.fotos : [];
  $("repFotosPreview").innerHTML = repFotosExistentes
    .map((u) => `<img src="${escapeAttr(u)}" alt="foto" style="width:48px;height:48px;object-fit:cover;border-radius:6px;" />`)
    .join("");
  if (r.equipo_id || r.numero_contacto || r.recomendaciones || r.pendiente_id) document.querySelector(".rep-mas").open = true;
  $("repFormTitulo").textContent = "Editar reporte";
  $("btnGuardarReporte").textContent = "Guardar cambios";
  $("btnCancelarEdicionReporte").style.display = "inline-block";
  $("reporteError").textContent = "";
  document.querySelector(".rep-card").scrollIntoView({ behavior: "smooth", block: "start" });
}

function horasEntre(horaInicio, horaFin) {
  if (!horaInicio || !horaFin) return 0;
  const [h1, m1] = horaInicio.split(":").map(Number);
  const [h2, m2] = horaFin.split(":").map(Number);
  const diff = (h2 * 60 + m2) - (h1 * 60 + m1);
  return diff > 0 ? diff / 60 : 0;
}

function pintarResumenTecnicos(filas) {
  const tbody = $("tablaResumenTecnicos");
  if (!tbody) return;
  tbody.innerHTML = "";

  const porTecnico = new Map();
  filas.forEach((r) => {
    const nombre = r.tecnico_nombre || "Sin técnico";
    if (!porTecnico.has(nombre)) porTecnico.set(nombre, { reportes: 0, horas: 0, pendiente: 0 });
    const t = porTecnico.get(nombre);
    t.reportes += 1;
    t.horas += horasEntre(r.hora_inicio, r.hora_fin);
    t.pendiente += Number(r.monto_pendiente) || 0;
  });

  $("resumenTecnicosEmpty").style.display = porTecnico.size ? "none" : "block";

  [...porTecnico.entries()]
    .sort((a, b) => b[1].horas - a[1].horas)
    .forEach(([nombre, t]) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${escapeHtml(nombre)}</td>
        <td><span class="pill">${t.reportes}</span></td>
        <td>${t.horas.toFixed(1)} h</td>`;
      tbody.appendChild(tr);
    });
}

async function cargarEquiposRevision() {
  const tbody = $("tablaEquiposRevision");
  if (!tbody) return;
  tbody.innerHTML = "";

  const { data: eqs, error } = await sb
    .from("equipos")
    .select("*, empresas(nombre)")
    .eq("inactivo", false);
  if (error) { console.error(error); return; }

  const inicioMes = new Date();
  inicioMes.setDate(1);
  const inicioMesIso = inicioMes.toISOString().slice(0, 10);

  const { data: reps, error: errRep } = await sb
    .from("reportes_trabajo")
    .select("equipo_id")
    .gte("fecha", inicioMesIso)
    .not("equipo_id", "is", null);
  if (errRep) console.error(errRep);
  const revisadosEsteMes = new Set((reps || []).map((r) => r.equipo_id));

  const items = [];
  (eqs || []).forEach((e) => {
    const estado = estadoEquipoInventario(e);
    if (estado === "critico" || estado === "advertencia") {
      items.push({ equipo: e, motivo: estado === "critico" ? "⛔ Crítico: revisar disco/antivirus/estado" : "⚠️ Advertencia: posible problema" });
    }
    if (e.es_servidor) {
      items.push({ equipo: e, motivo: "💾 Revisar copia de seguridad mensual" });
    }
  });

  $("equiposRevisionEmpty").style.display = items.length ? "none" : "block";

  items
    .sort((a, b) => (a.equipo.empresas?.nombre || "").localeCompare(b.equipo.empresas?.nombre || ""))
    .forEach(({ equipo, motivo }) => {
      const revisado = revisadosEsteMes.has(equipo.id);
      const tr = document.createElement("tr");
      const nombreEquipo = equipo.nombre_red || equipo.responsable || equipo.tipo_equipo || "Equipo";
      tr.innerHTML = `
        <td>${escapeHtml(equipo.empresas?.nombre || "—")}</td>
        <td>${escapeHtml(nombreEquipo)}${equipo.serial ? `<br><span class="sub" style="font-size:12px;">Serial: ${escapeHtml(equipo.serial)}</span>` : ""}</td>
        <td>${motivo}</td>
        <td><span class="pill" style="${revisado ? "background:#d1fae5;color:#065f46;" : "background:#fee2e2;color:#991b1b;"}">${revisado ? "Revisado" : "Pendiente"}</span></td>
        <td style="display:flex; gap:6px; flex-wrap:wrap;">
          <button class="icon-btn" data-ver-equipo-revision="${equipo.id}">Ver reporte</button>
          <button class="icon-btn" data-registrar-revision="${equipo.id}" data-empresa="${equipo.empresa_id}">Registrar reporte</button>
        </td>`;
      tr.dataset.equipoJson = JSON.stringify(equipo);
      tbody.appendChild(tr);
    });

  tbody.querySelectorAll("[data-ver-equipo-revision]").forEach((b) => {
    b.addEventListener("click", () => {
      const equipo = JSON.parse(b.closest("tr").dataset.equipoJson);
      abrirDetalleEquipo(equipo);
    });
  });

  tbody.querySelectorAll("[data-registrar-revision]").forEach((b) => {
    b.addEventListener("click", async () => {
      const empresaId = b.dataset.empresa;
      const equipoId = b.dataset.registrarRevision;
      $("repEmpresaSelect").value = empresaId;
      empresaRepActual = empresaId;
      sincronizarEmpresaGlobal(empresaRepActual);
      await cargarEquiposParaReporte(empresaRepActual);
      await cargarPendientesParaReporte(empresaRepActual);
      cancelarEdicionReporte();
      actualizarVisibilidadPendientePago();
      $("repEquipo").value = equipoId;
      await cargarReportes();
      const eqInfo = equiposDeEmpresaRep.find((x) => x.id === equipoId);
      $("repDescripcion").value = `Revisión de equipo${eqInfo ? ": " + (eqInfo.nombre_red || eqInfo.responsable || eqInfo.tipo_equipo || "") : ""}`;
      const destino = $("repFormTitulo");
      if (destino) window.scrollTo({ top: destino.offsetTop - 80, behavior: "smooth" });
    });
  });
}

async function cargarTecnicosLista() {
  const dl = $("repTecnicoLista");
  if (!dl) return;
  const { data, error } = await sb.from("usuarios_perfil").select("nombre").order("nombre");
  if (error) { console.error(error); return; }
  dl.innerHTML = (data || [])
    .filter((u) => u.nombre)
    .map((u) => `<option value="${escapeAttr(u.nombre)}"></option>`)
    .join("");
}

async function cargarReportesPorDia() {
  const cont = $("reportesPorDia");
  if (!cont) return;
  const desde = new Date();
  desde.setDate(desde.getDate() - 30);
  const desdeIso = desde.toISOString().slice(0, 10);

  const { data, error } = await sb
    .from("reportes_trabajo")
    .select("*, empresas(nombre)")
    .gte("fecha", desdeIso)
    .order("fecha", { ascending: false })
    .order("hora_inicio", { ascending: false });

  if (error) { toast("Error al cargar el resumen por día: " + error.message, true); return; }

  $("reportesPorDiaEmpty").style.display = (data && data.length) ? "none" : "block";
  cont.innerHTML = "";

  pintarResumenTecnicos(data || []);

  const porDia = new Map();
  (data || []).forEach((r) => {
    if (!porDia.has(r.fecha)) porDia.set(r.fecha, []);
    porDia.get(r.fecha).push(r);
  });

  porDia.forEach((filas, fecha) => {
    const grupo = document.createElement("div");
    grupo.className = "reportes-dia-grupo";
    grupo.style.marginBottom = "18px";
    const horario = (r) => r.hora_inicio ? r.hora_inicio.slice(0, 5) + (r.hora_fin ? " – " + r.hora_fin.slice(0, 5) : "") : "—";
    grupo.innerHTML = `
      <h4 style="margin:0 0 8px;">${fmtFechaCorta(fecha)} <span class="pill">${filas.length}</span></h4>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Empresa</th><th>Tipo</th><th>Horario</th><th>Técnico</th><th>A quién</th><th>Qué pasó</th></tr></thead>
          <tbody>
            ${filas.map((r) => `
              <tr>
                <td>${escapeHtml(r.empresas?.nombre || "—")}</td>
                <td><span class="pill">${r.tipo === "remoto" ? "Remoto" : "Presencial"}</span></td>
                <td>${horario(r)}</td>
                <td>${escapeHtml(r.tecnico_nombre || "—")}</td>
                <td>${escapeHtml(r.usuario_area || "—")}${r.cliente_ocasional ? " · " + escapeHtml(r.cliente_ocasional) : ""}</td>
                <td style="white-space:normal;">${escapeHtml(r.descripcion)}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>`;
    cont.appendChild(grupo);
  });
}

$("btnExportarReportes").addEventListener("click", async () => {
  if (!empresaRepActual) { toast("Selecciona una empresa primero.", true); return; }
  const { data, error } = await sb.from("reportes_trabajo").select("*, equipos(nombre_red, tipo_equipo, responsable), reportes_repuestos(descripcion, cantidad, suministra, proveedor)").eq("empresa_id", empresaRepActual).order("fecha", { ascending: false });
  if (error) { toast("Error al exportar: " + error.message, true); return; }
  const nombreEmpresa = empresas.find((e) => e.id === empresaRepActual)?.nombre || "empresa";

  const filas = (data || []).map((r) => ({
    Fecha: r.fecha, Empresa: nombreEmpresa, Tipo: r.tipo === "remoto" ? "Remoto" : "Presencial",
    "Hora inicio": r.hora_inicio, "Hora fin": r.hora_fin,
    Equipo: r.equipos ? (r.equipos.nombre_red || r.equipos.responsable || r.equipos.tipo_equipo) : "",
    "Persona atendida": r.usuario_area, Sitio: r.cliente_ocasional || "",
    Repuestos: (r.reportes_repuestos || []).map((p) => `${p.descripcion} x${p.cantidad} (${p.suministra === "cliente" ? "puso el cliente" : "suministrado" + (p.proveedor ? ", comprado en " + p.proveedor : "")})`).join("; "),
    Cobro: r.cobro === "cobrar" ? "Pendiente facturar" : r.cobro === "sin_cobro" ? "No se cobra" : "Contrato", Contacto: r.numero_contacto, Técnico: r.tecnico_nombre, Descripción: r.descripcion, Solución: r.solucion,
    Recomendaciones: r.recomendaciones,
  }));
  exportarExcel(filas, `Reportes - ${nombreEmpresa}.xlsx`, "Reportes");
});

// ------------------------------------------------------------
// Monitoreo (WAN/LAN en tiempo real vía MikroTik, por empresa).
// "Verificar ahora" llama a la Edge Function "mikrotik-estado", que se
// conecta al router desde el servidor (nunca desde el navegador) y
// devuelve el estado. Configurar el router (solo admin) usa la Edge
// Function "mikrotik-config" — la contraseña del router jamás se puede
// leer de vuelta desde la app, solo reemplazar.
// ------------------------------------------------------------

let empresaMonitoreoActual = null;
let routerEditandoId = null;
let routersDeEmpresaActual = [];

$("monEmpresaSelect").addEventListener("change", async (e) => {
  empresaMonitoreoActual = e.target.value || null;
  sincronizarEmpresaGlobal(empresaMonitoreoActual);
  $("monResultado").innerHTML = "";
  $("monMensaje").style.display = "block";
  $("monMensaje").textContent = empresaMonitoreoActual ? "Da clic en \"Verificar ahora\" para ver el estado." : "Selecciona una empresa arriba.";

  cancelarEdicionServidor();
  cancelarEdicionImpresora();
  $("servidoresCard").style.display = empresaMonitoreoActual ? "block" : "none";
  $("impresorasCard").style.display = empresaMonitoreoActual ? "block" : "none";
  if (empresaMonitoreoActual) {
    await cargarRoutersDeEmpresaActual();
    await cargarServidores();
    await cargarImpresoras();
  } else {
    routersDeEmpresaActual = [];
    actualizarSelectorRouterServidor();
    $("servidoresGrid").innerHTML = "";
    $("impresorasGrid").innerHTML = "";
  }

  if (perfil.rol === "admin") {
    // El panel de "agregar/editar router" arranca siempre colapsado: por
    // defecto solo interesa VER el estado, y este formulario+tabla ocupa
    // mucho espacio cuando se está revisando router por router.
    $("btnToggleConfigRouter").style.display = empresaMonitoreoActual ? "inline-flex" : "none";
    cerrarConfigRouter();
    cancelarEdicionRouter();
    if (empresaMonitoreoActual) await cargarRoutersConfigurados();
  }
});

// Trae los MikroTik de la empresa actual (solo id+nombre, cualquier
// técnico puede verlos) para poder elegir, al agregar un servidor, cuál
// router debe revisarlo — necesario cuando una empresa tiene más de uno
// (ej. Tropical: Oficina Admin + Bodega, cada uno con sus propios
// equipos). Si la empresa solo tiene un router, el selector se oculta y
// ese router queda elegido automáticamente.
async function cargarRoutersDeEmpresaActual() {
  if (!empresaMonitoreoActual) { routersDeEmpresaActual = []; actualizarSelectorRouterServidor(); return; }
  const { data, error } = await sb.functions.invoke("mikrotik-servidores", {
    body: { accion: "listar_routers", empresa_id: empresaMonitoreoActual },
  });
  routersDeEmpresaActual = (!error && !data?.error && data?.routers) ? data.routers : [];
  actualizarSelectorRouterServidor();
}

function actualizarSelectorRouterServidor() {
  const campo = $("srvRouterField");
  const select = $("srvRouter");
  if (!campo || !select) return;

  if (routersDeEmpresaActual.length < 2) {
    campo.style.display = "none";
    select.innerHTML = routersDeEmpresaActual.length === 1
      ? `<option value="${routersDeEmpresaActual[0].id}">${escapeHtml(routersDeEmpresaActual[0].nombre)}</option>`
      : "";
    return;
  }

  campo.style.display = "block";
  select.innerHTML = routersDeEmpresaActual.map((r) => `<option value="${r.id}">${escapeHtml(r.nombre)}</option>`).join("");
}

function cerrarConfigRouter() {
  $("monConfigCard").style.display = "none";
  $("btnToggleConfigRouter").classList.remove("abierto");
  $("btnToggleConfigRouterTexto").textContent = "Agregar / configurar router";
}

function abrirConfigRouter() {
  $("monConfigCard").style.display = "block";
  $("btnToggleConfigRouter").classList.add("abierto");
  $("btnToggleConfigRouterTexto").textContent = "Ocultar configuración de routers";
}

$("btnToggleConfigRouter").addEventListener("click", () => {
  if ($("monConfigCard").style.display === "block") cerrarConfigRouter();
  else abrirConfigRouter();
});

$("btnVerificarMonitoreo").addEventListener("click", async () => {
  if (!empresaMonitoreoActual) { toast("Selecciona una empresa primero.", true); return; }

  $("btnVerificarMonitoreo").disabled = true;
  $("btnVerificarMonitoreo").textContent = "Verificando…";
  $("monMensaje").style.display = "none";
  $("monResultado").innerHTML = "";

  // Las dos cosas se piden en paralelo — son dos Edge Functions
  // independientes, cada una con su propia conexión al router.
  const [estadoResp, servidoresResp] = await Promise.all([
    sb.functions.invoke("mikrotik-estado", { body: { empresa_id: empresaMonitoreoActual } }),
    sb.functions.invoke("mikrotik-servidores", { body: { accion: "verificar", empresa_id: empresaMonitoreoActual } }),
  ]);
  const { data, error } = estadoResp;

  $("btnVerificarMonitoreo").disabled = false;
  $("btnVerificarMonitoreo").textContent = "Verificar ahora";

  if (error || data?.error) {
    $("monMensaje").style.display = "block";
    $("monMensaje").textContent = "Error: " + (data?.error || error.message);
  } else if (!data.routers || data.routers.length === 0) {
    $("monMensaje").style.display = "block";
    $("monMensaje").textContent = "Esta empresa todavía no tiene un router MikroTik configurado.";
  } else {
    $("monResultado").innerHTML = data.routers.map(pintarRouterEstado).join("");
  }

  // Servidores: si "mikrotik-servidores" trajo resultados frescos se
  // pintan directo (sin esperar otra vuelta a la base de datos); si
  // falló por lo que sea, se recarga igual desde la base — ahí queda
  // el último estado conocido (el de la revisión automática de cada
  // 10 min, si lo hubo).
  const srvData = servidoresResp?.data;
  if (!servidoresResp?.error && srvData && !srvData.error && srvData.servidores) {
    const grid = $("servidoresGrid");
    $("servidoresEmpty").style.display = srvData.servidores.length ? "none" : "block";
    grid.innerHTML = pintarServidoresAgrupados(
      srvData.servidores.map((s) => ({ id: s.id, nombre: s.nombre, ip: s.ip, router_id: s.router_id, estado: s }))
    );
    engancharAccionesServidores();
  } else {
    await cargarServidores();
  }
});

function formatBps(bps) {
  if (bps === null || bps === undefined) return "—";
  if (bps >= 1000000) return (bps / 1000000).toFixed(1) + " Mbps";
  if (bps >= 1000) return (bps / 1000).toFixed(0) + " Kbps";
  return bps + " bps";
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "—";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return (mb / 1024).toFixed(1) + " GB";
  return mb.toFixed(0) + " MB";
}

// Tarjeta de conexión (WAN/LAN) para el panel de Monitoreo — reemplaza
// la fila plana de antes por algo que se lee de un vistazo: pill grande
// de estado, IP y velocidad agrupadas en su propia tarjetita.
function pintarConexion(titulo, icono, info) {
  if (!info) {
    return `
      <div class="mon-conn-card mon-conn-bad">
        <div class="mon-conn-top"><span class="mon-conn-title">${icono} ${titulo}</span><span class="pill pill-bad">No configurada</span></div>
      </div>`;
  }
  if (info.error) {
    return `
      <div class="mon-conn-card mon-conn-bad">
        <div class="mon-conn-top"><span class="mon-conn-title">${icono} ${titulo}</span><span class="pill pill-bad">Error</span></div>
        <div class="mon-conn-ip">${escapeHtml(info.error)}</div>
      </div>`;
  }
  const activa = info.activa && !info.deshabilitada;
  const estado = info.deshabilitada ? "Deshabilitada" : (activa ? "Activa" : "Caída");
  return `
    <div class="mon-conn-card ${activa ? "mon-conn-ok" : "mon-conn-bad"}">
      <div class="mon-conn-top">
        <span class="mon-conn-title">${icono} ${titulo} <span class="mon-conn-if">(${escapeHtml(info.interfaz)})</span></span>
        <span class="pill ${activa ? "pill-ok" : "pill-bad"}">${estado}</span>
      </div>
      ${info.ip ? `<div class="mon-conn-ip">${escapeHtml(info.ip)}</div>` : ""}
      <div class="mon-conn-speed">↓ ${formatBps(info.rx_bps)} · ↑ ${formatBps(info.tx_bps)}</div>
    </div>`;
}

const NOMBRES_TIPO_INTERFAZ = {
  ether: "Ethernet", wlan: "WiFi", vlan: "VLANs", bridge: "Bridges",
  "pppoe-out": "PPPoE", "l2tp-in": "VPN (L2TP)", "l2tp-out": "VPN (L2TP)",
  "pptp-in": "VPN (PPTP)", "sstp-in": "VPN (SSTP)", "ovpn-in": "VPN (OpenVPN)",
  loopback: "Loopback",
};

// Agrupa "todas las interfaces" por tipo en vez de un listado plano
// larguísimo — así de un vistazo se ve qué hay (ethernet, wifi, VPNs,
// VLANs...) sin tener que leer 20 filas iguales una por una.
function pintarInterfacesAgrupadas(interfaces) {
  const grupos = new Map();
  for (const i of interfaces) {
    const clave = i.tipo || "otro";
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(i);
  }
  const orden = ["ether", "wlan", "bridge", "vlan", "pppoe-out", "l2tp-in", "l2tp-out", "pptp-in", "sstp-in", "ovpn-in", "loopback"];
  const claves = [...grupos.keys()].sort((a, b) => {
    const ia = orden.indexOf(a), ib = orden.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return claves.map((clave) => {
    const titulo = NOMBRES_TIPO_INTERFAZ[clave] || (clave.charAt(0).toUpperCase() + clave.slice(1));
    return `<div class="mon-if-group-label">${escapeHtml(titulo)} (${grupos.get(clave).length})</div>${grupos.get(clave).map(pintarInterfazFila).join("")}`;
  }).join("");
}

function pintarInterfazFila(i) {
  const estado = i.deshabilitada ? "Deshabilitada" : (i.activa ? "Activa" : "Caída");
  const clase = i.deshabilitada ? "pill-bad" : (i.activa ? "pill-ok" : "pill-bad");
  const velocidad = i.deshabilitada ? "" : `↓ ${formatBps(i.rx_bps)} · ↑ ${formatBps(i.tx_bps)}`;
  const esVlan = i.tipo === "vlan";
  const detalleVlan = esVlan ? ` <span class="mon-if-name">· VLAN ${escapeHtml(i.vlan_id || "?")} sobre ${escapeHtml(i.vlan_padre || "?")}</span>` : "";
  return `
    <div class="mon-row">
      <span>${esVlan ? "📶 " : ""}${escapeHtml(i.nombre)} <span class="mon-if-name">(${escapeHtml(i.tipo || "?")})</span>${detalleVlan}</span>
      <span class="pill ${clase}">${estado}</span>
      <span class="mon-speed">${velocidad}</span>
    </div>`;
}

// Separa lo que está pasando AHORA (fuente "estado", se vuelve a revisar
// en cada consulta) de lo que es historial del log (fuente "registro",
// puede ser de hace días y ya haberse resuelto solo). Verlo por separado
// es lo que hace el diagnóstico más objetivo para decidir qué revisar.
function pintarDiagnostico(diagnostico) {
  const items = diagnostico || [];
  const activos = items.filter((d) => d.fuente !== "registro");
  const deLog = items.filter((d) => d.fuente === "registro");

  const filaDiag = (d) => {
    const clase = d.nivel === "alerta" ? "pill-bad" : "pill-warn";
    const icono = d.nivel === "alerta" ? "⛔" : "⚠️";
    return `
      <div class="diag-row">
        <span class="pill ${clase}">${icono}</span>
        <span class="diag-msg">${escapeHtml(d.mensaje)}</span>
      </div>`;
  };

  const seccionActivos = activos.length
    ? `<div class="stat-label" style="margin:18px 0 4px;">Estado actual (${activos.length})</div>${activos.map(filaDiag).join("")}`
    : `<div class="stat-label" style="margin:18px 0 4px;">Estado actual</div><div class="diag-ok">✓ No hay problemas activos ahora mismo.</div>`;

  // El log crudo casi siempre repite el mismo ruido (intentos de terceros,
  // negociaciones VPN fallidas, etc.) y no es algo que haya que revisar
  // día a día — se deja colapsado por defecto, igual que "todas las
  // interfaces", en vez de siempre visible ocupando espacio.
  let seccionLog = "";
  if (deLog.length) {
    const logToggleId = `monLogToggle${monToggleSeq++}`;
    seccionLog = `
      <button class="mon-toggle" data-toggle-interfaces="${logToggleId}" data-toggle-label="eventos recientes del log" data-toggle-count="${deLog.length}" type="button">
        <span class="chev">▾</span> Ver eventos recientes del log (${deLog.length})
      </button>
      <div class="mon-interfaces-list" id="${logToggleId}">
        <div class="mon-if-name" style="margin:8px 0 6px;">Pueden ser de hace días, no necesariamente activos.</div>
        ${deLog.map(filaDiag).join("")}
      </div>`;
  }

  return seccionActivos + seccionLog;
}

let monToggleSeq = 0;

function pintarRouterEstado(r) {
  // Router sin IP pública: nunca se intenta conectar desde la nube (ver
  // mikrotik-estado). Su estado viene de un PC con el agente instalado
  // en su misma red local, que lo revisa cada 15 min -- se muestra lo
  // último que reportó, en vez del mensaje de error genérico.
  if (r.monitoreado_por_agente) {
    const sinDatos = r.agente_en_linea == null;
    const pillClase = sinDatos ? "pill-warn" : (r.agente_en_linea ? "pill-ok" : "pill-bad");
    const pillTexto = sinDatos ? "Sin revisar aún" : (r.agente_en_linea ? "● En línea" : "Sin respuesta");
    const detalle = sinDatos
      ? "Se revisará en el próximo sondeo del agente (cada 15 min) en un PC de esta empresa."
      : `Revisado por el agente ${formatearHaceTiempo(r.agente_actualizado_en)} (cada 15 min).`;
    return `
      <div class="card mon-card">
        <h3>${escapeHtml(r.nombre)} <span class="pill ${pillClase}">${pillTexto}</span></h3>
        <p class="sub" style="margin:0;">Sitio sin IP pública: monitoreado por un PC con el agente de Helpdesk TI instalado en su misma red, no por conexión directa desde la nube.</p>
        <div class="mon-conn-speed" style="margin-top:8px;">${detalle}</div>
      </div>`;
  }

  if (!r.conectado) {
    return `
      <div class="card mon-card">
        <h3>${escapeHtml(r.nombre)} <span class="pill pill-bad">Sin conexión</span></h3>
        <div class="error-msg" style="margin-top:0;">${escapeHtml(r.error || "No se pudo conectar al router.")}</div>
      </div>`;
  }
  const dispositivos = r.dispositivos_conectados >= 0 ? r.dispositivos_conectados : "—";
  const sis = r.sistema || {};
  const salud = r.salud || {};

  const cpu = sis.cpu_carga;
  const ramLibre = sis.memoria_libre, ramTotal = sis.memoria_total;
  const ramPct = (ramLibre != null && ramTotal) ? Math.round(100 - (ramLibre / ramTotal) * 100) : null;
  const cpuColor = cpu == null ? "var(--accent)" : (cpu >= 80 ? "var(--danger)" : cpu >= 50 ? "var(--warn)" : "var(--accent)");
  const ramColor = ramPct == null ? "var(--accent)" : (ramPct >= 85 ? "var(--danger)" : ramPct >= 60 ? "var(--warn)" : "var(--accent)");

  const tiles = [];
  tiles.push(`<div class="mon-stat-tile"><div class="mon-stat-val">${escapeHtml(sis.modelo || "—")}</div><div class="mon-stat-label">RouterOS ${escapeHtml(sis.version || "—")}</div></div>`);
  tiles.push(`<div class="mon-stat-tile"><div class="mon-stat-val">${escapeHtml(sis.uptime || "—")}</div><div class="mon-stat-label">Encendido hace</div></div>`);
  if (cpu != null) {
    tiles.push(`<div class="mon-stat-tile"><span class="cpu-ring" style="--pct:${cpu};--ring-color:${cpuColor}"><span class="cpu-ring-val">${cpu}%</span></span><div class="mon-stat-label">CPU</div></div>`);
  }
  if (ramPct != null) {
    tiles.push(`<div class="mon-stat-tile"><span class="cpu-ring" style="--pct:${ramPct};--ring-color:${ramColor}"><span class="cpu-ring-val">${ramPct}%</span></span><div class="mon-stat-label">RAM (${formatBytes(ramTotal)})</div></div>`);
  }
  if (salud.temperature) tiles.push(`<div class="mon-stat-tile"><div class="mon-stat-val">${escapeHtml(salud.temperature)} °C</div><div class="mon-stat-label">Temperatura</div></div>`);
  if (salud.voltage) tiles.push(`<div class="mon-stat-tile"><div class="mon-stat-val">${escapeHtml(salud.voltage)} V</div><div class="mon-stat-label">Voltaje</div></div>`);
  tiles.push(`<div class="mon-stat-tile"><div class="mon-stat-val">${dispositivos}</div><div class="mon-stat-label">Dispositivos (DHCP)</div></div>`);

  const diagnosticoHtml = pintarDiagnostico(r.diagnostico);

  const interfaces = r.interfaces || [];
  const toggleId = `monIfToggle${monToggleSeq++}`;

  return `
    <div class="card mon-card">
      <h3>${escapeHtml(r.nombre)}${r.identidad ? ` <span class="mon-if-name">(${escapeHtml(r.identidad)})</span>` : ""} <span class="pill pill-ok">● En línea</span></h3>

      <div class="mon-stats-grid">${tiles.join("")}</div>

      <div class="mon-conn-grid">
        ${pintarConexion("WAN", "🌐", r.wan)}
        ${pintarConexion("LAN", "🏠", r.lan)}
      </div>

      ${diagnosticoHtml}

      <button class="mon-toggle" data-toggle-interfaces="${toggleId}" data-toggle-label="todas las interfaces" data-toggle-count="${interfaces.length}" type="button">
        <span class="chev">▾</span> Ver todas las interfaces (${interfaces.length})
      </button>
      <div class="mon-interfaces-list" id="${toggleId}">
        ${pintarInterfacesAgrupadas(interfaces)}
      </div>
    </div>`;
}

// Delegación de eventos: como las tarjetas de router se regeneran cada
// vez que se "Verifica ahora", el botón de "ver todas las interfaces"
// se engancha una sola vez aquí arriba, sobre el contenedor fijo.
$("monResultado").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-toggle-interfaces]");
  if (!btn) return;
  const lista = document.getElementById(btn.dataset.toggleInterfaces);
  if (!lista) return;
  const abierto = lista.classList.toggle("abierto");
  btn.classList.toggle("abierto", abierto);
  const etiqueta = btn.dataset.toggleLabel || "todas las interfaces";
  const cuenta = btn.dataset.toggleCount;
  btn.innerHTML = `<span class="chev">▾</span> ${abierto ? "Ocultar" : "Ver"} ${etiqueta}${cuenta ? ` (${cuenta})` : ""}`;
});

// ---- Configurar routers MikroTik (solo admin) ----

$("btnGuardarRouter").addEventListener("click", async () => {
  $("routerError").textContent = "";
  if (!empresaMonitoreoActual) { $("routerError").textContent = "Selecciona una empresa arriba."; return; }

  const host = $("routerHost").value.trim();
  const usuario = $("routerUsuario").value.trim();
  const password = $("routerPassword").value;
  const viaAgente = $("routerViaAgente").checked;

  if (!host) { $("routerError").textContent = "Escribe la IP local del router."; return; }
  // Un router "sin IP pública" no necesita usuario/contraseña para este
  // tipo de monitoreo (solo lo revisa el agente por TCP, no inicia
  // sesión en la API) -- ver nota junto al checkbox.
  if (!viaAgente) {
    if (!usuario) { $("routerError").textContent = "Escribe el usuario del router."; return; }
    if (!routerEditandoId && !password) { $("routerError").textContent = "Escribe la contraseña del router."; return; }
  }

  const cuerpo = {
    accion: "guardar",
    id: routerEditandoId || undefined,
    empresa_id: empresaMonitoreoActual,
    nombre: $("routerNombre").value.trim() || "Router principal",
    host,
    puerto: $("routerPuerto").value.trim() || "8728",
    usuario,
    password,
    ssl: $("routerSsl").checked,
    wan_interface: $("routerWan").value.trim() || "ether1",
    lan_interface: $("routerLan").value.trim() || "bridge",
    via_agente: viaAgente,
  };

  $("btnGuardarRouter").disabled = true;
  const { data, error } = await sb.functions.invoke("mikrotik-config", { body: cuerpo });
  $("btnGuardarRouter").disabled = false;

  if (error || data?.error) {
    $("routerError").textContent = "Error: " + (data?.error || error.message);
    return;
  }

  toast(routerEditandoId ? "Router actualizado." : "Router guardado.");
  cancelarEdicionRouter();
  await cargarRoutersConfigurados();
  await cargarRoutersDeEmpresaActual();
});

$("btnCancelarEdicionRouter").addEventListener("click", cancelarEdicionRouter);

function cancelarEdicionRouter() {
  routerEditandoId = null;
  $("routerNombre").value = "Router principal";
  $("routerHost").value = "";
  $("routerPuerto").value = "8728";
  $("routerUsuario").value = "";
  $("routerPassword").value = "";
  $("routerPassword").placeholder = "Contraseña del router";
  $("routerSsl").checked = false;
  $("routerViaAgente").checked = false;
  $("routerViaAgenteInfo").style.display = "none";
  $("routerWan").value = "ether1";
  $("routerLan").value = "bridge";
  $("routerFormTitulo").textContent = "Agregar router";
  $("btnGuardarRouter").textContent = "Guardar router";
  $("btnCancelarEdicionRouter").style.display = "none";
  $("routerError").textContent = "";
  $("detectarInterfacesInfo").style.display = "none";
  $("detectarInterfacesInfo").textContent = "";
}

$("routerViaAgente").addEventListener("change", () => {
  $("routerViaAgenteInfo").style.display = $("routerViaAgente").checked ? "block" : "none";
});

// Se conecta de verdad al router (con los datos que haya en el
// formulario en ese momento) y trae su lista real de interfaces, más
// una sugerencia de cuál es la WAN y cuál la LAN — para no tener que
// adivinar nombres como "ether1"/"bridge" que ese equipo en particular
// puede no tener. Si está editando un router ya guardado y deja el
// usuario/contraseña en blanco, usa los datos guardados de ese router.
$("btnDetectarInterfaces").addEventListener("click", async () => {
  const info = $("detectarInterfacesInfo");
  const host = $("routerHost").value.trim();

  if (!host && !routerEditandoId) {
    info.style.display = "block";
    info.textContent = "Escribe primero la IP o dominio del router.";
    return;
  }

  const cuerpo = {
    accion: "detectar_interfaces",
    id: routerEditandoId || undefined,
    host,
    puerto: $("routerPuerto").value.trim() || "8728",
    usuario: $("routerUsuario").value.trim(),
    password: $("routerPassword").value,
    ssl: $("routerSsl").checked,
  };

  $("btnDetectarInterfaces").disabled = true;
  $("btnDetectarInterfaces").textContent = "Detectando...";
  info.style.display = "block";
  info.textContent = "Conectando al router para revisar sus interfaces...";

  const { data, error } = await sb.functions.invoke("mikrotik-config", { body: cuerpo });

  $("btnDetectarInterfaces").disabled = false;
  $("btnDetectarInterfaces").textContent = "🔍 Detectar interfaces del router";

  if (error || data?.error) {
    info.textContent = "No se pudo detectar: " + (data?.error || error.message);
    return;
  }

  const nombresInterfaces = (data.interfaces || []).map((i) => i.nombre).join(", ") || "(el router no reportó ninguna)";
  const partes = [`Interfaces encontradas en el router: ${nombresInterfaces}.`];

  if (data.wan_sugerida) {
    $("routerWan").value = data.wan_sugerida;
    partes.push(`WAN sugerida: "${data.wan_sugerida}" (ya la puse en el campo).`);
  } else {
    partes.push("No se pudo adivinar cuál es la WAN — revísala a mano en la lista de arriba.");
  }

  if (data.lan_sugerida) {
    $("routerLan").value = data.lan_sugerida;
    partes.push(`LAN sugerida: "${data.lan_sugerida}" (ya la puse en el campo).`);
  } else {
    partes.push("No se pudo adivinar cuál es la LAN — revísala a mano en la lista de arriba.");
  }

  info.textContent = partes.join(" ");
});

async function cargarRoutersConfigurados() {
  const tbody = $("tablaRouters");
  if (!tbody) return;
  tbody.innerHTML = "";

  const { data, error } = await sb.functions.invoke("mikrotik-config", {
    body: { accion: "listar", empresa_id: empresaMonitoreoActual },
  });

  if (error || data?.error) { toast("Error al cargar routers: " + (data?.error || error.message), true); return; }

  const routers = data.routers || [];
  $("routersEmpty").style.display = routers.length ? "none" : "block";

  routers.forEach((r) => {
    const tr = document.createElement("tr");
    const host = r.host ? `${escapeHtml(r.host)}:${escapeHtml(String(r.puerto))}` : `<span class="sub">Sin configurar</span>`;
    let respaldoHtml;
    if (!r.respaldo_en) {
      respaldoHtml = r.origen === "script" ? `<span class="pill pill-warn">Esperando primer respaldo</span>` : `<span class="sub">Sin script instalado</span>`;
    } else {
      const diasRespaldo = Math.floor((Date.now() - new Date(r.respaldo_en).getTime()) / 86400000);
      const clase = diasRespaldo > 35 ? "pill-bad" : (diasRespaldo > 31 ? "pill-warn" : "pill-ok");
      respaldoHtml = `<span class="pill ${clase}">Respaldado ${formatearHaceTiempo(r.respaldo_en)}</span>`;
    }
    tr.innerHTML = `
      <td>${escapeHtml(r.nombre)}${r.origen === "script" ? ` <span class="pill">Autoregistrado</span>` : ""}</td>
      <td>${host}${r.via_agente ? ` <span class="pill pill-warn">Vía agente</span>` : ""}</td>
      <td>${escapeHtml(r.wan_interface)} / ${escapeHtml(r.lan_interface)}</td>
      <td>${respaldoHtml}</td>
      <td class="actions-cell">
        ${r.respaldo_en ? `<button class="icon-btn" data-descargar-respaldo="${r.id}">Descargar respaldo</button>` : ""}
        <button class="icon-btn" data-hora-router-tabla="${r.id}" data-hora-nombre="${escapeAttr(r.nombre || "")}">Hora CO</button>
        <button class="icon-btn" data-reiniciar-router-tabla="${r.id}" data-reiniciar-nombre="${escapeAttr(r.nombre || "")}">Reiniciar</button>
        <button class="icon-btn" data-editar-router="${r.id}">Editar</button>
        <button class="icon-btn danger" data-borrar-router="${r.id}">Eliminar</button>
      </td>`;
    tbody.appendChild(tr);
    tr.dataset.routerJson = JSON.stringify(r);
  });

  tbody.querySelectorAll("[data-descargar-respaldo]").forEach((b) => {
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        const { data, error } = await sb.functions.invoke("mikrotik-config", {
          body: { accion: "obtener_respaldo", id: b.dataset.descargarRespaldo },
        });
        if (error || data?.error) { toast("Error al obtener el respaldo: " + (data?.error || error.message), true); return; }
        const r = data.respaldo;
        if (!r?.respaldo_config) { toast("Este router todavía no tiene un respaldo guardado.", true); return; }
        const blob = new Blob([r.respaldo_config], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const nombreArchivo = `${(r.identidad || r.nombre || "mikrotik").replace(/[^a-z0-9-_]+/gi, "_")}-respaldo-${(r.respaldo_en || "").slice(0, 10)}.rsc`;
        const a = document.createElement("a");
        a.href = url;
        a.download = nombreArchivo;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } finally {
        b.disabled = false;
      }
    });
  });

  tbody.querySelectorAll("[data-editar-router]").forEach((b) => {
    b.addEventListener("click", () => {
      const r = JSON.parse(b.closest("tr").dataset.routerJson);
      routerEditandoId = r.id;
      $("routerNombre").value = r.nombre || "";
      $("routerHost").value = r.host || "";
      $("routerPuerto").value = r.puerto || 8728;
      $("routerUsuario").value = r.usuario || "";
      $("routerPassword").value = "";
      $("routerPassword").placeholder = "Deja en blanco para no cambiarla";
      $("routerSsl").checked = !!r.ssl;
      $("routerViaAgente").checked = !!r.via_agente;
      $("routerViaAgenteInfo").style.display = r.via_agente ? "block" : "none";
      $("routerWan").value = r.wan_interface || "ether1";
      $("routerLan").value = r.lan_interface || "bridge";
      $("routerFormTitulo").textContent = "Editar router";
      $("btnGuardarRouter").textContent = "Guardar cambios";
      $("btnCancelarEdicionRouter").style.display = "inline-block";
      $("routerError").textContent = "";
      abrirConfigRouter();
    });
  });

  tbody.querySelectorAll("[data-reiniciar-router-tabla]").forEach((b) => {
    b.addEventListener("click", () => {
      reiniciarRouter(b.dataset.reiniciarRouterTabla, b.dataset.reiniciarNombre, null, b);
    });
  });

  tbody.querySelectorAll("[data-hora-router-tabla]").forEach((b) => {
    b.addEventListener("click", () => {
      sincronizarHoraRouter(b.dataset.horaRouterTabla, b.dataset.horaNombre, b);
    });
  });

  tbody.querySelectorAll("[data-borrar-router]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!confirm("¿Eliminar este router?")) return;
      const { data: delData, error: delError } = await sb.functions.invoke("mikrotik-config", {
        body: { accion: "eliminar", id: b.dataset.borrarRouter },
      });
      if (delError || delData?.error) { toast("Error al eliminar: " + (delData?.error || delError.message), true); return; }
      toast("Router eliminado.");
      cancelarEdicionRouter();
      await cargarRoutersConfigurados();
      await cargarRoutersDeEmpresaActual();
    });
  });
}

// ------------------------------------------------------------
// Servidores vigilados (cualquier usuario puede agregar/editar, igual
// que el inventario): equipos con IP fija dentro de la red de una
// empresa a los que se les hace ping DESDE el router MikroTik — la
// Edge Function "mikrotik-servidores" hace el chequeo real, tanto
// cuando se da clic en "Verificar ahora" como, sola, cada 10 minutos
// (tarea programada en la base de datos). Aquí solo se lee/edita el
// listado y se pinta el último estado conocido (tabla
// "servidores_estado", que llena esa misma Edge Function).
// ------------------------------------------------------------

let servidorEditandoId = null;

function formatearHaceTiempo(iso) {
  if (!iso) return "sin datos";
  const segundos = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (segundos < 60) return "justo ahora";
  const minutos = Math.floor(segundos / 60);
  if (minutos < 60) return `hace ${minutos} min`;
  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `hace ${horas} h`;
  const dias = Math.floor(horas / 24);
  return `hace ${dias} d`;
}

function pintarServidorCard(srv) {
  const estado = srv.estado;
  const sinDatos = !estado || estado.ultima_verificacion == null;
  const enLinea = estado?.en_linea;
  const clase = sinDatos ? "" : (enLinea ? "mon-conn-ok" : "mon-conn-bad");
  const pillClase = sinDatos ? "pill-warn" : (enLinea ? "pill-ok" : "pill-bad");
  const pillTexto = sinDatos ? "Sin revisar aún" : (enLinea ? "Encendido" : "No responde");
  const detalle = sinDatos
    ? "Se revisará en el próximo chequeo automático (cada 10 min) o al dar clic en \"Verificar ahora\"."
    : `${enLinea ? "Ping" + (estado.latencia_ms != null ? ` ${estado.latencia_ms} ms` : " ok") : "No respondió al ping"} · ${formatearHaceTiempo(estado.ultima_verificacion)}`;

  return `
    <div class="mon-conn-card ${clase}" data-servidor-json="${escapeAttr(JSON.stringify(srv))}">
      <div class="mon-conn-top">
        <span class="mon-conn-title">🖥️ ${escapeHtml(srv.nombre)} <span class="mon-conn-if">(${escapeHtml(srv.ip)})</span></span>
        <span class="pill ${pillClase}">${pillTexto}</span>
      </div>
      <div class="mon-conn-speed">${detalle}</div>
      <div class="actions-cell" style="margin-top:10px;">
        <button class="icon-btn" data-editar-servidor="${srv.id}">Editar</button>
        <button class="icon-btn danger" data-borrar-servidor="${srv.id}">Eliminar</button>
      </div>
    </div>`;
}

// Cuando la empresa tiene más de un router, los servidores se muestran
// agrupados bajo el MikroTik que los revisa (ej. "Oficina Admin" /
// "Bodega" en Tropical) — reutiliza el mismo estilo de encabezado que ya
// se usa para agrupar interfaces ("mon-if-group-label"). Con un solo
// router no tiene sentido mostrar el encabezado, así que queda igual que
// antes: una sola lista plana.
function pintarServidoresAgrupados(servidores) {
  return pintarServidoresAgrupadosConRouters(servidores, routersDeEmpresaActual);
}

// Versión genérica (recibe la lista de routers en vez de usar la global
// "routersDeEmpresaActual") para poder reutilizarla también en el modal
// de detalle del Dashboard, que puede abrirse para una empresa distinta
// a la que esté seleccionada en Monitoreo.
function pintarServidoresAgrupadosConRouters(servidores, routers) {
  if (!routers || routers.length < 2) {
    return servidores.map(pintarServidorCard).join("");
  }

  const nombrePorRouter = new Map(routers.map((r) => [r.id, r.nombre]));
  const grupos = new Map();
  for (const s of servidores) {
    const clave = s.router_id || "__sin_router__";
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(s);
  }

  const orden = [...routers.map((r) => r.id), "__sin_router__"];
  return orden
    .filter((clave) => grupos.has(clave))
    .map((clave) => {
      const titulo = clave === "__sin_router__" ? "Sin router asignado" : (nombrePorRouter.get(clave) || "Router");
      return `<div class="mon-if-group-label">🛠️ ${escapeHtml(titulo)}</div>` + grupos.get(clave).map(pintarServidorCard).join("");
    })
    .join("");
}

async function cargarServidores() {
  const grid = $("servidoresGrid");
  if (!grid || !empresaMonitoreoActual) return;

  const { data, error } = await sb
    .from("servidores")
    .select("*, servidores_estado(en_linea, latencia_ms, ultima_verificacion)")
    .eq("empresa_id", empresaMonitoreoActual)
    .order("nombre");

  if (error) { toast("Error al cargar servidores: " + error.message, true); return; }

  const servidores = (data || []).map((s) => ({
    id: s.id,
    nombre: s.nombre,
    ip: s.ip,
    router_id: s.router_id,
    estado: Array.isArray(s.servidores_estado) ? s.servidores_estado[0] : s.servidores_estado,
  }));

  $("servidoresEmpty").style.display = servidores.length ? "none" : "block";
  grid.innerHTML = pintarServidoresAgrupados(servidores);
  engancharAccionesServidores();
}

function engancharAccionesServidores() {
  const grid = $("servidoresGrid");
  if (!grid) return;

  grid.querySelectorAll("[data-editar-servidor]").forEach((b) => {
    b.addEventListener("click", () => {
      const srv = JSON.parse(b.closest("[data-servidor-json]").dataset.servidorJson);
      servidorEditandoId = srv.id;
      $("srvNombre").value = srv.nombre || "";
      $("srvIp").value = srv.ip || "";
      if (srv.router_id) $("srvRouter").value = srv.router_id;
      $("btnGuardarServidor").textContent = "Guardar cambios";
      $("btnCancelarEdicionServidor").style.display = "inline-block";
      $("servidorError").textContent = "";
    });
  });

  grid.querySelectorAll("[data-borrar-servidor]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!confirm("¿Dejar de vigilar este servidor?")) return;
      const { error } = await sb.from("servidores").delete().eq("id", b.dataset.borrarServidor);
      if (error) { toast("Error al eliminar: " + error.message, true); return; }
      toast("Servidor eliminado.");
      cancelarEdicionServidor();
      await cargarServidores();
    });
  });
}

function cancelarEdicionServidor() {
  servidorEditandoId = null;
  $("srvNombre").value = "";
  $("srvIp").value = "";
  if (routersDeEmpresaActual.length) $("srvRouter").value = routersDeEmpresaActual[0].id;
  $("btnGuardarServidor").textContent = "Agregar";
  $("btnCancelarEdicionServidor").style.display = "none";
  $("servidorError").textContent = "";
}

$("btnCancelarEdicionServidor").addEventListener("click", cancelarEdicionServidor);

$("btnGuardarServidor").addEventListener("click", async () => {
  $("servidorError").textContent = "";
  if (!empresaMonitoreoActual) { $("servidorError").textContent = "Selecciona una empresa arriba."; return; }

  const nombre = $("srvNombre").value.trim();
  const ip = $("srvIp").value.trim();
  const routerId = $("srvRouter").value || null;
  if (!nombre) { $("servidorError").textContent = "Escribe un nombre para el servidor."; return; }
  if (!ip) { $("servidorError").textContent = "Escribe la IP del servidor."; return; }
  if (routersDeEmpresaActual.length > 1 && !routerId) { $("servidorError").textContent = "Elige cuál router lo debe revisar."; return; }

  $("btnGuardarServidor").disabled = true;
  const { error } = servidorEditandoId
    ? await sb.from("servidores").update({ nombre, ip, router_id: routerId }).eq("id", servidorEditandoId)
    : await sb.from("servidores").insert({ nombre, ip, empresa_id: empresaMonitoreoActual, router_id: routerId });
  $("btnGuardarServidor").disabled = false;

  if (error) { $("servidorError").textContent = "Error: " + error.message; return; }

  toast(servidorEditandoId ? "Servidor actualizado." : "Servidor agregado — se revisa en el próximo chequeo.");
  cancelarEdicionServidor();
  await cargarServidores();
});

// ------------------------------------------------------------
// Impresoras: igual que los routers "sin IP pública", el estado
// (en línea / sin respuesta) no lo consulta la nube directamente --
// lo reporta un PC con el agente instalado en la misma red de la
// empresa, haciendo ping a la IP local cada vez que sondea (cada 15
// min, ver agente-comandos / comandos.ps1). Por eso funciona igual
// de bien con o sin IP pública en el sitio.
// ------------------------------------------------------------

let impresoraEditandoId = null;

function pintarImpresoraCard(imp) {
  const sinDatos = imp.actualizado_en == null;
  const enLinea = imp.en_linea;
  const clase = sinDatos ? "" : (enLinea ? "mon-conn-ok" : "mon-conn-bad");
  const pillClase = sinDatos ? "pill-warn" : (enLinea ? "pill-ok" : "pill-bad");
  const pillTexto = sinDatos ? "Sin revisar aún" : (enLinea ? "En línea" : "Sin respuesta");
  const detalle = sinDatos
    ? "Se revisará en el próximo sondeo del agente (cada 15 min) en un PC de esta empresa."
    : `Revisado hace ${formatearHaceTiempo(imp.actualizado_en)}.`;

  return `
    <div class="mon-conn-card ${clase}" data-impresora-json="${escapeAttr(JSON.stringify(imp))}">
      <div class="mon-conn-top">
        <span class="mon-conn-title">🖨️ ${escapeHtml(imp.nombre)} <span class="mon-conn-if">(${escapeHtml(imp.ip_local)})</span></span>
        <span class="pill ${pillClase}">${pillTexto}</span>
      </div>
      <div class="mon-conn-speed">${imp.ubicacion ? escapeHtml(imp.ubicacion) + " · " : ""}${detalle}</div>
      <div class="actions-cell" style="margin-top:10px;">
        <button class="icon-btn" data-editar-impresora="${imp.id}">Editar</button>
        <button class="icon-btn danger" data-borrar-impresora="${imp.id}">Eliminar</button>
      </div>
    </div>`;
}

async function cargarImpresoras() {
  const grid = $("impresorasGrid");
  if (!grid || !empresaMonitoreoActual) return;

  const { data, error } = await sb
    .from("impresoras")
    .select("*")
    .eq("empresa_id", empresaMonitoreoActual)
    .order("nombre");

  if (error) { toast("Error al cargar impresoras: " + error.message, true); return; }

  const impresoras = data || [];
  $("impresorasEmpty").style.display = impresoras.length ? "none" : "block";
  grid.innerHTML = impresoras.map(pintarImpresoraCard).join("");
  engancharAccionesImpresoras();
}

function engancharAccionesImpresoras() {
  const grid = $("impresorasGrid");
  if (!grid) return;

  grid.querySelectorAll("[data-editar-impresora]").forEach((b) => {
    b.addEventListener("click", () => {
      const imp = JSON.parse(b.closest("[data-impresora-json]").dataset.impresoraJson);
      impresoraEditandoId = imp.id;
      $("impNombre").value = imp.nombre || "";
      $("impUbicacion").value = imp.ubicacion || "";
      $("impIp").value = imp.ip_local || "";
      $("btnGuardarImpresora").textContent = "Guardar cambios";
      $("btnCancelarEdicionImpresora").style.display = "inline-block";
      $("impresoraError").textContent = "";
    });
  });

  grid.querySelectorAll("[data-borrar-impresora]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!confirm("¿Dejar de vigilar esta impresora?")) return;
      const { error } = await sb.from("impresoras").delete().eq("id", b.dataset.borrarImpresora);
      if (error) { toast("Error al eliminar: " + error.message, true); return; }
      toast("Impresora eliminada.");
      cancelarEdicionImpresora();
      await cargarImpresoras();
    });
  });
}

function cancelarEdicionImpresora() {
  impresoraEditandoId = null;
  if (!$("impNombre")) return;
  $("impNombre").value = "";
  $("impUbicacion").value = "";
  $("impIp").value = "";
  $("btnGuardarImpresora").textContent = "Agregar";
  $("btnCancelarEdicionImpresora").style.display = "none";
  $("impresoraError").textContent = "";
}

$("btnCancelarEdicionImpresora").addEventListener("click", cancelarEdicionImpresora);

$("btnGuardarImpresora").addEventListener("click", async () => {
  $("impresoraError").textContent = "";
  if (!empresaMonitoreoActual) { $("impresoraError").textContent = "Selecciona una empresa arriba."; return; }

  const nombre = $("impNombre").value.trim();
  const ubicacion = $("impUbicacion").value.trim() || null;
  const ip_local = $("impIp").value.trim();
  if (!nombre) { $("impresoraError").textContent = "Escribe un nombre para la impresora."; return; }
  if (!ip_local) { $("impresoraError").textContent = "Escribe la IP local de la impresora."; return; }

  $("btnGuardarImpresora").disabled = true;
  const { error } = impresoraEditandoId
    ? await sb.from("impresoras").update({ nombre, ubicacion, ip_local }).eq("id", impresoraEditandoId)
    : await sb.from("impresoras").insert({ nombre, ubicacion, ip_local, empresa_id: empresaMonitoreoActual });
  $("btnGuardarImpresora").disabled = false;

  if (error) { $("impresoraError").textContent = "Error: " + error.message; return; }

  toast(impresoraEditandoId ? "Impresora actualizada." : "Impresora agregada — se revisa en el próximo sondeo del agente (cada 15 min).");
  cancelarEdicionImpresora();
  await cargarImpresoras();
});

// ------------------------------------------------------------
// Equipo (solo admin): crear, editar y eliminar colaboradores sin
// salir de la app. Llama a las Edge Functions "crear-usuario" y
// "gestionar-usuario", que corren en el servidor de Supabase con
// la llave secreta — esa llave nunca llega al navegador.
// ------------------------------------------------------------

let usuarioEditandoId = null;

$("btnCrearUsuario").addEventListener("click", async () => {
  $("usuarioError").textContent = "";

  // ---- Modo edición: guardar cambios de un usuario existente ----
  if (usuarioEditandoId) {
    const nombre = $("nuevoNombre").value.trim();
    const password = $("nuevoPassword").value.trim();
    const rol = $("nuevoRol").value;

    if (password && password.length < 6) {
      $("usuarioError").textContent = "La contraseña debe tener al menos 6 caracteres.";
      return;
    }

    $("btnCrearUsuario").disabled = true;
    const { data, error } = await sb.functions.invoke("gestionar-usuario", {
      body: { accion: "editar", userId: usuarioEditandoId, nombre, rol, password },
    });
    $("btnCrearUsuario").disabled = false;

    if (error || data?.error) {
      $("usuarioError").textContent = "Error: " + (data?.error || error.message);
      return;
    }

    toast("Usuario actualizado.");
    cancelarEdicionUsuario();
    await cargarUsuarios();
    return;
  }

  // ---- Modo crear: usuario nuevo ----
  const usuario = $("nuevoUsuario").value.trim();
  const nombre = $("nuevoNombre").value.trim() || usuario;
  const password = $("nuevoPassword").value.trim();
  const rol = $("nuevoRol").value;

  if (!usuario) { $("usuarioError").textContent = "Escribe un usuario."; return; }
  if (password.length < 6) { $("usuarioError").textContent = "La contraseña debe tener al menos 6 caracteres."; return; }

  $("btnCrearUsuario").disabled = true;
  const { data, error } = await sb.functions.invoke("crear-usuario", {
    body: { usuario, nombre, password, rol, dominio: USUARIO_DOMINIO },
  });
  $("btnCrearUsuario").disabled = false;

  if (error || data?.error) {
    $("usuarioError").textContent = "Error: " + (data?.error || error.message);
    return;
  }

  $("nuevoUsuario").value = ""; $("nuevoNombre").value = ""; $("nuevoPassword").value = "";
  $("nuevoRol").value = "tecnico";
  toast("Usuario creado: " + data.email);
  await cargarUsuarios();
});

$("btnCancelarEdicionUsuario").addEventListener("click", cancelarEdicionUsuario);

function iniciarEdicionUsuario(id, nombre, rol) {
  usuarioEditandoId = id;
  $("nuevoUsuario").value = "";
  $("nuevoUsuario").disabled = true;
  $("nuevoUsuario").placeholder = "No se puede cambiar aquí";
  $("nuevoNombre").value = nombre || "";
  $("nuevoPassword").value = "";
  $("nuevoPassword").placeholder = "Deja en blanco para no cambiarla";
  $("nuevoRol").value = rol === "admin" ? "admin" : "tecnico";
  $("usuarioFormTitulo").textContent = "Editar usuario";
  $("btnCrearUsuario").textContent = "Guardar cambios";
  $("btnCancelarEdicionUsuario").style.display = "inline-block";
  $("usuarioError").textContent = "";
  $("view-equipo").scrollIntoView({ behavior: "smooth", block: "start" });
}

function cancelarEdicionUsuario() {
  usuarioEditandoId = null;
  $("nuevoUsuario").disabled = false;
  $("nuevoUsuario").placeholder = "Ej: maria.perez";
  $("nuevoUsuario").value = "";
  $("nuevoNombre").value = "";
  $("nuevoPassword").value = "";
  $("nuevoPassword").placeholder = "Mínimo 6 caracteres";
  $("nuevoRol").value = "tecnico";
  $("usuarioFormTitulo").textContent = "Crear usuario nuevo";
  $("btnCrearUsuario").textContent = "Crear usuario";
  $("btnCancelarEdicionUsuario").style.display = "none";
  $("usuarioError").textContent = "";
}

async function eliminarUsuario(id) {
  if (!confirm("¿Eliminar este usuario? Esta acción no se puede deshacer.")) return;

  const { data, error } = await sb.functions.invoke("gestionar-usuario", {
    body: { accion: "eliminar", userId: id },
  });

  if (error || data?.error) {
    toast("Error al eliminar: " + (data?.error || error.message), true);
    return;
  }

  if (usuarioEditandoId === id) cancelarEdicionUsuario();
  toast("Usuario eliminado.");
  await cargarUsuarios();
}

async function cargarUsuarios() {
  const tbody = $("tablaUsuarios");
  if (!tbody) return;
  tbody.innerHTML = "";

  const { data, error } = await sb
    .from("usuarios_perfil")
    .select("id, nombre, rol")
    .order("nombre");

  if (error) { toast("Error al cargar usuarios: " + error.message, true); return; }

  $("usuariosEmpty").style.display = (data && data.length) ? "none" : "block";

  (data || []).forEach((r) => {
    const esYo = sesion && r.id === sesion.user.id;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(r.nombre)}</td>
      <td><span class="pill">${r.rol === "admin" ? "Administrador" : "Técnico"}</span></td>
      <td class="actions-cell">
        <button class="icon-btn" data-editar-usuario="${r.id}" data-nombre="${escapeAttr(r.nombre || "")}" data-rol="${r.rol}">Editar</button>
        ${esYo ? "" : `<button class="icon-btn danger" data-borrar-usuario="${r.id}">Eliminar</button>`}
      </td>`;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll("[data-editar-usuario]").forEach((b) => {
    b.addEventListener("click", () => {
      iniciarEdicionUsuario(b.dataset.editarUsuario, b.dataset.nombre, b.dataset.rol);
    });
  });

  tbody.querySelectorAll("[data-borrar-usuario]").forEach((b) => {
    b.addEventListener("click", () => eliminarUsuario(b.dataset.borrarUsuario));
  });
}

// ------------------------------------------------------------
// Personal (privado por usuario — nadie más lo ve, ni el admin)
// ------------------------------------------------------------

$("btnGuardarNombrePersonal").addEventListener("click", async () => {
  const nombre = $("personalNombre").value.trim();
  if (!nombre) { toast("Escribe un nombre para tu apartado.", true); return; }
  const { error } = await sb.from("usuarios_perfil").update({ nombre }).eq("id", sesion.user.id);
  if (error) { toast("Error al guardar: " + error.message, true); return; }
  perfil.nombre = nombre;
  const etiqueta = nombre.toUpperCase() + " PERSONAL";
  $("navPersonalLabel").textContent = etiqueta;
  $("personalTitulo").textContent = etiqueta;
  toast("Nombre guardado.");
});

let personalEditandoId = null;

$("btnGuardarPersonal").addEventListener("click", async () => {
  $("personalError").textContent = "";
  const servicio = $("persServicio").value.trim();
  if (!servicio) { $("personalError").textContent = "Indica a qué servicio pertenece (ej: correo personal)."; return; }

  const registro = {
    user_id: sesion.user.id,
    servicio,
    usuario: $("persUsuario").value.trim(),
    notas: $("persNotas").value.trim(),
  };
  const passwordNueva = $("persPassword").value;
  if (!personalEditandoId || passwordNueva) registro.password = passwordNueva;

  const { error } = personalEditandoId
    ? await sb.from("credenciales_personales").update(registro).eq("id", personalEditandoId)
    : await sb.from("credenciales_personales").insert(registro);
  if (error) { $("personalError").textContent = "Error al guardar: " + error.message; return; }

  toast(personalEditandoId ? "Actualizado." : "Guardado.");
  cancelarEdicionPersonal();
  await cargarPersonal();
});

function cancelarEdicionPersonal() {
  personalEditandoId = null;
  $("persServicio").value = ""; $("persUsuario").value = ""; $("persPassword").value = ""; $("persNotas").value = "";
  $("persPassword").placeholder = "";
  $("personalFormTitulo").textContent = "Nueva contraseña personal";
  $("btnGuardarPersonal").textContent = "Guardar";
  $("btnCancelarEdicionPersonal").style.display = "none";
  $("personalError").textContent = "";
}
$("btnCancelarEdicionPersonal").addEventListener("click", cancelarEdicionPersonal);

async function cargarPersonal() {
  const tbody = $("tablaPersonal");
  tbody.innerHTML = "";

  const { data, error } = await sb
    .from("credenciales_personales").select("*")
    .eq("user_id", sesion.user.id)
    .order("created_at", { ascending: false });

  if (error) { toast("Error al cargar tus contraseñas: " + error.message, true); return; }

  $("personalEmpty").style.display = (data && data.length) ? "none" : "block";

  (data || []).forEach((r) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(r.servicio)}</td><td>${escapeHtml(r.usuario)}</td>
      <td class="pw-cell">
        <span class="pw-value" data-pw-tabla="personales" data-pw-id="${escapeAttr(r.id)}">${r.password_cifrada ? "••••••••" : "—"}</span>
        ${r.password_cifrada ? '<button class="reveal-btn" data-toggle-pw type="button">ver</button>' : ""}
      </td>
      <td>${escapeHtml(r.notas)}</td>
      <td class="actions-cell">
        <button class="icon-btn" data-editar-personal="${r.id}">Editar</button>
        <button class="icon-btn danger" data-borrar-personal="${r.id}">Borrar</button>
      </td>`;
    tbody.appendChild(tr);
    tr.dataset.personalJson = JSON.stringify(r);
  });

  tbody.querySelectorAll("[data-toggle-pw]").forEach((btn) => {
    btn.addEventListener("click", () => alternarPassword(btn));
  });

  tbody.querySelectorAll("[data-editar-personal]").forEach((b) => {
    b.addEventListener("click", () => {
      const r = JSON.parse(b.closest("tr").dataset.personalJson);
      personalEditandoId = r.id;
      $("persServicio").value = r.servicio || "";
      $("persUsuario").value = r.usuario || "";
      $("persPassword").value = "";
      $("persPassword").placeholder = "Deja en blanco para no cambiarla";
      $("persNotas").value = r.notas || "";
      $("personalFormTitulo").textContent = "Editar contraseña personal";
      $("btnGuardarPersonal").textContent = "Guardar cambios";
      $("btnCancelarEdicionPersonal").style.display = "inline-block";
      $("personalError").textContent = "";
    });
  });

  document.querySelectorAll("[data-borrar-personal]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!confirm("¿Borrar esta contraseña?")) return;
      const { error } = await sb.from("credenciales_personales").delete().eq("id", b.dataset.borrarPersonal);
      if (error) { toast("Error al borrar: " + error.message, true); return; }
      if (personalEditandoId === b.dataset.borrarPersonal) cancelarEdicionPersonal();
      await cargarPersonal();
    });
  });
}

// ------------------------------------------------------------
// Pendientes (tareas generales o de una empresa en particular, con
// fecha límite) y Recordatorios/tips (lo que se le recuerda a quien
// esté en campo al registrar un reporte, o el "tip del día" del
// Dashboard). Cualquiera puede ver y marcar pendientes como hechos;
// solo el admin crea/edita/borra recordatorios (los pendientes los
// puede borrar también solo el admin, para que no se pierdan por error).
// ------------------------------------------------------------

let pendientes = [];
let pendienteEditandoId = null;
let recordatorios = [];
let recordatorioEditandoId = null;

const RANK_PRIORIDAD = { alta: 0, media: 1, baja: 2 };
const CATEGORIAS_PENDIENTE = { facturacion: "Facturación", instalacion: "Instalación", mantenimiento: "Mantenimiento", garantia: "Garantía", otro: "Otro" };

async function cargarPendientes() {
  const { data, error } = await sb
    .from("pendientes")
    .select("*, empresas(nombre), equipos(nombre_red, tipo_equipo, responsable)")
    .order("hecho")
    .order("fecha_vencimiento", { ascending: true, nullsFirst: false });
  if (error) { toast("No se pudo cargar pendientes: " + error.message, true); return; }
  pendientes = data || [];
  const { data: vinculos } = await sb.from("reportes_trabajo").select("pendiente_id").not("pendiente_id", "is", null);
  const conteoVinculos = {};
  (vinculos || []).forEach((v) => { conteoVinculos[v.pendiente_id] = (conteoVinculos[v.pendiente_id] || 0) + 1; });
  pendientes.forEach((p) => { p._reportes = conteoVinculos[p.id] || 0; });
  pendientes.sort((a, b) => {
    if (a.hecho !== b.hecho) return a.hecho ? 1 : -1;
    const rp = (RANK_PRIORIDAD[a.prioridad] ?? 1) - (RANK_PRIORIDAD[b.prioridad] ?? 1);
    if (rp !== 0) return rp;
    return (a.fecha_vencimiento || "9999-99-99").localeCompare(b.fecha_vencimiento || "9999-99-99");
  });
  renderPendientes();
  actualizarResumenPendientesDashboard();
  if (pendVistaActual === "calendario") renderPendientesCalendario();
}

function actualizarResumenPendientesDashboard() {
  const cont = $("dashPendientesResumen");
  if (!cont) return;
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const enSieteDias = new Date(hoy); enSieteDias.setDate(enSieteDias.getDate() + 7);
  let vencidos = 0, proximos = 0, activos = 0;
  pendientes.forEach((p) => {
    if (p.hecho) return;
    activos++;
    if (p.fecha_vencimiento) {
      const f = new Date(p.fecha_vencimiento + "T00:00:00");
      if (f < hoy) vencidos++;
      else if (f <= enSieteDias) proximos++;
    }
  });
  cont.style.display = activos ? "grid" : "none";
  cont.innerHTML = `
    <div class="dash-resumen-item dr-bad"><div class="dr-icon">⛔</div><span class="dr-num">${vencidos}</span><span class="dr-label">Vencidos</span></div>
    <div class="dash-resumen-item dr-warn"><div class="dr-icon">⚠️</div><span class="dr-num">${proximos}</span><span class="dr-label">Vencen en 7 días</span></div>
    <div class="dash-resumen-item dr-muted"><div class="dr-icon">📝</div><span class="dr-num">${activos}</span><span class="dr-label">Pendientes activos</span></div>`;
  cont.onclick = () => $("navPendientes").click();
}

function renderPendientes() {
  const filtroEmpresa = $("pendFiltroEmpresa").value || "todas";
  const filtroEstado = $("pendFiltroEstado").value || "pendientes";
  const filtroCategoria = $("pendFiltroCategoria")?.value || "todas";

  const lista = pendientes.filter((p) => {
    if (filtroEmpresa === "general" && p.empresa_id) return false;
    if (filtroEmpresa !== "todas" && filtroEmpresa !== "general" && p.empresa_id !== filtroEmpresa) return false;
    if (filtroEstado === "pendientes" && p.hecho) return false;
    if (filtroEstado === "completados" && !p.hecho) return false;
    if (filtroCategoria !== "todas" && p.categoria !== filtroCategoria) return false;
    return true;
  });

  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const tbody = $("tablaPendientes");
  tbody.innerHTML = "";
  lista.forEach((p) => {
    let fechaHtml = '<span class="sub">Sin fecha</span>';
    if (p.fecha_vencimiento) {
      const f = new Date(p.fecha_vencimiento + "T00:00:00");
      const dias = Math.round((f - hoy) / 86400000);
      let clase = "pill";
      let texto = f.toLocaleDateString("es-CO", { day: "2-digit", month: "2-digit", year: "numeric" });
      if (!p.hecho && dias < 0) { clase = "pill pill-bad"; texto += " (vencido)"; }
      else if (!p.hecho && dias === 0) { clase = "pill pill-warn"; texto += " (hoy)"; }
      fechaHtml = `<span class="${clase}">${texto}</span>`;
    }
    const nombreEquipoPend = p.equipos ? (p.equipos.nombre_red || p.equipos.responsable || p.equipos.tipo_equipo) : null;
    const claseP = p.prioridad === "alta" ? "pill pill-bad" : p.prioridad === "baja" ? "pill pill-ok" : "pill pill-warn";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><input type="checkbox" data-toggle-pendiente="${p.id}" ${p.hecho ? "checked" : ""} /></td>
      <td style="${p.hecho ? "text-decoration:line-through; color:var(--text-faint);" : ""}">${escapeHtml(p.titulo)}${p.descripcion ? `<br><span class="sub">${escapeHtml(p.descripcion)}</span>` : ""}${nombreEquipoPend ? `<br><span class="sub">💻 ${escapeHtml(nombreEquipoPend)}</span>` : ""}${p._reportes ? `<br><span class="sub">📄 vinculado a ${p._reportes} reporte${p._reportes > 1 ? "s" : ""}</span>` : ""}</td>
      <td>${p.empresa_id ? escapeHtml(p.empresas?.nombre || "") : '<span class="sub">General</span>'}</td>
      <td><span class="${claseP}">${p.prioridad === "alta" ? "Alta" : p.prioridad === "baja" ? "Baja" : "Media"}</span></td>
      <td>${escapeHtml(CATEGORIAS_PENDIENTE[p.categoria] || "Otro")}</td>
      <td>${escapeHtml(p.asignado_a || "—")}</td>
      <td>${fechaHtml}</td>
      <td class="actions-cell">
        <button class="icon-btn" data-editar-pendiente="${p.id}">Editar</button>
        ${perfil.rol === "admin" ? `<button class="icon-btn danger" data-borrar-pendiente="${p.id}">Borrar</button>` : ""}
      </td>`;
    tbody.appendChild(tr);
  });
  $("pendientesEmpty").style.display = lista.length ? "none" : "block";

  document.querySelectorAll("[data-toggle-pendiente]").forEach((chk) => {
    chk.addEventListener("change", () => togglePendiente(chk.dataset.togglePendiente, chk.checked));
  });
  document.querySelectorAll("[data-editar-pendiente]").forEach((b) => {
    b.addEventListener("click", () => editarPendiente(b.dataset.editarPendiente));
  });
  document.querySelectorAll("[data-borrar-pendiente]").forEach((b) => {
    b.addEventListener("click", () => borrarPendiente(b.dataset.borrarPendiente));
  });

  // Punto rojo en el menú si hay algún pendiente vencido (en cualquier filtro).
  const hayVencidos = pendientes.some((p) => !p.hecho && p.fecha_vencimiento && new Date(p.fecha_vencimiento + "T00:00:00") < hoy);
  $("navPendientesAlerta").style.display = hayVencidos ? "inline-block" : "none";
}

$("pendFiltroEmpresa").addEventListener("change", renderPendientes);
$("pendFiltroEstado").addEventListener("change", renderPendientes);
$("pendFiltroCategoria")?.addEventListener("change", renderPendientes);

// ---- Pendientes: vista calendario ----
let pendVistaActual = "lista";
let pendCalFecha = new Date(); pendCalFecha.setDate(1);

function cambiarVistaPendientes(vista) {
  pendVistaActual = vista;
  $("pendVistaListaWrap").style.display = vista === "lista" ? "" : "none";
  $("pendVistaCalendarioWrap").style.display = vista === "calendario" ? "" : "none";
  $("btnPendVistaLista").classList.toggle("active-toggle", vista === "lista");
  $("btnPendVistaCalendario").classList.toggle("active-toggle", vista === "calendario");
  if (vista === "calendario") renderPendientesCalendario();
}
$("btnPendVistaLista")?.addEventListener("click", () => cambiarVistaPendientes("lista"));
$("btnPendVistaCalendario")?.addEventListener("click", () => cambiarVistaPendientes("calendario"));
$("pendCalAnterior")?.addEventListener("click", () => { pendCalFecha.setMonth(pendCalFecha.getMonth() - 1); renderPendientesCalendario(); });
$("pendCalSiguiente")?.addEventListener("click", () => { pendCalFecha.setMonth(pendCalFecha.getMonth() + 1); renderPendientesCalendario(); });

function renderPendientesCalendario() {
  const cont = $("pendCalendarioGrid");
  if (!cont) return;
  const anio = pendCalFecha.getFullYear();
  const mes = pendCalFecha.getMonth();
  $("pendCalMesLabel").textContent = pendCalFecha.toLocaleDateString("es-CO", { month: "long", year: "numeric" });

  const primerDiaSemana = new Date(anio, mes, 1).getDay();
  const diasEnMes = new Date(anio, mes + 1, 0).getDate();
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);

  const porDia = new Map();
  pendientes.forEach((p) => {
    if (!p.fecha_vencimiento) return;
    const [y, m, d] = p.fecha_vencimiento.split("-").map(Number);
    if (y === anio && (m - 1) === mes) {
      if (!porDia.has(d)) porDia.set(d, []);
      porDia.get(d).push(p);
    }
  });

  let celdas = "";
  for (let i = 0; i < primerDiaSemana; i++) celdas += `<div class="cal-celda cal-vacia"></div>`;
  for (let dia = 1; dia <= diasEnMes; dia++) {
    const fechaCelda = new Date(anio, mes, dia); fechaCelda.setHours(0, 0, 0, 0);
    const esHoy = fechaCelda.getTime() === hoy.getTime();
    const items = porDia.get(dia) || [];
    const pills = items.slice(0, 3).map((p) => {
      const clase = p.hecho ? "pill" : (fechaCelda < hoy ? "pill pill-bad" : p.prioridad === "alta" ? "pill pill-warn" : "pill");
      return `<div class="${clase}" data-cal-pendiente="${p.id}" title="${escapeAttr(p.titulo)}">${escapeHtml(p.titulo)}</div>`;
    }).join("");
    const extra = items.length > 3 ? `<span class="sub">+${items.length - 3} más</span>` : "";
    celdas += `<div class="cal-celda${esHoy ? " cal-hoy" : ""}"><div class="cal-num">${dia}</div>${pills}${extra}</div>`;
  }
  cont.innerHTML = celdas;

  cont.querySelectorAll("[data-cal-pendiente]").forEach((el) => {
    el.addEventListener("click", () => {
      cambiarVistaPendientes("lista");
      editarPendiente(el.dataset.calPendiente);
      window.scrollTo({ top: $("pendFormTitulo").offsetTop - 80, behavior: "smooth" });
    });
  });
}

async function togglePendiente(id, hecho) {
  const { error } = await sb.from("pendientes").update({ hecho, completado_en: hecho ? new Date().toISOString() : null }).eq("id", id);
  if (error) { toast("No se pudo actualizar: " + error.message, true); return; }
  await cargarPendientes();
}

async function editarPendiente(id) {
  const p = pendientes.find((x) => x.id === id);
  if (!p) return;
  pendienteEditandoId = id;
  $("pendTitulo").value = p.titulo || "";
  $("pendDescripcion").value = p.descripcion || "";
  $("pendEmpresa").value = p.empresa_id || "";
  await cargarEquiposParaPendiente(p.empresa_id || "");
  $("pendEquipo").value = p.equipo_id || "";
  $("pendPrioridad").value = p.prioridad || "media";
  $("pendCategoria").value = p.categoria || "otro";
  $("pendAsignadoA").value = p.asignado_a || "";
  $("pendFecha").value = p.fecha_vencimiento || "";
  $("pendFormTitulo").textContent = "Editar pendiente";
  $("btnGuardarPendiente").textContent = "Guardar cambios";
  $("btnCancelarEdicionPendiente").style.display = "inline-block";
  $("pendTitulo").focus();
}

function cancelarEdicionPendiente() {
  pendienteEditandoId = null;
  $("pendTitulo").value = "";
  $("pendDescripcion").value = "";
  $("pendEmpresa").value = "";
  cargarEquiposParaPendiente("");
  $("pendPrioridad").value = "media";
  $("pendCategoria").value = "otro";
  $("pendAsignadoA").value = "";
  $("pendFecha").value = "";
  $("pendFormTitulo").textContent = "Nuevo pendiente";
  $("btnGuardarPendiente").textContent = "Guardar pendiente";
  $("btnCancelarEdicionPendiente").style.display = "none";
  $("pendienteError").textContent = "";
}

async function cargarEquiposParaPendiente(empresaId) {
  const sel = $("pendEquipo");
  if (!sel) return;
  if (!empresaId) { sel.innerHTML = `<option value="">Sin equipo específico</option>`; return; }
  const { data, error } = await sb
    .from("equipos")
    .select("id, nombre_red, tipo_equipo, responsable")
    .eq("empresa_id", empresaId)
    .eq("inactivo", false)
    .order("nombre_red");
  if (error) { console.error(error); return; }
  sel.innerHTML = `<option value="">Sin equipo específico</option>` + (data || [])
    .map((e) => `<option value="${e.id}">${escapeHtml(e.nombre_red || e.responsable || e.tipo_equipo || "Equipo")}</option>`)
    .join("");
}
$("pendEmpresa").addEventListener("change", (e) => cargarEquiposParaPendiente(e.target.value || ""));
$("btnCancelarEdicionPendiente").addEventListener("click", cancelarEdicionPendiente);

$("btnGuardarPendiente").addEventListener("click", async () => {
  const titulo = $("pendTitulo").value.trim();
  if (!titulo) { $("pendienteError").textContent = "Escribe un título."; return; }
  const registro = {
    titulo,
    descripcion: $("pendDescripcion").value.trim() || null,
    empresa_id: $("pendEmpresa").value || null,
    equipo_id: $("pendEquipo").value || null,
    prioridad: $("pendPrioridad").value || "media",
    categoria: $("pendCategoria").value || "otro",
    asignado_a: $("pendAsignadoA").value.trim() || null,
    fecha_vencimiento: $("pendFecha").value || null,
  };
  $("pendienteError").textContent = "";
  const query = pendienteEditandoId
    ? sb.from("pendientes").update(registro).eq("id", pendienteEditandoId)
    : sb.from("pendientes").insert(registro);
  const { error } = await query;
  if (error) { $("pendienteError").textContent = error.message; return; }
  toast(pendienteEditandoId ? "Pendiente actualizado." : "Pendiente creado.");
  cancelarEdicionPendiente();
  await cargarPendientes();
});

async function borrarPendiente(id) {
  if (!confirm("¿Borrar este pendiente?")) return;
  const { error } = await sb.from("pendientes").delete().eq("id", id);
  if (error) { toast("No se pudo borrar: " + error.message, true); return; }
  toast("Pendiente borrado.");
  await cargarPendientes();
}

// ---- Recordatorios y tips ----

async function cargarRecordatorios() {
  const { data, error } = await sb.from("recordatorios").select("*").order("orden").order("creado_en");
  if (error) { toast("No se pudo cargar recordatorios: " + error.message, true); return; }
  recordatorios = data || [];
  renderRecordatorios();
  renderTipDiario();
  renderRecordatorioRevision();
}

function renderRecordatorios() {
  $("recordatorioFormCard").style.display = perfil.rol === "admin" ? "block" : "none";
  const tbody = $("tablaRecordatorios");
  tbody.innerHTML = "";
  recordatorios.forEach((r) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(r.texto)}</td>
      <td><span class="sub">${r.tipo === "tip_diario" ? "Tip del día" : "Al registrar un reporte"}</span></td>
      <td>${r.activo ? '<span class="pill pill-ok">Activo</span>' : '<span class="pill">Inactivo</span>'}</td>
      <td class="actions-cell">
        ${perfil.rol === "admin" ? `<button class="icon-btn" data-editar-recordatorio="${r.id}">Editar</button><button class="icon-btn danger" data-borrar-recordatorio="${r.id}">Borrar</button>` : ""}
      </td>`;
    tbody.appendChild(tr);
  });
  $("recordatoriosEmpty").style.display = recordatorios.length ? "none" : "block";

  document.querySelectorAll("[data-editar-recordatorio]").forEach((b) => {
    b.addEventListener("click", () => editarRecordatorio(b.dataset.editarRecordatorio));
  });
  document.querySelectorAll("[data-borrar-recordatorio]").forEach((b) => {
    b.addEventListener("click", () => borrarRecordatorio(b.dataset.borrarRecordatorio));
  });
}

function editarRecordatorio(id) {
  const r = recordatorios.find((x) => x.id === id);
  if (!r) return;
  recordatorioEditandoId = id;
  $("recTexto").value = r.texto || "";
  $("recTipo").value = r.tipo || "revision_equipo";
  $("recActivo").checked = !!r.activo;
  $("recFormTitulo").textContent = "Editar recordatorio";
  $("btnGuardarRecordatorio").textContent = "Guardar cambios";
  $("btnCancelarEdicionRecordatorio").style.display = "inline-block";
  $("recTexto").focus();
}

function cancelarEdicionRecordatorio() {
  recordatorioEditandoId = null;
  $("recTexto").value = "";
  $("recTipo").value = "revision_equipo";
  $("recActivo").checked = true;
  $("recFormTitulo").textContent = "Nuevo recordatorio";
  $("btnGuardarRecordatorio").textContent = "Guardar recordatorio";
  $("btnCancelarEdicionRecordatorio").style.display = "none";
  $("recordatorioError").textContent = "";
}
$("btnCancelarEdicionRecordatorio").addEventListener("click", cancelarEdicionRecordatorio);

$("btnGuardarRecordatorio").addEventListener("click", async () => {
  const texto = $("recTexto").value.trim();
  if (!texto) { $("recordatorioError").textContent = "Escribe el texto del recordatorio."; return; }
  const registro = {
    texto,
    tipo: $("recTipo").value,
    activo: $("recActivo").checked,
  };
  $("recordatorioError").textContent = "";
  const query = recordatorioEditandoId
    ? sb.from("recordatorios").update(registro).eq("id", recordatorioEditandoId)
    : sb.from("recordatorios").insert(registro);
  const { error } = await query;
  if (error) { $("recordatorioError").textContent = error.message; return; }
  toast(recordatorioEditandoId ? "Recordatorio actualizado." : "Recordatorio creado.");
  cancelarEdicionRecordatorio();
  await cargarRecordatorios();
});

async function borrarRecordatorio(id) {
  if (!confirm("¿Borrar este recordatorio?")) return;
  const { error } = await sb.from("recordatorios").delete().eq("id", id);
  if (error) { toast("No se pudo borrar: " + error.message, true); return; }
  toast("Recordatorio borrado.");
  await cargarRecordatorios();
}

// Tip del día: uno distinto cada día (rotando por el día del año), para
// que no sea siempre el mismo sin tener que guardar quién ya lo vio.
function renderTipDiario() {
  const caja = $("dashTipDiario");
  if (!caja) return;
  const activos = recordatorios.filter((r) => r.tipo === "tip_diario" && r.activo);
  if (!activos.length) { caja.style.display = "none"; return; }
  const diaDelAnio = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
  const tip = activos[diaDelAnio % activos.length];
  caja.querySelector("[data-tip-texto]").textContent = tip.texto;
  caja.style.display = "flex";
}

// Recordatorios que aparecen al registrar un reporte (ej. "revisar la
// copia de OneDrive"), para que a quien esté en campo no se le olvide.
function renderRecordatorioRevision() {
  const caja = $("recordatorioRevisionBox");
  if (!caja) return;
  const activos = recordatorios.filter((r) => r.tipo === "revision_equipo" && r.activo);
  if (!activos.length) { caja.style.display = "none"; return; }
  caja.querySelector("[data-tip-lista]").innerHTML = activos.map((r) => `<li>${escapeHtml(r.texto)}</li>`).join("");
  caja.style.display = "block";
}

// ------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------

function exportarExcel(filas, nombreArchivo, hoja) {
  if (!filas.length) { toast("No hay datos para exportar todavía.", true); return; }
  const ws = XLSX.utils.json_to_sheet(filas);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, hoja);
  XLSX.writeFile(wb, nombreArchivo);
}

function fmtFecha(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString("es-CO", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function escapeHtml(s) {
  if (s === null || s === undefined) return "";
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function escapeAttr(s) { return escapeHtml(s).replace(/"/g, "&quot;"); }

init();
