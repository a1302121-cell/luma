#include "../Luma/Playback.h"
#include <assert.h>
#include <stdio.h>

int main(void) {
    LumaWatch w = {0};
    for (int i = 1; i < 18; i++) assert(LumaCheck(&w,i,NAN,true,false,false)==LumaOK);
    assert(LumaCheck(&w,18,NAN,true,false,false)==LumaStartTimeout);
    assert(LumaCheck(&w,19,0,true,false,true)==LumaOK);
    for (int i=20;i<100;i++) assert(LumaCheck(&w,i,0,true,true,false)==LumaOK);
    for (int i=100;i<200;i++) assert(LumaCheck(&w,i,0,false,false,false)==LumaOK);
    assert(LumaCheck(&w,500,0,true,false,false)==LumaOK);
    for (int i=501;i<525;i++) assert(LumaCheck(&w,i,0,true,false,false)==LumaOK);
    assert(LumaCheck(&w,525,.25,true,false,true)==LumaOK);
    for (int i=526;i<550;i++) assert(LumaCheck(&w,i,.25,true,false,true)==LumaOK);
    assert(LumaCheck(&w,550,.25,true,false,true)==LumaBufferTimeout);
    assert(LumaCheck(&w,551,.6,true,false,true)==LumaOK);
    puts("AVPlayer 计时逻辑通过：起播、暂停、后台、挂起、恢复、缓冲与卡死");
}
