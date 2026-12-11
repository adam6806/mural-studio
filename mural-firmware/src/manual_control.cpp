#include "manual_control.h"
#include "ArduinoJson.h"
#include <cmath>

namespace {
constexpr uint32_t holdMs = 1200;
constexpr uint32_t markerSettleMs = 400;
constexpr double segmentMm = 4;
constexpr double travelTestOffsetMm = 406.4;

bool expired(uint32_t deadline) {
    return static_cast<int32_t>(millis() - deadline) >= 0;
}

bool parseNumber(const String& raw, double& value) {
    if (raw.isEmpty()) return false;
    const char* start = raw.c_str();
    char* end = nullptr;
    value = strtod(start, &end);
    return end != start && *end == '\0' && std::isfinite(value);
}

bool angle(const String& raw, int& result) {
    double value;
    if (!parseNumber(raw, value) || value < 0 || value > 180 || value != floor(value)) return false;
    result = static_cast<int>(value);
    return true;
}

void accepted(AsyncWebServerRequest* request) {
    request->send(200, "application/json", "{\"accepted\":true}");
}

void busy(AsyncWebServerRequest* request) {
    request->send(409, "text/plain", "Wait for the current movement or drawing to finish");
}
}

ManualControl::ManualControl(Movement& movement, Pen& pen, Runner& runner)
    : movement(movement), pen(pen), runner(runner), lastPosition(0, 0) {}

bool ManualControl::beltsActive() const {
    return belts[0].direction || belts[1].direction;
}

void ManualControl::setBeltDirection(int side, int direction) {
    if (side == 0) movement.leftStepper(direction);
    else movement.rightStepper(direction);
    belts[side].direction = direction;
}

void ManualControl::loseJogReference() {
    finishJog("reference cleared");
    wallSpan = 0;
    bottom = 0;
    returnAvailable = false;
}

void ManualControl::finishJog(const char* reason) {
    if (!jogToken.isEmpty()) {
        lastPosition = movement.endJog(lastPosition, runningSegment, segmentLeftStart, segmentRightStart, incrementInFlight);
        jogEnd = jogAtTarget ? (jogReturning ? "returned" : "edge") : reason;
    }
    jogToken = "";
    ++jogGeneration;
    queueHead = queuedSegments = 0;
    incrementInFlight = false;
}

void ManualControl::planJog() {
    while (true) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        while (true) {
            Movement::Point from, target;
            uint32_t generation;
            {
                std::lock_guard<std::mutex> guard(mutex);
                if (jogToken.isEmpty() || expired(jogDeadline) || queuedSegments == lookahead.size() ||
                        (jogTarget.x == plannedThrough.x && jogTarget.y == plannedThrough.y)) break;
                from = plannedThrough;
                target = jogTarget;
                generation = jogGeneration;
                planning = true;
            }

            // Geometry solving runs on the other core. The step loop never waits on it with the lock held.
            const double distance = Movement::distanceBetweenPoints(from, target);
            auto next = target;
            if (distance > segmentMm) {
                const double fraction = segmentMm / distance;
                next = Movement::Point(from.x + (target.x - from.x) * fraction, from.y + (target.y - from.y) * fraction);
            }
            const auto segment = movement.planTravel(next);
            {
                std::lock_guard<std::mutex> guard(mutex);
                planning = false;
                if (generation != jogGeneration) continue;
                const size_t tail = (queueHead + queuedSegments) % lookahead.size();
                lookahead[tail] = segment;
                ++queuedSegments;
                plannedThrough = next;
            }
        }
    }
}

bool ManualControl::clearForSetup() {
    std::lock_guard<std::mutex> guard(mutex);
    if (runner.isRunning() || movement.isMoving() || beltsActive() || !jogToken.isEmpty() || planning) return false;
    loseJogReference();
    return true;
}

bool ManualControl::active() {
    std::lock_guard<std::mutex> guard(mutex);
    return beltsActive() || !jogToken.isEmpty() || incrementInFlight || planning;
}

void ManualControl::state(AsyncWebServerRequest* request) {
    bool referenced, hasReturn;
    int span, upAngle, downAngle, servoAngle;
    Movement::Point point;
    const char* end;
    uint32_t gaps, maxGap;
    {
        std::lock_guard<std::mutex> guard(mutex);
        referenced = wallSpan > 0 && wallSpan == movement.getTopDistance() && movement.positionKnown();
        hasReturn = referenced && returnAvailable;
        span = wallSpan;
        point = lastPosition;
        upAngle = pen.getUpAngle();
        downAngle = pen.getDownAngle();
        servoAngle = pen.getAngle();
        end = jogEnd;
        gaps = jogUnderruns;
        maxGap = movement.jogMaxPulseGapUs();
    }
    DynamicJsonBuffer buffer;
    JsonObject& data = buffer.createObject();
    data["referenced"] = referenced;
    data["returnAvailable"] = hasReturn;
    data["upAngle"] = upAngle;
    data["downAngle"] = downAngle;
    data["servoAngle"] = servoAngle;
    data["jogEnd"] = end;
    data["jogUnderruns"] = gaps;
    data["jogMaxPulseGapUs"] = maxGap;
    if (referenced) {
        data["x"] = point.x;
        data["y"] = point.y;
        data["span"] = span;
    }
    auto* response = request->beginResponseStream("application/json");
    data.printTo(*response);
    request->send(response);
}

void ManualControl::belt(AsyncWebServerRequest* request) {
    std::lock_guard<std::mutex> guard(mutex);
    const String side = request->arg("side");
    if (side != "l" && side != "r") { request->send(400, "text/plain", "Choose a belt"); return; }
    const int index = side == "l" ? 0 : 1;
    Belt& belt = belts[index];
    const String token = request->arg("token");
    const String action = request->arg("action");
    if (action == "stop") {
        if (belt.direction && (token.isEmpty() || belt.token == token)) setBeltDirection(index, 0);
        accepted(request);
        return;
    }
    if (action == "hold") {
        if (!belt.direction || belt.token != token || expired(belt.deadline)) {
            request->send(409, "text/plain", "Motor hold expired"); return;
        }
        belt.deadline = millis() + holdMs;
        accepted(request);
        return;
    }
    const String direction = request->arg("direction");
    if (action != "start" || token.isEmpty() || token.length() > 80 || (direction != "in" && direction != "out")) {
        request->send(400, "text/plain", "Choose In or Out for the belt"); return;
    }
    if (runner.isRunning() || incrementInFlight || !jogToken.isEmpty() || planning || (movement.isMoving() && !beltsActive()) || belt.direction) {
        busy(request); return;
    }
    loseJogReference();
    belt.token = token;
    belt.deadline = millis() + holdMs;
    setBeltDirection(index, direction == "in" ? -1 : 1);
    accepted(request);
}

void ManualControl::home(AsyncWebServerRequest* request) {
    std::lock_guard<std::mutex> guard(mutex);
    if (runner.isRunning() || movement.isMoving() || beltsActive() || !jogToken.isEmpty() || planning) { busy(request); return; }
    double span, drop;
    const String origin = request->arg("origin");
    if (!parseNumber(request->arg("span"), span) || !parseNumber(request->arg("drop"), drop) ||
        span <= pulleyAxisDistance || span > 100000 || span != floor(span) || drop > 100000 || drop <= span * safeYFraction ||
        (origin != "estimate" && origin != "current")) {
        request->send(400, "text/plain", "Choose a measured wall and a starting position"); return;
    }
    const double bottomLimit = drop - span * safeYFraction;
    Movement::Point point;
    if (origin == "current") {
        if (!movement.positionKnown() || movement.getTopDistance() != span) {
            request->send(409, "text/plain", "Home the bot on this wall or set a 45 degree reference first"); return;
        }
        point = movement.getCoordinates();
    } else {
        point = movement.estimated45DegreePosition(static_cast<int>(span));
    }
    const double width = span * (1 - 2 * safeXFraction);
    if (point.x < 0 || point.x > width || point.y < 0 || point.y > bottomLimit) {
        request->send(400, "text/plain", "The starting position falls outside the wall opening"); return;
    }
    if (origin == "estimate") {
        movement.setTopDistance(static_cast<int>(span));
        movement.setEstimatedPosition(point.x, point.y);
        returnPoint = point;
        returnAvailable = true;
    } else if (wallSpan != span || bottom != bottomLimit) {
        returnAvailable = false;
    }
    wallSpan = static_cast<int>(span);
    bottom = bottomLimit;
    lastPosition = point;
    accepted(request);
}

void ManualControl::jog(AsyncWebServerRequest* request) {
    std::unique_lock<std::mutex> guard(mutex);
    const String action = request->arg("action");
    const String token = request->arg("token");
    if (action == "stop") {
        if (!jogToken.isEmpty() && (token.isEmpty() || token == jogToken)) finishJog("stop command");
        guard.unlock();
        accepted(request);
        return;
    }
    if (action == "hold") {
        if (jogToken.isEmpty() || token != jogToken || expired(jogDeadline)) {
            request->send(409, "text/plain", "Keyboard hold expired"); return;
        }
        jogDeadline = millis() + holdMs;
        guard.unlock();
        state(request);
        return;
    }
    const String direction = request->arg("direction");
    if (action != "start" || token.isEmpty() || token.length() > 80 ||
        (direction != "left" && direction != "right" && direction != "up" && direction != "down" && direction != "return")) {
        request->send(400, "text/plain", "Choose a wall direction"); return;
    }
    if (runner.isRunning() || beltsActive() || (movement.isMoving() && !incrementInFlight) || !jogToken.isEmpty()) { busy(request); return; }
    if (!wallSpan || wallSpan != movement.getTopDistance() || !movement.positionKnown()) {
        request->send(409, "text/plain", "Set a wall reference before jogging"); return;
    }
    if (!plannerTask) { request->send(503, "text/plain", "The keyboard motion planner is unavailable"); return; }
    const bool returning = direction == "return";
    if (returning && !returnAvailable) { request->send(409, "text/plain", "Set the 45 degree position before returning"); return; }
    plannedThrough = jogTarget = lastPosition;
    if (direction == "left") jogTarget.x = 0;
    if (direction == "right") jogTarget.x = movement.getWidth();
    if (direction == "up") jogTarget.y = 0;
    if (direction == "down") jogTarget.y = bottom;
    if (returning) jogTarget = returnPoint;
    const bool needsMarkerLift = returning && (jogTarget.x != lastPosition.x || jogTarget.y != lastPosition.y) &&
        pen.getAngle() != pen.getUpAngle();
    if (needsMarkerLift) pen.setRawValue(pen.getUpAngle());
    jogToken = token;
    jogDeadline = millis() + holdMs;
    jogReadyAt = millis() + (needsMarkerLift ? markerSettleMs : 0);
    jogUnderruns = 0;
    jogHasMoved = jogWaitingForPlan = jogAtTarget = false;
    jogReturning = returning;
    jogEnd = "running";
    movement.startJog();
    xTaskNotifyGive(plannerTask);
    guard.unlock();
    accepted(request);
}

void ManualControl::servo(AsyncWebServerRequest* request) {
    std::lock_guard<std::mutex> guard(mutex);
    if (runner.isRunning() || movement.isMoving() || beltsActive() || !jogToken.isEmpty()) { busy(request); return; }
    const String action = request->arg("action");
    int value, up, down;
    if (action == "angle" && angle(request->arg("angle"), value)) pen.setRawValue(value);
    else if (action == "calibrate" && angle(request->arg("up"), up)) {
        if (request->arg("down") == "-1") down = -1;
        else if (!angle(request->arg("down"), down) || up == down) {
            request->send(400, "text/plain", "Use different angles for pen up and pen down"); return;
        }
        pen.setAngles(up, down);
    }
    else if (action == "toggle" && pen.getDownAngle() >= 0) {
        pen.setRawValue(pen.getAngle() == pen.getDownAngle() ? pen.getUpAngle() : pen.getDownAngle());
    }
    else { request->send(400, "text/plain", "Set distinct pen-up and pen-down angles before using the toggle"); return; }
    accepted(request);
}

void ManualControl::travelTest(AsyncWebServerRequest* request) {
    std::lock_guard<std::mutex> guard(mutex);
    if (runner.isRunning() || movement.isMoving() || beltsActive() || !jogToken.isEmpty() || planning) {
        busy(request);
        return;
    }
    TravelSettings settings;
    const String job = request->arg("job");
    settings.useMotorSpeedLimit = request->hasParam("motorRate", true);
    double motorRate;
    const bool validSpeed = settings.useMotorSpeedLimit
        ? parseNumber(request->arg("motorRate"), motorRate) && motorRate == floor(motorRate) &&
            motorRate >= printSpeedSteps && motorRate <= travelTestMotorRateLimit && !request->hasParam("travelSpeed", true)
        : parseNumber(request->arg("travelSpeed"), settings.speed);
    if (!validSpeed ||
        !parseNumber(request->arg("travelAcceleration"), settings.acceleration) || !settings.enabled() ||
        job.length() != 36 || strspn(job.c_str(), "0123456789abcdef-") != job.length()) {
        request->send(400, "text/plain", "Choose valid travel test settings");
        return;
    }
    if (settings.useMotorSpeedLimit) settings.maxMotorRate = static_cast<int>(motorRate);
    if (request->hasParam("minMotorRate", true)) {
        double minRate;
        if (!settings.useMotorSpeedLimit || !parseNumber(request->arg("minMotorRate"), minRate) || minRate != floor(minRate) ||
            minRate < printSpeedSteps || minRate > settings.maxMotorRate) {
            request->send(400, "text/plain", "Choose a starting rate within the sweep's motor range");
            return;
        }
        settings.minMotorRate = static_cast<int>(minRate);
    }
    if (!returnAvailable || wallSpan != movement.getTopDistance() || !movement.positionKnown()) {
        request->send(409, "text/plain", "Set the 45 degree position before testing travel");
        return;
    }
    const auto point = movement.getCoordinates();
    if (Movement::distanceBetweenPoints(point, returnPoint) > 1 || pen.getAngle() != pen.getUpAngle()) {
        request->send(409, "text/plain", "Return to the 45 degree position and raise the marker before testing");
        return;
    }
    if (point.x - travelTestOffsetMm < 0 || point.x + travelTestOffsetMm > movement.getWidth() || point.y > bottom) {
        request->send(409, "text/plain", "This wall does not have enough room for the travel test");
        return;
    }
    if (!runner.startTravelTest(travelTestOffsetMm, job.c_str(), settings)) {
        request->send(409, "text/plain", "The travel test could not start");
        return;
    }
    accepted(request);
}

void ManualControl::poll() {
    std::lock_guard<std::mutex> guard(mutex);
    for (int i = 0; i < 2; i++) {
        if (belts[i].direction && expired(belts[i].deadline)) setBeltDirection(i, 0);
    }
    if (!jogToken.isEmpty() && expired(jogDeadline)) finishJog("keepalive timeout");
    movement.runSteppers();
    if (movement.isMoving() || runner.isRunning()) return;
    if (incrementInFlight) {
        lastPosition = movement.getCoordinates();
        incrementInFlight = false;
    }
    if (jogToken.isEmpty() || !expired(jogReadyAt)) return;
    if (!queuedSegments) {
        jogAtTarget = lastPosition.x == jogTarget.x && lastPosition.y == jogTarget.y;
        if (jogAtTarget && jogReturning) jogEnd = "returned";
        if (!jogAtTarget && jogHasMoved && !jogWaitingForPlan) {
            ++jogUnderruns;
            jogWaitingForPlan = true;
        }
        return;
    }
    runningSegment = lookahead[queueHead];
    queueHead = (queueHead + 1) % lookahead.size();
    --queuedSegments;
    segmentLeftStart = movement.leftPosition();
    segmentRightStart = movement.rightPosition();
    movement.beginJogSegment(runningSegment);
    jogWaitingForPlan = false;
    jogHasMoved = true;
    incrementInFlight = true;
    xTaskNotifyGive(plannerTask);
}

void ManualControl::registerRoutes(AsyncWebServer& server) {
    const BaseType_t plannerCore = portNUM_PROCESSORS > 1 ? 1 - xPortGetCoreID() : tskNO_AFFINITY;
    xTaskCreatePinnedToCore([](void* context) { static_cast<ManualControl*>(context)->planJog(); },
        "mural-jog", 4096, this, tskIDLE_PRIORITY + 1, &plannerTask, plannerCore);
    server.on("/control/state", HTTP_GET, [this](AsyncWebServerRequest* request) { state(request); });
    server.on("/control/belt", HTTP_POST, [this](AsyncWebServerRequest* request) { belt(request); });
    server.on("/control/home", HTTP_POST, [this](AsyncWebServerRequest* request) { home(request); });
    server.on("/control/jog", HTTP_POST, [this](AsyncWebServerRequest* request) { jog(request); });
    server.on("/control/servo", HTTP_POST, [this](AsyncWebServerRequest* request) { servo(request); });
    server.on("/control/travelTest", HTTP_POST, [this](AsyncWebServerRequest* request) { travelTest(request); });
}
