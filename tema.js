// ============================================================
// Helpdesk TI — modo claro / oscuro / automático.
// Se carga en <head> para que no haya "parpadeo" al abrir.
// Guarda la preferencia en este navegador (si se puede).
// ============================================================
(function () {
  var CLAVE = "helpdesk-tema";
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function leer() {
    try { return localStorage.getItem(CLAVE) || "auto"; } catch (_e) { return "auto"; }
  }
  function guardar(v) {
    try { localStorage.setItem(CLAVE, v); } catch (_e) { /* modo privado: no se guarda */ }
  }
  function aplicar(pref) {
    var real = pref === "auto" ? (media && media.matches ? "oscuro" : "claro") : pref;
    document.documentElement.setAttribute("data-tema", real);
    document.documentElement.setAttribute("data-tema-pref", pref);
    var botones = document.querySelectorAll("[data-tema-opcion]");
    for (var i = 0; i < botones.length; i++) {
      botones[i].setAttribute("aria-pressed", botones[i].getAttribute("data-tema-opcion") === pref ? "true" : "false");
    }
  }

  aplicar(leer());
  if (media && media.addEventListener) {
    media.addEventListener("change", function () { if (leer() === "auto") aplicar("auto"); });
  }

  var ICONOS = {
    claro: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    auto: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/></svg>',
    oscuro: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  };
  var NOMBRES = { claro: "Claro", auto: "Auto", oscuro: "Oscuro" };

  function montarSelector() {
    var pie = document.querySelector(".sidebar-footer");
    if (!pie || pie.querySelector(".tema-switch")) return;
    var caja = document.createElement("div");
    caja.className = "tema-switch";
    var html = '<span>Apariencia</span><span class="ts-seg" role="group" aria-label="Apariencia">';
    ["claro", "auto", "oscuro"].forEach(function (k) {
      html += '<button type="button" data-tema-opcion="' + k + '" title="' + NOMBRES[k] + '" aria-label="' + NOMBRES[k] + '">' + ICONOS[k] + "</button>";
    });
    html += "</span>";
    caja.innerHTML = html;
    pie.insertBefore(caja, pie.firstChild);
    caja.addEventListener("click", function (e) {
      var b = e.target.closest("[data-tema-opcion]");
      if (!b) return;
      var pref = b.getAttribute("data-tema-opcion");
      guardar(pref);
      document.documentElement.classList.add("tema-cambiando");
      aplicar(pref);
      setTimeout(function () { document.documentElement.classList.remove("tema-cambiando"); }, 300);
    });
    aplicar(leer());
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", montarSelector);
  else montarSelector();
})();
