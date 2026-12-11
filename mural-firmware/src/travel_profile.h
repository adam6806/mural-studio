#pragma once

#include <algorithm>
#include <cmath>

struct TravelSettings {
    double speed = 0;         // mm/s along the wall
    double acceleration = 0;  // mm/s² along the wall
    bool useMotorSpeedLimit = false;
    int minMotorRate = 0;
    int maxMotorRate = 0;

    bool enabled() const {
        return (useMotorSpeedLimit || (speed >= 5 && speed <= 40)) &&
            acceleration >= 5 && acceleration <= 80;
    }
};

// A profile for an entire pen-up line that starts and ends at the local speed floor.
class TravelProfile {
    double length = 0;
    double acceleration = 0;
    double floorSpeed = 0;
    double peak = 0;
    double rampDistance = 0;
    double rampTime = 0;
    double total = 0;

public:
    TravelProfile(double length, const TravelSettings& settings, double floorSpeed)
        : length(length), acceleration(settings.acceleration), floorSpeed(floorSpeed) {
        const double rampPeak = std::sqrt(floorSpeed * floorSpeed + acceleration * length);
        // In a motor-limit sweep, the belt step rate caps each segment downstream.
        peak = settings.useMotorSpeedLimit ? rampPeak : std::max(floorSpeed, std::min(settings.speed, rampPeak));
        rampTime = (peak - floorSpeed) / acceleration;
        rampDistance = (floorSpeed + peak) * rampTime / 2;
        total = 2 * rampTime + std::max(0.0, length - 2 * rampDistance) / peak;
    }

    double timeAt(double distance) const {
        if (distance <= 0) return 0;
        if (distance >= length) return total;
        if (distance <= rampDistance) return rampTimeAt(distance);
        if (distance >= length - rampDistance) return total - rampTimeAt(length - distance);
        return rampTime + (distance - rampDistance) / peak;
    }

private:
    double rampTimeAt(double distance) const {
        return 2 * distance / (floorSpeed + std::sqrt(floorSpeed * floorSpeed + 2 * acceleration * distance));
    }
};
