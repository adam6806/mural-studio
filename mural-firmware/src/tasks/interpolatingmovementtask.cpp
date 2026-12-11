#include "movement.h"
#include "interpolatingmovementtask.h"
const char* InterpolatingMovementTask::NAME = "InterpolatingMovementTask";

Movement::Point getNextIncrement(Movement::Point currentPosition, Movement::Point target) {
    auto distanceBetween = Movement::distanceBetweenPoints(currentPosition, target);
    if (distanceBetween <= INCREMENT) {
        return target;
    }

    auto nextX = currentPosition.x + (INCREMENT / distanceBetween) * (target.x - currentPosition.x);
    auto nextY = currentPosition.y + (INCREMENT / distanceBetween) * (target.y - currentPosition.y);

    return Movement::Point(nextX, nextY);
}

bool arePointsEqual(Movement::Point point1, Movement::Point point2) {
    return point1.x == point2.x && point1.y == point2.y;
}

InterpolatingMovementTask::InterpolatingMovementTask(Movement *movement, Movement::Point target, int speed, TravelSettings travel)
    : movement(movement), target(target), speed(speed), travel(travel) {}

void InterpolatingMovementTask::startRunning() {
    Serial.printf("Starting the move to %.1f, %.1f\n", target.x, target.y);
    position = movement->getCoordinates();
    length = Movement::distanceBetweenPoints(position, target);
    movement->setMotorRateLimit(travel.enabled() && travel.maxMotorRate ? travel.maxMotorRate : moveSpeedSteps);
    advance();
}

bool InterpolatingMovementTask::isDone() {
    if (movement->isMoving()) {
        return false;
    }

    position = movement->getCoordinates();
    if (arePointsEqual(position, target)) {
        return true;
    }

    advance();
    return false;
}

void InterpolatingMovementTask::advance() {
    const auto next = getNextIncrement(position, target);
    if (!travel.enabled() || length <= 0) {
        movement->beginLinearTravel(next.x, next.y, speed);
        return;
    }
    const double from = length - Movement::distanceBetweenPoints(position, target);
    const double to = length - Movement::distanceBetweenPoints(next, target);
    motorLimitReached |= movement->beginAcceleratedTravel(next, speed, travel, length, from, to);
}
