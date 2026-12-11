#include "runner.h"
#include "tasks/movementtask.h"
#include "tasks/interpolatingmovementtask.h"
#include "tasks/pentask.h"
#include "pen.h"
#include "display.h"
#include "SD.h"
#include "esp_system.h"
using namespace std;

namespace {
constexpr uint32_t completionMagic = 0x4D50524E;
RTC_NOINIT_ATTR uint32_t completionFlag;
RTC_NOINIT_ATTR char completedJob[37];
}

Runner::Runner(Movement *movement, Pen *pen, Display *display) {
    this->movement = movement;
    this->pen = pen;
    this->display = display;
    if (esp_reset_reason() == ESP_RST_SW && completionFlag == completionMagic) {
        memcpy(published.job, completedJob, sizeof(published.job));
        published.complete = true;
        published.percent = 100;
    } else {
        completionFlag = 0;
    }
}

Runner::PrintStatus Runner::printStatus() {
    portENTER_CRITICAL(&statusLock);
    PrintStatus result = published;
    portEXIT_CRITICAL(&statusLock);
    return result;
}

bool Runner::requestStop(const char* job) {
    portENTER_CRITICAL(&statusLock);
    const bool matches = *job && strcmp(job, published.job) == 0;
    const bool active = matches && running.load() && !published.complete && !published.stopped;
    if (active) stopRequested.store(true);
    const bool accepted = active || (matches && published.stopped);
    portEXIT_CRITICAL(&statusLock);
    return accepted;
}

void Runner::publish(Movement::Point point, bool final) {
    const double traveled = Movement::distanceBetweenPoints(startPosition, point);
    const double planned = Movement::distanceBetweenPoints(startPosition, targetPosition);
    if (planned > 0) current.fraction = min(1.0, traveled / planned);
    current.percent = final ? 100 : totalDistance > 0 ? min(99.9, (distanceSoFar + traveled) / totalDistance * 100) : 0;
    current.x = point.x;
    current.y = point.y;
    current.complete = final;
    if (current.travelTest) current.elapsedMs = millis() - testStartedAt;
    portENTER_CRITICAL(&statusLock);
    published = current;
    portEXIT_CRITICAL(&statusLock);
    lastUpdate = millis();
}

void Runner::initTaskProvider() {
    openedFile = SD.open("/commands");
    if (!openedFile || !openedFile.available()) {
        Serial.println("Failed to open file");
        throw std::invalid_argument("No File");
    }

    auto line = openedFile.readStringUntil('\n');
    if (line.charAt(0) == 'd') {
        totalDistance = line.substring(1, line.length() - 1).toDouble();
    } else {
        Serial.println("Bad file - no distance");
        throw std::invalid_argument("bad file");
    }

    auto heightLine = openedFile.readStringUntil('\n');
    if (heightLine.charAt(0) == 'h') {
        auto height = heightLine.substring(1, heightLine.length() - 1).toDouble();
        // we actually dont need it, just validating
    } else {
        Serial.println("Bad file - no height");
        throw std::invalid_argument("bad file");
    }

    Serial.println("Total distance to travel: " + String(totalDistance));

    distanceSoFar = 0;
    progress = -1; // so 0% appears right away
    startPosition = movement->getCoordinates();
    targetPosition = startPosition;
    returningHome = false;
}

bool Runner::prepareRun(int speed, const char* job, TravelSettings travel) {
    if (running.exchange(true)) return false;
    this->speed = speed;
    this->travel = travel;
    current = {};
    stopRequested.store(false);
    completionFlag = 0;
    strlcpy(current.job, job, sizeof(current.job));
    return true;
}

void Runner::startFirstTask() {
    // The drawing loop runs on another core. Publish the task before allowing it to run.
    publish(startPosition);
    currentTask->startRunning();
    started.store(true);
}

bool Runner::start(int speed, const char* job, TravelSettings travel) {
    if (!prepareRun(speed, job, travel)) return false;
    try {
        initTaskProvider();
        currentTask = getNextTask();
        startFirstTask();
    } catch (const std::exception& error) {
        openedFile.close();
        Serial.println(error.what());
        running.store(false);
        return false;
    }
    return true;
}

bool Runner::startTravelTest(double offset, const char* job, TravelSettings travel) {
    if (!prepareRun(printSpeedSteps, job, travel)) return false;
    currentTask = nullptr;
    try {
        testCenter = startPosition = movement->getCoordinates();
        testOffset = offset;
        totalDistance = 4 * offset;
        distanceSoFar = 0;
        progress = -1;
        current.travelTest = true;
        targetPosition = Movement::Point(testCenter.x - offset, testCenter.y);
        current.move = 0;
        currentTask = new InterpolatingMovementTask(movement, targetPosition, speed, travel);
        testStartedAt = millis();
        if (travel.maxMotorRate > moveSpeedSteps) movement->setMotorRateLimit(travel.maxMotorRate);
        startFirstTask();
    } catch (const std::exception& error) {
        movement->setMotorRateLimit(moveSpeedSteps);
        delete currentTask;
        currentTask = nullptr;
        Serial.println(error.what());
        running.store(false);
        return false;
    }
    return true;
}

Task *Runner::getNextTask()
{
    if (current.travelTest) {
        if (current.move == 0) {
            targetPosition = Movement::Point(testCenter.x + testOffset, testCenter.y);
            testSweepStartedAt = millis();
        } else if (current.move == 1) {
            targetPosition = testCenter;
            current.sweepMs = millis() - testSweepStartedAt;
        } else {
            movement->setMotorRateLimit(moveSpeedSteps);
            publish(startPosition, true);
            return nullptr;
        }
        ++current.move;
        current.fraction = 0;
        return new InterpolatingMovementTask(movement, targetPosition, speed, travel);
    }
    if (openedFile.available())
    {
        auto line = openedFile.readStringUntil('\n');
        if (line.charAt(0) == 'p')
        {
            if (line.charAt(1) == '1')
            {
                current.penDown = true;
                //Serial.println("Pen down");
                return new PenTask(false, pen);
            }
            else
            {
                current.penDown = false;
                //Serial.println("Pen up");
                return new PenTask(true, pen);
            }
        }
        else
        {
            auto x = line.substring(0, line.indexOf(" ")).toDouble();
            auto y = line.substring(line.indexOf(" ") + 1).toDouble();
            targetPosition = Movement::Point(x, y);
            ++current.move;
            current.fraction = 0;
            return new InterpolatingMovementTask(movement, targetPosition, speed, current.penDown ? TravelSettings{} : travel);
        }
    }
    else
    {
        if (!returningHome) {
            returningHome = true;
            targetPosition = movement->getHomeCoordinates();
            ++current.move;
            current.fraction = 0;
            return new InterpolatingMovementTask(movement, targetPosition, speed, current.penDown ? TravelSettings{} : travel);
        } else {
            openedFile.close();
            publish(startPosition, true);
            if (movement->hasEstimatedPrintHome()) return nullptr;
            strlcpy(completedJob, current.job, sizeof(completedJob));
            completionFlag = completionMagic;
            delay(200);
            ESP.restart();
            // unreachable
            return NULL;
        }
    }
}

bool Runner::run()
{
    if (!started.load())
    {
        return false;
    }
    if (stopRequested.load()) {
        movement->haltPrintMotion();
        if (current.travelTest) movement->setMotorRateLimit(moveSpeedSteps);
        const auto reached = currentTask->name() == InterpolatingMovementTask::NAME
            ? static_cast<InterpolatingMovementTask*>(currentTask)->reachedPoint() : startPosition;
        delete currentTask;
        currentTask = nullptr;
        openedFile.close();
        pen->slowUp();
        current.penDown = false;
        current.stopped = true;
        publish(reached);
        display->showDrawingStopped();
        started.store(false);
        running.store(false);
        return true;
    }

    const bool taskDone = currentTask->isDone();
    if (currentTask->name() == InterpolatingMovementTask::NAME) {
        current.motorLimitReached |= static_cast<InterpolatingMovementTask*>(currentTask)->reachedMotorLimit();
    }
    if (taskDone)
    {
        if (currentTask->name() == InterpolatingMovementTask::NAME) {
            current.fraction = 1;
            auto distanceCovered = Movement::distanceBetweenPoints(startPosition, targetPosition);
            distanceSoFar += distanceCovered;
            startPosition = targetPosition;
            auto newProgress = totalDistance > 0 ? int(floor(distanceSoFar / totalDistance * 100)) : 0;
            if (newProgress > 100) {
                newProgress = 100;
            }
            if (progress != newProgress) {
                Serial.println("Progress: " + String(newProgress));
                progress = newProgress;
                display->showDrawing(progress);
            }
        }
        delete currentTask;
        currentTask = getNextTask();
        if (currentTask != NULL)
        {
            if (millis() - lastUpdate >= 100) publish(startPosition);
            currentTask->startRunning();
        }
        else
        {
            started.store(false);
            running.store(false);
        }
    } else if (millis() - lastUpdate >= 100 && currentTask->name() == InterpolatingMovementTask::NAME) {
        publish(static_cast<InterpolatingMovementTask*>(currentTask)->reachedPoint());
    }
    return false;
}

void Runner::dryRun() {
    initTaskProvider();
    auto task = getNextTask();
    auto index = 1;
    while (task != NULL) {
        //Serial.println(String(index));
        index = index + 1;
        delete task;
        task = getNextTask();
    }
    Serial.println("All done");
}
