# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Arrow (Santiago Agudelo García)**, dueño de SAG Tech / Soporte TI en Rionegro, Colombia. Administra todo: clientes, técnicos, seguridad, finanzas y facturación. Uso principal: **computador en oficina** (confirmado).
- **Técnicos** (hoy Juan Fernando): registran reportes de trabajo, inventario, contraseñas y pendientes de las empresas cliente. No ven finanzas.
- Todos hablan solo español (Colombia). No son diseñadores ni contadores: necesitan pantallas que se entiendan sin explicación.

## Product Purpose
Helpdesk TI es la herramienta interna para operar un negocio de soporte TI con ~10 empresas cliente: estado de routers y servidores, inventario de equipos con agente automático, seguridad de los PCs, contraseñas cifradas, reportes de trabajo, pendientes, y (solo el dueño) finanzas y facturación electrónica en Siigo. Éxito: que Arrow sepa de un vistazo qué está bien, qué hay que hacer y cuánto gana, y que facturar sea un par de clics.

## Positioning
Hecha a la medida de cómo trabaja SAG Tech: une monitoreo real (MikroTik, agente en PCs), trabajo de campo (reportes con a quién se ayudó, repuestos) y el dinero (facturar en Siigo, cobros, retenciones) en un solo lugar.

## Operating Context
- Se abre a diario en computador; también se consulta desde el celular.
- Rutina mensual: el 10 se facturan los contratos fijos en Siigo (FV-2, transferencia, observación de renta); cierre diario a las 9 p. m. por chat con Claude.
- Clientes con contrato fijo: Arrubla, La Rufina, Volver, Q-TEC, Tropical, Gualanday, Carmel; Hotel Santiago de Arma con valor variable; clientes ocasionales sin crear empresa.

## Capabilities and Constraints
- Stack: HTML/CSS/JS estático en GitHub Pages (admin.sagtech.com.co, detrás de Cloudflare) + Supabase (RLS, Edge Functions). Sin framework ni build.
- CSP estricta: solo scripts propios; estilos inline permitidos; fuentes de Google Fonts permitidas.
- Seguridad obligatoria (12 puntos de Arrow): nada de secretos en el front, valores de dinero desde la base, RLS solo dueño en finanzas, escape de todo texto.
- Todos los IDs de elementos que usa el JS deben conservarse al rediseñar.

## Brand Commitments
- Nombre: "Helpdesk TI" de SAG Tech / Soporte TI.
- Arrow pidió explícitamente cambiar todo lo visual ("más top, tipo Apple") y ver opciones antes de elegir.

## Evidence on Hand
- Datos reales en Supabase (empresas, equipos, reportes, facturas de diciembre 2026). No inventar clientes, cifras ni testimonios.

## Product Principles
1. De un vistazo: lo primero que se ve responde "¿todo bien? ¿qué hago ahora?".
2. Pocos pasos: cada tarea frecuente (reportar, facturar, ver contraseña) en el menor número de clics.
3. Palabras simples en español, sin jerga técnica innecesaria.
4. Lo sensible protegido por defecto (finanzas solo dueño, contraseñas cifradas).
