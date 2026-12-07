; Instalador de Panel Móvil para Windows (Inno Setup 6).
; No se compila a mano: lo hace "npm run build:win", que le pasa la versión y la carpeta con la app.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\app"
#endif

#define AppName "Panel Móvil"
#define AppExe "PanelMovil.exe"

[Setup]
; Identificador fijo del programa: NO cambiarlo nunca, o las actualizaciones se instalarían aparte
AppId={{6AA850E3-3E27-47D7-806E-373285A97975}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppName}
VersionInfoVersion={#AppVersion}
VersionInfoProductName={#AppName}
DefaultDirName={autopf}\Panel Movil
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
UninstallDisplayName={#AppName}
UninstallDisplayIcon={app}\{#AppExe}
SetupIconFile=..\icon.ico
OutputBaseFilename=PanelMovil-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; Hace falta permiso de administrador para instalar en "Archivos de programa" y abrir el cortafuegos
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
CloseApplications=no
; "Arrancar con Windows" se guarda en el usuario que instala (es lo que se quiere)
UsedUserAreasWarning=no

[Languages]
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"

[CustomMessages]
es.AutoStart=Arrancar Panel Móvil al encender el ordenador (recomendado)
es.LaunchNow=Abrir Panel Móvil ahora
es.DeleteData=¿Quieres borrar también los móviles vinculados y tus accesos rápidos?%n%nSi vas a volver a instalar Panel Móvil, pulsa «No» y los conservarás.

[Tasks]
Name: "autostart"; Description: "{cm:AutoStart}"
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{group}\Desinstalar {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "PanelMovil"; ValueData: """{app}\{#AppExe}"" --background"; Tasks: autostart; Flags: uninsdeletevalue

[Run]
; Deja pasar a los móviles por el cortafuegos de Windows, solo en redes privadas (casa, trabajo)
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Panel Movil"""; Flags: runhidden waituntilterminated
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Panel Movil"" dir=in action=allow program=""{app}\{#AppExe}"" enable=yes profile=private"; Flags: runhidden waituntilterminated
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchNow}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /T /IM {#AppExe}"; Flags: runhidden waituntilterminated; RunOnceId: "StopApp"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Panel Movil"""; Flags: runhidden waituntilterminated; RunOnceId: "Firewall"

[Code]
procedure StopApp();
var Code: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /IM {#AppExe}', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Sleep(500);
end;

// Al actualizar, cierra la versión que esté en marcha para poder sustituir sus archivos
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopApp();
  Result := '';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    // Por si se activó "Arrancar con Windows" desde el icono de la bandeja
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'PanelMovil');
    if not UninstallSilent and
       (MsgBox(CustomMessage('DeleteData'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES) then
      DelTree(ExpandConstant('{userappdata}\Panel Movil'), True, True, True);
  end;
end;
