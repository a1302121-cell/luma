#include <assert.h>
#include <stdio.h>
#include "../Luma/PiPState.h"
int main(void) {
    LPPhase p=LPIdle;
    assert(!LPRequest(&p,false,true));
    assert(!LPRequest(&p,true,false));
    assert(LPRequest(&p,true,true));
    assert(!LPRequest(&p,true,true));
    assert(!LPStopped(&p) && p==LPIdle);
    for (int i=0;i<10;i++) {
        assert(LPRequest(&p,true,true));
        p=LPActive;
        assert(!LPAvailable(p,true,true));
        p=LPRestoring;
        assert(!LPStopped(&p) && p==LPIdle);
    }
    p=LPActive;
    assert(LPStopped(&p) && !LPStopped(&p));
    p=LPDetached;
    assert(!LPStopped(&p) && !LPRequest(&p,true,true));
    puts("PiP phase guards PASS: unsupported, not ready, double start, aborted start, restore x10, close once, detached");
}
