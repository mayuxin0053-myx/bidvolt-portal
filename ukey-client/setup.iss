; ECP Desktop Client Inno Setup Script
; Usage: ISCC setup.iss
; Prerequisite: Run pyinstaller ECPDesktopClient.spec to generate dist/BidCopilot/
; All metadata passed via /D flags from build.cmd

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef AppName
  #define AppName "BidCopilot"
#endif
#ifndef AppPublisher
  #define AppPublisher "BidBot"
#endif
#ifndef AppCopyright
  #define AppCopyright "Copyright (C) 2026 BidBot"
#endif
#define AppExeName "BidCopilot.exe"

[Setup]
AppId={{BIDBOT-ECP-DESKTOP-2026}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppCopyright={#AppCopyright}
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
OutputDir=installer
OutputBaseFilename=BidCopilot_Setup_{#AppVersion}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\logo.ico
SetupIconFile=logo.ico
PrivilegesRequired=admin

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create desktop shortcut"; GroupDescription: "Additional icons:"

[Files]
Source: "dist\BidCopilot\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "logo.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExeName}"; IconFilename: "{app}\logo.ico"
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; IconFilename: "{app}\logo.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExeName}"; Description: "Launch {#AppName}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: files; Name: "{app}\config.toml"
Type: filesandordirs; Name: "{app}\logs"
Type: filesandordirs; Name: "{app}\download"
