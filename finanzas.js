// ============================================================
// Helpdesk TI — Finanzas (SOLO EL DUEÑO)
// Todo lo de plata vive en tablas fin_* con RLS fin_es_dueno():
// aunque otro usuario (técnico o admin) abriera esta vista, la base no le devuelve nada.
// ============================================================

const FIN_TIPOS_GASTO = {
  operativo: "Gasto del negocio",
  equipo_trabajo: "Técnicos / contratistas",
  impuestos: "Impuestos",
  inversion: "Inversión",
  personal: "Gasto personal",
};

let finMes = null;          // "YYYY-MM"
let finClientes = [];
let finCargado = false;

const finPeso = (n) =>
  "$" + Math.round(Number(n || 0)).toLocaleString("es-CO");

// Escapa texto para pintarlo en HTML (evita XSS con descripciones, proveedores, etc.)
const finEsc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function finRangoMes(mes) {
  const [y, m] = mes.split("-").map(Number);
  const desde = `${mes}-01`;
  const hasta = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10); // 1° del mes siguiente
  return { desde, hasta };
}

function finHoy() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

function finEsAdmin() {
  return window.finEsDueno === true;
}

// ---------- Carga general ----------

async function cargarFinanzas() {
  if (!finEsAdmin()) return;
  if (!finMes) {
    finMes = finHoy().slice(0, 7);
    $("finMes").value = finMes;
  }
  if (!finClientes.length) {
    const { data } = await sb.from("fin_clientes").select("id, nombre_siigo, correo_facturacion, valor_mensual, contrato_fijo, valor_variable").eq("activo", true).order("nombre_siigo");
    finClientes = data || [];
    const opts = finClientes.map((c) => `<option value="${c.id}">${finEsc(c.nombre_siigo)}</option>`).join("");
    $("finExtraCliente").innerHTML = opts;
    $("finGastoCliente").innerHTML = `<option value="">— Ninguno —</option>` + opts;
  }
  await Promise.all([
    finCargarResumen(),
    finCargarPorCobrar(),
    finCargarFacturasMes(),
    finCargarGastosMes(),
    finCargarExtras(),
    finCargarRepPorFacturar(),
    finCargarRepuestos(),
    finCargarRetenciones(),
    finCargarBorradores(),
    finCargarReservas(),
    finCargarHistorico(),
  ]);
  finCargado = true;
}

async function finCargarResumen() {
  const { data } = await sb.from("fin_balance_mensual").select("*").eq("mes", `${finMes}-01`).maybeSingle();
  const b = data || {};
  const gastos = Number(b.gastos_operativos || 0) + Number(b.equipo_trabajo || 0) + Number(b.impuestos || 0);
  $("finFacturado").textContent = finPeso(b.facturado);
  $("finCobrado").textContent = finPeso(b.cobrado);
  $("finPorCobrar").textContent = finPeso(b.por_cobrar);
  $("finGastos").textContent = finPeso(gastos);
  $("finGanancia").textContent = finPeso(b.ganancia_del_mes);
  $("finInversiones").textContent = finPeso(Number(b.inversiones || 0) + Number(b.gastos_personales || 0));
  $("finPagadoArrow").textContent = finPeso(b.pagado_a_arrow);
  $("finQuedaLibre").textContent = finPeso(b.queda_libre);
  $("finQuedaLibre").style.color = Number(b.queda_libre || 0) < 0 ? "var(--danger)" : "var(--ok)";
  $("finGanancia").style.color = Number(b.ganancia_del_mes || 0) < 0 ? "var(--danger)" : "var(--ok)";
}

let finPorCobrar = [];
let finPrFactura = null;

async function finCargarPorCobrar() {
  const { data } = await sb.from("fin_facturas_cobro").select("*").gt("saldo", 100).order("fecha");
  finPorCobrar = data || [];
  $("finTablaPorCobrar").innerHTML = finPorCobrar.map((f) => {
    const dias = Math.floor((Date.now() - new Date(f.fecha + "T00:00:00").getTime()) / 86400000);
    const pill = dias > 30 ? "pill-bad" : dias > 15 ? "pill-warn" : "";
    const abonos = Number(f.recibido) + Number(f.retenido);
    return `<tr>
      <td>${finEsc(f.cliente)}</td>
      <td>${finEsc(f.numero)}<br><span class="sub">${finEsc(f.fecha)}</span></td>
      <td><span class="pill ${pill}">${dias <= 0 ? "hoy" : dias === 1 ? "1 día" : dias + " días"}</span></td>
      <td style="text-align:right;">${finPeso(f.total)}</td>
      <td style="text-align:right;">${abonos ? `${finPeso(f.recibido)}${Number(f.retenido) ? `<br><span class="sub">ret. ${finPeso(f.retenido)}</span>` : ""}` : "—"}</td>
      <td style="text-align:right; font-weight:600;">${finPeso(f.saldo)}</td>
      <td><button class="icon-btn" data-fin-registrar-pago="${finEsc(f.id)}">Registrar pago</button></td>
    </tr>`;
  }).join("");
  $("finPorCobrarEmpty").style.display = finPorCobrar.length ? "none" : "block";
}

function finAbrirPagoRecibido(id) {
  finPrFactura = finPorCobrar.find((f) => f.id === id);
  if (!finPrFactura) return;
  $("finPrTitulo").textContent = `Pago de ${finPrFactura.cliente} — ${finPrFactura.numero} (saldo ${finPeso(finPrFactura.saldo)})`;
  $("finPrFecha").value = finHoy();
  $("finPrValor").value = Math.round(finPrFactura.saldo);
  $("finPrTipo").value = "retefuente";
  $("finPrRef").value = "";
  finPrCalcular();
  $("finFormPagoRecibido").style.display = "block";
  $("finFormPagoRecibido").scrollIntoView({ behavior: "smooth", block: "center" });
  $("finPrValor").focus();
}

function finPrCalcular() {
  if (!finPrFactura) return;
  const llego = Number($("finPrValor").value || 0);
  const dif = Math.round(Number(finPrFactura.saldo) - llego);
  const txt = $("finPrDiferencia");
  if (!Number.isFinite(llego) || llego < 0) { txt.textContent = "El valor no puede ser negativo."; return; }
  if (dif <= 0) { txt.textContent = dif < 0 ? `Llegó ${finPeso(-dif)} más del saldo: revisa el valor.` : "Pagó completo. ✓"; return; }
  const pct = ((dif / Number(finPrFactura.total)) * 100).toFixed(1);
  const tipo = $("finPrTipo").value;
  txt.textContent = tipo === "parcial"
    ? `Quedan debiendo ${finPeso(dif)}.`
    : `Diferencia ${finPeso(dif)} (${pct}% del total) se guarda como ${$("finPrTipo").selectedOptions[0].text.toLowerCase()}.`;
}
["finPrValor", "finPrTipo"].forEach((id) => $(id).addEventListener("input", finPrCalcular));
$("finPrCancelar").addEventListener("click", () => { $("finFormPagoRecibido").style.display = "none"; finPrFactura = null; });

$("finPrGuardar").addEventListener("click", async () => {
  if (!finPrFactura) return;
  const llego = Math.round(Number($("finPrValor").value));
  if (!Number.isFinite(llego) || llego < 0) return toast("El valor no puede ser negativo.", true);
  const dif = Math.round(Number(finPrFactura.saldo) - llego);
  if (dif < 0) return toast("Llegó más del saldo: revisa el valor.", true);
  const tipo = $("finPrTipo").value;
  if (llego === 0 && (dif <= 0 || tipo === "parcial")) return toast("Escribe cuánto llegó.", true);
  const fila = {
    factura_id: finPrFactura.id,
    fecha: $("finPrFecha").value || finHoy(),
    valor_recibido: llego,
    referencia: $("finPrRef").value.trim().slice(0, 120) || null,
  };
  if (dif > 0 && tipo !== "parcial") {
    const col = { retefuente: "retefuente", reteica: "reteica", reteiva: "reteiva", otros: "otros_descuentos" }[tipo];
    if (!col) return;
    fila[col] = dif;
  }
  const { error } = await sb.from("fin_pagos_recibidos").insert(fila);
  if (error) return toast("No se pudo guardar el pago: " + error.message, true);
  toast(dif > 0 && tipo === "parcial" ? `Abono guardado. Quedan debiendo ${finPeso(dif)}.` : "Pago registrado. ✓");
  $("finFormPagoRecibido").style.display = "none";
  finPrFactura = null;
  cargarFinanzas();
});

async function finCargarRetenciones() {
  const anio = Number(finHoy().slice(0, 4));
  const { data } = await sb.from("fin_retenciones_anio").select("*").eq("anio", anio).order("cliente");
  const filas = data || [];
  $("finTablaRetenciones").innerHTML = filas.map((r) => `<tr>
      <td>${finEsc(r.cliente)}</td>
      <td style="text-align:right;">${finPeso(r.retefuente)}</td>
      <td style="text-align:right;">${finPeso(r.reteica)}</td>
      <td style="text-align:right;">${finPeso(r.reteiva)}</td>
      <td>${r.falta_certificado ? '<span class="pill pill-warn">Pedir certificado</span>' : '<span class="pill pill-ok">Recibido</span>'}</td>
    </tr>`).join("");
  $("finRetencionesEmpty").style.display = filas.length ? "none" : "block";
}

async function finCargarFacturasMes() {
  const { desde, hasta } = finRangoMes(finMes);
  const { data } = await sb.from("fin_facturas")
    .select("numero, fecha, total, estado, pagada, correo_enviado_a, fin_clientes(nombre_siigo)")
    .gte("fecha", desde).lt("fecha", hasta).order("numero");
  const filas = data || [];
  $("finTablaFacturas").innerHTML = filas.map((f) => `<tr>
      <td>${finEsc(f.numero)}</td>
      <td>${finEsc(f.fin_clientes?.nombre_siigo)}</td>
      <td style="text-align:right;">${finPeso(f.total)}</td>
      <td>${f.estado === "anulada" ? '<span class="pill pill-bad">Anulada</span>' : f.pagada ? '<span class="pill pill-ok">Pagada</span>' : '<span class="pill">Por cobrar</span>'}</td>
      <td style="color:var(--text-dim);">${finEsc(f.correo_enviado_a)}</td>
    </tr>`).join("");
  $("finFacturasEmpty").style.display = filas.length ? "none" : "block";
}

async function finCargarGastosMes() {
  const { desde, hasta } = finRangoMes(finMes);
  const [{ data: gastos }, { data: pagos }] = await Promise.all([
    sb.from("fin_gastos").select("id, fecha, tipo, categoria, proveedor, descripcion, valor").gte("fecha", desde).lt("fecha", hasta).order("fecha", { ascending: false }),
    sb.from("fin_pagos_propietario").select("id, fecha, concepto, valor").gte("fecha", desde).lt("fecha", hasta).order("fecha", { ascending: false }),
  ]);
  const filas = [
    ...(gastos || []).map((g) => ({ ...g, _tabla: "fin_gastos", _tipo: FIN_TIPOS_GASTO[g.tipo] || g.tipo, _detalle: [g.proveedor, g.descripcion].filter(Boolean).join(" · ") })),
    ...(pagos || []).map((p) => ({ ...p, _tabla: "fin_pagos_propietario", _tipo: "Me pagué", _detalle: p.concepto })),
  ].sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
  $("finTablaGastos").innerHTML = filas.map((g) => `<tr>
      <td>${finEsc(g.fecha)}</td>
      <td><span class="pill">${finEsc(g._tipo)}</span></td>
      <td style="white-space:normal;">${finEsc(g._detalle)}</td>
      <td style="text-align:right;">${finPeso(g.valor)}</td>
      <td><button class="icon-btn danger" data-fin-borrar="${g.id}" data-fin-tabla="${g._tabla}">Borrar</button></td>
    </tr>`).join("");
  $("finGastosEmpty").style.display = filas.length ? "none" : "block";
}

async function finCargarExtras() {
  const { data } = await sb.from("fin_cargos")
    .select("id, fecha, descripcion, cantidad, valor_unitario, costo_unitario, proveedor, factura_aparte, cliente_nombre, fin_clientes(nombre_siigo)")
    .eq("estado", "pendiente").order("fecha");
  const filas = data || [];
  $("finTablaExtras").innerHTML = filas.map((x) => {
    const venta = x.cantidad * x.valor_unitario;
    const ganancia = x.cantidad * (x.valor_unitario - x.costo_unitario);
    return `<tr>
      <td>${finEsc(x.fin_clientes?.nombre_siigo || x.cliente_nombre)}</td>
      <td style="white-space:normal;">${finEsc(x.descripcion)}${x.factura_aparte ? ' <span class="pill">Aparte</span>' : ""}</td>
      <td style="text-align:right;">${finPeso(venta)}</td>
      <td style="text-align:right; color:var(--ok);">${finPeso(ganancia)}</td>
      <td><button class="icon-btn danger" data-fin-anular-extra="${x.id}">Quitar</button></td>
    </tr>`;
  }).join("");
  $("finExtrasEmpty").style.display = filas.length ? "none" : "block";
}

// ---------- Trabajos de reportes marcados "Pendiente facturar" ----------
let finRepCobrar = [];

function finTiempo(hi, hf) {
  if (!hi || !hf) return "—";
  const [h1, m1] = hi.split(":").map(Number), [h2, m2] = hf.split(":").map(Number);
  const min = (h2 * 60 + m2) - (h1 * 60 + m1);
  if (min <= 0) return "—";
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? " " + (min % 60) + " min" : ""}`;
}

async function finCargarRepPorFacturar() {
  const { data } = await sb.from("fin_reportes_por_facturar").select("*").order("fecha", { ascending: false });
  finRepCobrar = data || [];
  $("finTablaRepCobrar").innerHTML = finRepCobrar.map((r) => {
    const cliente = r.es_ocasionales ? (r.cliente_ocasional || "Cliente ocasional") : r.empresa;
    return `<tr>
      <td>${finEsc(r.fecha)}</td>
      <td><strong>${finEsc(cliente)}</strong>${r.usuario_area ? `<br><span class="sub">${finEsc(r.usuario_area)}</span>` : ""}
        ${!r.fin_cliente_id ? '<br><span class="pill">Factura aparte</span>' : ""}</td>
      <td style="white-space:normal; min-width:220px;">${finEsc(r.descripcion)}${r.solucion ? `<br><span style="color:var(--ok);">✓ ${finEsc(r.solucion)}</span>` : ""}<br><span class="sub">${finEsc(r.tecnico_nombre || "")}</span></td>
      <td>${finTiempo(r.hora_inicio, r.hora_fin)}</td>
      <td><input type="number" min="1" step="1000" inputmode="numeric" placeholder="$ valor" data-fin-rep-valor="${finEsc(r.reporte_id)}" style="margin:0;" /></td>
      <td class="actions-cell">
        <button class="icon-btn" data-fin-cobrar-rep="${finEsc(r.reporte_id)}">Pasar a cobro</button>
        <button class="icon-btn" data-fin-nocobrar-rep="${finEsc(r.reporte_id)}">No se cobra</button>
      </td>
    </tr>`;
  }).join("");
  $("finRepCobrarEmpty").style.display = finRepCobrar.length ? "none" : "block";
}

async function finCobrarReporte(id) {
  const r = finRepCobrar.find((x) => x.reporte_id === id);
  if (!r) return;
  const input = document.querySelector(`[data-fin-rep-valor="${CSS.escape(id)}"]`);
  const valor = Math.round(Number(input?.value));
  if (!Number.isFinite(valor) || valor <= 0) { toast("Escribe el valor a cobrar (mayor a 0).", true); input?.focus(); return; }
  const cliente = r.es_ocasionales ? (r.cliente_ocasional || "Cliente ocasional") : r.empresa;
  const descripcion = ("SOPORTE TÉCNICO: " + r.descripcion).toUpperCase().slice(0, 300);
  const { error } = await sb.from("fin_cargos").insert({
    cliente_id: r.fin_cliente_id || null,
    cliente_nombre: r.fin_cliente_id ? null : String(cliente).slice(0, 150),
    empresa_id: r.empresa_id,
    reporte_id: r.reporte_id,
    fecha: r.fecha,
    descripcion,
    cantidad: 1,
    valor_unitario: valor,
    costo_unitario: 0,
    factura_aparte: !r.fin_cliente_id,
  });
  if (error) return toast("No se pudo pasar a cobro: " + error.message, true);
  toast("Pasado a extras por facturar.");
  cargarFinanzas();
}

// ---------- Repuestos suministrados (trazabilidad: dónde se compró, costo, venta, ganancia) ----------
let finRepuestos = [];

async function finCargarRepuestos() {
  const { desde, hasta } = finRangoMes(finMes);
  const [{ data: pend }, { data: mes }] = await Promise.all([
    sb.from("fin_repuestos_por_cobrar").select("*").order("fecha", { ascending: false }),
    sb.from("fin_cargos").select("cantidad, valor_unitario, costo_unitario").not("repuesto_id", "is", null)
      .neq("estado", "anulado").gte("fecha", desde).lt("fecha", hasta),
  ]);
  finRepuestos = pend || [];
  const venta = (mes || []).reduce((t, x) => t + x.cantidad * x.valor_unitario, 0);
  const costo = (mes || []).reduce((t, x) => t + x.cantidad * x.costo_unitario, 0);
  const ganancia = venta - costo;
  const margen = venta > 0 ? Math.round((ganancia / venta) * 100) : 0;
  const tile = (l, v, c = "") => `<div class="dash-resumen-item"><div class="stat-label">${l}</div><div class="stat-value" style="font-size:1.2rem;${c}">${v}</div></div>`;
  $("finRepuestosResumen").innerHTML =
    tile("Vendido este mes", finPeso(venta)) + tile("Costo", finPeso(costo)) +
    tile("Ganancia", finPeso(ganancia), "color:var(--ok);") + tile("Margen promedio", margen + "%");

  $("finTablaRepuestos").innerHTML = finRepuestos.map((r) => {
    const cliente = r.es_ocasionales ? (r.cliente_ocasional || "Cliente ocasional") : r.empresa;
    return `<tr>
      <td>${finEsc(r.fecha)}</td>
      <td><strong>${finEsc(cliente)}</strong>${r.usuario_area ? `<br><span class="sub">${finEsc(r.usuario_area)}</span>` : ""}</td>
      <td style="white-space:normal; min-width:200px;">${finEsc(r.descripcion)} ×${finEsc(r.cantidad)}<br><span class="sub">Comprado en ${finEsc(r.proveedor || "—")} · ${finEsc(r.tecnico_nombre || "")}</span></td>
      <td><input type="number" min="0" step="1000" inputmode="numeric" placeholder="$ costo" data-fin-rp-costo="${finEsc(r.repuesto_id)}" style="margin:0;" /></td>
      <td><input type="number" min="1" step="1000" inputmode="numeric" placeholder="$ venta" data-fin-rp-venta="${finEsc(r.repuesto_id)}" style="margin:0;" /></td>
      <td class="actions-cell"><button class="icon-btn" data-fin-cobrar-rp="${finEsc(r.repuesto_id)}">Pasar a cobro</button></td>
    </tr>`;
  }).join("");
  $("finRepuestosEmpty").style.display = finRepuestos.length ? "none" : "block";
}

async function finCobrarRepuesto(id) {
  const r = finRepuestos.find((x) => x.repuesto_id === id);
  if (!r) return;
  const costo = Math.round(Number(document.querySelector(`[data-fin-rp-costo="${CSS.escape(id)}"]`)?.value || 0));
  const venta = Math.round(Number(document.querySelector(`[data-fin-rp-venta="${CSS.escape(id)}"]`)?.value));
  if (!Number.isFinite(costo) || costo < 0) return toast("El costo no puede ser negativo.", true);
  if (!Number.isFinite(venta) || venta <= 0) return toast("Escribe en cuánto se vende (mayor a 0).", true);
  if (venta < costo && !window.confirm("La venta es menor que el costo (pierdes plata). ¿Seguir igual?")) return;
  const cliente = r.es_ocasionales ? (r.cliente_ocasional || "Cliente ocasional") : r.empresa;
  const cantidad = Number(r.cantidad) || 1;

  let gastoId = null;
  if (costo > 0) {
    const { data: g, error: eg } = await sb.from("fin_gastos").insert({
      fecha: r.fecha, tipo: "operativo", categoria: "repuestos",
      proveedor: r.proveedor || null,
      descripcion: `Repuesto: ${r.descripcion} x${cantidad} (${cliente})`.slice(0, 300),
      valor: costo * cantidad, cliente_id: r.fin_cliente_id || null,
      pagado: true, fecha_pago: r.fecha,
    }).select("id").single();
    if (eg) return toast("No se pudo registrar el gasto: " + eg.message, true);
    gastoId = g.id;
  }
  const { error } = await sb.from("fin_cargos").insert({
    cliente_id: r.fin_cliente_id || null,
    cliente_nombre: r.fin_cliente_id ? null : String(cliente).slice(0, 150),
    empresa_id: r.empresa_id, reporte_id: r.reporte_id, repuesto_id: r.repuesto_id,
    fecha: r.fecha,
    descripcion: ("SUMINISTRO " + r.descripcion).toUpperCase().slice(0, 300),
    cantidad, valor_unitario: venta, costo_unitario: costo,
    proveedor: r.proveedor || null, gasto_id: gastoId,
    factura_aparte: !r.fin_cliente_id,
  });
  if (error) {
    if (gastoId) await sb.from("fin_gastos").delete().eq("id", gastoId);
    return toast("No se pudo pasar a cobro: " + error.message, true);
  }
  toast(`Listo: ganancia de ${finPeso((venta - costo) * cantidad)}.`);
  cargarFinanzas();
}

async function finCargarReservas() {
  const { data } = await sb.from("fin_reservas_saldo").select("*").order("nombre");
  const filas = data || [];
  $("finTablaReservas").innerHTML = filas.map((r) => `<tr>
      <td>${finEsc(r.nombre)}</td>
      <td>${r.porcentaje_ganancia != null ? finEsc(r.porcentaje_ganancia) + "% de la ganancia" : '<span style="color:var(--text-faint);">Por definir</span>'}</td>
      <td style="text-align:right;">${finPeso(r.saldo)}</td>
    </tr>`).join("");
}

async function finCargarHistorico() {
  const { data } = await sb.from("fin_balance_mensual").select("*").order("mes", { ascending: false }).limit(6);
  const filas = data || [];
  const mesTxt = (m) => new Date(m + "T00:00:00").toLocaleDateString("es-CO", { month: "short", year: "numeric" });
  $("finTablaHistorico").innerHTML = filas.map((b) => `<tr>
      <td>${finEsc(mesTxt(b.mes))}</td>
      <td style="text-align:right;">${finPeso(b.facturado)}</td>
      <td style="text-align:right;">${finPeso(Number(b.gastos_operativos) + Number(b.equipo_trabajo) + Number(b.impuestos))}</td>
      <td style="text-align:right; color:var(--ok);">${finPeso(b.ganancia_del_mes)}</td>
      <td style="text-align:right;">${finPeso(b.pagado_a_arrow)}</td>
      <td style="text-align:right;">${finPeso(b.queda_libre)}</td>
    </tr>`).join("");
}

// ---------- Borradores de facturas del mes ----------
// ---------- Conexión con Siigo ----------
let finSiigo = { credenciales: false, conexion: null, config_lista: false };
const finSiigoListo = () => finSiigo.credenciales && finSiigo.conexion === "ok" && finSiigo.config_lista;

// Facturas hechas en Siigo: entran solas cada 30 minutos (Edge Function
// siigo-sincronizar). Aquí se ve la última vez y se puede pedir ya mismo.
async function finSiigoUltimaVez() {
  const { data } = await sb.from("siigo_sync").select("ultima_ok, ultimo_error").eq("id", 1).maybeSingle();
  if (!data) return;
  const hora = data.ultima_ok ? new Date(data.ultima_ok).toLocaleString("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "nunca";
  $("finSiigoUltima").textContent = `Se actualiza solo cada 30 minutos. Última vez: ${hora}` + (data.ultimo_error ? ` · Falló el último intento: ${data.ultimo_error}` : "");
}
$("finSiigoTraer").addEventListener("click", async () => {
  const b = $("finSiigoTraer");
  b.disabled = true; b.textContent = "Trayendo…";
  const { data, error } = await sb.functions.invoke("siigo-sincronizar", { body: {} });
  b.disabled = false; b.textContent = "Traer facturas de Siigo";
  if (error || !data?.ok) { toast("No se pudo leer Siigo. Intenta en un momento.", true); finSiigoUltimaVez(); return; }
  const lic = (data.licencias_nuevas || 0) + (data.licencias_renovadas || 0);
  toast(data.facturas_nuevas || lic ? `Entraron ${data.facturas_nuevas} facturas y ${lic} licencias.` : "Todo estaba al día. Las de los últimos 10 minutos entran en un momento.");
  cargarFinanzas();
  if (typeof cargarLicencias === "function") cargarLicencias();
});

async function finCargarSiigoEstado() {
  finSiigoUltimaVez();
  const { data, error } = await sb.functions.invoke("siigo-facturar", { body: { accion: "estado" } });
  finSiigo = (!error && data && !data.error) ? data : { credenciales: false, conexion: null, config_lista: false, fallo: error?.message || data?.error };
  const box = $("finSiigoEstado");
  if (finSiigoListo()) {
    box.className = "fin-siigo-estado ok";
    box.innerHTML = `✅ <strong>Conectado a Siigo.</strong> Las facturas aprobadas se emiten como ${finEsc(finSiigo.config?.documento_nombre || "factura electrónica")} y se envían al correo de facturación de cada cliente.`;
  } else if (!finSiigo.credenciales) {
    box.className = "fin-siigo-estado no";
    box.innerHTML = `🔌 <strong>Siigo todavía no está conectado.</strong> Puedes preparar y aprobar las facturas; para emitirlas desde aquí falta guardar la clave de Siigo en Supabase.`;
  } else if (finSiigo.conexion !== "ok") {
    box.className = "fin-siigo-estado no";
    box.innerHTML = `⚠️ <strong>Siigo no aceptó la clave:</strong> ${finEsc(finSiigo.conexion || finSiigo.fallo || "")}`;
  } else {
    box.className = "fin-siigo-estado no";
    box.innerHTML = `⚙️ <strong>Conectado a Siigo.</strong> Falta elegir una sola vez el tipo de documento, la forma de pago y el vendedor.`;
    finAbrirConfigSiigo();
  }
}

async function finAbrirConfigSiigo() {
  const { data, error } = await sb.functions.invoke("siigo-facturar", { body: { accion: "catalogos" } });
  if (error || data?.error) { toast("No se pudieron traer los datos de Siigo: " + (data?.error || error.message), true); return; }
  const opts = (lista, elegir) => {
    const idx = Math.max(0, lista.findIndex(elegir));
    return lista.map((x, i) => `<option value="${finEsc(x.id)}" ${i === idx ? "selected" : ""}>${finEsc(x.nombre)}</option>`).join("");
  };
  $("finSiigoDoc").innerHTML = opts(data.documentos || [], (d) => /electr/i.test(d.nombre) && /\b2\b|FV-2|FV - 2/i.test(d.nombre));
  $("finSiigoPago").innerHTML = opts(data.pagos || [], (p) => /transfer/i.test(p.nombre));
  $("finSiigoVendedor").innerHTML = opts(data.vendedores || [], (v) => /santiago|agudelo/i.test(v.nombre));
  $("finSiigoConfig").style.display = "block";
}

$("finSiigoGuardar").addEventListener("click", async () => {
  const sel = (id) => ({ id: $(id).value, nombre: $(id).selectedOptions[0]?.text || "" });
  const d = sel("finSiigoDoc"), p = sel("finSiigoPago"), v = sel("finSiigoVendedor");
  const { data, error } = await sb.functions.invoke("siigo-facturar", { body: {
    accion: "guardar_config", documento_id: d.id, documento_nombre: d.nombre, pago_id: p.id, pago_nombre: p.nombre, vendedor_id: v.id, vendedor_nombre: v.nombre,
  } });
  if (error || data?.error) return toast("No se pudo guardar: " + (data?.error || error.message), true);
  toast("Configuración de Siigo guardada.");
  $("finSiigoConfig").style.display = "none";
  finCargarBorradores();
});

async function finEmitirBorrador(id, boton) {
  if (boton) { boton.disabled = true; boton.textContent = "Emitiendo…"; }
  const { data, error } = await sb.functions.invoke("siigo-facturar", { body: { accion: "emitir", borrador_id: id } });
  let msg = data?.error;
  if (error && !msg) { try { msg = (await error.context?.json())?.error; } catch (_e) { /* nada */ } msg = msg || error.message; }
  if (msg) { toast("No se emitió: " + msg, true); return false; }
  toast(`Emitida ${data.numero} · DIAN: ${data.dian || "en proceso"} · correo: ${data.correo}`);
  return true;
}

// ============================================================
// FACTURAR — dos caminos simples:
//   🧾 Nueva factura: cliente → conceptos → vista previa → Emitir.
//   📅 Facturar el mes: lista armada sola, casillas → Emitir seleccionadas.
// Por dentro usa fin_borradores (tipo 'suelta' o 'mensual') y la
// función siigo-facturar, que valida, emite, envía y registra.
// ============================================================
let ffClientes = [];
let ffExtrasCliente = [];
const FF_MESES = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];

function ffMostrar(cual) {
  $("ffNueva").style.display = cual === "nueva" ? "block" : "none";
  $("ffMes").style.display = cual === "mes" ? "block" : "none";
}

async function ffCargarClientes() {
  if (ffClientes.length) return;
  const { data } = await sb.from("fin_clientes").select("id, nombre_siigo, nit, correo_facturacion, valor_mensual, descripcion_base").eq("activo", true).order("nombre_siigo");
  ffClientes = data || [];
}

function ffLineaHtml(desc = "", valor = "", cargoId = "") {
  return `<div class="ff-linea" data-cargo="${finEsc(cargoId)}">
    <input class="ff-desc" maxlength="300" placeholder="Ej: SOPORTE SISTEMAS DICIEMBRE / Instalación de antivirus" value="${finEsc(desc)}" />
    <input class="ff-valor" type="number" min="1" step="1000" inputmode="numeric" placeholder="$ valor" value="${finEsc(valor)}" />
    <button class="icon-btn danger ff-quitar" type="button" title="Quitar">✕</button>
  </div>`;
}

function ffLeerLineas() {
  return [...$("ffLineas").querySelectorAll(".ff-linea")].map((f) => ({
    descripcion: f.querySelector(".ff-desc").value.trim().toUpperCase(),
    valor: Math.round(Number(f.querySelector(".ff-valor").value)),
    cargo_id: f.dataset.cargo || null,
  })).filter((l) => l.descripcion || l.valor);
}

function ffActualizarPreview() {
  const cli = ffClientes.find((c) => c.id === $("ffCliente").value);
  const lineas = ffLeerLineas();
  const validas = lineas.filter((l) => l.descripcion && l.valor > 0);
  const total = validas.reduce((t, l) => t + l.valor, 0);
  const malas = lineas.length - validas.length;
  $("ffPreview").innerHTML = !cli ? `<span class="sub">Elige el cliente para ver cómo queda la factura.</span>` : `
    <div class="sub" style="margin-bottom:6px;">3. Así va a salir</div>
    <strong>${finEsc(cli.nombre_siigo)}</strong> <span class="sub">· NIT ${finEsc(cli.nit)}</span>
    <table style="margin-top:8px;"><tbody>${validas.map((l) => `<tr><td>${finEsc(l.descripcion)}</td><td style="text-align:right;">${finPeso(l.valor)}</td></tr>`).join("") || `<tr><td class="sub">Agrega al menos un concepto con valor.</td></tr>`}</tbody></table>
    <div style="display:flex; justify-content:space-between; margin-top:8px;"><span>Total</span><span class="ff-total">${finPeso(total)}</span></div>
    <div class="sub" style="margin-top:8px;">📧 Se envía a <strong>${finEsc(cli.correo_facturacion || "—")}</strong> · Pago: transferencia · Factura electrónica FV-2 con la observación de renta.</div>
    ${malas ? `<div class="sub" style="color:var(--warn); margin-top:6px;">Hay ${malas} concepto(s) sin descripción o sin valor: no se incluyen.</div>` : ""}`;
  const b = $("ffEmitir");
  b.disabled = !cli || !validas.length || !finSiigoListo();
  b.textContent = validas.length ? `Emitir factura por ${finPeso(total)}` : "Emitir factura";
  b.title = finSiigoListo() ? "" : "Siigo no está conectado";
}

async function ffAbrirNueva() {
  await ffCargarClientes();
  $("ffCliente").innerHTML = `<option value="">Selecciona…</option>` + ffClientes.map((c) => `<option value="${finEsc(c.id)}">${finEsc(c.nombre_siigo)}</option>`).join("");
  $("ffLineas").innerHTML = ffLineaHtml();
  $("ffExtras").innerHTML = "";
  $("ffClienteInfo").textContent = "";
  $("ffResultado").innerHTML = "";
  ffMostrar("nueva");
  ffActualizarPreview();
  $("ffCliente").focus();
}

$("ffBtnNueva").addEventListener("click", ffAbrirNueva);
$("ffCancelar").addEventListener("click", () => ffMostrar(""));
$("ffAgregarLinea").addEventListener("click", () => { $("ffLineas").insertAdjacentHTML("beforeend", ffLineaHtml()); ffActualizarPreview(); });
$("ffLineas").addEventListener("input", ffActualizarPreview);
$("ffLineas").addEventListener("click", (e) => {
  if (!e.target.closest(".ff-quitar")) return;
  e.target.closest(".ff-linea").remove();
  if (!$("ffLineas").children.length) $("ffLineas").innerHTML = ffLineaHtml();
  ffActualizarPreview();
});

$("ffCliente").addEventListener("change", async () => {
  const cli = ffClientes.find((c) => c.id === $("ffCliente").value);
  $("ffClienteInfo").textContent = cli ? `NIT ${cli.nit} · factura a ${cli.correo_facturacion || "(sin correo)"}${Number(cli.valor_mensual) ? ` · contrato ${finPeso(cli.valor_mensual)}/mes` : ""}` : "";
  $("ffExtras").innerHTML = "";
  ffExtrasCliente = [];
  if (cli) {
    const { data } = await sb.from("fin_cargos").select("id, descripcion, cantidad, valor_unitario").eq("cliente_id", cli.id).eq("estado", "pendiente");
    const { data: usados } = await sb.from("fin_borrador_lineas").select("cargo_id").not("cargo_id", "is", null);
    const ya = new Set((usados || []).map((u) => u.cargo_id));
    ffExtrasCliente = (data || []).filter((x) => !ya.has(x.id));
    const mes = FF_MESES[Number(finMes.slice(5, 7)) - 1];
    const sugerencias = [];
    if (Number(cli.valor_mensual)) sugerencias.push(`<label class="ff-extra" data-ff-sug="base">+ ${finEsc((cli.descripcion_base || "SOPORTE SISTEMAS") + " " + mes)} · ${finPeso(cli.valor_mensual)}</label>`);
    ffExtrasCliente.forEach((x) => sugerencias.push(`<label class="ff-extra" data-ff-sug="${finEsc(x.id)}">+ ${finEsc(x.descripcion)} · ${finPeso(x.cantidad * x.valor_unitario)}</label>`));
    if (sugerencias.length) $("ffExtras").innerHTML = `<div class="sub" style="margin-bottom:4px;">Toca para agregar:</div>` + sugerencias.join("");
  }
  ffActualizarPreview();
});

$("ffExtras").addEventListener("click", (e) => {
  const s = e.target.closest("[data-ff-sug]");
  if (!s) return;
  const cli = ffClientes.find((c) => c.id === $("ffCliente").value);
  if (!cli) return;
  const primera = $("ffLineas").querySelector(".ff-linea");
  const vacia = primera && !primera.querySelector(".ff-desc").value && !primera.querySelector(".ff-valor").value;
  if (vacia) primera.remove();
  if (s.dataset.ffSug === "base") {
    $("ffLineas").insertAdjacentHTML("beforeend", ffLineaHtml(`${cli.descripcion_base || "SOPORTE SISTEMAS"} ${FF_MESES[Number(finMes.slice(5, 7)) - 1]}`, Math.round(cli.valor_mensual)));
  } else {
    const x = ffExtrasCliente.find((y) => y.id === s.dataset.ffSug);
    if (x) $("ffLineas").insertAdjacentHTML("beforeend", ffLineaHtml(x.descripcion, Math.round(x.cantidad * x.valor_unitario), x.id));
  }
  s.remove();
  ffActualizarPreview();
});

$("ffEmitir").addEventListener("click", async () => {
  const cli = ffClientes.find((c) => c.id === $("ffCliente").value);
  const lineas = ffLeerLineas().filter((l) => l.descripcion && l.valor > 0);
  if (!cli || !lineas.length) return;
  const total = lineas.reduce((t, l) => t + l.valor, 0);
  if (!window.confirm(`¿Emitir factura electrónica a ${cli.nombre_siigo} por ${finPeso(total)}?\n\nSe envía a la DIAN y a ${cli.correo_facturacion}. No se puede deshacer (solo con nota crédito).`)) return;
  const b = $("ffEmitir"); b.disabled = true; b.textContent = "Emitiendo…";
  const { data: bor, error: eb } = await sb.from("fin_borradores").insert({ cliente_id: cli.id, mes_servicio: `${finMes}-01`, tipo: "suelta", estado: "borrador" }).select("id").single();
  if (eb) { toast("No se pudo preparar: " + eb.message, true); ffActualizarPreview(); return; }
  const { error: el } = await sb.from("fin_borrador_lineas").insert(lineas.map((l) => ({ borrador_id: bor.id, descripcion: l.descripcion.slice(0, 300), cantidad: 1, valor_unitario: l.valor, cargo_id: l.cargo_id })));
  if (el) { await sb.from("fin_borradores").update({ estado: "descartado" }).eq("id", bor.id); toast("No se pudo preparar: " + el.message, true); ffActualizarPreview(); return; }
  await sb.from("fin_borradores").update({ estado: "aprobado", aprobado_en: new Date().toISOString() }).eq("id", bor.id);
  const r = await ffEmitir(bor.id);
  if (r.ok) {
    $("ffResultado").innerHTML = `<div class="ff-ok">✅ <strong>Factura ${finEsc(r.numero)} emitida</strong> por ${finPeso(r.total)}<br><span class="sub">DIAN: ${finEsc(r.dian || "en proceso")} · correo a ${finEsc(cli.correo_facturacion)}: ${finEsc(r.correo)}</span></div>`;
    $("ffLineas").innerHTML = ffLineaHtml(); $("ffExtras").innerHTML = ""; $("ffCliente").value = ""; $("ffClienteInfo").textContent = "";
    cargarFinanzas();
  } else {
    $("ffResultado").innerHTML = `<div class="fin-siigo-estado no" style="margin-top:14px;">⚠️ No se emitió: ${finEsc(r.error)}</div>`;
    await sb.from("fin_borradores").update({ estado: "descartado" }).eq("id", bor.id).eq("estado", "aprobado");
  }
  ffActualizarPreview();
});

async function ffEmitir(borradorId) {
  const { data, error } = await sb.functions.invoke("siigo-facturar", { body: { accion: "emitir", borrador_id: borradorId } });
  let msg = data?.error;
  if (error && !msg) { try { msg = (await error.context?.json())?.error; } catch (_e) { /* nada */ } msg = msg || error.message; }
  return msg ? { ok: false, error: msg } : { ok: true, ...data };
}

// ---------- Facturar el mes ----------
async function ffAbrirMes() {
  ffMostrar("mes");
  $("ffMesLista").innerHTML = `<p class="sub">Armando las facturas del mes…</p>`;
  await sb.rpc("fin_preparar_borradores", { p_mes: `${finMes}-01` });
  await ffPintarMes();
}

async function ffPintarMes() {
  const mes = `${finMes}-01`;
  const [{ data: res }, { data: lineas }] = await Promise.all([
    sb.from("fin_borradores_resumen").select("*").eq("mes_servicio", mes).eq("tipo", "mensual").neq("estado", "descartado").order("cliente"),
    sb.from("fin_borrador_lineas").select("id, borrador_id, descripcion, cantidad, valor_unitario, es_base, fin_borradores!inner(mes_servicio, tipo)").eq("fin_borradores.mes_servicio", mes).eq("fin_borradores.tipo", "mensual"),
  ]);
  const bors = res || [];
  window.finBorradoresCache = bors;
  const porB = new Map();
  (lineas || []).forEach((l) => { if (!porB.has(l.borrador_id)) porB.set(l.borrador_id, []); porB.get(l.borrador_id).push(l); });
  if (!bors.length) { $("ffMesLista").innerHTML = `<p class="sub">Este mes ya está facturado completo. 🎉</p>`; ffTotalMes(); return; }
  $("ffMesLista").innerHTML = bors.map((b) => {
    const ls = (porB.get(b.id) || []).sort((x, y) => y.es_base - x.es_base);
    const base = ls.find((l) => l.es_base);
    const extras = ls.filter((l) => !l.es_base);
    const emitida = b.estado === "emitido";
    return `<div class="ff-mes-fila" data-bor="${finEsc(b.id)}">
      ${emitida ? "<span>✅</span>" : `<input type="checkbox" class="ff-mes-check" data-bor="${finEsc(b.id)}" ${b.estado === "error" || b.estado === "emitiendo" ? "disabled" : "checked"} />`}
      <div><strong>${finEsc(b.cliente)}</strong>
        <span class="sub">${emitida ? `Emitida ${finEsc(b.factura_numero || "")} · DIAN ${finEsc(b.dian_estado || "en proceso")} · correo ${finEsc(b.correo_estado || "—")}` : `📧 ${finEsc(b.correo_facturacion || "sin correo")}`}</span>
        ${extras.map((x) => `<span class="sub">+ ${finEsc(x.descripcion)} (${finPeso(x.cantidad * x.valor_unitario)}) ${emitida ? "" : `<button class="icon-btn danger" type="button" data-ff-quitar-extra="${finEsc(x.id)}" title="No cobrarlo en esta factura">✕</button>`}</span>`).join("")}
        ${b.error ? `<span class="sub" style="color:var(--danger);">⚠️ ${finEsc(b.error)}</span>` : ""}
      </div>
      <div style="text-align:right;">${emitida || !base ? `<strong>${finPeso(b.total)}</strong>` : `<input class="fb-valor" type="number" min="1" step="1000" inputmode="numeric" value="${finEsc(Math.round(base.valor_unitario))}" data-ff-base="${finEsc(base.id)}" title="Valor del soporte del mes" />${extras.length ? `<span class="sub">total ${finPeso(b.total)}</span>` : ""}`}</div>
    </div>`;
  }).join("");
  ffTotalMes();
}

function ffTotalMes() {
  const sel = [...document.querySelectorAll(".ff-mes-check:checked")].map((c) => c.dataset.bor);
  const bors = (window.finBorradoresCache || []).filter((b) => sel.includes(b.id));
  const total = bors.reduce((t, b) => t + Number(b.total), 0);
  const btn = $("ffEmitirMes");
  btn.disabled = !bors.length || !finSiigoListo();
  btn.title = finSiigoListo() ? "" : "Siigo no está conectado";
  btn.textContent = bors.length ? `Emitir ${bors.length} factura${bors.length === 1 ? "" : "s"} por ${finPeso(total)}` : "Emitir seleccionadas";
}

$("ffBtnMes").addEventListener("click", ffAbrirMes);
$("ffMesLista").addEventListener("change", async (e) => {
  if (e.target.classList.contains("ff-mes-check")) { ffTotalMes(); return; }
  const inp = e.target.closest("[data-ff-base]");
  if (!inp) return;
  const v = Math.round(Number(inp.value));
  if (!Number.isFinite(v) || v <= 0) { toast("El valor debe ser mayor a 0.", true); ffPintarMes(); return; }
  const { error } = await sb.from("fin_borrador_lineas").update({ valor_unitario: v }).eq("id", inp.dataset.ffBase);
  if (error) return toast("No se pudo guardar: " + error.message, true);
  ffPintarMes();
});
$("ffMesLista").addEventListener("click", async (e) => {
  const q = e.target.closest("[data-ff-quitar-extra]");
  if (!q) return;
  const { error } = await sb.from("fin_borrador_lineas").delete().eq("id", q.dataset.ffQuitarExtra).eq("es_base", false);
  if (error) return toast("No se pudo quitar: " + error.message, true);
  toast("Quitado de esta factura (sigue pendiente para después).");
  ffPintarMes();
});

$("ffEmitirMes").addEventListener("click", async () => {
  const sel = [...document.querySelectorAll(".ff-mes-check:checked")].map((c) => c.dataset.bor);
  const bors = (window.finBorradoresCache || []).filter((b) => sel.includes(b.id));
  if (!bors.length) return;
  const total = bors.reduce((t, b) => t + Number(b.total), 0);
  const lista = bors.map((b) => `• ${b.cliente}: ${finPeso(b.total)} → ${b.correo_facturacion}`).join("\n");
  if (!window.confirm(`¿Emitir ${bors.length} factura(s) electrónica(s) por ${finPeso(total)}?\n\n${lista}\n\nSe envían a la DIAN y al correo de cada cliente. No se puede deshacer (solo con nota crédito).`)) return;
  const btn = $("ffEmitirMes"); btn.disabled = true;
  let ok = 0; const fallos = [];
  for (const b of bors) {
    btn.textContent = `Emitiendo ${ok + fallos.length + 1} de ${bors.length}…`;
    if (b.estado === "borrador") await sb.from("fin_borradores").update({ estado: "aprobado", aprobado_en: new Date().toISOString() }).eq("id", b.id).eq("estado", "borrador");
    const r = await ffEmitir(b.id);
    if (r.ok) ok++; else fallos.push(`${b.cliente}: ${r.error}`);
  }
  toast(fallos.length ? `Emitidas ${ok}. No salieron: ${fallos.join(" | ")}` : `¡Listo! ${ok} factura(s) emitida(s) y enviadas.`, fallos.length > 0);
  await ffPintarMes();
  cargarFinanzas();
});

async function finCargarBorradores() {
  await finCargarSiigoEstado();
  await ffPintarPreparadas();
  if ($("ffNueva").style.display === "block") ffActualizarPreview();
  if ($("ffMes").style.display === "block") ffPintarMes();
}

// ---------- Excel para el contador ----------
$("finBtnContador").addEventListener("click", async () => {
  if (typeof XLSX === "undefined") return toast("No cargó el generador de Excel.", true);
  const { desde, hasta } = finRangoMes(finMes);
  const anio = Number(finMes.slice(0, 4));
  const [fac, pagos, gastos, ret] = await Promise.all([
    sb.from("fin_facturas").select("numero, fecha, total, estado, pagada, fecha_pago, correo_enviado_a, dian_estado, cufe, fin_clientes(nombre_siigo, nit)").gte("fecha", desde).lt("fecha", hasta).order("numero"),
    sb.from("fin_pagos_recibidos").select("fecha, valor_recibido, retefuente, reteica, reteiva, otros_descuentos, referencia, certificado_recibido, fin_facturas(numero, fin_clientes(nombre_siigo, nit))").gte("fecha", desde).lt("fecha", hasta).order("fecha"),
    sb.from("fin_gastos").select("fecha, tipo, categoria, proveedor, descripcion, valor").gte("fecha", desde).lt("fecha", hasta).order("fecha"),
    sb.from("fin_retenciones_anio").select("*").eq("anio", anio),
  ]);
  const libro = XLSX.utils.book_new();
  const hoja = (nombre, filas) => XLSX.utils.book_append_sheet(libro, XLSX.utils.json_to_sheet(filas.length ? filas : [{ "": "Sin datos" }]), nombre);
  hoja("Facturas", (fac.data || []).map((f) => ({ Factura: f.numero, Fecha: f.fecha, Cliente: f.fin_clientes?.nombre_siigo, NIT: f.fin_clientes?.nit, Total: Number(f.total), Estado: f.estado, Pagada: f.pagada ? "Sí" : "No", "Fecha pago": f.fecha_pago, "Enviada a": f.correo_enviado_a, DIAN: f.dian_estado, CUFE: f.cufe })));
  hoja("Pagos recibidos", (pagos.data || []).map((p) => ({ Fecha: p.fecha, Factura: p.fin_facturas?.numero, Cliente: p.fin_facturas?.fin_clientes?.nombre_siigo, NIT: p.fin_facturas?.fin_clientes?.nit, "Llegó al banco": Number(p.valor_recibido), Retefuente: Number(p.retefuente), ReteICA: Number(p.reteica), ReteIVA: Number(p.reteiva), Descuentos: Number(p.otros_descuentos), Referencia: p.referencia, "Certificado recibido": p.certificado_recibido ? "Sí" : "No" })));
  hoja("Gastos", (gastos.data || []).map((g) => ({ Fecha: g.fecha, Tipo: FIN_TIPOS_GASTO[g.tipo] || g.tipo, Categoría: g.categoria, Proveedor: g.proveedor, Descripción: g.descripcion, Valor: Number(g.valor) })));
  hoja(`Retenciones ${anio}`, (ret.data || []).map((r) => ({ Cliente: r.cliente, Retefuente: Number(r.retefuente), ReteICA: Number(r.reteica), ReteIVA: Number(r.reteiva), "Falta certificado": r.falta_certificado ? "Sí" : "No" })));
  XLSX.writeFile(libro, `SAG Tech - contabilidad ${finMes}.xlsx`);
});

// ---------- Formularios rápidos ----------

function finAbrirForm(cual) {
  ["Gasto", "Pago", "Extra"].forEach((n) => {
    $("finForm" + n).style.display = n === cual && $("finForm" + n).style.display !== "block" ? "block" : "none";
  });
  ["finGastoFecha", "finPagoFecha", "finExtraFecha"].forEach((id) => { if (!$(id).value) $(id).value = finHoy(); });
}

function finValor(id) {
  const v = Number($(id).value);
  if (!Number.isFinite(v) || v <= 0) throw new Error("El valor debe ser mayor a 0.");
  return Math.round(v);
}

function finTexto(id, nombre, max = 300) {
  const t = $(id).value.trim();
  if (!t) throw new Error(`Escribe ${nombre}.`);
  if (t.length > max) throw new Error(`${nombre} es muy largo (máx. ${max}).`);
  return t;
}

async function finGuardar(tabla, registro, formId) {
  const { error } = await sb.from(tabla).insert(registro);
  if (error) { console.error(error); toast("No se pudo guardar: " + error.message, true); return; }
  toast("Guardado.");
  $(formId).querySelectorAll("input:not([type=date]), textarea").forEach((i) => { if (i.type === "checkbox") i.checked = false; else i.value = ""; });
  $(formId).style.display = "none";
  await cargarFinanzas();
}

$("finBtnGasto").addEventListener("click", () => finAbrirForm("Gasto"));
$("finBtnPago").addEventListener("click", () => finAbrirForm("Pago"));
$("finBtnExtra").addEventListener("click", () => finAbrirForm("Extra"));

$("finGuardarGasto").addEventListener("click", async () => {
  try {
    await finGuardar("fin_gastos", {
      fecha: $("finGastoFecha").value || finHoy(),
      tipo: $("finGastoTipo").value,
      categoria: $("finGastoTipo").value,
      proveedor: $("finGastoProveedor").value.trim() || null,
      descripcion: finTexto("finGastoDescripcion", "qué se pagó"),
      valor: finValor("finGastoValor"),
      cliente_id: $("finGastoCliente").value || null,
      pagado: true,
      fecha_pago: $("finGastoFecha").value || finHoy(),
    }, "finFormGasto");
  } catch (e) { toast(e.message, true); }
});

$("finGuardarPago").addEventListener("click", async () => {
  try {
    await finGuardar("fin_pagos_propietario", {
      fecha: $("finPagoFecha").value || finHoy(),
      valor: finValor("finPagoValor"),
      concepto: $("finPagoConcepto").value.trim() || "Pago a Arrow (utilidad del periodo)",
      periodo: `${finMes}-01`,
    }, "finFormPago");
  } catch (e) { toast(e.message, true); }
});

$("finGuardarExtra").addEventListener("click", async () => {
  try {
    const costo = Number($("finExtraCosto").value || 0);
    if (!Number.isFinite(costo) || costo < 0) throw new Error("El costo no puede ser negativo.");
    const cantidad = Number($("finExtraCantidad").value || 1);
    if (!Number.isFinite(cantidad) || cantidad <= 0) throw new Error("La cantidad debe ser mayor a 0.");
    await finGuardar("fin_cargos", {
      cliente_id: $("finExtraCliente").value,
      fecha: $("finExtraFecha").value || finHoy(),
      descripcion: finTexto("finExtraDescripcion", "la descripción").toUpperCase(),
      cantidad,
      valor_unitario: finValor("finExtraValor"),
      costo_unitario: Math.round(costo),
      proveedor: $("finExtraProveedor").value.trim() || null,
      factura_aparte: $("finExtraAparte").checked,
    }, "finFormExtra");
  } catch (e) { toast(e.message, true); }
});

// ---------- Acciones en tablas ----------

$("view-finanzas").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.finRegistrarPago) {
    finAbrirPagoRecibido(b.dataset.finRegistrarPago);
  } else if (b.dataset.finBorrar) {
    const tabla = b.dataset.finTabla;
    if (!["fin_gastos", "fin_pagos_propietario"].includes(tabla)) return;
    if (!window.confirm("¿Borrar este movimiento?")) return;
    const { error } = await sb.from(tabla).delete().eq("id", b.dataset.finBorrar);
    if (error) return toast("No se pudo borrar: " + error.message, true);
    toast("Borrado.");
    cargarFinanzas();
  } else if (b.dataset.finCobrarRp) {
    await finCobrarRepuesto(b.dataset.finCobrarRp);
  } else if (b.dataset.finCobrarRep) {
    await finCobrarReporte(b.dataset.finCobrarRep);
  } else if (b.dataset.finNocobrarRep) {
    if (!window.confirm("¿Marcar este trabajo como 'No se cobra'?")) return;
    const { error } = await sb.from("reportes_trabajo").update({ cobro: "sin_cobro" }).eq("id", b.dataset.finNocobrarRep);
    if (error) return toast("No se pudo marcar: " + error.message, true);
    cargarFinanzas();
  } else if (b.dataset.finAnularExtra) {
    if (!window.confirm("¿Quitar este extra? No se va a facturar.")) return;
    const { error } = await sb.from("fin_cargos").update({ estado: "anulado" }).eq("id", b.dataset.finAnularExtra);
    if (error) return toast("No se pudo quitar: " + error.message, true);
    cargarFinanzas();
  }
});

$("finMes").addEventListener("change", () => {
  finMes = $("finMes").value || finHoy().slice(0, 7);
  cargarFinanzas();
});

// Carga al entrar a la pestaña
document.querySelector('.nav-btn[data-view="finanzas"]').addEventListener("click", () => cargarFinanzas());

// Al cerrar sesión: borrar de la pantalla todo lo de plata y volver al Dashboard
window.finReset = function () {
  finClientes = [];
  finCargado = false;
  finMes = null;
  $("navFinanzas").style.display = "none";
  $("view-finanzas").querySelectorAll("tbody").forEach((tb) => { tb.innerHTML = ""; });
  $("view-finanzas").querySelectorAll(".stat-value").forEach((s) => { s.textContent = "$0"; });
  if ($("view-finanzas").classList.contains("active")) {
    $("view-finanzas").classList.remove("active");
    $("view-dashboard").classList.add("active");
    document.querySelectorAll(".nav-btn[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === "dashboard"));
  }
};

// ============================================================
// CLIENTE NUEVO — con el NIT basta para arrancar: si ya existe en
// Siigo se traen sus datos; si no, se crea allá. Todo lo hace la
// función siigo-facturar (solo el dueño); aquí solo se llena el form.
// ============================================================
const CN_CIUDADES = [
  ["05615", "Rionegro"], ["05001", "Medellín"], ["05266", "Envigado"], ["05631", "Sabaneta"], ["05360", "Itagüí"],
  ["05088", "Bello"], ["05318", "Guarne"], ["05440", "Marinilla"], ["05376", "La Ceja"], ["05148", "El Carmen de Viboral"],
  ["05607", "El Retiro"], ["05321", "Guatapé"], ["05541", "El Peñol"], ["05380", "La Estrella"], ["05129", "Caldas"],
  ["05674", "San Vicente"], ["05697", "El Santuario"], ["11001", "Bogotá"], ["76001", "Cali"], ["08001", "Barranquilla"],
  ["13001", "Cartagena"], ["66001", "Pereira"], ["17001", "Manizales"], ["68001", "Bucaramanga"],
];
let cnTipo = "empresa";
let cnDespues = null; // qué hacer al crear (p. ej. elegirlo en la factura)

function cnTipoPoner(tipo) {
  cnTipo = tipo;
  document.querySelectorAll("[data-cn-tipo]").forEach((b) => {
    const on = b.dataset.cnTipo === tipo;
    b.classList.toggle("activo", on); b.setAttribute("aria-checked", on ? "true" : "false");
  });
  $("cnBoxEmpresa").style.display = tipo === "empresa" ? "block" : "none";
  $("cnBoxPersona").style.display = tipo === "persona" ? "grid" : "none";
}

function cnAbrir(despues) {
  cnDespues = despues || null;
  ["cnNit", "cnRazon", "cnNombres", "cnApellidos", "cnCorreo", "cnTelefono", "cnDireccion", "cnContacto", "cnValor"].forEach((id) => { $(id).value = ""; });
  $("cnCiudad").innerHTML = CN_CIUDADES.map(([c, n]) => `<option value="${c}">${n}</option>`).join("");
  $("cnCiudad").value = "05615";
  $("cnFijo").checked = false; $("cnFijoBox").style.display = "none";
  $("cnDatos").style.display = "none"; $("cnEstado").innerHTML = ""; $("cnError").textContent = "";
  $("cnGuardar").disabled = true; $("cnGuardar").textContent = "Crear cliente";
  cnTipoPoner("empresa");
  $("cnDialog").showModal();
  $("cnNit").focus();
}

async function cnBuscar() {
  const nit = $("cnNit").value.replace(/\D/g, "");
  $("cnNit").value = nit;
  $("cnError").textContent = "";
  if (nit.length < 5) { $("cnError").textContent = "Escribe el NIT o la cédula (solo números)."; return; }
  $("cnBuscar").disabled = true;
  $("cnEstado").innerHTML = `<span class="sub">Buscando en la app y en Siigo…</span>`;
  const { data, error } = await sb.functions.invoke("siigo-facturar", { body: { accion: "buscar_cliente", nit } });
  $("cnBuscar").disabled = false;
  if (error || data?.error) { $("cnEstado").innerHTML = ""; $("cnError").textContent = "No se pudo buscar: " + (data?.error || error.message); return; }

  if (data.ya_existe) {
    $("cnDatos").style.display = "none"; $("cnGuardar").disabled = true;
    $("cnEstado").innerHTML = `<div class="cn-aviso cn-ok">✓ <strong>${finEsc(data.nombre)}</strong> ya está en la app.${cnDespues ? ` <button type="button" class="btn-secondary" id="cnUsarExistente" data-id="${finEsc(data.cliente_id)}">Usar este</button>` : ""}</div>`;
    return;
  }
  // Nueve dígitos suele ser NIT de empresa; diez, cédula.
  cnTipoPoner(data.siigo?.tipo_persona || (nit.length === 9 && /^[89]/.test(nit) ? "empresa" : "persona"));
  $("cnDatos").style.display = "block";
  $("cnGuardar").disabled = false;
  if (data.en_siigo && data.siigo) {
    const s = data.siigo;
    if (cnTipo === "empresa") $("cnRazon").value = s.nombre;
    else { const p = s.nombre.split(" "); $("cnNombres").value = p.slice(0, Math.ceil(p.length / 2)).join(" "); $("cnApellidos").value = p.slice(Math.ceil(p.length / 2)).join(" "); }
    $("cnCorreo").value = s.correo || ""; $("cnTelefono").value = s.telefono || ""; $("cnDireccion").value = s.direccion || ""; $("cnContacto").value = s.contacto || "";
    if (s.ciudad_codigo && CN_CIUDADES.some(([c]) => c === s.ciudad_codigo)) $("cnCiudad").value = s.ciudad_codigo;
    $("cnEstado").innerHTML = `<div class="cn-aviso cn-ok">✓ Ya existe en Siigo como <strong>${finEsc(s.nombre)}</strong>. Revisa el correo de facturación y listo.</div>`;
    $("cnGuardar").textContent = "Agregar a la app";
    $("cnCorreo").focus();
  } else {
    $("cnEstado").innerHTML = `<div class="cn-aviso">No está en Siigo: lo creo allá con estos datos.${cnTipo === "empresa" ? ` <span class="sub">NIT ${finEsc(nit)}-${finEsc(data.dv)}</span>` : ""}</div>`;
    $("cnGuardar").textContent = "Crear en Siigo y en la app";
    (cnTipo === "empresa" ? $("cnRazon") : $("cnNombres")).focus();
  }
}

async function cnGuardar() {
  const correo = $("cnCorreo").value.trim();
  const err = (t) => { $("cnError").textContent = t; };
  if (cnTipo === "empresa" && $("cnRazon").value.trim().length < 3) return err("Escribe la razón social.");
  if (cnTipo === "persona" && ($("cnNombres").value.trim().length < 2 || $("cnApellidos").value.trim().length < 2)) return err("Escribe nombres y apellidos.");
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(correo)) return err("El correo de facturación no se ve bien.");
  if ($("cnDireccion").value.trim().length < 5) return err("Escribe la dirección: Siigo la pide.");
  const fijo = $("cnFijo").checked;
  const valor = Math.round(Number($("cnValor").value || 0));
  if (fijo && !(valor > 0)) return err("Escribe el valor mensual del contrato.");
  err("");
  const b = $("cnGuardar"); const txt = b.textContent;
  b.disabled = true; b.textContent = "Creando…";
  const { data, error } = await sb.functions.invoke("siigo-facturar", { body: {
    accion: "crear_cliente", tipo_persona: cnTipo, nit: $("cnNit").value,
    razon_social: $("cnRazon").value, nombres: $("cnNombres").value, apellidos: $("cnApellidos").value,
    correo, telefono: $("cnTelefono").value, direccion: $("cnDireccion").value, ciudad_codigo: $("cnCiudad").value,
    contacto: $("cnContacto").value, contrato_fijo: fijo, valor_mensual: fijo ? valor : 0,
  } });
  b.textContent = txt;
  if (error || data?.error) { b.disabled = false; return err("No se pudo crear: " + (data?.error || error.message)); }
  $("cnDialog").close();
  toast(data.creado_en_siigo ? `Cliente creado en Siigo y en la app: ${data.nombre}` : `Cliente agregado: ${data.nombre}`);
  await cnDespuesDeCrear(data.cliente_id);
}

async function cnDespuesDeCrear(clienteId) {
  // Que todas las listas lo vean
  ffClientes = []; finClientes = [];
  if (typeof cargarFinanzas === "function") cargarFinanzas();
  if (cnDespues === "factura") {
    await ffCargarClientes();
    $("ffCliente").innerHTML = `<option value="">Selecciona…</option>` + ffClientes.map((c) => `<option value="${finEsc(c.id)}">${finEsc(c.nombre_siigo)}</option>`).join("");
    $("ffCliente").value = clienteId;
    $("ffCliente").dispatchEvent(new Event("change"));
    const primera = $("ffLineas").querySelector(".ff-desc");
    if (primera) primera.focus();
  }
}

$("ffClienteNuevo").addEventListener("click", () => cnAbrir("factura"));
$("ffBtnCliente").addEventListener("click", async () => {
  // Desde el botón grande: crear y dejar la factura lista para llenar
  await ffAbrirNueva();
  cnAbrir("factura");
});
$("cnBuscar").addEventListener("click", cnBuscar);
$("cnNit").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); cnBuscar(); } });
$("cnGuardar").addEventListener("click", cnGuardar);
$("cnCancelar").addEventListener("click", () => $("cnDialog").close());
$("cnFijo").addEventListener("change", () => { $("cnFijoBox").style.display = $("cnFijo").checked ? "block" : "none"; });
$("cnDialog").addEventListener("click", (e) => {
  const t = e.target.closest("[data-cn-tipo]");
  if (t) { cnTipoPoner(t.dataset.cnTipo); return; }
  const usar = e.target.closest("#cnUsarExistente");
  if (usar) { $("cnDialog").close(); cnDespuesDeCrear(usar.dataset.id); }
});

// ============================================================
// PREPARADAS (por Jarvis o dejadas a medias): facturas sueltas en
// estado "borrador". Arrow las revisa y las emite con un clic; Jarvis
// nunca emite.
// ============================================================
async function ffPintarPreparadas() {
  const caja = $("ffPreparadas");
  const [{ data: bors }, { data: lineas }] = await Promise.all([
    sb.from("fin_borradores_resumen").select("*").eq("tipo", "suelta").eq("estado", "borrador").order("cliente"),
    sb.from("fin_borrador_lineas").select("borrador_id, descripcion, cantidad, valor_unitario, fin_borradores!inner(tipo, estado)").eq("fin_borradores.tipo", "suelta").eq("fin_borradores.estado", "borrador"),
  ]);
  const lista = bors || [];
  if (!lista.length) { caja.style.display = "none"; caja.innerHTML = ""; return; }
  const porB = new Map();
  (lineas || []).forEach((l) => { if (!porB.has(l.borrador_id)) porB.set(l.borrador_id, []); porB.get(l.borrador_id).push(l); });
  caja.style.display = "block";
  caja.innerHTML = `<div class="ff-prep-titulo"><strong>Listas para revisar</strong> <span class="sub">(${lista.length}) · preparadas y sin emitir</span></div>` +
    lista.map((b) => `<div class="ff-mes-fila ff-prep" data-prep="${finEsc(b.id)}">
      <span aria-hidden="true">🧾</span>
      <div><strong>${finEsc(b.cliente)}</strong>
        ${(porB.get(b.id) || []).map((l) => `<span class="sub">${finEsc(l.descripcion)} · ${finPeso(l.cantidad * l.valor_unitario)}</span>`).join("")}
        <span class="sub">📧 ${finEsc(b.correo_facturacion || "sin correo")}${b.notas ? ` · ${finEsc(b.notas)}` : ""}</span>
        ${b.error ? `<span class="sub" style="color:var(--danger);">⚠️ ${finEsc(b.error)}</span>` : ""}
      </div>
      <div class="ff-prep-acc"><strong>${finPeso(b.total)}</strong>
        <button class="btn-primary" type="button" data-prep-emitir="${finEsc(b.id)}" ${finSiigoListo() ? "" : "disabled"}>Emitir</button>
        <button class="icon-btn danger" type="button" data-prep-descartar="${finEsc(b.id)}">Descartar</button>
      </div>
    </div>`).join("");
}

$("ffPreparadas").addEventListener("click", async (e) => {
  const em = e.target.closest("[data-prep-emitir]");
  const de = e.target.closest("[data-prep-descartar]");
  if (!em && !de) return;
  const id = (em || de).dataset[em ? "prepEmitir" : "prepDescartar"];
  if (de) {
    if (!confirm("¿Descartar esta factura preparada? No se emite nada.")) return;
    await sb.from("fin_borradores").update({ estado: "descartado" }).eq("id", id).eq("estado", "borrador");
    toast("Descartada.");
    return ffPintarPreparadas();
  }
  const total = em.closest(".ff-prep").querySelector(".ff-prep-acc strong").textContent;
  const cliente = em.closest(".ff-prep").querySelector("strong").textContent;
  if (!confirm(`¿Emitir ya la factura electrónica de ${cliente} por ${total}? Sale a la DIAN y al correo del cliente.`)) return;
  em.disabled = true; em.textContent = "Emitiendo…";
  const { error: ea } = await sb.from("fin_borradores").update({ estado: "aprobado", aprobado_en: new Date().toISOString() }).eq("id", id).eq("estado", "borrador");
  if (ea) { toast("No se pudo aprobar: " + ea.message, true); em.disabled = false; em.textContent = "Emitir"; return; }
  const r = await ffEmitir(id);
  if (!r.ok) {
    await sb.from("fin_borradores").update({ estado: "borrador" }).eq("id", id).eq("estado", "aprobado");
    toast("No se emitió: " + r.error, true);
  } else {
    toast(`Emitida ${r.numero} · DIAN ${r.dian || "en proceso"} · correo ${r.correo}`);
    if (typeof cargarFinanzas === "function") cargarFinanzas();
  }
  ffPintarPreparadas();
});
