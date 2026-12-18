; 弈举标书下载助手 Inno Setup 6 中文标准安装脚本
; 用法：由 build.cmd 自动调用 ISCC.exe 传入 /DAppVersion 等参数编译
; 特性：中文安装向导、默认免 UAC 当前用户安装、覆盖升级自动关闭旧实例且保留 %APPDATA%\BidCopilot 配置、注册 bidbot:// 协议

#ifndef AppVersion
  #define AppVersion "1.0.4"
#endif
#ifndef AppName
  #define AppName "BidCopilot"
#endif
#ifndef AppDisplayName
  #define AppDisplayName "弈举标书下载助手"
#endif
#ifndef AppPublisher
  #define AppPublisher "弈举智能投标"
#endif
#ifndef AppCopyright
  #define AppCopyright "Copyright (C) 2026 BidVolt"
#endif
#define AppExeName "BidCopilot.exe"

[Setup]
AppId={{BIDBOT-ECP-DESKTOP-2026}
AppName={#AppDisplayName}
AppVersion={#AppVersion}
AppVerName={#AppDisplayName} v{#AppVersion}
AppPublisher={#AppPublisher}
AppCopyright={#AppCopyright}
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppDisplayName}
DisableProgramGroupPage=yes
DisableWelcomePage=no
OutputDir=installer
OutputBaseFilename=BidCopilot_Setup_{#AppVersion}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\logo.ico
UninstallDisplayName={#AppDisplayName} v{#AppVersion}
SetupIconFile=logo.ico
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
CloseApplications=yes
CloseApplicationsFilter=*.exe
RestartApplications=no
UsePreviousAppDir=yes
UsePreviousTasks=yes

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Default.isl,ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式(&D)"; GroupDescription: "附加快捷方式："

[Files]
Source: "dist\BidCopilot\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "logo.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#AppDisplayName}"; Filename: "{app}\{#AppExeName}"; IconFilename: "{app}\logo.ico"
Name: "{group}\卸载 {#AppDisplayName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppDisplayName}"; Filename: "{app}\{#AppExeName}"; IconFilename: "{app}\logo.ico"; Tasks: desktopicon

[Registry]
; 注册当前用户级 bidbot:// URL 协议（无需管理员权限），支持官网直接唤起本地投标助手配置窗
Root: HKCU; Subkey: "Software\Classes\bidbot"; ValueType: string; ValueName: ""; ValueData: "URL:BidVolt BidBot Protocol"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\bidbot"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\bidbot\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\logo.ico"
Root: HKCU; Subkey: "Software\Classes\bidbot\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExeName}"" ""%1"""

[Run]
Filename: "{app}\{#AppExeName}"; Description: "立即启动{#AppDisplayName}（首次使用将自动弹出 UKey 与企业结算配置窗）"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; 仅清理安装目录内的旧日志，绝对保留 %APPDATA%\BidCopilot\config.toml 与 local_tasks.json
Type: filesandordirs; Name: "{app}\logs"
