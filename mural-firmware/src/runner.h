#ifndef Runner_h
#define Runner_h
#include "movement.h"
#include "tasks/task.h"
#include "pen.h"
#include "display.h"
#include "SD.h"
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
    Task *finishingSequence[1];
    int sequenceIx = 0;
    public:
    Runner(Movement *movement, Pen *pen, Display *display);
    bool start(int speed, const char* job);
    void run();
    bool isRunning() const { return running.load(); }
    PrintStatus printStatus();
    void dryRun();
};
#endif
