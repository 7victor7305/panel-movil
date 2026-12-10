# Ayudante para ver la pantalla del ordenador en el móvil (solo VER: no mueve el ratón ni pulsa nada).
# Lo arranca lib/screen.js solo mientras algún móvil mira la sección «Pantalla», y lo cierra al dejar de mirar.
# Órdenes por la entrada estándar, una por línea:
#   screens               -> lista de pantallas
#   grab <n> <ancho> <q>  -> captura la pantalla n, la reduce a <ancho> píxeles como mucho y la comprime en JPEG (calidad q)
#   quit
# Respuestas por la salida estándar, en binario: 1 byte de tipo ('J' = texto JSON, 'F' = imagen, 'E' = error),
# 4 bytes de longitud y los datos. Una imagen 'F' empieza por 4 bytes de ancho y 4 de alto.
$ErrorActionPreference = 'Stop'

$code = @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public static class PanelScreen {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)] struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT pt; }
  [StructLayout(LayoutKind.Sequential)] struct ICONINFO { public bool fIcon; public int xHotspot; public int yHotspot; public IntPtr hbmMask; public IntPtr hbmColor; }
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO ci);
  [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr h, out ICONINFO ii);
  [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr icon, int w, int h, int step, IntPtr brush, int flags);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);

  static Stream output;
  static ImageCodecInfo jpeg;
  static Bitmap full, small;

  static void Send(char type, byte[] data) {
    var head = new byte[5];
    head[0] = (byte)type;
    BitConverter.GetBytes(data.Length).CopyTo(head, 1);
    output.Write(head, 0, 5);
    output.Write(data, 0, data.Length);
    output.Flush();
  }
  static void Json(string s) { Send('J', Encoding.UTF8.GetBytes(s)); }

  static string Screens() {
    var sb = new StringBuilder("{\"t\":\"screens\",\"list\":[");
    var all = Screen.AllScreens;
    for (int i = 0; i < all.Length; i++) {
      var b = all[i].Bounds;
      if (i > 0) sb.Append(',');
      sb.Append("{\"i\":").Append(i).Append(",\"w\":").Append(b.Width).Append(",\"h\":").Append(b.Height)
        .Append(",\"primary\":").Append(all[i].Primary ? "true" : "false").Append('}');
    }
    return sb.Append("]}").ToString();
  }

  // El puntero del ratón no sale en las capturas: se dibuja encima
  static void DrawCursor(Graphics g, Rectangle b) {
    var ci = new CURSORINFO();
    ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
    if (!GetCursorInfo(ref ci) || ci.flags != 1) return;
    if (!b.Contains(ci.pt.x, ci.pt.y)) return;
    ICONINFO ii;
    int hx = 0, hy = 0;
    if (GetIconInfo(ci.hCursor, out ii)) {
      hx = ii.xHotspot; hy = ii.yHotspot;
      if (ii.hbmMask != IntPtr.Zero) DeleteObject(ii.hbmMask);
      if (ii.hbmColor != IntPtr.Zero) DeleteObject(ii.hbmColor);
    }
    IntPtr hdc = g.GetHdc();
    try { DrawIconEx(hdc, ci.pt.x - b.Left - hx, ci.pt.y - b.Top - hy, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3); }
    finally { g.ReleaseHdc(hdc); }
  }

  static byte[] Grab(int index, int maxW, long quality) {
    var all = Screen.AllScreens;
    if (index < 0 || index >= all.Length) index = 0;
    var b = all[index].Bounds;
    if (full == null || full.Width != b.Width || full.Height != b.Height) {
      if (full != null) full.Dispose();
      full = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb);
    }
    using (var g = Graphics.FromImage(full)) {
      g.CopyFromScreen(b.Left, b.Top, 0, 0, b.Size, CopyPixelOperation.SourceCopy);
      DrawCursor(g, b);
    }
    int w = Math.Max(160, Math.Min(maxW, b.Width));
    int h = (int)Math.Round((double)b.Height * w / b.Width);
    Bitmap pic = full;
    if (w != b.Width) {
      if (small == null || small.Width != w || small.Height != h) {
        if (small != null) small.Dispose();
        small = new Bitmap(w, h, PixelFormat.Format24bppRgb);
      }
      using (var g = Graphics.FromImage(small)) {
        g.InterpolationMode = InterpolationMode.Bilinear;
        g.PixelOffsetMode = PixelOffsetMode.HighSpeed;
        g.CompositingQuality = CompositingQuality.HighSpeed;
        g.DrawImage(full, 0, 0, w, h);
      }
      pic = small;
    }
    using (var ms = new MemoryStream()) {
      ms.Write(BitConverter.GetBytes(w), 0, 4);
      ms.Write(BitConverter.GetBytes(h), 0, 4);
      var ep = new EncoderParameters(1);
      ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
      pic.Save(ms, jpeg, ep);
      return ms.ToArray();
    }
  }

  public static void Run() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { try { SetProcessDPIAware(); } catch { } } // píxeles reales
    output = Console.OpenStandardOutput();
    foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpeg = c;
    Json("{\"t\":\"ready\"}");
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      var p = line.Trim().Split(' ');
      try {
        if (p[0] == "quit") break;
        if (p[0] == "screens") Json(Screens());
        else if (p[0] == "grab") Send('F', Grab(int.Parse(p[1]), int.Parse(p[2]), long.Parse(p[3])));
      } catch (Exception e) {
        // p. ej. con el ordenador bloqueado (pantalla de inicio de sesión) Windows no deja capturar
        Send('E', Encoding.UTF8.GetBytes(e.Message));
      }
    }
  }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing, System.Windows.Forms
[PanelScreen]::Run()
