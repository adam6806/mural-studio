#include "begindrawingphase.h"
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
    if (!runner->start(speed, job.c_str())) {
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
