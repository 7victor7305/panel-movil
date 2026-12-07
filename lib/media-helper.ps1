# Ayudante de música (se ejecuta dentro de PowerShell, lo arranca el servidor).
# Habla con los "controles multimedia" de Windows (los mismos de las teclas de música) y con el volumen.
# Entrada: líneas de texto por stdin ->
#   poll | playpause | next | prev | seek <seg> | vol <0..1> | mute <0|1> | avol <0..1> | amute <0|1> | cover <clave>
# Salida: una línea JSON por respuesta.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$inv = [Globalization.CultureInfo]::InvariantCulture

function Out-Json($o) {
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}

# ---------- Volumen del portátil y de cada app (Core Audio) ----------
$audioOk = $true
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int clsCtx, int activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }

[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 { int f(); int g(); int GetSessionEnumerator(out IAudioSessionEnumerator e); }
[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator { int GetCount(out int c); int GetSession(int i, out IAudioSessionControl2 s); }
[Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 {
  int GetState(out int s); int a(); int b(); int c(); int d(); int e(); int f(); int g(); int h();
  int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
  int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
  int GetProcessId(out uint pid);
}
[Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISimpleAudioVolume {
  int SetMasterVolume(float level, ref Guid ctx);
  int GetMasterVolume(out float level);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

public static class PanelAudio {
  static IMMDevice Dev() {
    var en = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
    return dev;
  }
  static IAudioEndpointVolume Ep() {
    Guid id = typeof(IAudioEndpointVolume).GUID; object o;
    Marshal.ThrowExceptionForHR(Dev().Activate(ref id, 23, 0, out o));
    return (IAudioEndpointVolume)o;
  }
  public static float GetLevel() { float v; Marshal.ThrowExceptionForHR(Ep().GetMasterVolumeLevelScalar(out v)); return v; }
  public static void SetLevel(float v) { Marshal.ThrowExceptionForHR(Ep().SetMasterVolumeLevelScalar(v, Guid.Empty)); }
  public static bool GetMute() { bool m; Marshal.ThrowExceptionForHR(Ep().GetMute(out m)); return m; }
  public static void SetMute(bool m) { Marshal.ThrowExceptionForHR(Ep().SetMute(m, Guid.Empty)); }

  static IAudioSessionEnumerator Sessions() {
    Guid id = typeof(IAudioSessionManager2).GUID; object o;
    Marshal.ThrowExceptionForHR(Dev().Activate(ref id, 23, 0, out o));
    IAudioSessionEnumerator e; Marshal.ThrowExceptionForHR(((IAudioSessionManager2)o).GetSessionEnumerator(out e));
    return e;
  }
  // Procesos con una sesión de audio abierta (lo que sale en el mezclador de volumen de Windows)
  public static uint[] Pids() {
    var e = Sessions(); int n; e.GetCount(out n);
    var l = new System.Collections.Generic.List<uint>();
    for (int i = 0; i < n; i++) { IAudioSessionControl2 c; e.GetSession(i, out c); uint p; c.GetProcessId(out p); l.Add(p); }
    return l.ToArray();
  }
  // Volumen y silencio de una app (puede tener varias sesiones: se lee la primera que aparezca)
  public static float[] AppGet(uint[] pids) {
    var e = Sessions(); int n; e.GetCount(out n);
    for (int i = 0; i < n; i++) {
      IAudioSessionControl2 c; e.GetSession(i, out c); uint p; c.GetProcessId(out p);
      if (Array.IndexOf(pids, p) < 0) continue;
      var v = (ISimpleAudioVolume)c; float lv; bool m; v.GetMasterVolume(out lv); v.GetMute(out m);
      return new float[] { lv, m ? 1f : 0f };
    }
    return null;
  }
  public static void AppSet(uint[] pids, float level) {
    var e = Sessions(); int n; e.GetCount(out n); Guid g = Guid.Empty;
    for (int i = 0; i < n; i++) {
      IAudioSessionControl2 c; e.GetSession(i, out c); uint p; c.GetProcessId(out p);
      if (Array.IndexOf(pids, p) >= 0) ((ISimpleAudioVolume)c).SetMasterVolume(level, ref g);
    }
  }
  public static void AppMute(uint[] pids, bool mute) {
    var e = Sessions(); int n; e.GetCount(out n); Guid g = Guid.Empty;
    for (int i = 0; i < n; i++) {
      IAudioSessionControl2 c; e.GetSession(i, out c); uint p; c.GetProcessId(out p);
      if (Array.IndexOf(pids, p) >= 0) ((ISimpleAudioVolume)c).SetMute(mute, ref g);
    }
  }
}
'@
} catch { $audioOk = $false }

# ---------- Controles multimedia de Windows ----------
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IInputStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$TMgr = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$TProps = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
$TStream = [Windows.Storage.Streams.IRandomAccessStreamWithContentType]

$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($op, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(8000)) { throw 'tiempo agotado' }
  $task.Result
}

$mgr = Await ($TMgr::RequestAsync()) $TMgr

function Get-Session { $mgr.GetCurrentSession() }

# ¿Qué procesos de audio son de la app que suena? (Spotify.exe, chrome.exe, msedge.exe...)
$procNames = @{}
function Get-AppPids($appId) {
  $found = New-Object 'System.Collections.Generic.List[uint32]'
  if (-not $audioOk -or -not $appId) { return , $found.ToArray() }
  $id = $appId.ToLowerInvariant().Replace('.exe', '')
  foreach ($p in [PanelAudio]::Pids()) {
    if (-not $procNames.ContainsKey($p)) {
      try { $procNames[$p] = (Get-Process -Id $p -ErrorAction Stop).ProcessName.ToLowerInvariant() } catch { $procNames[$p] = '' }
    }
    $name = $procNames[$p]
    if ($name.Length -ge 4 -and $id.Contains($name)) { [void]$found.Add([uint32]$p) }
  }
  return , $found.ToArray()
}

function Get-State {
  $o = [ordered]@{ t = 'state'; has = $false; vol = $null; muted = $null }
  if ($audioOk) {
    try { $o.vol = [math]::Round([PanelAudio]::GetLevel(), 3); $o.muted = [PanelAudio]::GetMute() } catch { }
  }
  $s = Get-Session
  if ($null -eq $s) { return $o }

  $o.has = $true
  $o.appId = $s.SourceAppUserModelId
  try {
    $p = Await ($s.TryGetMediaPropertiesAsync()) $TProps
    $o.title = $p.Title; $o.artist = $p.Artist; $o.album = $p.AlbumTitle
  } catch { $o.title = ''; $o.artist = ''; $o.album = '' }

  $pi = $s.GetPlaybackInfo()
  $o.status = $pi.PlaybackStatus.ToString()
  $c = $pi.Controls
  $o.canPlay = [bool]$c.IsPlayEnabled; $o.canPause = [bool]$c.IsPauseEnabled
  $o.canNext = [bool]$c.IsNextEnabled; $o.canPrev = [bool]$c.IsPreviousEnabled
  $o.canSeek = [bool]$c.IsPlaybackPositionEnabled

  $tl = $s.GetTimelineProperties()
  $dur = ($tl.EndTime - $tl.StartTime).TotalSeconds
  $pos = ($tl.Position - $tl.StartTime).TotalSeconds
  if ($o.status -eq 'Playing') {
    $delta = ([DateTimeOffset]::UtcNow - $tl.LastUpdatedTime).TotalSeconds
    if ($delta -gt 0 -and $delta -lt 86400) { $pos += $delta }   # la posición se guarda con su hora: se pone al día
  }
  if ($dur -lt 0 -or $dur -gt 86400) { $dur = 0 }
  if ($dur -gt 0 -and $pos -gt $dur) { $pos = $dur }
  if ($pos -lt 0) { $pos = 0 }
  $o.dur = [math]::Round($dur, 1); $o.pos = [math]::Round($pos, 1)

  # Volumen propio de la app (el de su fila en el mezclador de Windows)
  $o.appVol = $null; $o.appMuted = $null
  try {
    $pids = Get-AppPids $o.appId
    if ($pids.Count -gt 0) {
      $r = [PanelAudio]::AppGet($pids)
      if ($r) { $o.appVol = [math]::Round($r[0], 3); $o.appMuted = ($r[1] -eq 1) }
    }
  } catch { }
  return $o
}

function Get-Cover($key) {
  $s = Get-Session
  if ($null -eq $s) { return @{ t = 'cover'; key = $key; none = $true } }
  $p = Await ($s.TryGetMediaPropertiesAsync()) $TProps
  if ($null -eq $p.Thumbnail) { return @{ t = 'cover'; key = $key; none = $true } }
  $stream = Await ($p.Thumbnail.OpenReadAsync()) $TStream
  # Por reflexión: PowerShell no sabe convertir este objeto, pero .NET sí
  $asRead = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [Type[]]@([Windows.Storage.Streams.IInputStream]))
  $net = $asRead.Invoke($null, @($stream))
  $ms = New-Object System.IO.MemoryStream
  $net.CopyTo($ms)
  $bytes = $ms.ToArray()
  if ($bytes.Length -lt 100 -or $bytes.Length -gt 2000000) { return @{ t = 'cover'; key = $key; none = $true } }
  # El tipo de imagen se reconoce por sus primeros bytes
  $mime = 'image/jpeg'
  if ($bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50) { $mime = 'image/png' }
  elseif ($bytes[0] -eq 0x52 -and $bytes[1] -eq 0x49) { $mime = 'image/webp' }
  elseif ($bytes[0] -eq 0x47 -and $bytes[1] -eq 0x49) { $mime = 'image/gif' }
  return @{ t = 'cover'; key = $key; mime = $mime; b64 = [Convert]::ToBase64String($bytes) }
}

Out-Json @{ t = 'ready'; audio = $audioOk }

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $parts = $line.Trim().Split(' ')
  try {
    switch ($parts[0]) {
      'poll' { Out-Json (Get-State) }
      'playpause' { $s = Get-Session; if ($s) { [void](Await ($s.TryTogglePlayPauseAsync()) ([bool])) } }
      'next' { $s = Get-Session; if ($s) { [void](Await ($s.TrySkipNextAsync()) ([bool])) } }
      'prev' { $s = Get-Session; if ($s) { [void](Await ($s.TrySkipPreviousAsync()) ([bool])) } }
      'seek' {
        $s = Get-Session
        if ($s) {
          $sec = [double]::Parse($parts[1], $inv)
          $start = $s.GetTimelineProperties().StartTime.Ticks
          [void](Await ($s.TryChangePlaybackPositionAsync([long]($sec * 10000000) + $start)) ([bool]))
        }
      }
      'vol' {
        $v = [double]::Parse($parts[1], $inv)
        if ($v -lt 0) { $v = 0 } elseif ($v -gt 1) { $v = 1 }
        if ($audioOk) { [PanelAudio]::SetLevel([single]$v) }
      }
      'mute' { if ($audioOk) { [PanelAudio]::SetMute($parts[1] -eq '1') } }
      'avol' {
        $s = Get-Session
        if ($s -and $audioOk) {
          $v = [double]::Parse($parts[1], $inv)
          if ($v -lt 0) { $v = 0 } elseif ($v -gt 1) { $v = 1 }
          $pids = Get-AppPids $s.SourceAppUserModelId
          if ($pids.Count -gt 0) { [PanelAudio]::AppSet($pids, [single]$v) }
        }
      }
      'amute' {
        $s = Get-Session
        if ($s -and $audioOk) {
          $pids = Get-AppPids $s.SourceAppUserModelId
          if ($pids.Count -gt 0) { [PanelAudio]::AppMute($pids, $parts[1] -eq '1') }
        }
      }
      'cover' {
        if ($parts[1] -match '^[0-9a-f]{8,40}$') { Out-Json (Get-Cover $parts[1]) }
      }
      'quit' { exit }
    }
  } catch {
    Out-Json @{ t = 'error'; cmd = $parts[0]; msg = $_.Exception.Message }
  }
}
