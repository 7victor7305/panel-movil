# Selector de Windows como el del Explorador de archivos, pegado a la izquierda de la pantalla.
# Solo escribe la ruta elegida: no abre, no borra y no cambia nada. El tipo llega en PANEL_PICK.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class PanelPicker
{
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    class FileOpenDialogClass { }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Filter { [MarshalAs(UnmanagedType.LPWStr)] public string Name; [MarshalAs(UnmanagedType.LPWStr)] public string Spec; }

    // El orden de los metodos es el que define Windows: no cambiarlo
    [ComImport, Guid("d57c7288-d4ad-4768-be02-9d969532d960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileOpenDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, [MarshalAs(UnmanagedType.LPArray)] Filter[] filters);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem item);
        void SetFolder(IShellItem item);
        void GetFolder(out IShellItem item);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem
    {
        void BindToHandler(IntPtr ctx, ref Guid bhid, ref Guid riid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint form, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] static extern bool MoveWindow(IntPtr window, int x, int y, int width, int height, bool repaint);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out RECT rect, int size);

    // Ocupa el 30% de la izquierda (Windows no deja que sea mas estrecha de lo que necesita)
    static void Dock(IntPtr window, Rectangle area)
    {
        int width = (int)(area.Width * 0.30);
        MoveWindow(window, area.Left, area.Top, width, area.Height, true);
        // Windows deja un borde invisible alrededor: se compensa para que quede pegada de verdad
        RECT outer, seen;
        if (GetWindowRect(window, out outer) && DwmGetWindowAttribute(window, 9, out seen, Marshal.SizeOf(typeof(RECT))) == 0)
        {
            int left = seen.Left - outer.Left, right = outer.Right - seen.Right, bottom = outer.Bottom - seen.Bottom;
            MoveWindow(window, area.Left - left, area.Top, width + left + right, area.Height + bottom, true);
        }
    }

    public static string Pick(string kind, string title)
    {
        SetProcessDPIAware(); // si no, en pantallas con zoom se ve borroso
        Application.EnableVisualStyles();
        Rectangle area = Screen.FromPoint(Cursor.Position).WorkingArea;

        // Ventana invisible "siempre encima", para que el selector no quede escondido detras
        using (var owner = new Form { TopMost = true, ShowInTaskbar = false, Opacity = 0, FormBorderStyle = FormBorderStyle.None,
                                      StartPosition = FormStartPosition.Manual, Location = area.Location, Size = new Size(1, 1) })
        using (var timer = new Timer { Interval = 30 })
        {
            owner.Show();
            owner.Activate();
            IntPtr handle = owner.Handle;

            var dialog = (IFileOpenDialog)new FileOpenDialogClass();
            uint options;
            dialog.GetOptions(out options);
            options |= 0x40u | 0x2000000u;                 // solo cosas del disco; sin apuntarlo en "recientes"
            if (kind == "folder") options |= 0x20u;        // elegir carpetas
            else options |= 0x1000u | 0x100000u;           // el archivo existe; un .lnk se queda como esta
            dialog.SetOptions(options);
            dialog.SetTitle(title);
            if (kind == "program")
                dialog.SetFileTypes(1, new[] { new Filter { Name = "Programas", Spec = "*.exe;*.lnk;*.bat;*.cmd" } });
            else if (kind == "file")
                dialog.SetFileTypes(1, new[] { new Filter { Name = "Todos los archivos", Spec = "*.*" } });

            timer.Tick += delegate
            {
                IntPtr popup = GetWindow(handle, 6);       // la ventana que cuelga de la nuestra: el selector
                if (popup == IntPtr.Zero || popup == handle) return;
                timer.Stop();
                Dock(popup, area);
                SetForegroundWindow(popup);
            };
            timer.Start();

            if (dialog.Show(handle) != 0) return "";       // cancelado
            IShellItem item;
            dialog.GetResult(out item);
            string path;
            item.GetDisplayName(0x80058000u, out path);
            return path;
        }
    }
}
'@

$title = switch ($env:PANEL_PICK) {
  'folder'  { 'Elige la carpeta que abrirá el acceso' }
  'program' { 'Elige el programa' }
  default   { 'Elige el archivo' }
}
[Console]::Write([PanelPicker]::Pick($env:PANEL_PICK, $title))
