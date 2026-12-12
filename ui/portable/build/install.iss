[Setup]
AppId=jiandiffy.F.Desktop
AppName=F
AppVersion={#ReleaseVersion}
AppPublisher=jiandiffy
AppPublisherURL=https://github.com/jiandiffy/F
DefaultDirName={autopf}\F
DisableDirPage=yes
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\F.exe
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.22000
OutputBaseFilename=F-Windows-11-x64-Setup
Compression=lzma2/fast
SolidCompression=yes
ChangesEnvironment=yes
CloseApplications=no

[Files]
Source: "{#SourceRoot}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\F"; Filename: "{app}\F.exe"
Name: "{autodesktop}\F"; Filename: "{app}\F.exe"

[Code]
const
  EnvironmentKey = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment';

procedure UpdatePath(Installing: Boolean);
var
  Value, Folder, Updated: String;
  Position: Integer;
begin
  Folder := ExpandConstant('{app}\cli');
  if not RegQueryStringValue(HKLM, EnvironmentKey, 'Path', Value) then
    RaiseException('Unable to read system PATH.');
  Position := Pos(';' + Lowercase(Folder) + ';', ';' + Lowercase(Value) + ';');
  if Installing then begin
    if Position > 0 then exit;
    Updated := Value + ';' + Folder;
  end else begin
    if Position = 0 then exit;
    Updated := Value;
    if Position = 1 then Delete(Updated, 1, Length(Folder) + 1)
    else Delete(Updated, Position - 1, Length(Folder) + 1);
  end;
  if not RegWriteExpandStringValue(HKLM, EnvironmentKey, 'Path', Updated) then
    RaiseException('Unable to update system PATH.');
end;

procedure CurStepChanged(Step: TSetupStep);
begin
  if Step = ssPostInstall then UpdatePath(True);
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
begin
  if Step = usUninstall then UpdatePath(False);
end;
