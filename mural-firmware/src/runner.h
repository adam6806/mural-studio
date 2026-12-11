#ifndef Runner_h
#define Runner_h
#include "movement.h"
#include "tasks/task.h"
#include "pen.h"
#include "display.h"
#include "SD.h"
#include "travel_profile.h"
#include <atomic>
class Runner {
    public:
    struct PrintStatus {
        char job[37]{};
        int move = -1;
        double fraction = 0;
        double x = 0;
        double y = 0;
        double percent = 0;
        bool penDown = false;
        bool complete = false;
        bool stopped = false;
        bool travelTest = false;
        bool motorLimitReached = false;
        uint32_t elapsedMs = 0;
        uint32_t sweepMs = 0;
        char ink = '\0';
        int markerAngle = -1;
        int testedAngle = -1;
        bool waitingForMarker = false;
    };
    private:
    Movement *movement;
    Pen *pen;
    Display *display;
    void initTaskProvider();
    Task* getNextTask();
    Task* currentTask;
    std::atomic<bool> running{false};
    std::atomic<bool> started{false};
    std::atomic<bool> stopRequested{false};
    portMUX_TYPE statusLock = portMUX_INITIALIZER_UNLOCKED;
    PrintStatus published;
    PrintStatus current;
    uint32_t lastUpdate = 0;
    void publish(Movement::Point point, bool final = false);
    File openedFile;
    double totalDistance;
    double distanceSoFar;
    Movement::Point startPosition;
    Movement::Point targetPosition;
    int progress;
    int speed;
    TravelSettings travel;
    bool returningHome = false;
    char nextInk = '\0';
    std::atomic<int> markerAction{-1};
    Movement::Point testCenter;
    double testOffset = 0;
    uint32_t testStartedAt = 0;
    uint32_t testSweepStartedAt = 0;
    bool prepareRun(int speed, const char* job, TravelSettings travel);
    void startFirstTask();
    public:
    Runner(Movement *movement, Pen *pen, Display *display);
    bool start(int speed, const char* job, TravelSettings travel);
    bool startTravelTest(double offset, const char* job, TravelSettings travel);
    bool run();
    bool requestStop(const char* job);
    bool requestMarkerChange(const char* job, char ink, int angle, bool resume);
    bool isRunning() const { return running.load(); }
    PrintStatus printStatus();
};
#endif
