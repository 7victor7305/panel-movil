# Icono de Panel Móvil en la bandeja del sistema (junto al reloj).
# Habla con el servidor por la salida estándar: escribe "open", "quit" o "autostart 1/0" en una línea.
# Se cierra solo si el servidor desaparece.
param(
  [string]$Icon,
  [int]$ParentPid,
  [int]$Autostart = 0,
  [int]$CanAutostart = 0,
  [int]$Hello = 0
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

# Textos con tildes escritos con códigos, para no depender de la codificación del archivo
$o = [char]0xF3
$name = "Panel M${o}vil"

function Say([string]$line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }

$tray = New-Object System.Windows.Forms.NotifyIcon
try { $tray.Icon = New-Object System.Drawing.Icon($Icon, 16, 16) } catch { $tray.Icon = [System.Drawing.SystemIcons]::Application }
$tray.Text = "$name - en marcha"

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add("Abrir $name")
$open.Font = New-Object System.Drawing.Font($open.Font, [System.Drawing.FontStyle]::Bold)
$open.add_Click({ Say 'open' })

if ($CanAutostart) {
  $auto = New-Object System.Windows.Forms.ToolStripMenuItem("Arrancar con Windows")
  $auto.CheckOnClick = $true
  $auto.Checked = [bool]$Autostart
  $auto.add_Click({ Say ("autostart " + [int]$auto.Checked) })
  [void]$menu.Items.Add($auto)
}
# Mientras un móvil ve la pantalla: aviso y opción para cortar (oculta el resto del tiempo)
$cut = New-Object System.Windows.Forms.ToolStripMenuItem("Cortar: dejar de compartir la pantalla")
$cut.Visible = $false
$cut.add_Click({ Say 'cut' })
[void]$menu.Items.Insert(0, $cut)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$quit = $menu.Items.Add("Salir (los m${o}viles dejan de funcionar)")
$quit.add_Click({ $tray.Visible = $false; Say 'quit'; [System.Windows.Forms.Application]::Exit() })

$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Say 'open' } })
$tray.Visible = $true

if ($Hello) {
  $tray.ShowBalloonTip(5000, $name, "Est${([char]0xE1)} en marcha. Lo encontrar${([char]0xE1)}s aqu${([char]0xED)}, junto al reloj.", [System.Windows.Forms.ToolTipIcon]::Info)
}

# Mensajes del servidor por la entrada estándar (sin bloquear la bandeja): "watch <móviles>" / "watch-end"
$stdin = [Console]::In
$pending = $stdin.ReadLineAsync()
$inbox = New-Object System.Windows.Forms.Timer
$inbox.Interval = 300
$inbox.add_Tick({
  while ($script:pending -ne $null -and $script:pending.IsCompleted) {
    $line = $script:pending.Result
    if ($line -eq $null) { $script:pending = $null; break }
    if ($line.StartsWith('watch ')) {
      $who = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring(6)))
      $tip = "$name - $who est${([char]0xE1)} viendo tu pantalla"
      if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 63) }
      $tray.Text = $tip
      $cut.Visible = $true
      $tray.ShowBalloonTip(6000, $name, "El m${o}vil $who est${([char]0xE1)} viendo tu pantalla. Para cortarlo: clic derecho en este icono > Cortar.", [System.Windows.Forms.ToolTipIcon]::Warning)
    } elseif ($line -eq 'watch-end') {
      $tray.Text = "$name - en marcha"
      $cut.Visible = $false
    } elseif ($line.StartsWith('control ')) {
      # Un móvil CONTROLA el ordenador: aviso y «Cortar» (que corta también la vista)
      $who = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring(8)))
      $tip = "$name - $who controla el ordenador"
      if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 63) }
      $tray.Text = $tip
      $cut.Text = "Cortar: dejar de compartir y de controlar"
      $cut.Visible = $true
      $tray.ShowBalloonTip(6000, $name, "El m${o}vil $who est${([char]0xE1)} controlando el ordenador. Para cortarlo: Ctrl+Alt+Fin, o clic derecho en este icono > Cortar.", [System.Windows.Forms.ToolTipIcon]::Warning)
    } elseif ($line -eq 'control-end') {
      $cut.Text = "Cortar: dejar de compartir la pantalla"
      if ($tray.Text -like '*controla*') { $tray.Text = "$name - en marcha"; $cut.Visible = $false }
    }
    $script:pending = $stdin.ReadLineAsync()
  }
})
$inbox.Start()

# Si el servidor se cierra (o se cae), el icono también desaparece
$watch = New-Object System.Windows.Forms.Timer
$watch.Interval = 2000
$watch.add_Tick({
  try { [void][System.Diagnostics.Process]::GetProcessById($ParentPid) }
  catch { $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() }
})
$watch.Start()

[System.Windows.Forms.Application]::Run()
$tray.Dispose()
