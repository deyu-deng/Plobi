; Tauri 2 NSIS installer hooks for Plobi Windows builds.
; Restores the custom Data Directory selection page that previously lived in
; apps/desktop/installer.nsh (electron-builder format, ignored by Tauri 2).
;
; Keep this file UTF-8 with BOM on Windows CI if Chinese text renders garbled.

!include "nsDialogs.nsh"
!include "LogicLib.nsh"

Var PlobiDataDirValue
Var PlobiDataDirField

!macro NSIS_HOOK_PREINSTALL
  StrCpy $PlobiDataDirValue "$LOCALAPPDATA\Plobi"
  ReadRegStr $0 HKCU "Software\Plobi" "DataDir"
  ${If} $0 != ""
    StrCpy $PlobiDataDirValue $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $PlobiDataDirValue == ""
    StrCpy $PlobiDataDirValue "$LOCALAPPDATA\Plobi"
  ${EndIf}
  ; Trim trailing backslash so HKCU\Software\Plobi\DataDir stays normalized.
  StrCpy $0 $PlobiDataDirValue 1 -1
  ${If} $0 == "\"
    StrCpy $PlobiDataDirValue $PlobiDataDirValue -1
  ${EndIf}
  CreateDirectory "$PlobiDataDirValue"
  WriteRegStr HKCU "Software\Plobi" "DataDir" "$PlobiDataDirValue"
  WriteRegStr HKCU "Software\Classes\AppUserModelId\com.plobi.desktop" "" "Plobi"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Keep HKCU\Software\Plobi\DataDir so reinstalling reconnects the user's data.
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\com.plobi.desktop"
!macroend
