; Inno Setup script for TunLink Desktop (optional CI packaging wrapper)
#define MyAppName "TunLink"
#define MyAppVersion "5.13.0"
#define MyAppPublisher "TunLink"
#define MyAppExeName "TunLink.exe"

[Setup]
AppId={{8D6B2A1E-7A43-4F8C-9E3A-5C21E0C67F11}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\TunLink
DefaultGroupName=TunLink
OutputDir=dist
OutputBaseFilename=TunLink-Inno-Setup
Compression=lzma2
SolidCompression=yes
PrivilegesRequired=admin
WizardStyle=modern

[Files]
Source: "dist\TunLink.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "dist\TunLink-Uninstall.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\src\*"; DestDir: "{app}\src"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\public\*"; DestDir: "{app}\public"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\package.json"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\TunLink"; Filename: "{app}\{#MyAppExeName}"; Parameters: "--open"
Name: "{autodesktop}\TunLink"; Filename: "{app}\{#MyAppExeName}"; Parameters: "--open"

[Run]
Filename: "{app}\{#MyAppExeName}"; Parameters: "--open"; Description: "Khởi chạy TunLink ngay"; Flags: nowait postinstall skipifsilent
