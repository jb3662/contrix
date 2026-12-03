param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$TauriArgs
)

$cargoBin = "$env:USERPROFILE\.cargo\bin"
$fnmBin = "$env:APPDATA\fnm\aliases\default"
$mingwPkg = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\MartinStorsjo.LLVM-MinGW*" -Recurse -Filter "x86_64-w64-mingw32-gcc.exe" -ErrorAction SilentlyContinue | Select-Object -First 1

if ($mingwPkg) {
    $mingwBin = $mingwPkg.DirectoryName
    $env:PATH = "$cargoBin;$mingwBin;$fnmBin;$env:PATH"
} else {
    $env:PATH = "$cargoBin;$fnmBin;$env:PATH"
}

if (-not $TauriArgs -or $TauriArgs.Count -eq 0) {
    $TauriArgs = @("dev")
}

& npx tauri @TauriArgs
