Set fso = CreateObject("Scripting.FileSystemObject")
Set ws = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
ws.CurrentDirectory = baseDir
ws.Run "python """ & baseDir & "\windows\desktop_launcher.py"" --daemon-only", 0, False
