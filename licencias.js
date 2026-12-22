// ============================================================
// Helpdesk TI — Licencias anuales (SOLO EL DUEÑO)
// Qué servicio tiene cada cliente, en qué equipos, cuándo se vence, cuánto
// vale y con quién se habla para cobrar. Tablas licencias* con RLS
// fin_es_dueno(). Los avisos (60, 30, 7 y 0 días) los pone la base sola en
// "Mis pendientes": función licencias_avisar(), todos los días a las 7 a. m.
// ============================================================

let licCache = [];
let licEquipos = [];
let licRouters = [];
let licEditando = null;
const LIC_SERVICIO_SHIELD = "SAG Shield - protección MikroTik";
const LIC_AV_PAGO = /eset|kaspersky|bitdefender|mcafee|norton/i;

function licHoy() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
}
function licDias(vence) {
  return Math.round((Date.parse(vence + "T00:00:00Z") - Date.parse(licHoy() + "T00:00:00Z")) / 864e5);
}
function licFecha(f) {
  return new Date(f + "T12:00:00").toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" });
}
function licValor(v, moneda) {
  if (v == null) return "Sin definir";
  return `${moneda} ${Number(v).toLocaleString("es-CO", { maximumFractionDigits: 2 })}`;
}
// Mismo día, tantos meses después (si el mes es más corto, su último día).
function licMasMeses(f, meses) {
  const [y, m, d] = f.split("-").map(Number);
  const t = m - 1 + meses, a = y + Math.floor(t / 12), mes = t % 12;
  const ultimo = new Date(Date.UTC(a, mes + 1, 0)).getUTCDate();
  return `${a}-${String(mes + 1).padStart(2, "0")}-${String(Math.min(d, ultimo)).padStart(2, "0")}`;
}
const licPeriodo = (m) => (m === 12 ? "un año" : m === 1 ? "un mes" : `${m} meses`);
const licCliente = (l) => l.empresas?.nombre || l.cliente_nombre || "—";
function licEstado(l) {
  if (l.estado === "cancelada") return { clase: "", texto: "Cancelada" };
  const d = licDias(l.vence);
  if (d < 0) return { clase: "pill-bad", texto: `Vencida hace ${-d} ${d === -1 ? "día" : "días"}` };
  if (d === 0) return { clase: "pill-bad", texto: "Vence hoy" };
  if (d <= 60) return { clase: "pill-warn", texto: `Cobrar · ${d === 1 ? "queda 1 día" : `quedan ${d} días`}` };
  return { clase: "pill-ok", texto: `Al día · ${d} días` };
}
const licIds = (l) => (l.licencias_equipos || []).map((x) => x.equipo_id);
const licNombreEquipo = (e) => e.nombre_red || "Sin nombre";
const licNombreEmpresa = (id) => empresas.find((e) => e.id === id)?.nombre || "—";

async function cargarLicencias() {
  if (window.finEsDueno !== true) return;
  const [lic, eq, rou] = await Promise.all([
    sb.from("licencias")
      .select("*, empresas(nombre), licencias_renovaciones(desde, hasta, valor, moneda), licencias_equipos(equipo_id)")
      .order("vence").limit(1000),
    sb.from("equipos").select("id, empresa_id, nombre_red, responsable, antivirus_estado").eq("inactivo", false).order("nombre_red").limit(1000),
    sb.rpc("licencias_routers"),
  ]);
  const error = lic.error || eq.error || rou.error;
  if (error) { toast("No se pudieron cargar las licencias: " + error.message, true); return; }
  if (window.finEsDueno !== true) return; // cerró sesión mientras cargaba
  licCache = lic.data || [];
  licEquipos = eq.data || [];
  licRouters = rou.data || [];
  pintarLicencias();
}

function licEnlaceWhatsapp(l) {
  let num = (l.contacto_celular || "").replace(/\D/g, "");
  if (num.length === 10) num = "57" + num;
  if (num.length < 10) return "";
  const d = licDias(l.vence);
  const texto = `Hola${l.contacto_nombre ? " " + l.contacto_nombre : ""}, le escribo de SAG Tech. `
    + `La licencia de ${l.servicio} de ${licCliente(l)} ${d < 0 ? "venció" : "vence"} el ${licFecha(l.vence)}. `
    + (l.valor_anual != null ? `La renovación por ${licPeriodo(l.meses)} tiene un valor de ${licValor(l.valor_anual, l.moneda)}. ` : "")
    + `¿Le envío la factura para dejarla renovada?`;
  return `https://wa.me/${num}?text=${encodeURIComponent(texto)}`;
}

function licFilaHtml(l) {
  const e = licEstado(l);
  const activa = l.estado === "activa";
  const wa = activa && l.fecha_confirmada ? licEnlaceWhatsapp(l) : "";
  const contacto = [l.contacto_celular, l.contacto_correo].filter(Boolean).map(escapeHtml).join("<br>");
  const hist = (l.licencias_renovaciones || []).length;
  const ids = new Set(licIds(l));
  const pcs = licEquipos.filter((q) => ids.has(q.id)).map(licNombreEquipo);
  return `<tr>
    <td style="white-space:normal; min-width:180px;"><strong>${escapeHtml(licCliente(l))}</strong><br><span class="sub">${escapeHtml(l.servicio)}${l.cantidad > 1 ? ` · ${l.cantidad} equipos` : ""}</span>
      ${pcs.length ? `<br><span class="sub">${escapeHtml(pcs.join(", "))}</span>` : ""}</td>
    <td>${licFecha(l.vence)}<br><span class="sub">Desde ${licFecha(l.inicio)}${hist ? ` · ${hist} ${hist === 1 ? "renovación" : "renovaciones"}` : ""}</span></td>
    <td><span class="pill ${e.clase}">${escapeHtml(e.texto)}</span>${activa && !l.fecha_confirmada ? '<br><span class="pill pill-warn" style="margin-top:6px;">Fecha por confirmar</span>' : ""}</td>
    <td>${escapeHtml(licValor(l.valor_anual, l.moneda))}${l.meses !== 12 ? `<br><span class="sub">cada ${licPeriodo(l.meses)}</span>` : ""}${l.factura ? `<br><span class="sub">${escapeHtml(l.factura)}</span>` : ""}</td>
    <td style="white-space:normal; overflow-wrap:anywhere; min-width:150px;">${l.contacto_nombre ? escapeHtml(l.contacto_nombre) : '<span class="sub">Sin contacto</span>'}${contacto ? `<br><span class="sub">${contacto}</span>` : ""}</td>
    <td><div style="display:flex; flex-direction:column; align-items:flex-start; white-space:nowrap;">
      ${wa ? `<a class="icon-btn" style="text-decoration:none;" href="${escapeAttr(wa)}" target="_blank" rel="noopener noreferrer">Cobrar (WhatsApp)</a>` : ""}
      ${activa && l.fecha_confirmada ? `<button class="icon-btn" type="button" data-lic-renovar="${escapeAttr(l.id)}">Ya pagó, renovar</button>` : ""}
      <button class="icon-btn" type="button" data-lic-editar="${escapeAttr(l.id)}">${activa && !l.fecha_confirmada ? "Confirmar fecha" : "Editar"}</button>
    </div></td></tr>`;
}

// Empresas con MikroTik que todavía no tienen el Shield activo.
function licShieldPorOfrecer() {
  const con = new Set(licCache.filter((l) => l.estado === "activa" && l.tipo === "shield").map((l) => l.empresa_id));
  return licRouters.filter((r) => !con.has(r.empresa_id))
    .map((r) => ({ id: r.empresa_id, nombre: licNombreEmpresa(r.empresa_id), n: Number(r.routers) }))
    .filter((s) => !licCache.some((l) => l.estado === "activa" && l.tipo === "shield" && !l.empresa_id && s.nombre.toLowerCase().startsWith((l.cliente_nombre || "").toLowerCase().split(" (")[0])))
    .sort((a, b) => a.nombre.localeCompare(b.nombre));
}
// Equipos con antivirus de pago que ninguna licencia activa cubre.
function licAntivirusSinRegistrar() {
  const cubiertos = new Set(licCache.filter((l) => l.estado === "activa" && l.tipo === "antivirus").flatMap(licIds));
  const mapa = new Map();
  for (const q of licEquipos) {
    if (cubiertos.has(q.id) || !LIC_AV_PAGO.test(q.antivirus_estado || "")) continue;
    if (!mapa.has(q.empresa_id)) mapa.set(q.empresa_id, []);
    mapa.get(q.empresa_id).push(q);
  }
  return [...mapa].map(([id, lista]) => ({ id, nombre: licNombreEmpresa(id), lista })).sort((a, b) => a.nombre.localeCompare(b.nombre));
}

function pintarLicencias() {
  const activas = licCache.filter((l) => l.estado === "activa");
  const vencidas = activas.filter((l) => licDias(l.vence) < 0);
  const porCobrar = activas.filter((l) => licDias(l.vence) >= 0 && licDias(l.vence) <= 60);
  const suma = (m) => activas.filter((l) => l.moneda === m).reduce((t, l) => t + Number(l.valor_anual || 0) * 12 / l.meses, 0);
  const totales = ["USD", "COP"].filter((m) => suma(m) > 0).map((m) => licValor(suma(m), m)).join(" + ") || "Sin definir";
  const tile = (v, t) => `<div class="mon-stat-tile"><div class="mon-stat-val">${escapeHtml(String(v))}</div><div class="mon-stat-label">${t}</div></div>`;
  $("licResumen").innerHTML = tile(activas.length, "Activas") + tile(porCobrar.length, "Por cobrar (60 días)")
    + tile(vencidas.length, "Vencidas") + tile(totales, "Valor al año");

  $("licEmpty").style.display = licCache.length ? "none" : "block";
  const busca = $("licBuscar").value.trim().toLowerCase();
  const verTipo = $("licFiltroTipo").value;
  const orden = licCache.filter((l) => (!verTipo || l.tipo === verTipo)
    && (!busca || [licCliente(l), l.servicio, l.factura, l.referencia].join(" ").toLowerCase().includes(busca))).sort((a, b) => (a.estado === "cancelada") - (b.estado === "cancelada") || a.vence.localeCompare(b.vence));
  $("licTabla").innerHTML = orden.map(licFilaHtml).join("");

  const shield = licShieldPorOfrecer();
  $("licShield").innerHTML = shield.map((s) => `<tr><td><strong>${escapeHtml(s.nombre)}</strong></td><td>${s.n} MikroTik</td>
    <td style="text-align:right;"><button class="icon-btn" type="button" data-lic-shield="${escapeAttr(s.id)}">Lo contrató, activar</button></td></tr>`).join("");
  $("licShieldCard").style.display = shield.length ? "block" : "none";

  const sin = licAntivirusSinRegistrar();
  $("licSin").innerHTML = sin.map((s) => `<tr><td><strong>${escapeHtml(s.nombre)}</strong></td>
    <td style="white-space:normal;">${s.lista.length} ${s.lista.length === 1 ? "equipo" : "equipos"}<br><span class="sub">${s.lista.map((q) => escapeHtml(`${licNombreEquipo(q)} (${(q.antivirus_estado || "").replace(/ activo$/i, "")})`)).join(", ")}</span></td>
    <td style="text-align:right;"><button class="icon-btn" type="button" data-lic-sin="${escapeAttr(s.id)}">Registrar</button></td></tr>`).join("");
  $("licSinCard").style.display = sin.length ? "block" : "none";

  const nav = document.querySelector("#navLicencias span");
  const n = vencidas.length + porCobrar.length;
  if (nav) nav.textContent = n ? `Licencias (${n})` : "Licencias";
}

function licMarcados() {
  return [...$("licEquipos").querySelectorAll("input:checked")].map((c) => c.value);
}
function licPintarEquipos(marcados) {
  $("licClienteWrap").style.display = $("licEmpresa").value ? "none" : "block";
  const sel = new Set(marcados);
  const lista = licEquipos.filter((q) => q.empresa_id === $("licEmpresa").value);
  $("licEquiposWrap").style.display = $("licTipo").value === "shield" || !$("licEmpresa").value ? "none" : "block";
  $("licEquipos").innerHTML = lista.map((q) => `<label style="display:flex; gap:8px; align-items:center; margin:0; font-weight:400; text-transform:none; letter-spacing:0;">
    <input type="checkbox" style="width:auto; margin:0;" value="${escapeAttr(q.id)}" ${sel.has(q.id) ? "checked" : ""} />
    <span>${escapeHtml(licNombreEquipo(q))}${q.responsable ? ` · ${escapeHtml(q.responsable)}` : ""}<br><span class="sub">${escapeHtml(q.antivirus_estado || "Sin dato de antivirus")}</span></span></label>`).join("")
    || '<span class="sub">Esta empresa no tiene equipos en el inventario.</span>';
}

// l: licencia guardada (editar) o valores sugeridos sin id (nueva).
function licAbrirForm(l) {
  licEditando = l?.id || null;
  $("licFormTitulo").textContent = licEditando ? "Editar licencia" : "Nueva licencia";
  $("licEmpresa").innerHTML = '<option value="">Otro cliente (no está en Empresas)</option>' + empresas.map((e) => `<option value="${escapeAttr(e.id)}">${escapeHtml(e.nombre)}</option>`).join("");
  $("licEmpresa").value = l?.empresa_id || (l ? "" : empresas[0]?.id || "");
  $("licCliente").value = l?.cliente_nombre || "";
  $("licFactura").value = l?.factura || "";
  $("licMeses").value = l?.meses || 12;
  $("licTipo").value = l?.tipo || "antivirus";
  $("licServicio").value = l?.servicio || "";
  $("licReferencia").value = l?.referencia || "";
  $("licCantidad").value = l?.cantidad || 1;
  $("licValor").value = l?.valor_anual ?? "";
  $("licMoneda").value = l?.moneda || "COP";
  $("licInicio").value = l?.inicio || licHoy();
  $("licVence").value = l?.vence || licMasMeses(licHoy(), 12);
  $("licConfirmada").checked = l?.fecha_confirmada ?? true;
  $("licContacto").value = l?.contacto_nombre || "";
  $("licCelular").value = l?.contacto_celular || "";
  $("licCorreo").value = l?.contacto_correo || "";
  $("licNotas").value = l?.notas || "";
  $("licEstado").value = l?.estado || "activa";
  $("licError").textContent = "";
  licPintarEquipos(l ? licIds(l) : []);
  $("licForm").style.display = "block";
  $("licForm").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("licBtnNueva").addEventListener("click", () => licAbrirForm(null));
$("licCancelar").addEventListener("click", () => { $("licForm").style.display = "none"; });
$("licInicio").addEventListener("change", () => { if ($("licInicio").value) $("licVence").value = licMasMeses($("licInicio").value, Number($("licMeses").value) || 12); });
$("licEmpresa").addEventListener("change", () => licPintarEquipos([]));
$("licMeses").addEventListener("change", () => $("licInicio").dispatchEvent(new Event("change")));
$("licBuscar").addEventListener("input", pintarLicencias);
$("licFiltroTipo").addEventListener("change", pintarLicencias);
$("licTipo").addEventListener("change", () => {
  if ($("licTipo").value === "shield" && !$("licServicio").value.trim()) $("licServicio").value = LIC_SERVICIO_SHIELD;
  licPintarEquipos(licMarcados());
});
$("licEquipos").addEventListener("change", () => {
  const n = licMarcados().length;
  if (n > Number($("licCantidad").value)) $("licCantidad").value = n;
});

$("licGuardar").addEventListener("click", async () => {
  const valor = $("licValor").value.trim();
  const tipo = ["antivirus", "shield"].includes($("licTipo").value) ? $("licTipo").value : "otro";
  const marcados = tipo === "shield" || !$("licEmpresa").value ? [] : licMarcados();
  const fila = {
    empresa_id: $("licEmpresa").value || null,
    cliente_nombre: $("licEmpresa").value ? null : $("licCliente").value.trim() || null,
    factura: $("licFactura").value.trim() || null,
    meses: Number($("licMeses").value),
    tipo,
    servicio: $("licServicio").value.trim(),
    referencia: $("licReferencia").value.trim() || null,
    cantidad: Number($("licCantidad").value),
    valor_anual: valor === "" ? null : Number(valor),
    moneda: $("licMoneda").value === "USD" ? "USD" : "COP",
    inicio: $("licInicio").value,
    vence: $("licVence").value,
    fecha_confirmada: $("licConfirmada").checked,
    contacto_nombre: $("licContacto").value.trim() || null,
    contacto_celular: $("licCelular").value.trim() || null,
    contacto_correo: $("licCorreo").value.trim() || null,
    notas: $("licNotas").value.trim() || null,
    estado: $("licEstado").value === "cancelada" ? "cancelada" : "activa",
  };
  const falta = !fila.empresa_id && !fila.cliente_nombre ? "Elige la empresa o escribe el nombre del cliente."
    : !Number.isInteger(fila.meses) || fila.meses < 1 || fila.meses > 60 ? "Los meses deben ser un número entre 1 y 60."
    : !fila.servicio ? "Escribe qué servicio es."
    : !Number.isInteger(fila.cantidad) || fila.cantidad < 1 || fila.cantidad > 1000 ? "La cantidad debe ser un número entre 1 y 1000."
    : marcados.length > fila.cantidad ? "Marcaste más equipos que la cantidad de licencias."
    : /^[A-Z0-9]{4}(-[A-Z0-9]{4}){4}$/i.test(fila.referencia || "") ? "Eso parece la clave de activación. Aquí va solo el código de la suscripción."
    : fila.valor_anual !== null && !(fila.valor_anual > 0) ? "El valor debe ser mayor que cero."
    : !fila.inicio || !fila.vence || fila.vence <= fila.inicio ? "El vencimiento debe ser después del inicio."
    : fila.contacto_celular && !/^[0-9+ ()-]{7,20}$/.test(fila.contacto_celular) ? "Revisa el celular."
    : fila.contacto_correo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(fila.contacto_correo) ? "Revisa el correo." : "";
  $("licError").textContent = falta;
  if (falta) return;
  const previa = licCache.find((x) => x.id === licEditando);
  if (previa && previa.vence !== fila.vence) fila.aviso_umbral = null; // fecha nueva: vuelve a avisar
  $("licGuardar").disabled = true;
  try {
    const { data, error } = licEditando
      ? await sb.from("licencias").update(fila).eq("id", licEditando).select("id").single()
      : await sb.from("licencias").insert(fila).select("id").single();
    if (error) { $("licError").textContent = "No se pudo guardar: " + error.message; return; }
    licEditando = data.id; // si falla lo de abajo, reintentar no crea otra
    const r = await sb.rpc("licencia_asignar_equipos", { p_licencia: data.id, p_equipos: marcados });
    if (r.error) { $("licError").textContent = "Se guardó la licencia, pero no los equipos: " + r.error.message; cargarLicencias(); return; }
    $("licForm").style.display = "none";
    toast("Licencia guardada.");
    cargarLicencias();
  } finally {
    $("licGuardar").disabled = false;
  }
});

$("view-licencias").addEventListener("click", async (ev) => {
  const ed = ev.target.closest("[data-lic-editar]");
  if (ed) { licAbrirForm(licCache.find((l) => l.id === ed.dataset.licEditar)); return; }
  const sh = ev.target.closest("[data-lic-shield]");
  if (sh) {
    const s = licShieldPorOfrecer().find((x) => x.id === sh.dataset.licShield);
    if (s) licAbrirForm({ empresa_id: s.id, tipo: "shield", servicio: LIC_SERVICIO_SHIELD, cantidad: s.n, moneda: "USD" });
    return;
  }
  const si = ev.target.closest("[data-lic-sin]");
  if (si) {
    const s = licAntivirusSinRegistrar().find((x) => x.id === si.dataset.licSin);
    if (!s) return;
    const marcas = [...new Set(s.lista.map((q) => q.antivirus_estado.match(LIC_AV_PAGO)[0].toUpperCase()))];
    licAbrirForm({
      empresa_id: s.id, tipo: "antivirus", servicio: "Antivirus " + marcas[0], fecha_confirmada: false,
      cantidad: s.lista.filter((q) => q.antivirus_estado.toUpperCase().includes(marcas[0])).length,
      licencias_equipos: s.lista.filter((q) => q.antivirus_estado.toUpperCase().includes(marcas[0])).map((q) => ({ equipo_id: q.id })),
    });
    return;
  }
  const re = ev.target.closest("[data-lic-renovar]");
  if (!re) return;
  const l = licCache.find((x) => x.id === re.dataset.licRenovar);
  if (!l) return;
  if (!window.confirm(`¿${licCliente(l)} ya pagó?\n\nLa licencia de ${l.servicio} pasa del ${licFecha(l.vence)} al ${licFecha(licMasMeses(l.vence, l.meses))}.`)) return;
  re.disabled = true;
  const { data, error } = await sb.rpc("licencia_renovar", { p_id: l.id, p_vence_actual: l.vence });
  if (error) { re.disabled = false; toast("No se pudo renovar: " + error.message, true); return; }
  toast("Renovada hasta el " + licFecha(data) + ".");
  cargarLicencias();
});

document.querySelector('.nav-btn[data-view="licencias"]').addEventListener("click", cargarLicencias);

// Al cerrar sesión, borrar de la pantalla los datos privados.
(function () {
  const resetAnterior = window.finReset;
  window.finReset = function () {
    if (typeof resetAnterior === "function") resetAnterior();
    licCache = []; licEquipos = []; licRouters = []; licEditando = null;
    ["licTabla", "licResumen", "licShield", "licSin", "licEquipos"].forEach((id) => { $(id).innerHTML = ""; });
    ["licValor", "licContacto", "licCelular", "licCorreo", "licNotas", "licReferencia", "licCliente", "licFactura", "licBuscar"].forEach((id) => { $(id).value = ""; });
    $("licForm").style.display = "none";
    $("navLicencias").style.display = "none";
  };
})();
