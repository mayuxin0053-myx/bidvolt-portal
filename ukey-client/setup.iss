; 弈举投标助手 Inno Setup 6 中文标准安装脚本
; 用法：由 build.cmd 自动调用 ISCC.exe 传入 /DAppVersion 等参数编译
; 特性：中文安装向导、默认免 UAC 当前用户安装、覆盖升级自动关闭旧实例且保留 %APPDATA%\BidCopilot 配置、注册 bidbot:// 协议

#ifndef AppVersion
  #define AppVersion "1.1.0"
#endif
#ifndef AppName
  #define AppName "BidCopilot"
#endif
#ifndef AppDisplayName
  #define AppDisplayName "弈举投标助手"
#endif
#ifndef AppPublisher
  #define AppPublisher "南京东弈未来科技有限公司"
#endif
#ifndef AppCopyright
  #define AppCopyright "Copyright (C) 2026 南京东弈未来科技有限公司"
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
UsePreviousGroup=no
Uninstallable=not IsIsolated

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Default.isl,ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式(&D)"; GroupDescription: "附加快捷方式："

[Files]
Source: "dist\BidCopilot\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "logo.ico"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
; 只清理指向本安装目录的旧版快捷方式。新桌面图标仍取决于 desktopicon 选项。
Type: files; Name: "{autodesktop}\弈举标书下载助手.lnk"; Check: (not IsIsolated) and IsOldShortcut('{autodesktop}\弈举标书下载助手.lnk', False)
Type: files; Name: "{autoprograms}\弈举标书下载助手\弈举标书下载助手.lnk"; Check: (not IsIsolated) and IsOldShortcut('{autoprograms}\弈举标书下载助手\弈举标书下载助手.lnk', False)
Type: files; Name: "{autoprograms}\弈举标书下载助手\卸载 弈举标书下载助手.lnk"; Check: (not IsIsolated) and IsOldShortcut('{autoprograms}\弈举标书下载助手\卸载 弈举标书下载助手.lnk', True)
Type: dirifempty; Name: "{autoprograms}\弈举标书下载助手"; Check: not IsIsolated

[Icons]
Name: "{group}\{#AppDisplayName}"; Filename: "{app}\{#AppExeName}"; Parameters: "--open-settings"; IconFilename: "{app}\logo.ico"; Check: not IsIsolated
Name: "{group}\卸载 {#AppDisplayName}"; Filename: "{uninstallexe}"; IconFilename: "{app}\logo.ico"; Check: not IsIsolated
Name: "{autodesktop}\{#AppDisplayName}"; Filename: "{app}\{#AppExeName}"; Parameters: "--open-settings"; IconFilename: "{app}\logo.ico"; Tasks: desktopicon; Check: not IsIsolated

[Registry]
; 注册当前用户级 bidbot:// URL 协议（无需管理员权限），支持官网直接唤起本地投标助手配置窗
Root: HKCU; Subkey: "Software\Classes\bidbot"; ValueType: string; ValueName: ""; ValueData: "URL:BidVolt BidBot Protocol"; Flags: uninsdeletekey; Check: not IsIsolated
Root: HKCU; Subkey: "Software\Classes\bidbot"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""; Check: not IsIsolated
Root: HKCU; Subkey: "Software\Classes\bidbot\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\logo.ico"; Check: not IsIsolated
Root: HKCU; Subkey: "Software\Classes\bidbot\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExeName}"" ""%1"""; Check: not IsIsolated

[Run]
Filename: "{app}\{#AppExeName}"; Description: "立即启动{#AppDisplayName}（首次使用将自动弹出 UKey 与企业结算配置窗）"; Flags: nowait postinstall skipifsilent; Check: not IsIsolated

[UninstallDelete]
; 仅清理安装目录内的旧日志，绝对保留 %APPDATA%\BidCopilot\config.toml 与 local_tasks.json
Type: filesandordirs; Name: "{app}\logs"

[Code]
function IsIsolated: Boolean;
begin
  Result := ExpandConstant('{param:ISOLATED|0}') = '1';
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if IsIsolated and (IsAdminInstallMode or (not WizardSilent) or
      (CompareText(ExpandFileName(WizardDirValue), ExpandFileName(ExpandConstant('{localappdata}\Temp\BidCopilot-InstallCheck\BidCopilot'))) <> 0)) then
    Result := '隔离验证仅允许静默安装至专用临时目录。';
end;

function IsOldShortcut(LinkName: String; IsUninstaller: Boolean): Boolean;
var
  Shell, Link: Variant;
  Target: String;
begin
  Result := False;
  LinkName := ExpandConstant(LinkName);
  if not FileExists(LinkName) then Exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    Link := Shell.CreateShortcut(LinkName);
    Target := Link.TargetPath;
    if IsUninstaller then
      Result := (CompareText(ExtractFileDir(Target), ExpandConstant('{app}')) = 0) and
                (CompareText(Copy(ExtractFileName(Target), 1, 5), 'unins') = 0) and
                (CompareText(ExtractFileExt(Target), '.exe') = 0)
    else
      Result := CompareText(Target, ExpandConstant('{app}\{#AppExeName}')) = 0;
  except
    Log('保留无法验证目标的快捷方式 ' + LinkName);
  end;
end;
