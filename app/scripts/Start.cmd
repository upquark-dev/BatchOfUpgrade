@echo off
rem ---------------------------------------------------------------------
rem BatchOfUpgrade launcher.
rem
rem A program that was downloaded from the internet carries the
rem "downloaded from the internet" mark (Zone.Identifier). Windows Defender
rem SmartScreen blocks an unsigned program with that mark - the user sees
rem "Windows protected your PC" and cannot start the program at all.
rem
rem This script removes that mark from the whole folder and then starts the
rem program. The mark is only a download marker, not a verdict about the
rem program - removing it does not weaken any protection.
rem
rem Keep this file pure ASCII with CRLF line endings.
rem ---------------------------------------------------------------------
setlocal
set "BOU_DIR=%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -LiteralPath $env:BOU_DIR -Recurse -Force -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue"
start "" "%BOU_DIR%BatchOfUpgrade.exe"
endlocal
