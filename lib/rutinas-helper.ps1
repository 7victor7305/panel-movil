# Ayudante de las rutinas (lib/rutinas.js). Solo existe mientras hay una rutina en marcha.
# Sabe hacer UNA lista cerrada de cosas, nada más:
#   open     abrir un programa, carpeta, web o archivo "como con doble clic" (ShellExecute: si el programa
#            necesita permisos de administrador, Windows enseña SU aviso; aquí nunca se pulsa ni se salta)
#   windows  lista de ventanas visibles (título y programa)
#   procs    lista de nombres de programas en marcha
# No sabe borrar, mover ni cambiar archivos, ni tocar el registro, ni cerrar programas, ni ejecutar órdenes.
# Cada orden llega en una línea: JSON en base64 (así las tildes llegan bien). Cada respuesta sale igual.
$ErrorActionPreference = 'Stop'

$code = @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class PanelRutinas {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

  static string Esc(string s) {
    var sb = new StringBuilder();
    foreach (var c in s ?? "") {
      if (c == '"' || c == '\\') sb.Append('\\').Append(c);
      else if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
      else sb.Append(c);
    }
    return sb.ToString();
  }

  // Visible windows with a title: [{t: title, p: process name}]
  public static string Windows() {
    var names = new Dictionary<uint, string>();
    var sb = new StringBuilder("[");
    bool first = true;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      int len = GetWindowTextLength(h);
      if (len == 0) return true;
      var t = new StringBuilder(len + 1);
      GetWindowText(h, t, t.Capacity);
      uint pid; GetWindowThreadProcessId(h, out pid);
      string pn;
      if (!names.TryGetValue(pid, out pn)) {
        try { pn = Process.GetProcessById((int)pid).ProcessName; } catch { pn = ""; }
        names[pid] = pn;
      }
      if (!first) sb.Append(',');
      first = false;
      sb.Append("{\"t\":\"").Append(Esc(t.ToString())).Append("\",\"p\":\"").Append(Esc(pn)).Append("\"}");
      return true;
    }, IntPtr.Zero);
    return sb.Append(']').ToString();
  }

  public static string Procs() {
    var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    var sb = new StringBuilder("[");
    foreach (var p in Process.GetProcesses()) {
      string n; try { n = p.ProcessName; } catch { continue; }
      if (!seen.Add(n)) continue;
      if (sb.Length > 1) sb.Append(',');
      sb.Append('"').Append(Esc(n)).Append('"');
    }
    return sb.Append(']').ToString();
  }

  // Open like a double click. Returns "" if ok, "cancel" if the user said no to the Windows prompt, or an error.
  public static string Open(string file, string args) {
    try {
      var si = new ProcessStartInfo(file);
      si.UseShellExecute = true;
      if (!string.IsNullOrEmpty(args)) si.Arguments = args;
      Process.Start(si);
      return "";
    } catch (Win32Exception e) {
      if (e.NativeErrorCode == 1223) return "cancel"; // 1223 = the user said no in the Windows consent prompt
      return e.Message;
    } catch (Exception e) { return e.Message; }
  }
}
'@
Add-Type -TypeDefinition $code

$utf8 = New-Object System.Text.UTF8Encoding($false)
function Reply($id, $json) {
  $line = '{"id":' + $id + ',' + $json.Substring(1)
  [Console]::Out.WriteLine([Convert]::ToBase64String($utf8.GetBytes($line)))
  [Console]::Out.Flush()
}
Reply 0 '{"t":"ready"}'
while ($true) {
  $raw = [Console]::In.ReadLine()
  if ($raw -eq $null) { break }
  try { $m = $utf8.GetString([Convert]::FromBase64String($raw.Trim())) | ConvertFrom-Json } catch { continue }
  try {
    switch ($m.cmd) {
      'quit' { exit 0 }
      'windows' { Reply $m.id ('{"ok":true,"list":' + [PanelRutinas]::Windows() + '}') }
      'procs' { Reply $m.id ('{"ok":true,"list":' + [PanelRutinas]::Procs() + '}') }
      'open' {
        $r = [PanelRutinas]::Open([string]$m.file, [string]$m.args)
        if ($r -eq '') { Reply $m.id '{"ok":true}' }
        elseif ($r -eq 'cancel') { Reply $m.id '{"ok":false,"cancel":true}' }
        else { Reply $m.id ('{"ok":false,"error":' + ($r | ConvertTo-Json -Compress) + '}') }
      }
      default { Reply $m.id '{"ok":false,"error":"orden desconocida"}' }
    }
  } catch { Reply $m.id ('{"ok":false,"error":' + ($_.Exception.Message | ConvertTo-Json -Compress) + '}') }
}
