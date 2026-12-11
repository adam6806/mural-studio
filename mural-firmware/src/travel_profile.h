#pragma once

#include <algorithm>
#include <cmath>

struct TravelSettings {
    double speed = 0;         // mm/s along the wall
    double acceleration = 0;  // mm/s² along the wall
    bool useMotorSpeedLimit = false;

    bool enabled() const {
        return (useMotorSpeedLimit || (speed >= 5 && speed <= 40)) &&
            acceleration >= 5 && acceleration <= 80;
    }
};

// A rest-to-rest profile for an entire pen-up line, including the brake ramp.
class TravelProfile {
    double length = 0;
    double acceleration = 0;
    double peak = 0;
    double rampDistance = 0;
    double rampTime = 0;
    double total = 0;

public:
    TravelProfile() = default;

    TravelProfile(double length, const TravelSettings& settings) : length(length), acceleration(settings.acceleration) {
        if (length <= 0 || !settings.enabled()) return;
        const double rampPeak = std::sqrt(acceleration * length);
        // In a motor-limit sweep, the belt step rate caps each segment downstream.
        peak = settings.useMotorSpeedLimit ? rampPeak : std::min(settings.speed, rampPeak);
        rampTime = peak / acceleration;
        rampDistance = peak * rampTime / 2;
        total = 2 * rampTime + std::max(0.0, length - 2 * rampDistance) / peak;
    }

    bool active() const { return peak > 0; }

    double timeAt(double distance) const {
        if (!active() || distance <= 0) return 0;
        if (distance >= length) return total;
        if (distance <= rampDistance) return std::sqrt(2 * distance / acceleration);
        if (distance >= length - rampDistance) return total - std::sqrt(2 * (length - distance) / acceleration);
        return rampTime + (distance - rampDistance) / peak;
    }
};
