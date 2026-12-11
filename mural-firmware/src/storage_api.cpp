#include "storage_api.h"
#include "SD.h"
#include "ArduinoJson.h"
#include "movement.h"
#include "phases/phasemanager.h"
#include "runner.h"

namespace {
String bytes(uint64_t value) {
    char text[24];
    snprintf(text, sizeof(text), "%llu", static_cast<unsigned long long>(value));
    return text;
}

bool validPath(const String& value) {
    if (value == "/") return true;
    if (!value.startsWith("/") || value.endsWith("/") || value.length() > 240) return false;
    for (unsigned int i = 0; i < value.length(); i++) {
        const unsigned char ch = value[i];
        if (ch < 32 || ch == 127 || ch == '\\' || ch == ':') return false;
    }
    for (int left = 1; left < value.length();) {
        int right = value.indexOf('/', left);
        if (right < 0) right = value.length();
        const String part = value.substring(left, right);
        if (part == "" || part == "." || part == ".." || part.endsWith(".") || part.endsWith(" ")) return false;
        left = right + 1;
    }
    return true;
}

void listFiles(AsyncWebServerRequest* request) {
    const String path = request->hasParam("path") ? request->getParam("path")->value() : "/";
    if (!validPath(path)) { request->send(400, "text/plain", "Invalid SD path"); return; }
    auto directory = SD.open(path);
    if (!directory || !directory.isDirectory()) { request->send(404, "text/plain", "Folder not found"); return; }
    const unsigned long offset = request->hasParam("offset") ? strtoul(request->getParam("offset")->value().c_str(), nullptr, 10) : 0;
    const uint64_t total = SD.totalBytes();
    const uint64_t used = SD.usedBytes();
    DynamicJsonBuffer buffer;
    JsonObject& data = buffer.createObject();
    data["path"] = path;
    data["totalBytes"] = bytes(total);
    data["freeBytes"] = bytes(used < total ? total - used : 0);
    JsonArray& files = data.createNestedArray("files");
    unsigned long index = 0;
    constexpr unsigned long pageSize = 24;
    bool more = false;
    for (File file = directory.openNextFile(); file; file = directory.openNextFile()) {
        if (index++ >= offset) {
            if (files.size() == pageSize) { file.close(); more = true; break; }
            JsonObject& entry = files.createNestedObject();
            entry["name"] = String(file.name());
            entry["directory"] = file.isDirectory();
            entry["size"] = bytes(file.size());
        }
        file.close();
    }
    directory.close();
    data["more"] = more;
    auto* response = request->beginResponseStream("application/json");
    data.printTo(*response);
    request->send(response);
}
}

void registerStorageRoutes(AsyncWebServer& server, PhaseManager& phases, Movement& movement, Runner& runner) {
    server.on("/sd/files", HTTP_GET, listFiles);
    server.on("/sd/file", HTTP_GET, [](AsyncWebServerRequest* request) {
        const String path = request->arg("path");
        if (!validPath(path) || path == "/") { request->send(400, "text/plain", "Invalid SD path"); return; }
        auto file = SD.open(path);
        if (!file || file.isDirectory()) { request->send(404, "text/plain", "File not found"); return; }
        file.close();
        request->send(SD, path, "application/octet-stream", true);
    });
    server.on("/sd/delete", HTTP_POST, [&phases, &movement, &runner](AsyncWebServerRequest* request) {
        const String path = request->arg("path");
        if (!validPath(path) || path == "/" || request->arg("confirm") != path) {
            request->send(400, "text/plain", "Confirm the file path to delete"); return;
        }
        const String phase = phases.getCurrentPhase()->getName();
        if (runner.isRunning() || movement.isMoving() || phase == "SvgSelect" ||
            (path.equalsIgnoreCase("/commands") && phase != "SetTopDistance")) {
            request->send(409, "text/plain", "Finish or reset the current setup before removing this file"); return;
        }
        auto file = SD.open(path);
        if (!file || file.isDirectory()) { request->send(404, "text/plain", "File not found"); return; }
        file.close();
        if (!SD.remove(path)) { request->send(500, "text/plain", "The SD card could not delete the file"); return; }
        phases.updateFreeKb();
        request->send(200, "application/json", "{\"deleted\":true}");
    });
}
