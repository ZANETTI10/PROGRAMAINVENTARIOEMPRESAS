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
    .select("numero, fecha, total, pagada, correo_enviado_a, fin_clientes(nombre_siigo)")
    .gte("fecha", desde).lt("fecha", hasta).order("numero");
  const filas = data || [];
  $("finTablaFacturas").innerHTML = filas.map((f) => `<tr>
      <td>${finEsc(f.numero)}</td>
      <td>${finEsc(f.fin_clientes?.nombre_siigo)}</td>
      <td style="text-align:right;">${finPeso(f.total)}</td>
      <td>${f.pagada ? '<span class="pill pill-ok">Pagada</span>' : '<span class="pill">Por cobrar</span>'}</td>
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
async function finCargarBorradores() {
  const mes = `${finMes}-01`;
  const [{ data: res }, { data: lineas }] = await Promise.all([
    sb.from("fin_borradores_resumen").select("*").eq("mes_servicio", mes).neq("estado", "descartado").order("cliente"),
    sb.from("fin_borrador_lineas").select("id, borrador_id, descripcion, cantidad, valor_unitario, es_base, fin_borradores!inner(mes_servicio)").eq("fin_borradores.mes_servicio", mes),
  ]);
  const borradores = res || [];
  const porBorrador = new Map();
  (lineas || []).forEach((l) => { if (!porBorrador.has(l.borrador_id)) porBorrador.set(l.borrador_id, []); porBorrador.get(l.borrador_id).push(l); });
  const total = borradores.reduce((t, b) => t + Number(b.total), 0);
  const aprobados = borradores.filter((b) => b.estado === "aprobado").length;
  $("finBorradoresResumen").textContent = borradores.length
    ? `${borradores.length} factura${borradores.length === 1 ? "" : "s"} por ${finPeso(total)} · ${aprobados} aprobada${aprobados === 1 ? "" : "s"}`
    : "Todavía no hay borradores para este mes. Toca \"Preparar borradores del mes\".";
  $("finBorradores").innerHTML = borradores.map((b) => {
    const ls = (porBorrador.get(b.id) || []).sort((x, y) => (y.es_base - x.es_base));
    const editable = b.estado === "borrador";
    return `<div class="fin-bor ${b.estado === "aprobado" ? "fb-aprobado" : ""}">
      <div class="fin-bor-top">
        <div><strong>${finEsc(b.cliente)}</strong> <span class="sub">NIT ${finEsc(b.nit)} · se envía a ${finEsc(b.correo_facturacion || "—")}</span></div>
        <div style="display:flex; gap:8px; align-items:center;">
          <strong style="font-size:1.05rem;">${finPeso(b.total)}</strong>
          ${editable
            ? `<button class="icon-btn" data-fin-bor-aprobar="${finEsc(b.id)}" type="button">✓ Aprobar</button><button class="icon-btn danger" data-fin-bor-descartar="${finEsc(b.id)}" type="button">Descartar</button>`
            : b.estado === "aprobado" ? `<span class="pill pill-ok">Aprobada</span><button class="icon-btn" data-fin-bor-reabrir="${finEsc(b.id)}" type="button">Cambiar</button>` : `<span class="pill">${finEsc(b.estado)}</span>`}
        </div>
      </div>
      <table><tbody>${ls.map((l) => `<tr>
        <td style="white-space:normal;">${finEsc(l.descripcion)}${Number(l.cantidad) !== 1 ? ` ×${finEsc(l.cantidad)}` : ""}</td>
        <td style="text-align:right; width:170px;">${editable && l.es_base
          ? `<input class="fb-valor" type="number" min="1" step="1000" inputmode="numeric" value="${finEsc(Math.round(l.valor_unitario))}" data-fin-bor-valor="${finEsc(l.id)}" title="Cambia el valor y sal del campo para guardar" />`
          : finPeso(l.cantidad * l.valor_unitario)}</td>
        <td style="width:40px;">${editable && !l.es_base ? `<button class="icon-btn danger" data-fin-bor-quitar="${finEsc(l.id)}" type="button" title="Quitar de esta factura (vuelve a extras pendientes)">✕</button>` : ""}</td>
      </tr>`).join("")}</tbody></table>
    </div>`;
  }).join("");
}

$("finBtnPrepararBorradores").addEventListener("click", async () => {
  const b = $("finBtnPrepararBorradores");
  b.disabled = true;
  const { data, error } = await sb.rpc("fin_preparar_borradores", { p_mes: `${finMes}-01` });
  b.disabled = false;
  if (error) return toast("No se pudieron preparar: " + error.message, true);
  toast(data ? `Listo: ${data} borrador${data === 1 ? "" : "es"} nuevo${data === 1 ? "" : "s"} (y extras agregados).` : "Ya estaban preparados; se agregaron los extras nuevos si había.");
  finCargarBorradores();
});

$("finBorradores").addEventListener("change", async (e) => {
  const inp = e.target.closest("[data-fin-bor-valor]");
  if (!inp) return;
  const v = Math.round(Number(inp.value));
  if (!Number.isFinite(v) || v <= 0) { toast("El valor debe ser mayor a 0.", true); finCargarBorradores(); return; }
  const { error } = await sb.from("fin_borrador_lineas").update({ valor_unitario: v }).eq("id", inp.dataset.finBorValor);
  if (error) return toast("No se pudo guardar: " + error.message, true);
  toast("Valor actualizado.");
  finCargarBorradores();
});

$("finBorradores").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  let error = null;
  if (b.dataset.finBorAprobar) {
    ({ error } = await sb.from("fin_borradores").update({ estado: "aprobado", aprobado_en: new Date().toISOString() }).eq("id", b.dataset.finBorAprobar).eq("estado", "borrador"));
    if (!error) toast("Aprobada: queda lista para emitir.");
  } else if (b.dataset.finBorReabrir) {
    ({ error } = await sb.from("fin_borradores").update({ estado: "borrador", aprobado_en: null }).eq("id", b.dataset.finBorReabrir).eq("estado", "aprobado"));
  } else if (b.dataset.finBorDescartar) {
    if (!window.confirm("¿Descartar este borrador? Sus extras vuelven a quedar pendientes.")) return;
    await sb.from("fin_borrador_lineas").delete().eq("borrador_id", b.dataset.finBorDescartar).eq("es_base", false);
    ({ error } = await sb.from("fin_borradores").update({ estado: "descartado" }).eq("id", b.dataset.finBorDescartar));
  } else if (b.dataset.finBorQuitar) {
    ({ error } = await sb.from("fin_borrador_lineas").delete().eq("id", b.dataset.finBorQuitar).eq("es_base", false));
  } else return;
  if (error) return toast("No se pudo: " + error.message, true);
  finCargarBorradores();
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
