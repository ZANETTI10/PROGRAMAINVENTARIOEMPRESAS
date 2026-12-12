// ============================================================
// Helpdesk TI — Inicio: saludo, aviso de lo urgente y listas
// "Hoy" y "Por cobrar" (esta última solo para el dueño).
// Solo LEE datos; cada fila lleva a su pestaña.
// ============================================================

const INI_ICONOS = {
  rep: '<path d="M7 3h7l5 5v13H7z"/><path d="M10 12h6M10 16h6"/>',
  pend: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  seg: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  pc: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  cuad: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  fac: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
};
function iniIco(k, color) {
  return `<span class="if-ico" style="background:${color}"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${INI_ICONOS[k]}</svg></span>`;
}
const INI_CHEV = `<svg class="if-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${INI_ICONOS.chev}</svg>`;

function iniHoy() {
  const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}
function iniPeso(n) { return "$" + Math.round(Number(n) || 0).toLocaleString("es-CO"); }
function iniIr(vista) { document.querySelector(`.nav-btn[data-view="${vista}"]`)?.click(); }

function iniFila({ ico, color, titulo, detalle, valor, clase = "", vista }) {
  return `<button type="button" class="inicio-fila" data-ini-ir="${escapeAttr(vista)}">${iniIco(ico, color)}
    <span class="if-txt">${escapeHtml(titulo)}${detalle ? `<small>${escapeHtml(detalle)}</small>` : ""}</span>
    <span class="if-val ${clase}">${escapeHtml(String(valor))}</span>${INI_CHEV}</button>`;
}

async function cargarInicio() {
  if (typeof sb === "undefined" || !perfil) return;
  const hora = new Date().getHours();
  const saludo = hora < 12 ? "Buenos días" : hora < 19 ? "Buenas tardes" : "Buenas noches";
  const nombre = (perfil.nombre || "").split(/[\s@.]/)[0];
  $("inicioSaludo").textContent = nombre ? `${saludo}, ${nombre.charAt(0).toUpperCase()}${nombre.slice(1)}` : saludo;
  const f = new Date().toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long" });
  $("inicioFecha").textContent = f.charAt(0).toUpperCase() + f.slice(1);

  const hoy = iniHoy();
  const hace5 = new Date(Date.now() - 5 * 864e5).toISOString();
  const [rep, pend, riesgo, viejos] = await Promise.all([
    sb.from("reportes_trabajo").select("id", { count: "exact", head: true }).eq("fecha", hoy),
    sb.from("pendientes").select("id, fecha_vencimiento").eq("hecho", false),
    sb.from("equipos").select("id, nombre_red, empresa_id, origen, actualizado_en, seguridad, seguridad_nivel").in("seguridad_nivel", ["riesgo", "advertencia"]).eq("inactivo", false),
    sb.from("equipos").select("id, empresa_id").eq("origen", "agente").eq("inactivo", false).lt("actualizado_en", hace5),
  ]);
  const pendientes = pend.data || [];
  const vencidos = pendientes.filter((p) => p.fecha_vencimiento && p.fecha_vencimiento <= hoy).length;
  if (typeof cargarExcepcionesSeg === "function") await cargarExcepcionesSeg();
  const enRiesgo = (riesgo.data || []).filter((r) => r.seguridad_nivel === "riesgo" && (typeof estadoSeguridadEquipo !== "function" || ["riesgo", "sin_reporte"].includes(estadoSeguridadEquipo(r).nivel)));
  const sinReportar = viejos.data || [];

  // Aviso principal: lo más urgente primero
  const nombreEmp = (id) => (empresas.find((e) => e.id === id) || {}).nombre || "";
  let aviso = null;
  if (enRiesgo.length) {
    const emp = [...new Set(enRiesgo.map((x) => nombreEmp(x.empresa_id)))].filter(Boolean);
    aviso = { color: "var(--danger)", titulo: `${enRiesgo.length} equipo${enRiesgo.length === 1 ? " está" : "s están"} en riesgo`, texto: emp.join(", "), vista: "seguridad", boton: "Ver qué hacer" };
  } else if (sinReportar.length) {
    const emp = [...new Set(sinReportar.map((x) => nombreEmp(x.empresa_id)))].filter(Boolean);
    aviso = { color: "var(--warn)", titulo: `${sinReportar.length} equipo${sinReportar.length === 1 ? "" : "s"} sin reportarse hace más de 5 días`, texto: emp.join(", "), vista: "dashboard-stale", boton: "Revisar" };
  }
  $("inicioAviso").innerHTML = aviso
    ? `<div class="inicio-aviso"><span class="ia-punto" style="background:${aviso.color}"></span><div class="ia-txt"><strong>${escapeHtml(aviso.titulo)}</strong><span class="sub">${escapeHtml(aviso.texto)}</span></div><button type="button" class="btn-primary" data-ini-ir="${escapeAttr(aviso.vista)}">${escapeHtml(aviso.boton)}</button></div>`
    : `<div class="inicio-aviso"><span class="ia-punto" style="background:var(--ok)"></span><div class="ia-txt"><strong>Todo en orden</strong><span class="sub">Ningún equipo en riesgo ni sin reportarse.</span></div></div>`;

  const filas = [
    iniFila({ ico: "rep", color: "#af52de", titulo: "Reportes de hoy", valor: rep.count ?? 0, vista: "reportes" }),
    iniFila({ ico: "pend", color: "#ff3b30", titulo: "Pendientes de empresas", detalle: vencidos ? `${vencidos} vencido${vencidos === 1 ? "" : "s"}` : "Ninguno vencido", valor: pendientes.length, clase: vencidos ? "rojo" : "", vista: "pendientes" }),
    iniFila({ ico: "seg", color: "#ff9500", titulo: "Equipos en riesgo", valor: enRiesgo.length, clase: enRiesgo.length ? "rojo" : "", vista: "seguridad" }),
    iniFila({ ico: "pc", color: "#8e8e93", titulo: "Equipos sin reportarse", detalle: "Más de 5 días", valor: sinReportar.length, vista: "dashboard-stale" }),
  ];

  // Solo el dueño: su cuaderno y lo que le deben
  if (window.finEsDueno === true) {
    const [mp, cobro] = await Promise.all([
      sb.from("mis_pendientes").select("id, fecha_limite").eq("estado", "pendiente"),
      sb.from("fin_facturas_cobro").select("cliente, numero, saldo, fecha").gt("saldo", 100).order("fecha"),
    ]);
    const mios = mp.data || [];
    const misVencidos = mios.filter((p) => p.fecha_limite && p.fecha_limite <= hoy).length;
    filas.push(iniFila({ ico: "cuad", color: "#ffcc00", titulo: "Mis pendientes", detalle: misVencidos ? `${misVencidos} para hoy o vencidos` : "", valor: mios.length, clase: misVencidos ? "rojo" : "", vista: "mispendientes" }));

    const deben = cobro.data || [];
    const total = deben.reduce((t, x) => t + Number(x.saldo), 0);
    $("inicioCobrarTitulo").textContent = `Por cobrar · ${iniPeso(total)}`;
    const dias = (fecha) => Math.max(0, Math.floor((Date.now() - new Date(fecha + "T00:00:00").getTime()) / 864e5));
    $("inicioCobrar").innerHTML = deben.length
      ? deben.slice(0, 5).map((x) => iniFila({ ico: "fac", color: "#34c759", titulo: x.cliente || "", detalle: `${x.numero} · hace ${dias(x.fecha)} ${dias(x.fecha) === 1 ? "día" : "días"}`, valor: iniPeso(x.saldo), clase: dias(x.fecha) > 30 ? "rojo" : "fuerte", vista: "finanzas" })).join("")
        + (deben.length > 5 ? `<button type="button" class="inicio-fila" data-ini-ir="finanzas"><span class="if-txt" style="color:var(--accent)">Ver las ${deben.length} facturas</span></button>` : "")
      : `<div class="inicio-fila" style="cursor:default"><span class="if-txt">Nadie te debe. 🎉</span></div>`;
    $("inicioCobrarBox").style.display = "";
  } else {
    $("inicioCobrarBox").style.display = "none";
  }
  $("inicioHoy").innerHTML = filas.join("");
}

document.getElementById("view-dashboard").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ini-ir]");
  if (!b) return;
  const v = b.dataset.iniIr;
  if (v === "dashboard-stale") {
    const box = document.getElementById("dashEquiposStaleWrap");
    if (box && box.style.display !== "none") { box.open = true; box.scrollIntoView({ behavior: "smooth", block: "start" }); }
    return;
  }
  iniIr(v);
});

// Se recarga cada vez que se vuelve al Inicio y al entrar a la app.
document.querySelector('.nav-btn[data-view="dashboard"]').addEventListener("click", () => cargarInicio());
(function esperarSesion(intentos) {
  if (typeof perfil !== "undefined" && perfil && typeof empresas !== "undefined" && empresas.length) { cargarInicio(); return; }
  if (intentos > 0) setTimeout(() => esperarSesion(intentos - 1), 700);
})(30);
