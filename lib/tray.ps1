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
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$quit = $menu.Items.Add("Salir (los m${o}viles dejan de funcionar)")
$quit.add_Click({ $tray.Visible = $false; Say 'quit'; [System.Windows.Forms.Application]::Exit() })

$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Say 'open' } })
$tray.Visible = $true

if ($Hello) {
  $tray.ShowBalloonTip(5000, $name, "Est${([char]0xE1)} en marcha. Lo encontrar${([char]0xE1)}s aqu${([char]0xED)}, junto al reloj.", [System.Windows.Forms.ToolTipIcon]::Info)
}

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
