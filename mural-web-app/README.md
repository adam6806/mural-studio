# Mural Studio 0.1

A standalone local editor for the Mural wall plotter. The editor and preview work offline, and the local backend handles the bot’s Wi-Fi API when a drawing is ready.

## Run locally

Run `node server.mjs` from this directory with Node.js 22 or later, then open [Mural Studio](http://127.0.0.1:4260). On Windows, **Open Mural Studio.cmd** starts the server and opens the page. Keep the server running while using the app.

Projects and wall setups are saved in this browser profile on the local app address. Use the same browser profile and address when returning to your work.

## Draw a mural

1. Save a wall setup with the pin spacing and the measured drop from the pin line to the bottom marker limit, in millimeters.
2. Create a project and add JPEG, PNG, or SVG artwork. Drag and resize it on the wall. Drag a layer in the left panel or use its up and down buttons to change the order. Scroll over the canvas with two fingers to pan. Use **Ctrl + scroll** to zoom and **Fit wall** to center the wall and align the pins at the top.
3. Choose the drawing mode and open **Pen preview**. Finalize when the clipped output is ready. **Export commands** saves the same drawing job for inspection.
4. Power up the bot on the same network. Use **Bot connection** and the IP shown on its display if `mural.local` does not resolve. Open **Print**, then follow the belt and pen setup steps before pressing **Start drawing**.

When the bot is connected, **Bot Controls** and **Storage** appear in the top navigation. Toggle each motor independently or use **Stop**. Leaving Bot Controls stops its active motors. Storage shows the firmware’s reported available space and lets you download the current drawing job. The stock firmware’s counter wraps above 4 GiB, and its API only exposes the current drawing. The Print wizard shows the bytes the bot confirms receiving during upload.

**Path tracing** follows vector shapes in SVG-only projects. **Outline trace**, **Horizontal zig-zag**, **Horizontal hatch**, and **Finitecurve** use the visible composition. The Mode settings panel exposes infill, flattening, despeckle, zig-zag adjustments, and Finitecurve options where applicable. Zig-zag and hatch alternate drawing direction by row. Path tracing and outline trace use nearby stroke endpoints to shorten travel. Adding a JPEG or PNG to a Path tracing project selects Horizontal zig-zag.

**Pen preview** shows drawing, travel, and total distances. Turn on **Show travel moves** to inspect the command file from the initial home position through the return. The run-time estimate accounts for travel, pen lifts, and drawing speed. It uses the connected bot’s pulley diameter when available.

With updated firmware, **Start drawing** opens **Live print**, a simulated carriage and belt view driven by the bot’s read-only progress. Reopen it from the top navigation in the same browser profile. The bot still shows progress on its display, including when using older firmware.

## Verification

Run `node --test` to check clipping, wall coordinates, generated command files, and the Wi-Fi setup sequence against a simulated bot.

The bundled Paper.js browser build is distributed under the [MIT license](vendor/LICENSE.txt).
The bundled Finitecurve engine comes from the original Mural source archive. See its [license](vendor/finitecurve/LICENSE) and [provenance notice](vendor/finitecurve/NOTICE.md).
