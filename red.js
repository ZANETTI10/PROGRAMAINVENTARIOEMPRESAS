// ============================================================
// Helpdesk TI — Red (SAG Shield): alertas, historial de backups e
// informe mensual de los MikroTik. Todo sale de tablas que solo se leen:
//   alertas_red (caídas y cambios), mikrotik_diario (resumen por día) y
//   mikrotik_respaldos (solo administradores).
// ============================================================

let redAlertas = [];
let redRespaldos = [];
let redUltimaVista = null; // para avisar solo de lo nuevo
const RED_ICONO = { alta: "⛔", media: "⚠️", info: "✓" };
const RED_CLASE = { alta: "pill-bad", media: "pill-warn", info: "pill-ok" };

const redFechaHora = (f) => new Date(f).toLocaleString("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const redEmpresa = (id) => empresas.find((e) => e.id === id)?.nombre || "—";
const redNumero = (n) => Math.round(Number(n) || 0).toLocaleString("es-CO");
const redHoy = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

// ---------- Alertas ----------

async function cargarAlertasRed() {
  if (!perfil) return;
  const { data, error } = await sb.from("alertas_red").select("id, empresa_id, tipo, nivel, titulo, detalle, creado_en, visto_en").order("creado_en", { ascending: false }).limit(200);
  if (error || !perfil) return;
  const nuevas = redUltimaVista ? (data || []).filter((a) => a.creado_en > redUltimaVista && a.nivel !== "info") : [];
  if (data?.length) redUltimaVista = data[0].creado_en; else redUltimaVista = redUltimaVista || new Date().toISOString();
  redAlertas = data || [];
  pintarAlertasRed();
  if (nuevas.length) {
    const a = nuevas[0];
    toast(`${redEmpresa(a.empresa_id)}: ${a.titulo}`, true);
    if ("Notification" in window && Notification.permission === "granted") {
      for (const n of nuevas.slice(0, 3)) new Notification(redEmpresa(n.empresa_id), { body: n.titulo, tag: n.id });
    }
  }
}

function pintarAlertasRed() {
  const pendientes = redAlertas.filter((a) => !a.visto_en && a.nivel !== "info");
  const nav = document.querySelector("#navMonitoreo span");
  if (nav) nav.textContent = pendientes.length ? `Monitoreo (${pendientes.length})` : "Monitoreo";
  const ver = $("redVerTodas").checked ? redAlertas : redAlertas.filter((a) => !a.visto_en);
  $("redAlertasLista").innerHTML = ver.slice(0, 60).map((a) => `
    <div class="diag-row" style="align-items:flex-start;">
      <span class="pill ${RED_CLASE[a.nivel] || ""}">${RED_ICONO[a.nivel] || ""}</span>
      <span class="diag-msg" style="flex:1; min-width:0; overflow-wrap:anywhere;"><strong>${escapeHtml(redEmpresa(a.empresa_id))}</strong> · ${escapeHtml(a.titulo)}
        <br><span class="sub">${escapeHtml(redFechaHora(a.creado_en))}</span>
        ${a.detalle ? `<br><span class="sub" style="white-space:pre-line;">${escapeHtml(a.detalle)}</span>` : ""}</span>
      ${a.visto_en ? "" : `<button class="icon-btn" type="button" data-red-visto="${escapeAttr(a.id)}">Listo</button>`}
    </div>`).join("") || `<div class="diag-ok">✓ Sin alertas pendientes.</div>`;
  $("redTodasVistas").style.display = redAlertas.some((a) => !a.visto_en) ? "" : "none";
  $("redPermiso").style.display = "Notification" in window && Notification.permission === "default" ? "" : "none";
}

async function redMarcar(ids) {
  if (!ids.length) return;
  const { error } = await sb.from("alertas_red").update({ visto_en: new Date().toISOString() }).in("id", ids);
  if (error) { toast("No se pudo marcar: " + error.message, true); return; }
  cargarAlertasRed();
}
$("redAlertasLista").addEventListener("click", (e) => {
  const b = e.target.closest("[data-red-visto]");
  if (b) redMarcar([b.dataset.redVisto]);
});
$("redTodasVistas").addEventListener("click", () => redMarcar(redAlertas.filter((a) => !a.visto_en).map((a) => a.id)));
$("redVerTodas").addEventListener("change", pintarAlertasRed);
$("redPermiso").addEventListener("click", async () => { await Notification.requestPermission(); pintarAlertasRed(); });

// ---------- Revisión de seguridad de los MikroTik (solo administradores) ----------

const REV_NIVEL = { critico: ["pill-bad", "Crítico"], alto: ["pill-bad", "Alto"], medio: ["pill-warn", "Medio"], ok: ["pill-ok", "Bien"] };
const revPill = (n) => `<span class="pill ${(REV_NIVEL[n] || ["pill-warn"])[0]}">${(REV_NIVEL[n] || ["", "Sin conexión"])[1]}</span>`;

async function cargarRevisiones() {
  const esAdmin = perfil?.rol === "admin";
  $("revCard").style.display = esAdmin ? "block" : "none";
  if (!esAdmin) { $("revLista").innerHTML = ""; return; }
  const { data, error } = await sb.from("mikrotik_revisiones").select("router_id, empresa_id, hecho_en, conectado, nivel, hallazgos, resumen, error");
  if (error || perfil?.rol !== "admin") return;
  const orden = { critico: 0, alto: 1, medio: 2, ok: 4 };
  const filas = (data || []).sort((a, b) => (orden[a.nivel] ?? 3) - (orden[b.nivel] ?? 3) || redEmpresa(a.empresa_id).localeCompare(redEmpresa(b.empresa_id)));
  $("revLista").innerHTML = filas.map((r) => `
    <details class="diag-row" style="display:block;">
      <summary style="cursor:pointer; overflow-wrap:anywhere;">${revPill(r.nivel)} <strong>${escapeHtml(redEmpresa(r.empresa_id))}</strong>
        <span class="sub">${escapeHtml([r.resumen?.identidad, r.resumen?.modelo, r.resumen?.version].filter(Boolean).join(" · "))} · ${r.conectado ? `${(r.hallazgos || []).length} por revisar` : "no contestó"} · ${escapeHtml(redFechaHora(r.hecho_en))}</span></summary>
      ${r.error ? `<p class="sub" style="overflow-wrap:anywhere;">${escapeHtml(r.error)}</p>` : ""}
      ${(r.hallazgos || []).map((h) => `<div style="margin:10px 0; overflow-wrap:anywhere;">${revPill(h.nivel)} <strong>${escapeHtml(h.titulo)}</strong><br><span class="sub">${escapeHtml(h.detalle)}</span></div>`).join("")}
      ${r.conectado && !(r.hallazgos || []).length ? '<div class="diag-ok">✓ No se encontró nada por corregir.</div>' : ""}
    </details>`).join("") || '<p class="sub">Todavía no se ha hecho ninguna revisión.</p>';
}

$("revTodos").addEventListener("click", async () => {
  const b = $("revTodos");
  b.disabled = true; b.textContent = "Revisando… (hasta 2 min)"; $("revError").textContent = "";
  const { data, error } = await sb.functions.invoke("mikrotik-revision", { body: {} });
  b.disabled = false; b.textContent = "Revisar todos";
  if (error || data?.error) $("revError").textContent = "No se pudo revisar: " + (data?.error || error.message);
  else toast(`Revisados: ${data.revisados}. Sin conexión: ${data.sin_conexion}.`);
  cargarRevisiones();
});

// ---------- Historial de backups ----------

async function cargarRespaldosRed() {
  $("redEmpresaCard").style.display = empresaMonitoreoActual ? "block" : "none";
  $("redRespaldos").innerHTML = "";
  redRespaldos = [];
  if (!empresaMonitoreoActual) return;
  const empresa = empresaMonitoreoActual;
  $("redMes").value = $("redMes").value || redHoy().slice(0, 7);
  $("redMes").max = redHoy().slice(0, 7);
  $("redRespaldosBox").style.display = perfil?.rol === "admin" ? "block" : "none";
  if (perfil?.rol !== "admin") return;
  const { data, error } = await sb.from("mikrotik_respaldos").select("id, creado_en, version, completo, cambio, recibidas, partes, router_id")
    .eq("empresa_id", empresa).order("creado_en", { ascending: false }).limit(60);
  if (error || empresa !== empresaMonitoreoActual) return;
  redRespaldos = data || [];
  const nombre = (id) => routersDeEmpresaActual.find((r) => r.id === id)?.nombre || "Router";
  $("redRespaldos").innerHTML = redRespaldos.map((b) => `<tr>
    <td>${escapeHtml(redFechaHora(b.creado_en))}</td><td>${escapeHtml(nombre(b.router_id))}</td>
    <td>${!b.completo ? '<span class="pill pill-bad">Incompleto</span>' : b.cambio ? '<span class="pill pill-warn">Cambió</span>' : `<span class="pill pill-ok">${b.cambio === null ? "Primero" : "Igual al anterior"}</span>`}</td>
    <td style="text-align:right;">${b.completo ? `<button class="icon-btn" type="button" data-red-bajar="${escapeAttr(b.id)}">Descargar</button>` : ""}</td></tr>`).join("")
    || '<tr><td colspan="4" class="sub">Todavía no hay backups de esta empresa. Se activan con el instalador de abajo.</td></tr>';
}

$("redRespaldos").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-red-bajar]");
  if (!b) return;
  b.disabled = true;
  const { data, error } = await sb.from("mikrotik_respaldos").select("contenido, creado_en").eq("id", b.dataset.redBajar).single();
  b.disabled = false;
  if (error) { toast("No se pudo descargar: " + error.message, true); return; }
  const url = URL.createObjectURL(new Blob([data.contenido], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${redEmpresa(empresaMonitoreoActual).replace(/[^a-z0-9-_]+/gi, "_")}-backup-${data.creado_en.slice(0, 10)}.rsc`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

$("monEmpresaSelect").addEventListener("change", cargarRespaldosRed);

// ---------- Informe mensual ----------

function redGrafica(dias) {
  const max = Math.max(1, ...dias.map((d) => d.n)), w = 680, h = 150, paso = w / dias.length;
  return `<svg viewBox="0 0 ${w} ${h + 22}" width="100%" role="img" aria-label="Intentos bloqueados por día">
    ${dias.map((d, i) => { const alto = Math.round((d.n / max) * (h - 14)); return `<rect x="${(i * paso + 2).toFixed(1)}" y="${h - alto}" width="${(paso - 4).toFixed(1)}" height="${alto}" rx="2" fill="#0a6cff"/>
      ${i % 5 === 0 || dias.length < 12 ? `<text x="${(i * paso + paso / 2).toFixed(1)}" y="${h + 16}" font-size="11" text-anchor="middle" fill="#666">${d.dia}</text>` : ""}`; }).join("")}
    <line x1="0" y1="${h}" x2="${w}" y2="${h}" stroke="#ccc"/><text x="0" y="11" font-size="11" fill="#666">Máximo: ${redNumero(max)}</text></svg>`;
}

// Devuelve el HTML del informe (aparte para poder probarlo).
function redInformeHtml({ empresa, mes, diario, alertas, respaldo, routers }) {
  const [y, m] = mes.split("-").map(Number);
  const nombreMes = new Date(y, m - 1, 15).toLocaleDateString("es-CO", { month: "long", year: "numeric" });
  const suma = (k) => diario.reduce((t, d) => t + Number(d[k] || 0), 0);
  const mayor = (k) => diario.reduce((t, d) => Math.max(t, Number(d[k] || 0)), 0);
  const primero = diario.map((d) => d.dia).sort()[0];
  const ultimoDia = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const porDia = new Map();
  for (const d of diario) porDia.set(d.dia, (porDia.get(d.dia) || 0) + Number(d.bloqueados) + Number(d.lista_entrada) + Number(d.lista_salida));
  const dias = Array.from({ length: ultimoDia }, (_, i) => `${mes}-${String(i + 1).padStart(2, "0")}`).filter((d) => d >= primero && d <= redHoy()).map((d) => ({ dia: Number(d.slice(8)), n: porDia.get(d) || 0 }));
  const caido = suma("minutos_caido"), activos = suma("reportes");
  const disp = activos + caido ? (activos / (activos + caido)) * 100 : 0;
  const pct = disp >= 99.995 ? "100" : disp.toFixed(2).replace(".", ",");
  const bloqueos = suma("bloqueados") + suma("lista_entrada");
  const importantes = alertas.filter((a) => a.nivel !== "info");
  const parcial = primero && primero > `${mes}-01`;
  const dato = (v, t) => `<div class="d"><b>${escapeHtml(String(v))}</b><span>${t}</span></div>`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Informe de red - ${escapeHtml(empresa)} - ${escapeHtml(nombreMes)}</title><style>
    @page{size:letter;margin:16mm} *{box-sizing:border-box} body{font:12pt/1.45 system-ui,"Segoe UI",sans-serif;color:#1a1a1a;margin:0 auto;padding:24px;max-width:760px;background:#fff}
    header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #0a6cff;padding-bottom:12px;margin-bottom:18px} h1{font-size:20pt;margin:0} h2{font-size:13pt;margin:24px 0 8px;break-after:avoid}
    header p{margin:2px 0 0;color:#555} .marca{font-weight:700;text-align:right} .marca span{display:block;font-weight:400;color:#555;font-size:10pt}
    .g{display:grid;grid-template-columns:repeat(4,1fr);gap:10px} .d{border:1px solid #ddd;border-radius:10px;padding:12px;text-align:center} .d b{display:block;font-size:16pt} .d span{font-size:9.5pt;color:#555}
    table{width:100%;border-collapse:collapse;font-size:10.5pt} th,td{text-align:left;padding:7px 6px;border-bottom:1px solid #e3e3e3;vertical-align:top;overflow-wrap:anywhere} tr{break-inside:avoid} .nota{color:#555;font-size:10pt} [contenteditable]{border:1px dashed #bbb;border-radius:8px;padding:10px;min-height:60px}
    @media print{body{padding:0;max-width:none} [contenteditable]{border:0;padding:0;min-height:0} h2:has(+[contenteditable]:empty),[contenteditable]:empty,.solo-pantalla{display:none}}
  </style></head><body>
  <header><div><h1>Informe de protección de red</h1><p>${escapeHtml(empresa)} · ${escapeHtml(nombreMes)}</p></div><div class="marca">SAG Tech<span>SAG Shield</span></div></header>
  <div class="g">${dato(pct + " %", "Red en línea")}${dato(redNumero(bloqueos), "Paquetes no permitidos bloqueados")}${dato(redNumero(suma("lista_entrada") + suma("lista_salida")), "De redes maliciosas conocidas")}${dato(suma("caidas"), "Caídas")}</div>
  ${parcial ? `<p class="nota">El monitoreo de este mes empezó el ${Number(primero.slice(8))}; los datos son desde ese día.</p>` : ""}
  <h2>Bloqueos por día</h2>${redGrafica(dias)}
  <p class="nota">Cuenta paquetes que el router descartó. La mayoría son escaneos automáticos de internet, que reciben todas las redes con IP pública.</p>
  <h2>Qué pasó este mes</h2>
  ${importantes.length ? `<table><thead><tr><th style="width:24%">Fecha</th><th>Novedad</th></tr></thead><tbody>${importantes.slice(0, 40).map((a) => `<tr><td>${escapeHtml(redFechaHora(a.creado_en))}</td><td>${escapeHtml(a.titulo)}</td></tr>`).join("")}</tbody></table>${importantes.length > 40 ? `<p class="nota">Y ${importantes.length - 40} novedades más.</p>` : ""}` : "<p>Sin caídas ni cambios inesperados.</p>"}
  <h2>Estado</h2><table><tbody>
    <tr><td>Routers protegidos</td><td>${routers}</td></tr>
    <tr><td>Tiempo sin conexión</td><td>${caido ? `${redNumero(caido)} minutos` : "Ninguno"}</td></tr>
    <tr><td>Intentos de equipos internos hacia redes maliciosas</td><td>${redNumero(suma("lista_salida"))}</td></tr>
    <tr><td>Máximo de equipos conectados</td><td>${mayor("dispositivos_max")}</td></tr>
    <tr><td>Uso máximo de internet (bajada / subida)</td><td>${escapeHtml(formatBps(mayor("bajada_max")))} / ${escapeHtml(formatBps(mayor("subida_max")))}</td></tr>
    <tr><td>Última copia de la configuración</td><td>${respaldo ? escapeHtml(redFechaHora(respaldo)) : "Pendiente"}</td></tr>
  </tbody></table>
  <h2>Observaciones y recomendaciones <span class="solo-pantalla nota">(escribe aquí antes de imprimir)</span></h2><div contenteditable="true"></div>
  </body></html>`;
}

$("redInforme").addEventListener("click", async () => {
  const mes = $("redMes").value, empresa = empresaMonitoreoActual;
  if (!empresa || !/^\d{4}-\d{2}$/.test(mes)) { toast("Elige la empresa y el mes.", true); return; }
  const v = window.open("", "_blank");
  if (!v) { toast("El navegador bloqueó la ventana del informe. Permite las ventanas emergentes.", true); return; }
  const [y, m] = mes.split("-").map(Number);
  const sig = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`;
  const [d, a, r] = await Promise.all([
    sb.from("mikrotik_diario").select("*").eq("empresa_id", empresa).gte("dia", `${mes}-01`).lt("dia", sig),
    sb.from("alertas_red").select("nivel, titulo, creado_en").eq("empresa_id", empresa).gte("creado_en", `${mes}-01T00:00:00-05:00`).lt("creado_en", `${sig}T00:00:00-05:00`).order("creado_en").limit(500),
    sb.from("mikrotik_respaldos").select("creado_en").eq("empresa_id", empresa).eq("completo", true).lt("creado_en", `${sig}T00:00:00-05:00`).order("creado_en", { ascending: false }).limit(1),
  ]);
  const error = d.error || a.error || r.error;
  if (error || !d.data.length) { v.close(); toast(error ? "No se pudo armar el informe: " + error.message : "Ese mes no tiene datos de monitoreo.", true); return; }
  v.document.write(redInformeHtml({ empresa: redEmpresa(empresa), mes, diario: d.data, alertas: a.data, respaldo: r.data[0]?.creado_en, routers: new Set(d.data.map((x) => x.router_id)).size }));
  v.document.close();
  toast("Informe listo. Escribe las observaciones y usa Ctrl+P para guardarlo en PDF.");
});

// ---------- Arranque ----------

document.querySelector('.nav-btn[data-view="monitoreo"]').addEventListener("click", () => { cargarAlertasRed(); cargarRespaldosRed(); cargarRevisiones(); });
setInterval(() => { if (typeof perfil !== "undefined" && perfil) cargarAlertasRed(); }, 60000);
(function esperar(n) {
  if (typeof perfil !== "undefined" && perfil && empresas.length) { cargarAlertasRed(); return; }
  if (n > 0) setTimeout(() => esperar(n - 1), 1000);
})(60);
(function () {
  const anterior = window.finReset;
  window.finReset = function () {
    if (typeof anterior === "function") anterior();
    redAlertas = []; redRespaldos = []; redUltimaVista = null;
    ["redAlertasLista", "redRespaldos", "revLista"].forEach((id) => { $(id).innerHTML = ""; });
    $("redEmpresaCard").style.display = "none";
    $("revCard").style.display = "none";
  };
})();
