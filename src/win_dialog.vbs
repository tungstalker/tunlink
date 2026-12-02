' TunLink Human-Presence Confirmation Dialog (Windows Fallback)
' Reads message & title strictly from process environment variables (NEVER command-line args!)
Dim sh, msg, title
Set sh = CreateObject("WScript.Shell")
msg = sh.Environment("Process")("TUNLINK_DIALOG_MSG")
title = sh.Environment("Process")("TUNLINK_DIALOG_TITLE")
If Len(msg) > 0 Then
  MsgBox msg, 4096 + 48, title
End If
