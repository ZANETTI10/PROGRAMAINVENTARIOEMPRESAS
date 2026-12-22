# ============================================================
# Helpdesk TI - admin-local.ps1
# ------------------------------------------------------------
# Crea en este equipo el usuario "Admin" (administrador local) con una
# clave al azar, DISTINTA en cada equipo, y la guarda cifrada en
# Helpdesk TI (Inventario -> el equipo -> "ver").
#
# Este archivo es publico y no trae ninguna clave: se inventa en el
# momento, en el equipo, y no queda escrita en ningun archivo ni log.
#
#  - Si ya existe un usuario "Admin", no lo toca.
#  - No corre en controladores de dominio (alli seria administrador de
#    toda la red, no de un equipo).
#  - Orden: se crea APAGADO, se guarda la clave en Helpdesk y solo si
#    quedo guardada se prende. Si algo falla se borra: nunca queda un
#    administrador con una clave que nadie sabe.
#
# No se instala: lo corre comandos.ps1 desde memoria, y solo cuando la
# app lo pide para este equipo. $Enviar es la funcion que habla con la app.
# ============================================================
param([scriptblock]$Enviar, [string]$Usuario = "Admin")

function Nueva-Clave {
  # Cuatro grupos tipo "Kd7m": facil de leer y digitar (sin O/0, l/1/I).
  $may = "ABCDEFGHJKLMNPQRSTUVWXYZ"; $min = "abcdefghijkmnpqrstuvwxyz"; $num = "23456789"
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $b = New-Object byte[] 1
  $sacar = {
    param($letras)
    $tope = 256 - (256 % $letras.Length)
    do { $rng.GetBytes($b) } while ($b[0] -ge $tope)
    $letras[$b[0] % $letras.Length]
  }
  $grupos = 1..4 | ForEach-Object { "$(& $sacar $may)$(& $sacar $min)$(& $sacar $num)$(& $sacar $min)" }
  return ($grupos -join "-")
}

$rol = (Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop).DomainRole
if ($null -eq $rol -or [int]$rol -ge 4) { return "Controlador de dominio: no se crea el usuario." }
if (-not (Get-Command New-LocalUser -ErrorAction SilentlyContinue)) { return "Este Windows no permite crear el usuario de esta forma." }
if (Get-LocalUser -ErrorAction Stop | Where-Object { $_.Name -eq $Usuario }) { return "Ya existia un usuario $Usuario`: no se toco." }

$creado = $false
# $true apenas se manda: aunque la respuesta se pierda, la app pudo haberla guardado.
$enviado = $false
try {
  $clave = Nueva-Clave
  $segura = ConvertTo-SecureString $clave -AsPlainText -Force
  New-LocalUser -Name $Usuario -Password $segura -Disabled -PasswordNeverExpires -AccountNeverExpires -FullName "Soporte TI" -Description "Soporte TI. No borrar." -ErrorAction Stop | Out-Null
  $creado = $true
  $enviado = $true
  $r = & $Enviar @{ estado = "creado"; usuario = $Usuario; clave = $clave }
  if (-not $r -or $r.guardado -ne $true) { throw "Helpdesk no confirmo que la clave quedo guardada." }
  Add-LocalGroupMember -SID "S-1-5-32-544" -Member $Usuario -ErrorAction Stop
  Enable-LocalUser -Name $Usuario -ErrorAction Stop
  return "Usuario $Usuario creado como administrador. La clave quedo en Helpdesk."
} catch {
  $motivo = "$($_.Exception.Message)"
  if ($creado) { try { Remove-LocalUser -Name $Usuario -ErrorAction Stop } catch { try { Disable-LocalUser -Name $Usuario } catch {} } }
  try { & $Enviar @{ estado = "error"; revertir = $enviado; detalle = $motivo } | Out-Null } catch {}
  return "No se creo el usuario $Usuario`: $motivo"
} finally {
  $clave = $null; $segura = $null
}
