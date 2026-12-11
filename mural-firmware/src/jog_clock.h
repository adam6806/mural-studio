#pragma once

#include <stdint.h>

class JogClock {
    static constexpr uint32_t intervalUs = 834;
    uint32_t lastPulse = 0;
    uint32_t maxGap = 0;
    bool firstPulse = true;
    int ticksLeft = 0;
    int ticksPerSegment = 0;
    int leftSteps = 0;
    int rightSteps = 0;
    int leftError = 0;
    int rightError = 0;
    int leftDirection = 0;
    int rightDirection = 0;

public:
    struct Pulse { int left; int right; };

    void start() {
        ticksLeft = 0;
        maxGap = 0;
        firstPulse = true;
    }

    void segment(int left, int right) {
        leftSteps = left < 0 ? -left : left;
        rightSteps = right < 0 ? -right : right;
        leftDirection = left < 0 ? -1 : 1;
        rightDirection = right < 0 ? -1 : 1;
        ticksPerSegment = leftSteps > rightSteps ? leftSteps : rightSteps;
        ticksLeft = ticksPerSegment;
        leftError = rightError = ticksPerSegment / 2;
    }

    bool pending() const { return ticksLeft > 0; }
    uint32_t maxGapUs() const { return maxGap; }

    Pulse next(uint32_t now) {
        const uint32_t elapsed = now - lastPulse;
        if (!pending() || (!firstPulse && elapsed < intervalUs)) return {0, 0};
        if (!firstPulse && elapsed > maxGap) maxGap = elapsed;
        lastPulse = now;
        firstPulse = false;
        --ticksLeft;
        leftError += leftSteps;
        rightError += rightSteps;
        Pulse pulse{0, 0};
        if (leftError >= ticksPerSegment) { leftError -= ticksPerSegment; pulse.left = leftDirection; }
        if (rightError >= ticksPerSegment) { rightError -= ticksPerSegment; pulse.right = rightDirection; }
        return pulse;
    }
};
