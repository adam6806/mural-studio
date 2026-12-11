$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    $pio = @('tool', 'run', '--with', 'pip', '--from', 'platformio==6.1.19', 'pio')
    $coreDirectory = if ($env:PLATFORMIO_CORE_DIR) { $env:PLATFORMIO_CORE_DIR } else { Join-Path $env:USERPROFILE '.platformio' }
    $mkLittleFs = Join-Path $coreDirectory 'packages\tool-mklittlefs\mklittlefs.exe'
    if (-not (Test-Path -LiteralPath $mkLittleFs -PathType Leaf)) {
        & uv @pio pkg install --global --tool 'platformio/tool-mklittlefs@~1.203.0'
        if ($LASTEXITCODE -ne 0) { throw 'LittleFS tooling could not be installed.' }
    }
    & node prepare.mjs
    if ($LASTEXITCODE -ne 0) { throw 'OTA preparation failed.' }
    & uv @pio run -e mks_dlc32
    if ($LASTEXITCODE -ne 0) { throw 'Firmware build failed.' }
    & uv @pio run -e mks_dlc32 -t buildfs
    if ($LASTEXITCODE -ne 0) { throw 'The Mural filesystem could not be built.' }

    $build = Join-Path $PSScriptRoot '.pio\build\mks_dlc32'
    $dist = Join-Path $PSScriptRoot 'dist'
    New-Item -ItemType Directory -Path $dist -Force | Out-Null
    $app = Join-Path $build 'firmware.bin'
    $flashImage = Join-Path $dist 'mural-mks-ota-bootstrap.bin'
    $otaImage = Join-Path $dist 'mural-mks-ota-app.bin'
    $bootApp = Join-Path $coreDirectory 'packages\framework-arduinoespressif32\tools\partitions\boot_app0.bin'
    if ((Get-Item -LiteralPath $app).Length -gt 0x300000) { throw 'The application does not fit in an OTA slot.' }
    $arguments = @('--chip', 'esp32', 'merge_bin', '-o', $flashImage, '--flash_mode', 'dio', '--flash_freq', '40m', '--flash_size', '8MB',
        '0x1000', (Join-Path $build 'bootloader.bin'), '0x8000', (Join-Path $build 'partitions.bin'),
        '0xe000', $bootApp, '0x10000', $app, '0x610000', (Join-Path $build 'littlefs.bin'))
    & uv run --no-project --with 'esptool==4.9.0' python -m esptool @arguments
    if ($LASTEXITCODE -ne 0) { throw 'The USB bootstrap image could not be packaged.' }
    Copy-Item -LiteralPath $app -Destination $otaImage
    Get-Item -LiteralPath $flashImage, $otaImage | Select-Object Name, Length
} finally {
    Pop-Location
}
