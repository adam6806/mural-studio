param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.-]*$')]
    [string]$BotAddress
)

$ErrorActionPreference = 'Stop'
$app = Join-Path $PSScriptRoot 'dist\mural-mks-ota-app.bin'
$password = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '.ota-password') -Raw).Trim()
if ($password -cnotmatch '^[a-f0-9]{48}$') { throw 'The stored OTA password has an invalid format.' }
if ((Get-Item -LiteralPath $app).Length -gt 0x300000) { throw 'This image is too large for an application update.' }
$coreDirectory = if ($env:PLATFORMIO_CORE_DIR) { $env:PLATFORMIO_CORE_DIR } else { Join-Path $env:USERPROFILE '.platformio' }
$uploader = Join-Path $coreDirectory 'packages\framework-arduinoespressif32\tools\espota.py'
& uv run --no-project python $uploader -i $BotAddress -p 3232 -a $password -f $app
if ($LASTEXITCODE -ne 0) { throw 'The Wi-Fi firmware transfer failed.' }
