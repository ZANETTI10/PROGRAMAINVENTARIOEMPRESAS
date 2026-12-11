// ============================================================
// Helpdesk TI — Mis pendientes (SOLO EL DUEÑO)
// Cuaderno privado de Arrow. La tabla mis_pendientes tiene RLS
// fin_es_dueno(): ningún otro usuario la puede leer ni escribir.
// ============================================================

let mpCache = [];

function mpHoy() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

function mpFechaTxt(f) {
  if (!f) return "";
  const hoy = mpHoy();
  if (f === hoy) return "hoy";
  const man = new Date(Date.now() + 864e5); man.setMinutes(man.getMinutes() - man.getTimezoneOffset());
  if (f === man.toISOString().slice(0, 10)) return "mañana";
  const d = new Date(f + "T12:00:00");
  return d.toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short" });
}

async function cargarMisPendientes() {
  if (window.finEsDueno !== true) return;
  const { data, error } = await sb.from("mis_pendientes").select("*").order("fecha_limite", { ascending: true, nullsFirst: false }).order("creado_en", { ascending: false }).limit(500);
  if (error) { toast("No se pudieron cargar tus pendientes: " + error.message, true); return; }
  mpCache = data || [];
  pintarMisPendientes();
}

function mpItemHtml(p) {
  const vencido = p.estado === "pendiente" && p.fecha_limite && p.fecha_limite < mpHoy();
  const meta = [
    p.fecha_limite ? (vencido ? `⏰ vencido (${escapeHtml(mpFechaTxt(p.fecha_limite))})` : `📅 ${escapeHtml(mpFechaTxt(p.fecha_limite))}`) : "",
    p.quien === "claude" ? "🤖 lo hace Claude" : "",
    p.prioridad === "alta" ? "🔴 urgente" : p.prioridad === "baja" ? "cuando se pueda" : "",
  ].filter(Boolean).join(" · ");
  return `
    <div class="mp-item ${p.prioridad === "alta" && p.estado === "pendiente" ? "mp-alta" : ""} ${p.estado === "hecho" ? "mp-hecho" : ""}">
      <input type="checkbox" data-mp-check="${escapeAttr(p.id)}" ${p.estado === "hecho" ? "checked" : ""} title="Marcar como hecho" />
      <div class="mp-texto">${escapeHtml(p.texto)}
        ${meta ? `<div class="mp-meta">${meta}</div>` : ""}
        ${p.detalle ? `<div class="mp-meta">${escapeHtml(p.detalle)}</div>` : ""}
        ${p.resultado ? `<div class="mp-meta" style="color:var(--ok);">✓ ${escapeHtml(p.resultado)}</div>` : ""}
      </div>
      <button class="icon-btn danger" type="button" data-mp-borrar="${escapeAttr(p.id)}" title="Borrar">✕</button>
    </div>`;
}

function pintarMisPendientes() {
  const hoy = mpHoy();
  const pend = mpCache.filter((p) => p.estado === "pendiente");
  const grupos = [
    ["Vencidos y de hoy", pend.filter((p) => p.fecha_limite && p.fecha_limite <= hoy)],
    ["Urgentes sin fecha", pend.filter((p) => !p.fecha_limite && p.prioridad === "alta")],
    ["Próximos", pend.filter((p) => p.fecha_limite && p.fecha_limite > hoy)],
    ["Sin fecha", pend.filter((p) => !p.fecha_limite && p.prioridad !== "alta")],
  ];
  const html = grupos.filter(([, l]) => l.length).map(([t, l]) => `<div class="mp-grupo">${t} (${l.length})</div>${l.map(mpItemHtml).join("")}`).join("");
  $("mpLista").innerHTML = html || `<p class="empty-state" style="padding:24px 0;">Nada pendiente. 🎉</p>`;
  const hechos = mpCache.filter((p) => p.estado === "hecho").slice(0, 50);
  $("mpHechosN").textContent = hechos.length ? `(${hechos.length})` : "";
  $("mpHechos").innerHTML = hechos.map(mpItemHtml).join("") || `<p class="sub">Todavía nada.</p>`;
  const nav = document.querySelector("#navMisPend span");
  const vencidos = pend.filter((p) => p.fecha_limite && p.fecha_limite <= hoy).length;
  if (nav) nav.textContent = vencidos ? `Mis pendientes (${vencidos})` : "Mis pendientes";
}

$("mpAgregar").addEventListener("click", async () => {
  const texto = $("mpTexto").value.trim();
  if (!texto) { toast("Escribe qué hay que hacer.", true); $("mpTexto").focus(); return; }
  if (texto.length > 500) { toast("Muy largo (máx. 500).", true); return; }
  const fila = {
    texto,
    fecha_limite: $("mpFecha").value || null,
    quien: $("mpQuien").value === "claude" ? "claude" : "arrow",
    prioridad: ["alta", "normal", "baja"].includes($("mpPrioridad").value) ? $("mpPrioridad").value : "normal",
  };
  $("mpAgregar").disabled = true;
  const { error } = await sb.from("mis_pendientes").insert(fila);
  $("mpAgregar").disabled = false;
  if (error) { toast("No se pudo anotar: " + error.message, true); return; }
  $("mpTexto").value = ""; $("mpFecha").value = ""; $("mpPrioridad").value = "normal";
  toast("Anotado.");
  cargarMisPendientes();
});
$("mpTexto").addEventListener("keydown", (e) => { if (e.key === "Enter") $("mpAgregar").click(); });

$("view-mispendientes").addEventListener("change", async (e) => {
  const chk = e.target.closest("[data-mp-check]");
  if (!chk) return;
  const hecho = chk.checked;
  const { error } = await sb.from("mis_pendientes").update({ estado: hecho ? "hecho" : "pendiente", hecho_en: hecho ? new Date().toISOString() : null }).eq("id", chk.dataset.mpCheck);
  if (error) { chk.checked = !hecho; toast("No se pudo guardar: " + error.message, true); return; }
  cargarMisPendientes();
});

$("view-mispendientes").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-mp-borrar]");
  if (!b) return;
  if (!window.confirm("¿Borrar este pendiente?")) return;
  const { error } = await sb.from("mis_pendientes").delete().eq("id", b.dataset.mpBorrar);
  if (error) { toast("No se pudo borrar: " + error.message, true); return; }
  cargarMisPendientes();
});

document.querySelector('.nav-btn[data-view="mispendientes"]').addEventListener("click", cargarMisPendientes);

// Al cerrar sesión, borrar de la pantalla el cuaderno privado.
(function () {
  const resetAnterior = window.finReset;
  window.finReset = function () {
    if (typeof resetAnterior === "function") resetAnterior();
    mpCache = [];
    $("mpLista").innerHTML = "";
    $("mpHechos").innerHTML = "";
    $("navMisPend").style.display = "none";
  };
})();
