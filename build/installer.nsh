!include "LogicLib.nsh"
!include "nsDialogs.nsh"

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customUnWelcomePage
  !insertmacro MUI_UNPAGE_WELCOME
  UninstPage custom un.RadarDataChoiceCreate un.RadarDataChoiceLeave
!macroend

!ifdef BUILD_UNINSTALLER
Var RadarKeepLocalData
Var RadarDeleteLocalData
Var RadarDeleteLocalDataChoice

Function un.RadarDataChoiceCreate
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0u 0u 100% 28u "删除选项仅会清理本应用的 userData，不会删除外部本地模型服务。"
  Pop $0
  ${NSD_CreateRadioButton} 0u 38u 100% 12u "保留本地数据与模型"
  Pop $RadarKeepLocalData
  ${NSD_CreateRadioButton} 0u 62u 100% 12u "删除本地数据与模型"
  Pop $RadarDeleteLocalData
  ${NSD_Check} $RadarKeepLocalData
  StrCpy $RadarDeleteLocalDataChoice "0"
  nsDialogs::Show
FunctionEnd

Function un.RadarDataChoiceLeave
  ${NSD_GetState} $RadarDeleteLocalData $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $RadarDeleteLocalDataChoice "1"
  ${Else}
    StrCpy $RadarDeleteLocalDataChoice "0"
  ${EndIf}
FunctionEnd
!endif

!macro customUnInstall
  ${If} $RadarDeleteLocalDataChoice == "1"
    SetShellVarContext current
    RMDir /r "$APPDATA\video-inspiration-radar"
  ${EndIf}
!macroend
