#ifndef InterpolatingMovementTask_h
#define InterpolatingMovementTask_h
#include "movement.h"
#include "task.h"
#include "travel_profile.h"
const double INCREMENT = 1;
class InterpolatingMovementTask : public Task {
    private:
    Movement *movement;
    Movement::Point target;
    Movement::Point position;
    int speed;
    TravelSettings travel;
    TravelProfile profile;
    double length = 0;
    void advance();
    public:
    const static char* NAME;
    InterpolatingMovementTask(Movement *movement, Movement::Point target, int speed, TravelSettings travel = {});
    bool isDone();
    Movement::Point reachedPoint() const { return position; }
    void startRunning();
    const char* name() {
        return NAME;
    }
};
#endif
