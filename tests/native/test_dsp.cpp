#include "../../app/src/main/cpp/dsp.h"
#include <cstdio>
#include <chrono>
int main(){
 gt::Engine e;e.init(48000);
 std::vector<float> in(48000),out(48000);
 for(int i=0;i<48000;i++)in[i]=0.3f*sin(2*M_PI*220*i/48000);
 auto rms=[&](int a,int b){double s=0;for(int i=a;i<b;i++)s+=out[i]*out[i];return sqrt(s/(b-a));};
 e.process(in.data(),out.data(),48000);
 printf("bypass rms %.4f (in 0.2121)\n",rms(24000,48000));
 // typical preset
 e.setPedal(gt::P_OD,true,0.45,0.5,0.5,0.5);e.setPedal(gt::P_CHORUS,true,0.45,0.5,0.5,0.5);
 e.setPedal(gt::P_DELAY,true,0.45,0.55,0.5,0.5);e.setPedal(gt::P_REVERB,true,0.5,0.5,0.5,0.5);
 e.setPedal(gt::P_CAB,true,0.6,0.5,0.5,0.5);
 auto t0=std::chrono::steady_clock::now();
 for(int r=0;r<20;r++)e.process(in.data(),out.data(),48000);
 auto t1=std::chrono::steady_clock::now();
 double ms=std::chrono::duration<double,std::milli>(t1-t0).count()/20;
 printf("typical preset rms %.4f peak-check cpu %.2f%% of realtime (desktop)\n",rms(24000,48000),ms/10);
 // all on finite
 for(int i=0;i<gt::P_COUNT;i++)e.setPedal(i,true,0.8,0.5,0.5,0.5);
 e.process(in.data(),out.data(),48000);
 float peak=0;bool finite=true;
 for(float v:out){peak=std::max(peak,std::fabs(v));if(!std::isfinite(v))finite=false;}
 printf("all-on peak %.3f finite %d\n",peak,(int)finite);
 // cab rolloff: 10k sine cab only
 gt::Engine e2;e2.init(48000);e2.setPedal(gt::P_CAB,true,0.6,0.5,0.5,0.5);
 for(int i=0;i<48000;i++)in[i]=0.3f*sin(2*M_PI*10000*i/48000);
 e2.process(in.data(),out.data(),48000);
 printf("cab 10k rms %.4f (%.1f dB vs in)\n",rms(24000,48000),20*log10(rms(24000,48000)/0.2121));
 return (peak<=1.0f&&finite)?0:1;
}
