// Foreground playback time only. Shared by the AVPlayer watchdog and host tests.
#ifndef LUMA_PLAYBACK_H
#define LUMA_PLAYBACK_H
#include <stdbool.h>
#include <math.h>

typedef struct {
    double lastTime;
    double position;
    double waiting;
    bool started;
} LumaWatch;
typedef enum { LumaOK, LumaStartTimeout, LumaBufferTimeout } LumaLimit;

static inline LumaLimit LumaCheck(LumaWatch *s, double now, double position,
                                  bool active, bool paused, bool advancing) {
    double delta = now - s->lastTime;
    s->lastTime = now;
    // A large gap is normally suspension, an interruption or a delayed run loop.
    if (!active || paused || delta < 0 || delta > 3.0) {
        s->waiting = 0;
        s->position = position;
        return LumaOK;
    }
    if (advancing && isfinite(position) &&
        (!s->started || !isfinite(s->position) || fabs(s->position - position) > .01)) {
        s->started = true;
        s->position = position;
        s->waiting = 0;
        return LumaOK;
    }
    s->waiting += delta;
    if (s->started) return s->waiting >= 25 ? LumaBufferTimeout : LumaOK;
    return s->waiting >= 18 ? LumaStartTimeout : LumaOK;
}
#endif
