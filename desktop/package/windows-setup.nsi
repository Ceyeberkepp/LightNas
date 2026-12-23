Unicode true
Name "LightNAS Desktop"
OutFile "${OUTPUT}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\LightNAS Desktop"
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

!define UninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\LightNAS Desktop"

Function .onInit
  SetShellVarContext current
  ; Reset /D overrides. This installer never targets a user data folder.
  StrCpy $INSTDIR "$LOCALAPPDATA\LightNAS Desktop"
  IfFileExists "$INSTDIR" installed
  IfFileExists "$INSTDIR\*.*" installed done
  installed:
    MessageBox MB_OK|MB_ICONSTOP "LightNAS Desktop already has an installation folder. No files were changed." /SD IDOK
    SetErrorLevel 2
    Abort
  done:
FunctionEnd

Section
  SetOutPath "$INSTDIR"
  File /r "${BUNDLE}\app"
  File /r "${BUNDLE}\runtime"
  File "${BUNDLE}\LightNAS-Desktop.cmd"
  File "${BUNDLE}\LICENSE.LightNAS"
  File "${BUNDLE}\README.txt"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\LightNAS Desktop.lnk" "$INSTDIR\runtime\electron.exe" '"$INSTDIR\app\desktop\window\main.mjs"'
  WriteRegStr HKCU "${UninstallKey}" "DisplayName" "LightNAS Desktop"
  WriteRegStr HKCU "${UninstallKey}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UninstallKey}" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "${UninstallKey}" "NoModify" 1
  WriteRegDWORD HKCU "${UninstallKey}" "NoRepair" 1
SectionEnd

Function un.onInit
  SetShellVarContext current
  StrCmp $INSTDIR "$LOCALAPPDATA\LightNAS Desktop" done
  Abort
  done:
FunctionEnd

Section "Uninstall"
  ; Remove installed code, not the roaming app profile or any sync folder.
  SetOutPath "$LOCALAPPDATA"
  !include "${UNINSTALL_MANIFEST}"
  Delete "$INSTDIR\LightNAS-Desktop.cmd"
  Delete "$INSTDIR\LICENSE.LightNAS"
  Delete "$INSTDIR\README.txt"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\LightNAS Desktop.lnk"
  DeleteRegKey HKCU "${UninstallKey}"
SectionEnd
