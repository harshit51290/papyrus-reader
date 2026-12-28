# Builds the app. Windows only.
#
# `tauri-winres` needs the Windows SDK resource compiler (RC.EXE) to embed the
# app icon in the .exe. It ships with the Windows SDK / Visual Studio Build
# Tools but is NOT on PATH in a normal shell — so `cargo build` fails with
#   "Are you sure you have RC.EXE in your $PATH ..."
# unless you launch from a Developer Command Prompt.
#
# This script locates RC.EXE for you and exports it for the build only.
# Linux/macOS users can run `npm run tauri` directly.

$ErrorActionPreference = 'Stop'

if ($env:OS -eq 'Windows_NT') {
    $rc = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Filter rc.exe -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match '\\x64\\' } |
        Sort-Object FullName -Descending |
        Select-Object -First 1

    if ($rc) {
        $env:RC = $rc.FullName
    } else {
        Write-Warning @"
RC.EXE not found. Install the 'Desktop development with C++' workload
(Visual Studio Build Tools) or the Windows SDK, then reopen the shell.
"@
    }
}

Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    & npm run tauri @args
    exit $LASTEXITCODE
} finally {
    Pop-Location
}