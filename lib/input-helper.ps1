# Ayudante para CONTROLAR el ordenador desde el móvil (ratón y teclado).
# Lo arranca lib/input.js solo mientras un móvil controla, y lo cierra al acabar. Se ejecuta con el usuario normal,
# nunca como administrador: por eso Windows no le deja tocar el aviso de permisos (UAC), la pantalla de bloqueo,
# Ctrl+Alt+Supr ni las ventanas abiertas «como administrador» (protección UIPI). No se intenta saltar nada de eso.
#
# Mientras está en marcha:
#   - dibuja un marco amarillo alrededor de cada pantalla (transparente a los clics y siempre encima) y un cartel
#     «Controlado desde …» con «Cortar». Los dos se excluyen de la captura: el móvil ve la pantalla limpia.
#   - vigila el atajo Ctrl+Alt+Fin (corta todo), si alguien usa de verdad el ratón o el teclado del ordenador
#     (lo distingue de lo que manda el móvil) y si el ordenador está bloqueado.
#
# Órdenes por la entrada estándar, una por línea (x, y de 0 a 1 sobre la pantalla n, la misma que se captura):
#   move n x y | down n x y b | up n x y b | click n x y b | dbl n x y b     (b: l, r o m)
#   wheel n x y dy dx ctrl      (dy/dx en unidades de rueda: 120 = un "clic"; ctrl 1 = con Ctrl pulsado)
#   key vk mods n               (vk en hexadecimal; mods: 1 Ctrl, 2 Alt, 4 Mayús, 8 Windows; n veces)
#   text <base64>               (texto UTF-8: cada carácter como Unicode; \n = Intro, \t = Tab)
#   frame <nombre en base64> | frame-off | pos | map n x y | quit
# Respuestas por la salida estándar, una línea JSON: ready, hotkey, cut, local, locked {on}, elevated, pos, map.
$ErrorActionPreference = 'Stop'

$code = @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class PanelInput {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder info, int len, out int needed);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr t, int cls, out int info, int len, out int ret);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h, uint affinity);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);

  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public int mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
  // Lo que llega a los ganchos: ratón (x, y, datos, marcas…) y teclado (tecla, código, marcas…)
  [StructLayout(LayoutKind.Sequential)] struct MSLL { public int x; public int y; public uint data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KBDLL { public uint vk; public uint scan; public uint flags; public uint time; public IntPtr extra; }
  delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);

  const uint MOVE = 0x0001, LDOWN = 0x0002, LUP = 0x0004, RDOWN = 0x0008, RUP = 0x0010, MDOWN = 0x0020, MUP = 0x0040;
  const uint WHEEL = 0x0800, HWHEEL = 0x1000, ABSOLUTE = 0x8000, VIRTUALDESK = 0x4000;
  const uint KEYUP = 0x0002;

  static readonly object outLock = new object();
  static void Say(string json) { lock (outLock) { Console.Out.WriteLine(json); Console.Out.Flush(); } }

  // ---------- Dónde cae un punto ----------
  // Las pantallas, en el mismo orden y en los mismos píxeles reales que la captura (screen-helper.ps1).
  // Para las pruebas se pueden inventar (PANEL_INPUT_FAKE_SCREENS = "x,y,w,h;x,y,w,h"): así se comprueba la cuenta
  // con escalado o pantallas raras sin tocar la configuración de Windows (solo para la orden «map»).
  static Rectangle[] FakeScreens() {
    var env = Environment.GetEnvironmentVariable("PANEL_INPUT_FAKE_SCREENS");
    if (string.IsNullOrEmpty(env)) return null;
    var parts = env.Split(';');
    var list = new Rectangle[parts.Length];
    for (int i = 0; i < parts.Length; i++) { var n = parts[i].Split(','); list[i] = new Rectangle(int.Parse(n[0]), int.Parse(n[1]), int.Parse(n[2]), int.Parse(n[3])); }
    return list;
  }
  static Rectangle Bounds(int n, Rectangle[] fake) {
    if (fake != null) return fake[Math.Max(0, Math.Min(n, fake.Length - 1))];
    var all = Screen.AllScreens;
    if (n < 0 || n >= all.Length) n = 0;
    return all[n].Bounds;
  }
  static Rectangle Virtual(Rectangle[] fake) {
    if (fake == null) return SystemInformation.VirtualScreen;
    var r = fake[0];
    foreach (var f in fake) r = Rectangle.Union(r, f);
    return r;
  }
  static POINT Pixel(int n, double x, double y, Rectangle[] fake) {
    var b = Bounds(n, fake);
    x = Math.Max(0, Math.Min(1, x)); y = Math.Max(0, Math.Min(1, y));
    return new POINT { X = b.Left + (int)Math.Round(x * (b.Width - 1)), Y = b.Top + (int)Math.Round(y * (b.Height - 1)) };
  }
  // Coordenadas «absolutas» de SendInput: 0..65535 sobre todo el escritorio (todas las pantallas juntas)
  static void Norm(POINT p, Rectangle[] fake, out int nx, out int ny) {
    var v = Virtual(fake);
    nx = (int)Math.Round((p.X - v.Left) * 65535.0 / Math.Max(1, v.Width - 1));
    ny = (int)Math.Round((p.Y - v.Top) * 65535.0 / Math.Max(1, v.Height - 1));
  }

  // ---------- Mandar ratón y teclas ----------
  static INPUT Mouse(uint flags, int dx = 0, int dy = 0, int data = 0) {
    var i = new INPUT { type = 0 };
    i.u.mi = new MOUSEINPUT { dx = dx, dy = dy, mouseData = data, dwFlags = flags };
    return i;
  }
  static INPUT Key(ushort vk, bool up) {
    var i = new INPUT { type = 1 };
    i.u.ki = new KEYBDINPUT { wVk = vk, dwFlags = up ? KEYUP : 0 };
    return i;
  }
  static void Send(params INPUT[] list) { SendInput((uint)list.Length, list, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT MoveTo(int n, double x, double y) {
    int nx, ny;
    Norm(Pixel(n, x, y, null), null, out nx, out ny);
    return Mouse(MOVE | ABSOLUTE | VIRTUALDESK, nx, ny);
  }
  static uint Down(string b) { return b == "r" ? RDOWN : b == "m" ? MDOWN : LDOWN; }
  static uint Up(string b) { return b == "r" ? RUP : b == "m" ? MUP : LUP; }

  static void Mouse(string act, int n, double x, double y, string b) {
    var to = MoveTo(n, x, y);
    if (act == "move") Send(to);
    else if (act == "down") Send(to, Mouse(Down(b)));
    else if (act == "up") Send(to, Mouse(Up(b)));
    else if (act == "click") Send(to, Mouse(Down(b)), Mouse(Up(b)));
    else if (act == "dbl") Send(to, Mouse(Down(b)), Mouse(Up(b)), Mouse(Down(b)), Mouse(Up(b)));
    if (act != "move") CheckElevated();
  }
  static void Wheel(int n, double x, double y, int dy, int dx, bool ctrl) {
    var list = new System.Collections.Generic.List<INPUT>();
    list.Add(MoveTo(n, x, y));
    if (ctrl) list.Add(Key(0x11, false));
    if (dy != 0) list.Add(Mouse(WHEEL, 0, 0, dy));
    if (dx != 0) list.Add(Mouse(HWHEEL, 0, 0, dx));
    if (ctrl) list.Add(Key(0x11, true));
    Send(list.ToArray());
  }

  // ---------- Teclado ----------
  // Teclas que van con la marca «extendida» (flechas, Inicio, Fin, Re Pág, Av Pág, Insert, Supr, Windows)
  static bool Extended(ushort vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B; }
  static INPUT KeyEx(ushort vk, bool up) {
    var i = Key(vk, up);
    if (Extended(vk)) i.u.ki.dwFlags |= 0x0001;
    return i;
  }
  // mods: 1 = Ctrl, 2 = Alt, 4 = Mayús, 8 = Windows. n = cuántas veces seguidas (p. ej. varios Retroceso).
  static void Press(ushort vk, int mods, int n) {
    var list = new System.Collections.Generic.List<INPUT>();
    var held = new System.Collections.Generic.List<ushort>();
    if ((mods & 1) != 0) held.Add(0x11);
    if ((mods & 2) != 0) held.Add(0x12);
    if ((mods & 4) != 0) held.Add(0x10);
    if ((mods & 8) != 0) held.Add(0x5B);
    foreach (var m in held) list.Add(KeyEx(m, false));
    for (int k = 0; k < Math.Max(1, n); k++) { list.Add(KeyEx(vk, false)); list.Add(KeyEx(vk, true)); }
    for (int k = held.Count - 1; k >= 0; k--) list.Add(KeyEx(held[k], true));
    Send(list.ToArray());
    CheckElevated();
  }
  // Texto tal cual (tildes, ñ, ¿ ¡, emojis…): cada carácter como «Unicode», sin depender de la distribución del teclado.
  // Intro y tabulador van como teclas de verdad (algunos programas no entienden el carácter suelto).
  static void Type(string text) {
    var list = new System.Collections.Generic.List<INPUT>();
    foreach (char c in text) {
      if (c == '\n') { list.Add(Key(0x0D, false)); list.Add(Key(0x0D, true)); continue; }
      if (c == '\t') { list.Add(Key(0x09, false)); list.Add(Key(0x09, true)); continue; }
      var d = new INPUT { type = 1 }; d.u.ki = new KEYBDINPUT { wScan = c, dwFlags = 0x0004 };
      var u = new INPUT { type = 1 }; u.u.ki = new KEYBDINPUT { wScan = c, dwFlags = 0x0004 | KEYUP };
      list.Add(d); list.Add(u);
    }
    if (list.Count > 0) Send(list.ToArray());
    CheckElevated();
  }

  // ¿La ventana de delante es «de administrador»? Windows no deja que este ayudante (normal) la toque: se avisa.
  static bool selfElevated = IsElevated(GetCurrentProcess(), false);
  static DateTime lastElevated = DateTime.MinValue;
  static bool IsElevated(IntPtr proc, bool close) {
    IntPtr tok;
    bool r = false;
    if (OpenProcessToken(proc, 0x0008, out tok)) {
      int val, ret;
      if (GetTokenInformation(tok, 20, out val, 4, out ret)) r = val != 0;
      CloseHandle(tok);
    }
    if (close) CloseHandle(proc);
    return r;
  }
  static void CheckElevated() {
    if (selfElevated) return;
    uint pid;
    GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    if (pid == 0) return;
    var p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return;
    if (IsElevated(p, true) && (DateTime.Now - lastElevated).TotalSeconds > 3) { lastElevated = DateTime.Now; Say("{\"t\":\"elevated\"}"); }
  }

  // ¿Bloqueado? Con la pantalla de bloqueo, el UAC o Ctrl+Alt+Supr, el escritorio activo deja de ser «Default».
  static bool lastLocked = false;
  static void CheckLocked() {
    bool locked = true;
    var d = OpenInputDesktop(0, false, 0x0001);
    if (d != IntPtr.Zero) {
      var sb = new StringBuilder(64);
      int need;
      if (GetUserObjectInformation(d, 2, sb, 128, out need)) locked = !string.Equals(sb.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
      CloseDesktop(d);
    }
    if (locked != lastLocked) { lastLocked = locked; Say("{\"t\":\"locked\",\"on\":" + (locked ? "true" : "false") + "}"); }
  }

  // ---------- Alguien usa el ordenador de verdad ----------
  // Ganchos de bajo nivel: lo que manda este ayudante llega marcado como «inyectado»; lo de una persona, no.
  static IntPtr mouseHook = IntPtr.Zero, keyHook = IntPtr.Zero;
  static HookProc mouseFn, keyFn; // guardados para que no se los lleve el recolector de basura
  static DateTime lastLocal = DateTime.MinValue;
  static void Local() {
    if ((DateTime.Now - lastLocal).TotalMilliseconds < 400) return;
    lastLocal = DateTime.Now;
    Say("{\"t\":\"local\"}");
  }
  static IntPtr OnMouse(int code, IntPtr w, IntPtr l) {
    if (code >= 0) { var h = (MSLL)Marshal.PtrToStructure(l, typeof(MSLL)); if ((h.flags & 0x01) == 0) Local(); } // LLMHF_INJECTED
    return CallNextHookEx(mouseHook, code, w, l);
  }
  static IntPtr OnKey(int code, IntPtr w, IntPtr l) {
    if (code >= 0) { var h = (KBDLL)Marshal.PtrToStructure(l, typeof(KBDLL)); if ((h.flags & 0x10) == 0) Local(); } // LLKHF_INJECTED
    return CallNextHookEx(keyHook, code, w, l);
  }

  // ---------- Marco amarillo y cartel ----------
  public class Frame : Form {
    public Frame(Rectangle b) {
      FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual;
      Bounds = b; BackColor = Color.Magenta; TransparencyKey = Color.Magenta; Text = "Panel Movil - marco";
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get {
      var cp = base.CreateParams;
      cp.ExStyle |= 0x80000 | 0x20 | 0x80 | 0x8000000 | 0x8; // en capas, transparente a los clics, sin barra de tareas, sin activarse, encima
      return cp; } }
    protected override void OnPaint(PaintEventArgs e) {
      using (var pen = new Pen(Color.FromArgb(255, 198, 41), 8)) e.Graphics.DrawRectangle(pen, 4, 4, Width - 8, Height - 8);
    }
  }
  public class Banner : Form {
    public Label text;
    public Banner(Rectangle screen) {
      FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual;
      BackColor = Color.FromArgb(10, 16, 48); Text = "Panel Movil - controlado";
      float k = DeviceDpi / 96f;
      Size = new Size((int)(460 * k), (int)(54 * k));
      Location = new Point(screen.Left + (screen.Width - Width) / 2, screen.Top + (int)(14 * k));
      text = new Label { ForeColor = Color.White, AutoSize = false, TextAlign = ContentAlignment.MiddleLeft,
        Font = new Font("Segoe UI", 10.5f, FontStyle.Bold), Bounds = new Rectangle((int)(14 * k), 0, (int)(330 * k), Height) };
      var cut = new Button { Text = "Cortar", FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(255, 92, 77), ForeColor = Color.FromArgb(10, 16, 48),
        Font = new Font("Segoe UI", 10f, FontStyle.Bold), Bounds = new Rectangle((int)(350 * k), (int)(9 * k), (int)(98 * k), (int)(36 * k)) };
      cut.FlatAppearance.BorderSize = 0;
      cut.Click += (s, e) => Say("{\"t\":\"cut\"}");
      Controls.Add(text); Controls.Add(cut);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get { var cp = base.CreateParams; cp.ExStyle |= 0x80 | 0x8000000 | 0x8; return cp; } }
    protected override void OnPaint(PaintEventArgs e) {
      using (var pen = new Pen(Color.FromArgb(255, 198, 41), 3)) e.Graphics.DrawRectangle(pen, 1, 1, Width - 3, Height - 3);
    }
  }
  static System.Collections.Generic.List<Form> shown = new System.Collections.Generic.List<Form>();
  static void ShowFrame(string who) {
    HideFrame();
    foreach (var s in Screen.AllScreens) shown.Add(new Frame(s.Bounds));
    var b = new Banner(Screen.PrimaryScreen.Bounds);
    b.text.Text = "Controlado desde «" + who + "»  ·  Ctrl+Alt+Fin corta";
    shown.Add(b);
    foreach (var f in shown) {
      f.Show();
      try { SetWindowDisplayAffinity(f.Handle, 0x11); } catch { } // fuera de la captura (Windows 10 2004 o más nuevo)
    }
  }
  static void HideFrame() { foreach (var f in shown) { f.Close(); f.Dispose(); } shown.Clear(); }

  // ---------- Ventana oculta: atajo de teclado y hilo de la interfaz ----------
  public class Host : Form {
    protected override void WndProc(ref Message m) {
      if (m.Msg == 0x0312 && m.WParam.ToInt32() == 1) Say("{\"t\":\"hotkey\"}");
      base.WndProc(ref m);
    }
    protected override void SetVisibleCore(bool v) { base.SetVisibleCore(false); }
  }
  static Host host;

  static void Ui(Action a) { try { host.BeginInvoke(a); } catch { } }

  static void Reader() {
    var fake = FakeScreens();
    string line;
    var inv = System.Globalization.CultureInfo.InvariantCulture;
    while ((line = Console.In.ReadLine()) != null) {
      var p = line.Trim().Split(' ');
      try {
        switch (p[0]) {
          case "quit": Ui(() => Application.Exit()); return;
          case "move": case "down": case "up": case "click": case "dbl":
            if (!lastLocked) Mouse(p[0], int.Parse(p[1]), double.Parse(p[2], inv), double.Parse(p[3], inv), p.Length > 4 ? p[4] : "l");
            break;
          case "wheel":
            if (!lastLocked) Wheel(int.Parse(p[1]), double.Parse(p[2], inv), double.Parse(p[3], inv), int.Parse(p[4]), int.Parse(p[5]), p[6] == "1");
            break;
          case "key": // key <vk en hex> <mods> <veces>
            if (!lastLocked) Press(Convert.ToUInt16(p[1], 16), int.Parse(p[2]), int.Parse(p[3]));
            break;
          case "text": // text <base64 UTF-8>
            if (!lastLocked) Type(Encoding.UTF8.GetString(Convert.FromBase64String(p[1])));
            break;
          case "frame": { var who = Encoding.UTF8.GetString(Convert.FromBase64String(p[1])); Ui(() => ShowFrame(who)); break; }
          case "frame-off": Ui(() => HideFrame()); break;
          case "fakelocal": if (Environment.GetEnvironmentVariable("PANEL_INPUT_TEST") == "1") { lastLocal = DateTime.MinValue; Local(); } break; // solo pruebas
          case "pos": { POINT c; GetCursorPos(out c); Say("{\"t\":\"pos\",\"x\":" + c.X + ",\"y\":" + c.Y + "}"); break; }
          case "map": { var px = Pixel(int.Parse(p[1]), double.Parse(p[2], inv), double.Parse(p[3], inv), fake); int nx, ny; Norm(px, fake, out nx, out ny);
            Say("{\"t\":\"map\",\"x\":" + px.X + ",\"y\":" + px.Y + ",\"nx\":" + nx + ",\"ny\":" + ny + "}"); break; }
        }
      } catch { /* orden mal formada: se ignora (el servidor ya valida) */ }
    }
    Ui(() => Application.Exit()); // el servidor se ha ido
  }

  public static void Run() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { try { SetProcessDPIAware(); } catch { } } // píxeles reales, como la captura
    Application.EnableVisualStyles();
    host = new Host();
    var h = host.Handle; // crea la ventana (oculta) en este hilo
    bool hot = RegisterHotKey(h, 1, 0x0002 | 0x0001 | 0x4000, 0x23); // Ctrl + Alt + Fin (sin repetir)
    mouseFn = OnMouse; keyFn = OnKey;
    var mod = GetModuleHandle(null);
    mouseHook = SetWindowsHookEx(14, mouseFn, mod, 0);
    keyHook = SetWindowsHookEx(13, keyFn, mod, 0);
    var timer = new System.Windows.Forms.Timer { Interval = 1000 };
    timer.Tick += (s, e) => {
      CheckLocked();
      foreach (var f in shown) SetWindowPos(f.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); // siempre encima, sin activarse
    };
    timer.Start();
    CheckLocked();
    var t = new Thread(Reader) { IsBackground = true };
    t.Start();
    Say("{\"t\":\"ready\",\"hotkey\":" + (hot ? "true" : "false") + ",\"hooks\":" + (mouseHook != IntPtr.Zero && keyHook != IntPtr.Zero ? "true" : "false") + "}");
    Application.Run();
    HideFrame();
    if (hot) UnregisterHotKey(h, 1);
    if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
    if (keyHook != IntPtr.Zero) UnhookWindowsHookEx(keyHook);
  }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing, System.Windows.Forms
[PanelInput]::Run()
