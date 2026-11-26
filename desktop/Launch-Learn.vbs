' Silent Windows launcher for Learn Desktop (zero console window).
Option Explicit

Dim fso, shell, scriptDir, exePath, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = fso.BuildPath(scriptDir, "dist\win-unpacked\Learn.exe")

If fso.FileExists(exePath) Then
  shell.Run """" & exePath & """", 1, False
Else
  ' Fallback to dev Electron start if standalone binary has not been built yet
  shell.CurrentDirectory = scriptDir
  cmd = "cmd.exe /c npm start"
  shell.Run cmd, 0, False
End If
