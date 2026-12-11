# Ayudante de las rutinas (lib/rutinas.js). Solo existe mientras hay una rutina en marcha (o mientras se elige
# un punto en la ventana del ordenador). Sabe hacer UNA lista cerrada de cosas, nada más:
#   open      abrir un programa, carpeta, web o archivo "como con doble clic" (ShellExecute: si el programa
#             necesita permisos de administrador, Windows enseña SU aviso; aquí nunca se pulsa ni se salta)
#   windows   lista de ventanas visibles (título y programa)
#   procs     lista de nombres de programas en marcha
#   buttons   nombres de los botones de una ventana (para elegir en el editor)
#   press     pulsar un botón de una ventana por su nombre (accesibilidad de Windows: no mueve el ratón)
#   click     clic en un punto de una ventana (en %), solo si esa ventana está delante de verdad
#   keys      una combinación de una lista cerrada (sin letras: no se puede escribir texto)
#   capture   foto de una ventana, para elegir dónde hacer clic en el editor
# No sabe borrar, mover ni cambiar archivos, ni tocar el registro, ni cerrar programas, ni ejecutar órdenes.
# Cada orden llega en una línea: JSON en base64 (así las tildes llegan bien). Cada respuesta sale igual.
$ErrorActionPreference = 'Stop'

$code = @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class PanelRutinas {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }

  // Programs whose windows routines may never drive (consoles, registry, task manager, consent...)
  static readonly HashSet<string> Blocked = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "cmd", "powershell", "pwsh", "powershell_ise", "WindowsTerminal", "OpenConsole", "conhost", "wt", "regedit",
    "mmc", "taskmgr", "consent", "LogonUI", "SecHealthUI", "msiexec", "wscript", "cscript", "mshta", "rundll32" };

  public static void Init() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } }

  static string Esc(string s) {
    var sb = new StringBuilder();
    foreach (var c in s ?? "") {
      if (c == '"' || c == '\\') sb.Append('\\').Append(c);
      else if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
      else sb.Append(c);
    }
    return sb.ToString();
  }
  static string ProcOf(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
  }
  static string TitleOf(IntPtr h) {
    int len = GetWindowTextLength(h);
    if (len == 0) return "";
    var t = new StringBuilder(len + 1);
    GetWindowText(h, t, t.Capacity);
    return t.ToString();
  }

  // Visible windows with a title
  public static List<IntPtr> All() {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => { if (IsWindowVisible(h) && GetWindowTextLength(h) > 0) list.Add(h); return true; }, IntPtr.Zero);
    return list;
  }
  public static string Windows() {
    var sb = new StringBuilder("[");
    foreach (var h in All()) {
      if (sb.Length > 1) sb.Append(',');
      sb.Append("{\"t\":\"").Append(Esc(TitleOf(h))).Append("\",\"p\":\"").Append(Esc(ProcOf(h))).Append("\"}");
    }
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

  // Window whose title contains the text (first one, top of the Z order first). Zero if none.
  static IntPtr Find(string title) {
    foreach (var h in All()) if (TitleOf(h).IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) return h;
    return IntPtr.Zero;
  }

  // Open like a double click. "" ok, "cancel" if the user said no to the Windows prompt, else an error.
  public static string Open(string file, string args) {
    try {
      var si = new ProcessStartInfo(file);
      si.UseShellExecute = true;
      if (!string.IsNullOrEmpty(args)) si.Arguments = args;
      Process.Start(si);
      return "";
    } catch (Win32Exception e) {
      if (e.NativeErrorCode == 1223) return "cancel";
      return e.Message;
    } catch (Exception e) { return e.Message; }
  }

  // Bring a window to the front. Windows only allows it to the foreground app, so we borrow its input queue.
  static bool Front(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9); // SW_RESTORE
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return true;
    uint dummy;
    uint fgThread = GetWindowThreadProcessId(fg, out dummy), me = GetCurrentThreadId();
    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (attached) AttachThreadInput(me, fgThread, false);
    for (int i = 0; i < 20 && GetForegroundWindow() != h; i++) Thread.Sleep(25);
    if (GetForegroundWindow() != h) {
      // Fallback: Windows lets the process that sent the last input change the foreground; a lone Alt press is harmless
      keybd_event(0x12, 0, 0, UIntPtr.Zero);
      keybd_event(0x12, 0, 0x0002, UIntPtr.Zero);
      BringWindowToTop(h);
      SetForegroundWindow(h);
      for (int i = 0; i < 20 && GetForegroundWindow() != h; i++) Thread.Sleep(25);
    }
    return GetForegroundWindow() == h;
  }
  static RECT Bounds(IntPtr h) {
    RECT r;
    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r); // 9 = extended frame bounds
    return r;
  }

  // Names of the buttons of a window (for the editor)
  public static string Buttons(string title) {
    var h = Find(title);
    if (h == IntPtr.Zero) return "{\"ok\":false,\"error\":\"nowindow\"}";
    var root = AutomationElement.FromHandle(h);
    var cond = new OrCondition(
      new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
      new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink));
    var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    var sb = new StringBuilder("{\"ok\":true,\"list\":[");
    foreach (AutomationElement el in root.FindAll(TreeScope.Descendants, cond)) {
      string n; try { n = el.Current.Name; } catch { continue; }
      if (string.IsNullOrWhiteSpace(n) || n.Length > 60 || !seen.Add(n.Trim()) || seen.Count > 80) continue;
      if (sb[sb.Length - 1] != '[') sb.Append(',');
      sb.Append('"').Append(Esc(n.Trim())).Append('"');
    }
    return sb.Append("]}").ToString();
  }

  // Press a button by its name, through Windows accessibility (no mouse). Results: ok, nowindow, nobutton, noinvoke, blocked
  public static string Press(string title, string name) {
    var h = Find(title);
    if (h == IntPtr.Zero) return "nowindow";
    if (Blocked.Contains(ProcOf(h))) return "blocked";
    var root = AutomationElement.FromHandle(h);
    var byName = new PropertyCondition(AutomationElement.NameProperty, name, PropertyConditionFlags.IgnoreCase);
    AutomationElement found = null;
    foreach (AutomationElement el in root.FindAll(TreeScope.Descendants, byName)) {
      try { if (!el.Current.IsEnabled || el.Current.IsOffscreen) continue; } catch { continue; }
      found = el;
      object p;
      if (el.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { ((InvokePattern)p).Invoke(); return "ok"; }
      if (el.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { ((TogglePattern)p).Toggle(); return "ok"; }
      if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { ((SelectionItemPattern)p).Select(); return "ok"; }
    }
    return found == null ? "nobutton" : "noinvoke";
  }

  // Click at x%, y% of a window. Only if that window is really in front and the point is on it (never click on something else).
  public static string Click(string title, double px, double py) {
    var h = Find(title);
    if (h == IntPtr.Zero) return "nowindow";
    if (Blocked.Contains(ProcOf(h))) return "blocked";
    if (!Front(h)) return "notfront";
    var r = Bounds(h);
    var pt = new POINT { X = r.L + (int)Math.Round((r.R - r.L) * px / 100.0), Y = r.T + (int)Math.Round((r.B - r.T) * py / 100.0) };
    if (GetAncestor(WindowFromPoint(pt), 2) != GetAncestor(h, 2)) return "covered"; // 2 = GA_ROOT
    POINT before; GetCursorPos(out before);
    SetCursorPos(pt.X, pt.Y);
    Thread.Sleep(30);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); // left down
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero); // left up
    Thread.Sleep(30);
    SetCursorPos(before.X, before.Y); // the pointer goes back where it was
    return "ok";
  }

  // Keys: a closed list (combination of modifiers + one key). If a title is given, that window must be in front.
  public static string Keys(string title, string combo) {
    IntPtr h = GetForegroundWindow();
    if (!string.IsNullOrEmpty(title)) {
      h = Find(title);
      if (h == IntPtr.Zero) return "nowindow";
      if (!Front(h)) return "notfront";
    }
    if (h == IntPtr.Zero) return "nowindow";
    if (Blocked.Contains(ProcOf(h))) return "blocked";
    var vks = new List<byte>();
    foreach (var part in combo.Split('+')) {
      byte vk = Vk(part);
      if (vk == 0) return "badkey";
      vks.Add(vk);
    }
    foreach (var vk in vks) keybd_event(vk, 0, Ext(vk), UIntPtr.Zero);
    Thread.Sleep(20);
    for (int i = vks.Count - 1; i >= 0; i--) keybd_event(vks[i], 0, Ext(vks[i]) | 0x0002, UIntPtr.Zero);
    return "ok";
  }
  static uint Ext(byte vk) { return (vk >= 0x21 && vk <= 0x28) ? 1u : 0u; } // arrows, home/end, page: extended keys
  static byte Vk(string k) {
    switch (k.Trim().ToLowerInvariant()) {
      case "ctrl": return 0x11; case "alt": return 0x12; case "shift": return 0x10;
      case "enter": return 0x0D; case "esc": return 0x1B; case "tab": return 0x09; case "space": return 0x20;
      case "up": return 0x26; case "down": return 0x28; case "left": return 0x25; case "right": return 0x27;
      case "home": return 0x24; case "end": return 0x23; case "pageup": return 0x21; case "pagedown": return 0x22;
      case "f5": return 0x74; case "f11": return 0x7A;
      case "play_pause": return 0xB3; case "next_track": return 0xB0; case "prev_track": return 0xB1;
      case "vol_up": return 0xAF; case "vol_down": return 0xAE; case "mute": return 0xAD;
      default: return 0;
    }
  }

  // Photo of a window (to choose where to click). Brought to front first so the photo matches what a click hits.
  public static string Capture(string title) {
    var h = Find(title);
    if (h == IntPtr.Zero) return "{\"ok\":false,\"error\":\"nowindow\"}";
    if (Blocked.Contains(ProcOf(h))) return "{\"ok\":false,\"error\":\"blocked\"}";
    Front(h);
    Thread.Sleep(250);
    var r = Bounds(h);
    int w = Math.Max(1, r.R - r.L), hh = Math.Max(1, r.B - r.T);
    using (var full = new Bitmap(w, hh, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(r.L, r.T, 0, 0, new Size(w, hh));
      int ow = Math.Min(900, w), oh = (int)Math.Round((double)hh * ow / w);
      using (var small = new Bitmap(full, ow, oh))
      using (var ms = new MemoryStream()) {
        var enc = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg");
        var ep = new EncoderParameters(1);
        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 75L);
        small.Save(ms, enc, ep);
        return "{\"ok\":true,\"w\":" + ow + ",\"h\":" + oh + ",\"jpeg\":\"" + Convert.ToBase64String(ms.ToArray()) + "\"}";
      }
    }
  }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase
[PanelRutinas]::Init()

$utf8 = New-Object System.Text.UTF8Encoding($false)
function Reply($id, $json) {
  $line = '{"id":' + $id + ',' + $json.Substring(1)
  [Console]::Out.WriteLine([Convert]::ToBase64String($utf8.GetBytes($line)))
  [Console]::Out.Flush()
}
function Result($id, $r) {
  if ($r -eq 'ok') { Reply $id '{"ok":true}' } else { Reply $id ('{"ok":false,"error":"' + $r + '"}') }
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
      'buttons' { Reply $m.id ([PanelRutinas]::Buttons([string]$m.title)) }
      'capture' { Reply $m.id ([PanelRutinas]::Capture([string]$m.title)) }
      'press' { Result $m.id ([PanelRutinas]::Press([string]$m.title, [string]$m.name)) }
      'click' { Result $m.id ([PanelRutinas]::Click([string]$m.title, [double]$m.x, [double]$m.y)) }
      'keys' { Result $m.id ([PanelRutinas]::Keys([string]$m.title, [string]$m.combo)) }
      'resolve' {
        # Qué programa hay detrás de una app de la lista de Inicio (su acceso directo). Solo leer.
        $sh = New-Object -ComObject Shell.Application
        $it = $sh.NameSpace('shell:AppsFolder').Items() | Where-Object { $_.Path -eq [string]$m.appid } | Select-Object -First 1
        $t = $null
        if ($it) { try { $t = $it.ExtendedProperty('System.Link.TargetParsingPath') } catch { } }
        if ($t) { Reply $m.id ('{"ok":true,"target":' + ([string]$t | ConvertTo-Json -Compress) + '}') } else { Reply $m.id '{"ok":false,"error":"notarget"}' }
      }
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
