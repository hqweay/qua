@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
set "QUA_EXE=%~dp0..\..\Qua.exe"
set "QUA_CLI=%~dp0..\..\resources\app.asar\dist-electron\qua-cli.cjs"
if not exist "%QUA_EXE%" (
  echo qua: bundled app not found: %QUA_EXE% 1>&2
  exit /b 127
)
"%QUA_EXE%" "%QUA_CLI%" %*
exit /b %ERRORLEVEL%
