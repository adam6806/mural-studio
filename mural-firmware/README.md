# Mural firmware with Wi-Fi updates

This build targets the MKS DLC32 V2.1 controller with 8 MiB of flash, confirmed over USB. It uses the saved Mural source at revision `d3048a69567facb1421a2a44413f86169fb5f3d3` and carries over the built-in web app from the original `firmware-mks-dlc32.bin`. The upstream source is provided under its included license. [Mural source](https://github.com/nikivanov/mural/tree/d3048a69567facb1421a2a44413f86169fb5f3d3)

## Build

Run `./Build.ps1` with Node.js and `uv` available. The build generates a private update password on its first run and reuses it across builds.

| Output | Purpose |
|---|---|
| `dist/mural-mks-ota-bootstrap.bin` | Initial USB installation at flash offset `0x0`. Contains the new partition table, bootloader, application, and built-in Mural web files. |
| `dist/mural-mks-ota-app.bin` | Subsequent Wi-Fi firmware updates. Contains the application for either OTA slot. |

The initial USB installation rewrites the internal flash layout, so expect to reconnect the bot to Wi-Fi afterward. The original `firmware-mks-dlc32.bin` in Mural Project is the recovery image for returning to the stock layout.

## Wi-Fi updates after the USB install

Leave the bot idle at its initial pin-distance screen. From the same local network, run `./Send-WifiFirmware.ps1 -BotAddress <bot-ip>`. The script supplies the private password from this folder. The device writes the application to the inactive slot and restarts after the transfer. Confirm the app responds and the state reports `wifiFirmwareUpdate` after reboot.

Keep the local update credential and its generated firmware images private. Use the application image for Wi-Fi updates. The full USB installer also contains the partition table and filesystem image.
