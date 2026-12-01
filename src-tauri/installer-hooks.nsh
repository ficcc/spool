; Spool used to be called StreamPulse. Remove that install first, so only one copy is registered
; with the browsers. Its data (downloads list, settings, tools) is shared and kept.
!macro NSIS_HOOK_PREINSTALL
  IfFileExists "$LOCALAPPDATA\StreamPulse\uninstall.exe" 0 spool_no_old_install
    nsExec::Exec 'taskkill /F /IM StreamPulse.exe'
    ExecWait '"$LOCALAPPDATA\StreamPulse\uninstall.exe" /S _?=$LOCALAPPDATA\StreamPulse'
    Delete "$LOCALAPPDATA\StreamPulse\uninstall.exe"
    RMDir "$LOCALAPPDATA\StreamPulse"
  spool_no_old_install:
!macroend

; Remove the browser registration when Spool is uninstalled.
!macro NSIS_HOOK_PREUNINSTALL
  ExecWait '"$INSTDIR\Spool.exe" --unregister'
!macroend
