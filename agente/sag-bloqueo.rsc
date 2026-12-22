# ============================================================
# SAG Shield - lista de bloqueo de redes maliciosas
# ------------------------------------------------------------
# Se instala despues de sag-monitoreo.rsc. Cada dia baja la lista (solo
# direcciones, nunca comandos) y bloquea esas redes de entrada y salida.
# Si algun dia no se puede actualizar, las direcciones caducan solas a
# los 3 dias. Para quitarlo todo:
#   /ip firewall raw remove [find comment~"SAG Shield"]
#   /system scheduler remove [find name~"helpdeskti-shield"]
# ============================================================
:do {/system scheduler remove [find name~"helpdeskti-shield"]} on-error={}
:do {/system script remove [find name="helpdeskti-shield"]} on-error={}
/system script add name="helpdeskti-shield" comment="SAG Shield: lista de bloqueo" source={:local t ""; :do {:local s [/system script get [find name="helpdeskti-respaldo"] source]; :local b ([:find $s ":local token \""] + 14); :set t [:pick $s $b [:find $s "\"" $b]]} on-error={}; :if ([:len $t] >= 10) do={:local p 1; :local np 1; :local ok 0; :while ($p <= $np) do={:local x ""; :do {:set x ([/tool fetch url="https://jkeqpwzricshyibqyose.supabase.co/functions/v1/shield-lista" http-header-field=("X-Token:" . $t . ",X-Pagina:" . $p) output=user as-value]->"data")} on-error={}; :local len [:len $x]; :if ([:pick $x 0 8] = "paginas|") do={:local a [:find $x "\n"]; :local h [:pick $x 8 $a]; :set np [:tonum [:pick $h 0 [:find $h "|"]]]; :local pos ($a + 1); :while ($pos < $len) do={:local f [:find $x "\n" $pos]; :if ([:typeof $f] = "nil") do={:set f $len}; :local d [:pick $x $pos $f]; :if ([:len $d] > 8) do={:do {/ip firewall address-list add list=sag-bloqueo address=$d timeout=3d} on-error={:do {/ip firewall address-list set [find list="sag-bloqueo" address=$d] timeout=3d} on-error={}}; :set ok ($ok + 1)}; :set pos ($f + 1)}}; :set p ($p + 1)}; :if ($ok > 0) do={:log info ("SAG Shield: lista actualizada, " . $ok . " redes")} else={:log warning "SAG Shield: no se pudo actualizar la lista"}}}
/system script run helpdeskti-shield
:if ([:len [/ip firewall raw find where comment="SAG Shield: entrada"]] = 0) do={/ip firewall raw add chain=prerouting action=drop src-address-list=sag-bloqueo comment="SAG Shield: entrada"}
:if ([:len [/ip firewall raw find where comment="SAG Shield: salida"]] = 0) do={/ip firewall raw add chain=prerouting action=drop dst-address-list=sag-bloqueo comment="SAG Shield: salida"}
/system scheduler add name="helpdeskti-shield" interval=1d start-time=04:10:00 on-event="helpdeskti-shield" comment="SAG Shield: actualizar lista"
/system scheduler add name="helpdeskti-shield-inicio" start-time=startup interval=0s on-event=":delay 90s; /system script run helpdeskti-shield" comment="SAG Shield: al encender"
:put "SAG Shield: bloqueo activo"
