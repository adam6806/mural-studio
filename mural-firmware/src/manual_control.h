#pragma once

#include <ESPAsyncWebServer.h>
#include <array>
#include <mutex>
#include "movement.h"
#include "pen.h"
#include "runner.h"

class ManualControl {
    struct Belt {
        String token;
        int direction = 0;
        uint32_t deadline = 0;
    };

    Movement& movement;
    Pen& pen;
    Runner& runner;
    std::mutex mutex;
    Belt belts[2];
    String jogToken;
    uint32_t jogDeadline = 0;
    uint32_t jogReadyAt = 0;
    int wallSpan = 0;
    double bottom = 0;
    Movement::Point lastPosition;
    Movement::Point returnPoint;
    Movement::Point jogTarget;
    Movement::Point plannedThrough;
    Movement::PlannedTravel runningSegment;
    long segmentLeftStart = 0;
    long segmentRightStart = 0;
    std::array<Movement::PlannedTravel, 6> lookahead;
    size_t queueHead = 0;
    size_t queuedSegments = 0;
    uint32_t jogGeneration = 0;
    uint32_t jogUnderruns = 0;
    bool jogHasMoved = false;
    bool jogWaitingForPlan = false;
    bool returnAvailable = false;
    bool jogReturning = false;
    bool jogAtTarget = false;
    const char* jogEnd = "none";
    TaskHandle_t plannerTask = nullptr;
    bool planning = false;
    bool incrementInFlight = false;

    bool beltsActive() const;
    void setBeltDirection(int side, int direction);
    void finishJog(const char* reason);
    void planJog();
    void loseJogReference();
    void state(AsyncWebServerRequest* request);
    void belt(AsyncWebServerRequest* request);
    void home(AsyncWebServerRequest* request);
    void jog(AsyncWebServerRequest* request);
    void servo(AsyncWebServerRequest* request);
    void travelTest(AsyncWebServerRequest* request);

public:
    ManualControl(Movement& movement, Pen& pen, Runner& runner);
    void registerRoutes(AsyncWebServer& server);
    void poll();
    bool clearForSetup();
    bool active();
};
