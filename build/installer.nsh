# Loft's own part of the Windows installer. The rest is electron-builder's, which uses each macro
# here that it knows by name. tests/windowsInstaller.test.ts compares the names of registry entries
# and folders with the ones Loft uses.

!define LOFT_WINDOWS "Software\Microsoft\Windows\CurrentVersion"

!ifdef BUILD_UNINSTALLER
  Var deleteLogins
!endif

# Windows lets nobody write to a program that is running. electron-builder asks PowerShell instead,
# which a virus scanner may well stop in an installer it doesn't know.
!macro loftIsRunning RESULT
  StrCpy ${RESULT} "no"
  ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ClearErrors
    FileOpen $R9 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
    ${if} ${Errors}
      StrCpy ${RESULT} "yes"
    ${else}
      FileClose $R9
    ${endif}
    ClearErrors
  ${endif}
!macroend

# Asks a running Loft to quit, and never stops it by force: that can damage saved logins, and going
# by the name it could hit a Loft from the Microsoft Store as well.
!macro customCheckAppRunning
  !insertmacro loftIsRunning $R0
  ${if} $R0 == "yes"
    # Whoever is uninstalling Loft has already said that it can go.
    !ifndef BUILD_UNINSTALLER
      ${ifNot} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK`
        Quit
      ${endif}
    !endif
    DetailPrint "$(appClosing)"
    ${doWhile} $R0 == "yes"
      Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit'
      ${for} $R1 1 30
        Sleep 500
        !insertmacro loftIsRunning $R0
        ${if} $R0 == "no"
          ${exitFor}
        ${endif}
      ${next}
      ${if} $R0 == "yes"
      ${andIfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY`
        SetErrorLevel 2
        Quit
      ${endif}
    ${loop}
    # Loft's helper program ends a moment after it.
    Sleep 1000
  ${endif}
!macroend

!macro customInit
  ${ifNot} ${AtLeastBuild} 22000
    MessageBox MB_OK|MB_ICONEXCLAMATION "Loft needs Windows 11." /SD IDOK
    SetErrorLevel 2
    Quit
  ${endif}
!macroend

# So that Windows finds Loft by its name (docs/connected-apps.md). Windows itself makes the same
# entry for a Loft from the Microsoft Store, which then keeps it.
!macro customInstall
  ReadRegStr $R0 HKCU "${LOFT_WINDOWS}\App Paths\loft.exe" ""
  ${ifNot} ${FileExists} "$R0"
    WriteRegStr HKCU "${LOFT_WINDOWS}\App Paths\loft.exe" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${endif}
  ClearErrors
!macroend

# By now the uninstaller calls itself silent either way, so only `/S` tells whether anyone is there
# to answer. An update runs it too.
!macro customUnInit
  StrCpy $deleteLogins "no"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/S" $R1
  ${if} ${Errors}
  ${andIfNot} ${isUpdated}
  ${andIf} ${Cmd} `MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Do you also want to delete your logins and settings?$\r$\n$\r$\nIf you keep them, they are there again when you next install Loft." IDYES`
    StrCpy $deleteLogins "yes"
  ${endif}
  ClearErrors
!macroend

# What Loft itself added to Windows while it ran.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $R0 HKCU "${LOFT_WINDOWS}\App Paths\loft.exe" ""
    ${if} $R0 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      DeleteRegKey HKCU "${LOFT_WINDOWS}\App Paths\loft.exe"
    ${endif}
    # Start at login, and next to it whether the user has refused that.
    DeleteRegValue HKCU "${LOFT_WINDOWS}\Run" "${APP_ID}"
    DeleteRegValue HKCU "${LOFT_WINDOWS}\Explorer\StartupApproved\Run" "${APP_ID}"
    # What a click on a notification starts.
    DeleteRegKey HKCU "Software\Classes\CLSID\{1EACF1C9-689E-453D-9B5D-17EF40A9B612}"
  ${endif}
  ${if} $deleteLogins == "yes"
    RMDir /r "$LOCALAPPDATA\loft"
    RMDir /r "$APPDATA\loft"
  ${endif}
!macroend
