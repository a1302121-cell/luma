#pragma once
#include <stdbool.h>

typedef enum { LPIdle, LPStarting, LPActive, LPRestoring, LPDetached } LPPhase;
static inline bool LPAvailable(LPPhase phase, bool possible, bool ready) {
    return phase == LPIdle && possible && ready;
}
static inline bool LPRequest(LPPhase *phase, bool possible, bool ready) {
    if (!LPAvailable(*phase, possible, ready)) return false;
    *phase = LPStarting;
    return true;
}
static inline bool LPStopped(LPPhase *phase) {
    bool pause = *phase == LPActive;
    if (*phase != LPDetached) *phase = LPIdle;
    return pause;
}
