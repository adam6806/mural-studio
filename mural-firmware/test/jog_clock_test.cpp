#include "../src/jog_clock.h"
#include <cassert>
#include <cstdlib>

int main() {
    JogClock clock;
    clock.start();
    uint32_t now = UINT32_MAX - 500;
    bool first = true;
    for (int left = -20; left <= 20; ++left) {
        for (int right = -20; right <= 20; ++right) {
            clock.segment(left, right);
            int actualLeft = 0;
            int actualRight = 0;
            int ticks = 0;
            while (clock.pending()) {
                if (!first) {
                    const auto early = clock.next(now + 833);
                    assert(!early.left && !early.right);
                    now += 834;
                }
                first = false;
                const auto pulse = clock.next(now);
                assert(pulse.left || pulse.right);
                actualLeft += pulse.left;
                actualRight += pulse.right;
                ++ticks;
            }
            assert(actualLeft == left && actualRight == right);
            assert(ticks == (std::abs(left) > std::abs(right) ? std::abs(left) : std::abs(right)));
        }
    }
    assert(clock.maxGapUs() == 834);
    clock.segment(0, -4);
    assert(clock.next(now + 2000).right == -1);
    assert(clock.maxGapUs() == 2000);
    assert(clock.next(now + 2000).right == 0);
    clock.start();
    clock.segment(2, 0);
    assert(clock.next(now + 2000).left == 1);
    assert(clock.maxGapUs() == 0);
}
