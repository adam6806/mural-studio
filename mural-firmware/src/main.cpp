#include <Arduino.h>
#include <ArduinoOTA.h>
#include <WiFiManager.h>
#include <AsyncTCP.h>
#include <ESPAsyncWebServer.h>
#include <FS.h>
#include <LittleFS.h>
#include <SPI.h>
#include <SD.h>
#include <Wire.h>
#include <ESPmDNS.h>
#include "movement.h"
#include "runner.h"
#include "pen.h"
#include "display.h"
#include "sdcard.h"
#include "shiftregister.h"
#include "portalhtml.h"
#include "phases/phasemanager.h"
#include "ota_secrets.h"
#include "manual_control.h"
#include "storage_api.h"

AsyncWebServer server(80);
static bool updatingFirmware = false;

#if defined(MURAL_BOARD_MKS_DLC32)
static_assert(CONFIG_ASYNC_TCP_RUNNING_CORE >= 0 && CONFIG_ASYNC_TCP_RUNNING_CORE != ARDUINO_RUNNING_CORE,
    "HTTP callbacks must run on a different core from the motor loop");
#endif

Movement *movement;
Runner *runner;
Pen *pen;
Display *display;

PhaseManager* phaseManager;
ManualControl* manualControl;

bool allowWizardCommand(AsyncWebServerRequest* request) {
    if (!manualControl->active()) return true;
    request->send(409, "text/plain", "Stop manual movement before continuing setup");
    return false;
}

bool requirePrintHome(AsyncWebServerRequest* request) {
    if (!allowWizardCommand(request)) return false;
    if (!movement->isMoving() && movement->positionKnown() && movement->hasPrintReference()) return true;
    request->send(409, "text/plain", "Home the bot in print setup before continuing");
    return false;
}

void notFound(AsyncWebServerRequest *request)
{
    request->send(404, "text/plain", "Not found");
}

void handleUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data, size_t len, bool final) {
    if (!runner->isRunning()) phaseManager->getCurrentPhase()->handleUpload(request, filename, index, data, len, final);
}

void handleGetState(AsyncWebServerRequest *request) {
    if (runner->isRunning()) {
        request->send(200, "application/json", "{\"phase\":\"Drawing\",\"controlApi\":12}");
        return;
    }
    phaseManager->respondWithState(request);
}

void handlePrintProgress(AsyncWebServerRequest *request) {
    const auto status = runner->printStatus();
    const char* phase = status.complete ? "complete" : status.stopped ? "stopped" : runner->isRunning() ? "drawing" : "idle";
    const char ink[] = {status.ink, '\0'};
    char json[480];
    snprintf(json, sizeof(json), "{\"state\":\"%s\",\"job\":\"%s\",\"move\":%d,\"fraction\":%.4f,\"x\":%.2f,\"y\":%.2f,\"percent\":%.2f,\"penDown\":%s,\"networkCore\":%d,\"motorCore\":%d,\"canStop\":true,\"canTestTravel\":true,\"travelTest\":%s,\"elapsedMs\":%lu,\"sweepMs\":%lu,\"motorLimitReached\":%s,\"ink\":\"%s\",\"waitingForMarker\":%s,\"markerAngle\":%d,\"testedAngle\":%d}",
        phase, status.job, status.move, status.fraction, status.x, status.y, status.percent,
        status.penDown ? "true" : "false", xPortGetCoreID(), ARDUINO_RUNNING_CORE, status.travelTest ? "true" : "false",
        static_cast<unsigned long>(status.elapsedMs), static_cast<unsigned long>(status.sweepMs), status.motorLimitReached ? "true" : "false",
        ink, status.waitingForMarker ? "true" : "false", status.markerAngle, status.testedAngle);
    request->send(200, "application/json", json);
}

void handleStopPrint(AsyncWebServerRequest* request) {
    if (strcmp(request->methodToString(), "POST") != 0) {
        request->send(405, "text/plain", "Use POST to stop a drawing");
        return;
    }
    if (!request->hasParam("job", true) || !runner->requestStop(request->getParam("job", true)->value().c_str())) {
        request->send(409, "text/plain", "This drawing is no longer active");
        return;
    }
    request->send(202, "application/json", "{\"accepted\":true}");
}

void handlePrintMarkerChange(AsyncWebServerRequest* request) {
    if (strcmp(request->methodToString(), "POST") != 0) {
        request->send(405, "text/plain", "Use POST to calibrate the next marker");
        return;
    }
    const auto job = request->arg("job");
    const auto ink = request->arg("ink");
    const auto angle = request->arg("angle");
    const auto action = request->arg("action");
    if (ink.length() != 1 || !angle.length() || angle.length() > 3 ||
        strspn(angle.c_str(), "0123456789") != angle.length() || (action != "test" && action != "resume")) {
        request->send(400, "text/plain", "Invalid marker calibration");
        return;
    }
    if (!runner->requestMarkerChange(job.c_str(), ink.charAt(0), angle.toInt(), action == "resume")) {
        request->send(409, "text/plain", "The bot is not waiting for this marker or the angle has not been tested");
        return;
    }
    request->send(202, "application/json", "{\"accepted\":true}");
}

const char *HOTSPOT_SSID = "Mural";

// Survives ESP.restart() but not a power cycle, so "use without WiFi" only applies to the next boot.
// RTC memory holds garbage after power-on, hence the magic value rather than a plain bool.
const uint32_t HOTSPOT_BOOT_MAGIC = 0x4D555241; // "MURA"
RTC_NOINIT_ATTR uint32_t hotspotBootFlag;

void setup()
{
#if defined(MURAL_BOARD_MKS_DLC32)
    // The 74HC595 driving STEP/DIR/EN powers up with random outputs; latch a safe state first.
    ShiftRegister::begin();
#endif
    delay(10);
    Serial.begin(9600);

    if (!LittleFS.begin(true)) {
        Serial.println("An Error has occurred while mounting LittleFS");
        return;
    }

    display = new Display();
    display->showStarting();
    Serial.println("Initialized display");

    initSdCardOrHalt(display);
    Serial.println("Initialized SD card");

    // initialize movement right away or the motors can start creeping due to floating output
    movement = new Movement(display);
    Serial.println("Initialized steppers");

    // Consume the flag so any later restart goes back to the normal WiFi flow
    bool hotspotMode = hotspotBootFlag == HOTSPOT_BOOT_MAGIC;
    hotspotBootFlag = 0;

    String ipAddress;
    if (hotspotMode) {
        Serial.println("Running without WiFi, starting hotspot");
        WiFi.mode(WIFI_AP);
        WiFi.softAP(HOTSPOT_SSID);
        ipAddress = WiFi.softAPIP().toString();
    } else {
        WiFiManager wifiManager;

        bool resetAfterConnect = false;
        std::function<void()> serverCallback = [&] () {
            resetAfterConnect = true;
            // Lets the user skip WiFi setup and run Mural off its own hotspot after a restart
            wifiManager.server->on("/offline", HTTP_POST, [&] () {
                hotspotBootFlag = HOTSPOT_BOOT_MAGIC;
                wifiManager.server->send(200, "text/html", OFFLINE_PAGE_HTML);
                wifiManager.stopConfigPortal();
            });
        };

        wifiManager.setConnectTimeout(20);
        applyPortalTheme(wifiManager);
        wifiManager.setWebServerCallback(serverCallback);
        wifiManager.setAPCallback([](WiFiManager*) {
            display->showHotspot();
        });

        display->showConnecting();
        Serial.println("Connecting to wifi");

        wifiManager.autoConnect(HOTSPOT_SSID);

        if (resetAfterConnect) {
            Serial.println(hotspotBootFlag == HOTSPOT_BOOT_MAGIC
                ? "Hotspot mode chosen in captive portal, restarting..."
                : "Connected to WiFi through captive portal, restarting...");
            ESP.restart();
        }

        Serial.println("Connected to wifi");
        WiFi.setSleep(false);
        ipAddress = WiFi.localIP().toString();
    }

    MDNS.begin("mural");

    Serial.println("Started mDNS for mural");

    pen = new Pen();
    Serial.println("Initialized servo");

    runner = new Runner(movement, pen, display);
    Serial.println("Initialized runner");

    server.addMiddleware([](AsyncWebServerRequest* request, ArMiddlewareNext next) {
        // WiFiManager's WebServer and ESPAsyncWebServer use different HTTP method enums.
        const char* method = request->methodToString();
        const bool status = strcmp(method, "GET") == 0 && (request->url() == "/getState" || request->url() == "/printProgress");
        const bool printCommand = strcmp(method, "POST") == 0 &&
            (request->url() == "/stopPrint" || request->url() == "/printMarkerChange");
        if (runner->isRunning() && !status && !printCommand) request->send(409, "text/plain", "Drawing in progress");
        else next();
    });
    server.serveStatic("/", LittleFS, "/www/").setDefaultFile("index.html").setCacheControl("no-cache");

    server.on("/command", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (allowWizardCommand(request)) phaseManager->getCurrentPhase()->handleCommand(request); });

    server.on("/setTopDistance", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (allowWizardCommand(request)) phaseManager->getCurrentPhase()->setTopDistance(request); });

    server.on("/setPulleyDiameter", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (allowWizardCommand(request)) phaseManager->getCurrentPhase()->setPulleyDiameter(request); });

    server.on("/extendToHome", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (allowWizardCommand(request)) phaseManager->getCurrentPhase()->extendToHome(request); });

    server.on("/use45DegreePrintHome", HTTP_POST, [](AsyncWebServerRequest *request) {
        if (!allowWizardCommand(request)) return;
        if (strcmp(phaseManager->getCurrentPhase()->getName(), "RetractBelts") != 0 ||
            !movement->use45DegreePrintHome(request->arg("drop").toDouble())) {
            request->send(409, "text/plain", "Send the drawing first and choose a wall that fits the 45-degree position");
            return;
        }
        phaseManager->setPhase(PhaseManager::PenCalibration);
        phaseManager->respondWithState(request);
    });

    server.on("/setServo", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (allowWizardCommand(request)) phaseManager->getCurrentPhase()->setServo(request); });

    server.on("/setPenDistance", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (requirePrintHome(request)) phaseManager->getCurrentPhase()->setPenDistance(request); });

    server.on("/estepsCalibration", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (allowWizardCommand(request)) phaseManager->getCurrentPhase()->estepsCalibration(request); });

    server.on("/doneWithPhase", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (allowWizardCommand(request)) phaseManager->getCurrentPhase()->doneWithPhase(request); });

    server.on("/run", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (requirePrintHome(request)) phaseManager->getCurrentPhase()->run(request); });

    server.on("/resume", HTTP_POST, [](AsyncWebServerRequest *request)
              { if (allowWizardCommand(request)) phaseManager->getCurrentPhase()->resumeTopDistance(request); });

    server.on("/resetSetup", HTTP_POST, [](AsyncWebServerRequest* request) {
        if (!manualControl->clearForSetup()) {
            request->send(409, "text/plain", "Wait for the bot to stop moving before resetting setup");
            return;
        }
        phaseManager->reset();
        phaseManager->respondWithState(request);
    });

    server.on("/getState", HTTP_GET, [](AsyncWebServerRequest *request)
              { handleGetState(request); });

    server.on("/printProgress", HTTP_GET, handlePrintProgress);
    server.on("/stopPrint", HTTP_ANY, handleStopPrint);
    server.on("/printMarkerChange", HTTP_ANY, handlePrintMarkerChange);

    server.on(
        "/uploadCommands", HTTP_POST,
        [](AsyncWebServerRequest *request) {
            handleGetState(request);
        }, 
        handleUpload
    );

    server.on(
        "/downloadCommands", HTTP_GET,
        [](AsyncWebServerRequest *request) {
            request->send(SD, "/commands", "text/plain");
        }
    );

    server.onNotFound(notFound);

    Serial.println("Finished setting up the server");

    phaseManager = new PhaseManager(movement, pen, runner, &server, display);
    manualControl = new ManualControl(*movement, *pen, *runner);
    manualControl->registerRoutes(server);
    registerStorageRoutes(server, *phaseManager, *movement, *runner);

    server.begin();
    ArduinoOTA.setHostname("mural");
    ArduinoOTA.setMdnsEnabled(false);
    ArduinoOTA.setPasswordHash(MURAL_OTA_PASSWORD_HASH);
    ArduinoOTA.setPartitionLabel("ota-disabled");
    ArduinoOTA.onStart([]() {
        updatingFirmware = true;
        server.end();
        Serial.println("Updating Mural firmware");
    });
    ArduinoOTA.onError([](ota_error_t error) {
        Serial.printf("Firmware update failed (%u)\n", static_cast<unsigned>(error));
        if (updatingFirmware) {
            updatingFirmware = false;
            server.begin();
        }
    });
    ArduinoOTA.begin();
    Serial.println("Server started");

    if (hotspotMode) {
        display->showHotspotReady(ipAddress);
    } else {
        display->showConnected(ipAddress);
    }
}

void loop()
{
    if (runner->isRunning()) {
        if (runner->run()) phaseManager->reset();
        else movement->runSteppers();
        return;
    }
    if (!movement->isMoving() && !manualControl->active() && strcmp(phaseManager->getCurrentPhase()->getName(), "SetTopDistance") == 0) {
        ArduinoOTA.handle();
    }
    manualControl->poll();
    phaseManager->getCurrentPhase()->loopPhase();
}
