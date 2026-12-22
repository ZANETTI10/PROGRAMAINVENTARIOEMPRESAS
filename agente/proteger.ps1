# ============================================================
# Helpdesk TI - proteger.ps1
# ------------------------------------------------------------
# Cierra la carpeta del agente (C:\ProgramData\HelpdeskTI) para que un
# usuario normal del equipo no pueda cambiar los scripts, que corren
# como SYSTEM. No borra ni cambia ningun dato: solo permisos.
#
#  - SYSTEM y Administradores: control total.
#  - Usuarios normales: solo leer.
#  - Unica excepcion: los archivos donde preguntar-responsable.ps1
#    anota quien usa el equipo, que el usuario si puede escribir.
#
# No se instala: comandos.ps1 e instalar.ps1 lo corren desde memoria.
# Se puede correr las veces que sea. Devuelve $true si quedo bien.
# ============================================================
param([string]$Carpeta = "$env:ProgramData\HelpdeskTI")

function Solo-Lectura($ruta) {
  # Nadie distinto de SYSTEM o Administradores puede escribir, borrar,
  # cambiar permisos ni ser el dueno.
  $deConfianza = @("S-1-5-18", "S-1-5-32-544")
  $acl = Get-Acl -LiteralPath $ruta -ErrorAction Stop
  if ($deConfianza -notcontains $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value) { return $false }
  $peligro = 0x2 -bor 0x4 -bor 0x40 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x10000000 -bor 0x40000000
  foreach ($r in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
    if ("$($r.AccessControlType)" -ne "Allow") { continue }
    if ($deConfianza -contains $r.IdentityReference.Value) { continue }
    if (([int]$r.FileSystemRights -band $peligro) -ne 0) { return $false }
  }
  return $true
}

function Todo-Protegido {
  if (-not (Get-Acl -LiteralPath $Carpeta -ErrorAction Stop).AreAccessRulesProtected) { return $false }
  if (-not (Solo-Lectura $Carpeta)) { return $false }
  foreach ($a in Get-ChildItem -LiteralPath $Carpeta -Force -File | Where-Object { $_.Extension -eq ".ps1" -or $_.Name -eq "token.txt" }) {
    if (-not (Solo-Lectura $a.FullName)) { return $false }
  }
  return $true
}

$delUsuario = @("responsable.txt", "responsable_confirmado.txt", "responsable_preguntado.txt", "responsable_historial.txt", "preguntar.log")

try {
  if (-not (Todo-Protegido)) {
    # Primero la carpeta, y despues lo de adentro hereda de ella: en
    # ningun momento SYSTEM se queda sin acceso.
    $nuevo = New-Object System.Security.AccessControl.DirectorySecurity
    $nuevo.SetSecurityDescriptorSddlForm("O:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)")
    Set-Acl -LiteralPath $Carpeta -AclObject $nuevo -ErrorAction Stop
    # Archivo por archivo y sin entrar a carpetas ni accesos directos:
    # asi nadie puede desviar esto hacia otra parte del disco.
    foreach ($a in Get-ChildItem -LiteralPath $Carpeta -Force -File) {
      if ($a.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { continue }
      icacls "$($a.FullName)" /setowner "*S-1-5-32-544" /C /Q | Out-Null
      icacls "$($a.FullName)" /reset /C /Q | Out-Null
    }
  }
  foreach ($f in $delUsuario) {
    $ruta = Join-Path $Carpeta $f
    if (-not (Test-Path -LiteralPath $ruta)) { New-Item -ItemType File -Path $ruta -ErrorAction Stop | Out-Null }
    icacls "$ruta" /grant "*S-1-5-32-545:(R,W)" /C /Q | Out-Null
  }
  return (Todo-Protegido)
} catch {
  return $false
}
