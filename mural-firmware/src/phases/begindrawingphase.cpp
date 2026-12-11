#include "begindrawingphase.h"

namespace {
double travelParameter(AsyncWebServerRequest* request, const char* name) {
    if (!request->hasParam(name, true)) return 0;
    const auto input = request->getParam(name, true)->value();
    char* end = nullptr;
    const char* start = input.c_str();
    const double value = strtod(start, &end);
    return start != end && *end == '\0' ? value : 0;
}
}
BeginDrawingPhase::BeginDrawingPhase(PhaseManager* manager, Runner* runner) {
    this->manager = manager;
    this->runner = runner;
}

void BeginDrawingPhase::run(AsyncWebServerRequest *request) {
    int speed = 650;
    if (request->hasParam("speed", true)) {
        speed = request->getParam("speed", true)->value().toInt();
        speed = max(300, min(3000, speed));
    }
    String job;
    if (request->hasParam("job", true)) {
        job = request->getParam("job", true)->value();
        if (job.length() != 36 || job.indexOf('"') >= 0 || strspn(job.c_str(), "0123456789abcdef-") != job.length()) {
            request->send(400, "text/plain", "Invalid drawing job identifier");
            return;
        }
    }
    TravelSettings travel;
    const bool hasMotorRate = request->hasParam("travelMotorRate", true);
    if (hasMotorRate || request->hasParam("travelSpeed", true) || request->hasParam("travelAcceleration", true)) {
        if (hasMotorRate && (request->hasParam("travelSpeed", true) || request->arg("travelMotorRate") != String(moveSpeedSteps))) {
            request->send(400, "text/plain", "Use the firmware motor speed limit or choose a wall speed");
            return;
        }
        travel.useMotorSpeedLimit = hasMotorRate;
        travel.speed = travelParameter(request, "travelSpeed");
        travel.acceleration = travelParameter(request, "travelAcceleration");
        if (!travel.enabled()) {
            request->send(400, "text/plain", "Invalid travel speed or acceleration");
            return;
        }
    }
    if (!runner->start(speed, job.c_str(), travel)) {
        request->send(409, "text/plain", "The drawing could not start");
        return;
    }
    request->send(200, "text/plain", "OK");
}

void BeginDrawingPhase::doneWithPhase(AsyncWebServerRequest *request) {
    manager->reset();
    manager->respondWithState(request);
}

const char* BeginDrawingPhase::getName() {
    return "BeginDrawing";
}
