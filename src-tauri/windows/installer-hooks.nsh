; S13: uninstalling takes the control's hooks out of settings.json (ADR 0016, AC63).
; Runs `agent-office.exe --ao-control-cleanup` (no window): exact undo when the file is as we
; left it, only our groups otherwise. Skipped when this is an update, not a removal.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --ao-control-cleanup' $0
    ${If} $0 <> 0
      MessageBox MB_OK|MB_ICONEXCLAMATION "No pude quitar los hooks del control de Agent Office de settings.json: el archivo está abierto en otro programa o tiene un error. Quitá a mano los grupos de hooks que usan --ao-control-hook." /SD IDOK
    ${EndIf}
  ${EndIf}
!macroend
