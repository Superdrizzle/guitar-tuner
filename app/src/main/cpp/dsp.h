// Native low-latency pedal DSP (v0.15.0). Port of the Web Audio
// pedalboard (pedals.js) to C++ for the AAudio engine: same chain
// order, same cab models, same level matching. Differences for
// latency: drives use 2x oversampling with a short minimum-phase-ish
// FIR (group delay ~0.17 ms vs ~0.67 ms for the 4x/64-tap Web FIR)
// plus ADAA-style soft saturation; aliasing measured in host tests.
// Header-only so tests/native can compile it on desktop.
#pragma once
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <vector>
#include "cabs.h"

namespace gt {
inline float clampf(float v, float a, float b) { return v < a ? a : v > b ? b : v; }
inline float tau(float sec, float sr) { return 1.0f - std::exp(-1.0f / (sec * sr)); }

struct Biquad {
  float x1=0,x2=0,y1=0,y2=0,b0=1,b1=0,b2=0,a1=0,a2=0;
  void set(int type,float freq,float q,float sr,float gainDb=0){
    // 0 HP 1 peak 2 notch 3 LP 4 AP 5 lowshelf 6 highshelf
    freq=clampf(freq,10,sr*0.49f);
    double w=2*M_PI*freq/sr,cw=std::cos(w),sw=std::sin(w),al=sw/(2*q);
    double A=std::pow(10.0,gainDb/40.0),B0,B1,B2,A0,A1,A2;
    if(type==3){B0=(1-cw)/2;B1=1-cw;B2=B0;A0=1+al;A1=-2*cw;A2=1-al;}
    else if(type==0){B0=(1+cw)/2;B1=-(1+cw);B2=B0;A0=1+al;A1=-2*cw;A2=1-al;}
    else if(type==1){B0=1+al*A;B1=-2*cw;B2=1-al*A;A0=1+al/A;A1=-2*cw;A2=1-al/A;}
    else if(type==4){B0=1-al;B1=-2*cw;B2=1+al;A0=1+al;A1=-2*cw;A2=1-al;}
    else if(type==2){B0=1;B1=-2*cw;B2=1;A0=1+al;A1=-2*cw;A2=1-al;}
    else if(type==5){double t=2*std::sqrt(A)*al;
      B0=A*((A+1)-(A-1)*cw+t);B1=2*A*((A-1)-(A+1)*cw);B2=A*((A+1)-(A-1)*cw-t);
      A0=(A+1)+(A-1)*cw+t;A1=-2*((A-1)+(A+1)*cw);A2=(A+1)+(A-1)*cw-t;}
    else{double t=2*std::sqrt(A)*al;
      B0=A*((A+1)+(A-1)*cw+t);B1=-2*A*((A-1)+(A+1)*cw);B2=A*((A+1)+(A-1)*cw-t);
      A0=(A+1)-(A-1)*cw+t;A1=2*((A-1)-(A+1)*cw);A2=(A+1)-(A-1)*cw-t;}
    b0=B0/A0;b1=B1/A0;b2=B2/A0;a1=A1/A0;a2=A2/A0;
  }
  float tick(float x){float y=b0*x+b1*x1+b2*x2-a1*y1-a2*y2;
    x2=x1;x1=x;y2=y1;y1=y;return y;}
  void reset(){x1=x2=y1=y2=0;}
};

struct DelayLine{
  std::vector<float> buf;int pos=0;
  void init(int n){buf.assign(std::max(1,n),0);pos=0;}
  void write(float x){buf[pos]=x;pos=(pos+1)%(int)buf.size();}
  float read(float d)const{int n=buf.size();float p=pos-d;
    p=std::fmod(std::fmod(p,n)+n,n);int i=(int)p;float f=p-i;
    return buf[i]*(1-f)+buf[(i+1)%n]*f;}
  void clear(){std::fill(buf.begin(),buf.end(),0);}
};

// 2x oversampler, 16-tap windowed sinc at 2x rate (8 taps/phase).
// Group delay = (16-1)/2 samples at 2x = 3.75 base samples
// (~0.08 ms @48k) per FIR, ~0.16 ms interp+decim total.
struct Oversampler2x{
  float h[16];float inH[16]={};int inPos=0;float outH[16]={};int outPos=0;
  Oversampler2x(){
    const int N=16;const double fc=0.21;double sum=0;
    for(int n=0;n<N;n++){double m=n-(N-1)/2.0;
      double sinc=m==0?2*fc:std::sin(2*M_PI*fc*m)/(M_PI*m);
      double win=0.42-0.5*std::cos(2*M_PI*n/(N-1))+0.08*std::cos(4*M_PI*n/(N-1));
      h[n]=sinc*win;sum+=h[n];}
    for(int n=0;n<N;n++)h[n]/=sum;
  }
  // kind 0 OD 1 dist 2 fuzz; same waveshapers as pedals.js
  float process(float x,int kind,float k,float invTanhK,Biquad&pre,Biquad&post,Biquad&post2){
    inH[inPos]=x;float result=0;
    for(int phase=0;phase<2;phase++){
      float up=0;
      for(int j=0;j<8;j++)up+=inH[(inPos-j)&15]*h[phase+2*j];
      float v=pre.tick(up*2),y;
      if(kind==0)y=std::tanh(k*(v+0.08f*v*v))*invTanhK;
      else if(kind==1){y=k*v;y=y>1?1-0.16f/y:y<-1?-1-0.16f/y:y;}
      else{y=std::tanh(k*(v+0.25f*std::fabs(v)*v));
        y=(y<0?-1:1)*std::pow(std::fabs(y),0.55f);}
      outH[outPos]=post2.tick(post.tick(y));
      outPos=(outPos+1)&15;
      if(phase==1){float acc=0;
        for(int n=0;n<16;n++)acc+=outH[(outPos-1-n)&15]*h[n];
        result=acc;}
    }
    inPos=(inPos+1)&15;return result;
  }
};

// Pedal indices match PEDAL_DEFS order in app.js.
enum{ P_GATE,P_COMP,P_WAH,P_OD,P_DIST,P_FUZZ,P_VIBE,P_EQ,P_HARM,
      P_SYNTH,P_CHORUS,P_DELAY,P_REVERB,P_CAB,P_COUNT };

struct PedalParam{std::atomic<bool> on{false};
  std::atomic<float> amount{0.5f},p1{0.5f},p2{0.5f},p3{0.5f};};

class Engine{
public:
  PedalParam params[P_COUNT];
  std::atomic<int> cabType{2};
  std::atomic<float> master{0.8f};
  // Rig layer v0.16.0 (amp/transpose/doubler/mic/IR/order/eq9)
  std::atomic<bool> ampOn{false}; std::atomic<int> ampType{3};
  std::atomic<float> ampGain{0.45f},ampBass{0.55f},ampMid{0.65f},ampTreble{0.58f},
    ampPresence{0.6f},ampMaster{0.7f},transpose{0},doubler{0},parallel{0};
  std::atomic<int> micType{0};
  std::atomic<float> micDist{0.3f},micPos{0.3f},micBlend{0.5f},irMix{0},eqHp{0},eqLp{1};
  std::atomic<float> eq9[9]; std::atomic<int> postOrder[3];
  std::vector<float> irTaps; std::atomic<bool> irDirty{false};
  void setIR(const std::vector<float>&t){ irTaps=t; irDirty=true; }
  void markRigDirty(){ rigDirty=true; }
  void init(float sampleRate){
    sr=sampleRate;
    for(int i=0;i<P_COUNT;i++){mix[i]=0;amt[i]=params[i].amount.load();was[i]=false;}
    smoothC=tau(0.012f,sr);
    cGateAtk=tau(0.001f,sr);cGateRel=tau(0.09f,sr);cGateUp=tau(0.002f,sr);cGateDown=tau(0.05f,sr);
    cCompAtk=tau(0.004f,sr);cCompRel=tau(0.14f,sr);cCompGain=tau(0.01f,sr);
    cWahAtk=tau(0.003f,sr);cWahRel=tau(0.12f,sr);cSynthEnv=tau(0.02f,sr);
    cBb=1-std::exp(-2*M_PI*5200/sr);cDamp=1-std::exp(-2*M_PI*2800/sr);
    gateSide.set(0,120,0.7f,sr);
    auto mkDrive=[&](Drive&d,float hp,float lp){
      d.pre.set(0,hp,0.7f,sr*2);d.post.set(3,lp,0.7f,sr*2);
      d.post2.set(3,lp*1.5f,0.7f,sr*2);};
    mkDrive(od,140,4200);mkDrive(dist,90,5600);mkDrive(fuzz,110,3300);
    harmLine.init((int)(sr*0.16f));harmLP.set(3,5200,0.7f,sr);
    chorusLine.init((int)(sr*0.06f));chorusLP.set(3,6500,0.7f,sr);
    delayLine.init((int)(sr*1.5f));delayHP.set(0,180,0.7f,sr);
    synthLP.set(3,1800,0.9f,sr);
    float scale=sr/44100;
    const int combN[8]={1116,1188,1277,1356,1422,1491,1557,1617};
    const int apN[4]={556,441,341,225};
    for(int i=0;i<8;i++){combs[i].buf.assign(std::max(1,(int)std::lround(combN[i]*scale)),0);
      combs[i].pos=0;combs[i].lp=0;}
    for(int i=0;i<4;i++){allpasses[i].buf.assign(std::max(1,(int)std::lround(apN[i]*scale)),0);
      allpasses[i].pos=0;}
    verbPre.init((int)(sr*0.03f));
    for(int i=0;i<1024;i++)hann[i]=std::sin(M_PI*i/1024);
    cabDirty=true;eqDirty=true;rigDirty=true;
    for(int i=0;i<9;i++)eq9[i].store(0.5f);
    postOrder[0].store(10);postOrder[1].store(11);postOrder[2].store(12);
    transLine.init((int)(sr*0.16f));transLP.set(3,7000,0.7f,sr);
    dblLine.init((int)(sr*0.05f));
    for(int i=0;i<512;i++)irHist[i]=0; irPos=0;
  }
  void setPedal(int i,bool on,float amount,float p1,float p2,float p3){
    if(i<0||i>=P_COUNT)return;
    params[i].on.store(on);params[i].amount.store(amount);
    params[i].p1.store(p1);params[i].p2.store(p2);params[i].p3.store(p3);
    if(i==P_CAB)cabDirty=true; if(i==P_EQ)eqDirty=true;
  }
  void process(const float*in,float*out,int frames){ processStereo(in,out,nullptr,frames); }
  void processStereo(const float*in,float*out,float*outR,int frames){
    // block control
    bool act[P_COUNT];
    for(int i=0;i<P_COUNT;i++){
      bool on=params[i].on.load(std::memory_order_relaxed);
      act[i]=on||mix[i]>0.001f;
      if(act[i]&&!was[i])resetPedal(i);
      was[i]=act[i];
      mixT[i]=on?1:0;amtT[i]=params[i].amount.load(std::memory_order_relaxed);
    }
    if(rigDirty)applyRig();
    if(cabDirty||std::fabs(amt[P_CAB]-cabAmtApplied)>0.02f)applyCab();
    if(act[P_EQ]&&(eqDirty||std::fabs(amt[P_EQ]-eqAmtApplied)>0.02f)){
      eqDirty=false;eqAmtApplied=amt[P_EQ];float a=amt[P_EQ];
      auto db=[&](float v){return (v-0.5f)*24*a;};
      eqBass.set(5,160,0.8f,sr,db(params[P_EQ].p1.load()));
      eqMid.set(1,750,0.8f,sr,db(params[P_EQ].p2.load()));
      eqTreble.set(6,3400,0.8f,sr,db(params[P_EQ].p3.load()));
    }
    if(act[P_DELAY]){
      float tp=params[P_DELAY].p1.load();
      float target=0.06f*std::pow(23.3f,tp);
      delayTime+=(target-delayTime)*0.02f;
    }
    float odK=2+amt[P_OD]*16,odInv=0.9f/std::tanh(odK);
    float distK=3+amt[P_DIST]*30,fuzzK=8+amt[P_FUZZ]*60;
    for(int n=0;n<frames;n++){
      for(int i=0;i<P_COUNT;i++){
        mix[i]+=smoothC*(mixT[i]-mix[i]);
        amt[i]+=0.001f*(amtT[i]-amt[i]);
      }
      float x=in[n]; if(!std::isfinite(x))x=0;
      if(transpose.load(std::memory_order_relaxed)!=0){
        float ratio=std::pow(2.0f,transpose.load()/12),win=0.11f*sr;
        transLine.write(x);
        transPhase+=(1-ratio)/win;transPhase-=std::floor(transPhase);
        float p1=transPhase,p2=p1<0.5f?p1+0.5f:p1-0.5f;
        x=transLP.tick(transLine.read(96+p1*win)*hann[(int)(p1*1024)&1023]
          +transLine.read(96+p2*win)*hann[(int)(p2*1024)&1023])*1.15f;
      }
      bool ctrl16=(ctrl++&15)==0;
      if(act[P_GATE]){
        float a=amt[P_GATE],th=0.0035f+a*a*0.085f;
        float side=std::fabs(gateSide.tick(x));
        gateEnv+=(side>gateEnv?cGateAtk:cGateRel)*(side-gateEnv);
        if(gateEnv>th)gateHold=sr*0.06f;else if(gateHold>0)gateHold--;
        float target=(gateEnv>th*0.6f||gateHold>0)?1:0.04f;
        gateGain+=(target>gateGain?cGateUp:cGateDown)*(target-gateGain);
        x*=1-mix[P_GATE]*(1-gateGain);
      }
      if(act[P_COMP]){
        float a=amt[P_COMP],xx=x*x;
        compEnv+=(xx>compEnv?cCompAtk:cCompRel)*(xx-compEnv);
        if(ctrl16){
          float rmsDb=10*std::log10(compEnv+1e-12f);
          float th=-10-a*26,ratio=1.6f+a*9,knee=8,gr=0;
          if(rmsDb>th-knee/2){float over=rmsDb-th;
            float soft=over<knee/2?(over+knee/2)*(over+knee/2)/(2*knee):over;
            gr=soft*(1-1/ratio);}
          compTarget=std::pow(10.0f,-gr/20)*(1+a*4.6f);
        }
        compGain+=cCompGain*(compTarget-compGain);
        x*=1-mix[P_COMP]*(1-compGain);
      }
      if(act[P_WAH]){
        float a=amt[P_WAH],park=params[P_WAH].p1.load();
        float ax=std::fabs(x);
        wahEnv+=(ax>wahEnv?cWahAtk:cWahRel)*(ax-wahEnv);
        if(ctrl16){
          float parkFc=320*std::pow(2.0f,park*2.2f);
          float sweep=a*1.6f*std::min(1.0f,wahEnv*4);
          float fc=clampf(parkFc*std::pow(2.0f,sweep),250,3200);
          wahLogFc+=0.2f*(std::log(fc)-wahLogFc);
          wahF=2*std::sin(M_PI*std::exp(wahLogFc)/sr);
        }
        wahLow+=wahF*wahBand;
        float high=x-wahLow-0.28f*wahBand;
        wahBand+=wahF*high;
        float wet=x*0.35f+wahBand*1.6f+wahLow*0.4f;
        x=x*(1-mix[P_WAH])+wet*mix[P_WAH];
      }
      if(act[P_OD]){float wet=od.os.process(x,0,odK,odInv,od.pre,od.post,od.post2);
        x=x*(1-mix[P_OD])+wet*mix[P_OD]*(0.46f-amt[P_OD]*0.14f);}
      if(act[P_DIST]){float wet=dist.os.process(x,1,distK,0,dist.pre,dist.post,dist.post2);
        x=x*(1-mix[P_DIST])+wet*mix[P_DIST]*(0.44f-amt[P_DIST]*0.13f);}
      if(act[P_FUZZ]){float wet=fuzz.os.process(x,2,fuzzK,0,fuzz.pre,fuzz.post,fuzz.post2);
        x=x*(1-mix[P_FUZZ])+wet*mix[P_FUZZ]*(0.42f-amt[P_FUZZ]*0.12f);}
      if(act[P_VIBE]){
        float a=amt[P_VIBE],rate=0.25f+a*a*3.2f;
        vibePhase+=rate/sr;vibePhase-=std::floor(vibePhase);
        if((vibeTick++&31)==0){
          float ph=vibePhase*2*M_PI;
          float s=std::sin(ph);
          float throb=(s<0?-1:1)*std::pow(std::fabs(s),0.7f);
          float depth=0.25f+a*0.85f;
          const float bases[4]={180,520,1100,2400};
          for(int i=0;i<4;i++)
            vibeStages[i].set(4,clampf(bases[i]*std::pow(2.0f,depth*throb*(0.7f+i*0.15f)),60,sr*0.45f),0.9f,sr);
        }
        float wet=x+vibeFb*0.3f;
        for(int i=0;i<4;i++)wet=vibeStages[i].tick(wet);
        vibeFb=wet;float m=mix[P_VIBE];
        x=x*(1-0.45f*m)+(x*0.55f+wet*0.6f)*m;
      }
      if(act[P_EQ]){float wet=eqTreble.tick(eqMid.tick(eqBass.tick(x)));
        wet=eqHP.tick(wet);
        for(int bi=0;bi<9;bi++)wet=eq9B[bi].tick(wet);
        wet=eqLP.tick(wet);
        x=x*(1-mix[P_EQ])+wet*mix[P_EQ];}
      if(ampOn.load(std::memory_order_relaxed)){
        static const float drives[9]={0.35f,0.8f,0.7f,1.25f,2.1f,1.5f,1.0f,1.6f,0.45f};
        static const float sags[9]={0.25f,0.7f,0.4f,0.45f,0.3f,0.55f,0.6f,0.65f,0.2f};
        int at=std::max(0,std::min(8,ampType.load()));
        float v=ampHP.tick(x);
        v=ampBassB.tick(ampMidB.tick(v));
        sagEnv+=cSag*(std::fabs(v)-sagEnv);
        float sag=1-sags[at]*0.45f*std::min(1.0f,sagEnv*3);
        float k=(0.4f+ampGain.load()*3.2f)*drives[at]*sag;
        v=std::tanh(k*v+0.12f*k*v*v)/(0.55f+0.45f*std::tanh(k));
        v=ampPres.tick(ampTrebleB.tick(v));
        v=ampLP.tick(v);
        x=v*(0.35f+ampMaster.load()*0.95f)/(0.65f+drives[at]*0.42f);
      }
      if(act[P_HARM]){
        float semis=std::lround(amt[P_HARM]*24-12);
        float ratio=std::pow(2.0f,semis/12),win=0.11f*sr;
        harmLine.write(x);
        harmPhase+=(1-ratio)/win;harmPhase-=std::floor(harmPhase);
        float p1=harmPhase,p2=p1<0.5f?p1+0.5f:p1-0.5f;
        float wet=harmLP.tick(harmLine.read(96+p1*win)*hann[(int)(p1*1024)&1023]
                             +harmLine.read(96+p2*win)*hann[(int)(p2*1024)&1023]);
        float m=mix[P_HARM];x=x*(1-0.25f*m)+wet*0.62f*m;
      }
      if(act[P_SYNTH]){
        float a=amt[P_SYNTH];
        if(mix[P_SYNTH]>0.01f)synthTrack(x);
        synthEnv+=cSynthEnv*(std::min(1.0f,std::fabs(x)*7)-synthEnv);
        synthPhase+=synthFreq/sr;synthPhase-=std::floor(synthPhase);
        float osc=synthLP.tick((synthPhase*2-1)*0.62f+std::sin(M_PI*synthPhase)*0.55f);
        float m=mix[P_SYNTH];
        x=x*(1-a*0.5f*m)+osc*synthEnv*(0.16f+a*0.5f)*m;
      }
      float postDry=x;
      auto fxChorus=[&](){
      if(act[P_CHORUS]){
        float a=amt[P_CHORUS],rate=0.25f+a*2.2f;
        lfoPhase+=rate/sr;lfoPhase-=std::floor(lfoPhase);
        float tri=lfoPhase<0.5f?lfoPhase*4-1:3-lfoPhase*4;
        float ds=(7.5f+tri*(1.2f+a*3.4f))*sr/1000;
        chorusLine.write(x+chorusFb*0.14f);
        float wet=chorusLine.read(ds);
        bbSmooth+= cBb*(wet-bbSmooth);wet=bbSmooth;
        wet=chorusLP.tick(wet);chorusFb=wet;
        float m=mix[P_CHORUS];
        x=x*(1-0.28f*m)+wet*(0.4f+a*0.3f)*m;
      }
      };
      auto fxDelay=[&](){
      if(act[P_DELAY]){
        float a=amt[P_DELAY];
        float echo=delayLine.read(delayTime*sr);
        delayDamp+=cDamp*(echo-delayDamp);
        float fb=std::tanh(delayHP.tick(delayDamp)*1.4f)*0.72f;
        delayLine.write((parallel.load()>0?postDry:x)+fb*(0.16f+a*0.6f));
        x+=echo*(0.15f+a*0.48f)*mix[P_DELAY];
      }
      };
      auto fxReverb=[&](){
      if(act[P_REVERB]){
        float a=amt[P_REVERB],fb=0.7f+a*0.24f;
        verbPre.write(parallel.load()>0?postDry:x);
        float pre=verbPre.read(0.012f*sr),wet=0;
        for(int i=0;i<8;i++){auto&c=combs[i];float y=c.buf[c.pos];
          c.lp+=0.68f*(y-c.lp);c.buf[c.pos]=pre*0.24f+c.lp*fb;
          c.pos=c.pos+1==(int)c.buf.size()?0:c.pos+1;wet+=y;}
        wet*=0.125f;
        for(int i=0;i<4;i++){auto&ap=allpasses[i];float y=ap.buf[ap.pos];
          float v=wet+y*0.5f;ap.buf[ap.pos]=v;
          ap.pos=ap.pos+1==(int)ap.buf.size()?0:ap.pos+1;wet=y-v*0.5f;}
        float m=mix[P_REVERB];
        x=parallel.load()>0?x+wet*(0.55f+a*1.5f)*m*parallel.load():x*(1-a*0.4f*m)+wet*(0.55f+a*1.5f)*m;
      }
      };
      for(int oi=0;oi<3;oi++){int fx=postOrder[oi].load(std::memory_order_relaxed);
        if(fx==10)fxChorus();else if(fx==11)fxDelay();else fxReverb();}
      if(act[P_CAB]){
        float y=x;
        for(int i=0;i<cabCount;i++)y=cabSections[i].tick(y);
        y*=cabGain;
        x=x*(1-mix[P_CAB])+y*mix[P_CAB];
      }
      if(act[P_CAB]){
        float micWet=micLP.tick(micPeak.tick(micHP.tick(x)));
        float bl=micBlend.load()*0.7f;
        x=x*(1-bl)+micWet*bl;
      }
      if(irMix.load()>0&&!irTaps.empty()){
        irHist[irPos]=x;float acc=0;
        int nt=std::min<int>(irTaps.size(),512);
        for(int ti=0;ti<nt;ti++)acc+=irHist[(irPos-ti)&511]*irTaps[ti];
        irPos=(irPos+1)&511;
        x=x*(1-irMix.load())+acc*irMix.load();
      }
      float dc=x-dcX+0.995f*dcY;dcX=x;dcY=dc;
      float y=dc*master.load(std::memory_order_relaxed);
      float ay=std::fabs(y);
      if(ay>0.85f)y=(y<0?-1:1)*(0.85f+0.15f*std::tanh((ay-0.85f)/0.15f));
      float yy=std::isfinite(y)?clampf(y,-1,1):0;
      out[n]=yy;
      if(outR){
        dblLine.write(yy);
        dblPhase+=0.35f/sr;dblPhase-=std::floor(dblPhase);
        float dly=(11+std::sin(dblPhase*2*M_PI)*2.5f)*sr/1000;
        float wet=dblLine.read(dly);float d=doubler.load();
        outR[n]=clampf(yy*(1-d*0.55f)+wet*d*0.85f,-1,1);
        out[n]=clampf(yy*(1-d*0.15f)+dblLine.read(0.004f*sr)*d*0.3f,-1,1);
      }
    }
  }
private:
  struct Drive{Biquad pre,post,post2;Oversampler2x os;};
  struct Comb{std::vector<float>buf;int pos=0;float lp=0;};
  struct AP{std::vector<float>buf;int pos=0;};
  float sr=48000,smoothC=0.001f;
  float cGateAtk,cGateRel,cGateUp,cGateDown,cCompAtk,cCompRel,cCompGain,cWahAtk,cWahRel,cSynthEnv,cBb,cDamp;
  float mix[P_COUNT]={},amt[P_COUNT]={},mixT[P_COUNT]={},amtT[P_COUNT]={};
  bool was[P_COUNT]={};
  int ctrl=0;
  Biquad gateSide;float gateEnv=0,gateGain=1,gateHold=0;
  float compEnv=0,compGain=1,compTarget=1;
  float wahLow=0,wahBand=0,wahEnv=0,wahLogFc=6.55f,wahF=0.09f;
  Biquad vibeStages[4];float vibeFb=0,vibePhase=0;int vibeTick=0;
  Biquad eqBass,eqMid,eqTreble;bool eqDirty=true;float eqAmtApplied=-1;
  Drive od,dist,fuzz;
  DelayLine harmLine;Biquad harmLP;float harmPhase=0;float hann[1024]={};
  float synthBuf[1024]={};int synthPos=0,synthCount=0;
  float synthFreq=110,synthPhase=0,synthEnv=0;Biquad synthLP;
  DelayLine chorusLine;Biquad chorusLP;float lfoPhase=0,bbSmooth=0,chorusFb=0;
  DelayLine delayLine;Biquad delayHP;float delayDamp=0,delayTime=0.34f;
  Comb combs[8];AP allpasses[4];DelayLine verbPre;
  Biquad cabSections[10];int cabCount=10;float cabGain=0.86f;
  bool cabDirty=true;float cabAmtApplied=-1;
  float dcX=0,dcY=0;
  DelayLine transLine,dblLine;Biquad transLP;
  float transPhase=0,dblPhase=0,sagEnv=0,cSag=0.001f;
  Biquad ampBassB,ampMidB,ampTrebleB,ampPres,ampHP,ampLP;
  Biquad micLP,micPeak,micHP,eq9B[9],eqHP,eqLP;
  float irHist[512]={};int irPos=0;bool rigDirty=true;
  void applyRig(){
    cSag=tau(0.08f,sr);
    auto db=[](float v){return (v-0.5f)*20;};
    ampHP.set(0,ampType.load()==8?35:70,0.7f,sr);
    ampBassB.set(5,180,0.8f,sr,db(ampBass.load()));
    ampMidB.set(1,650,0.8f,sr,db(ampMid.load()));
    ampTrebleB.set(6,3200,0.8f,sr,db(ampTreble.load()));
    ampPres.set(1,5200,1.1f,sr,db(ampPresence.load())*0.7f);
    ampLP.set(3,ampType.load()==8?9000:7500,0.7f,sr);
    float micTop=micType.load()==1?6500:micType.load()==2?11000:8500;
    micLP.set(3,micTop*(1-micDist.load()*0.45f)*(1-micPos.load()*0.35f),0.7f,sr);
    micPeak.set(1,2800-micPos.load()*1400,1.2f,sr,
      (micType.load()==0?3:micType.load()==2?1.5f:-1)*(1-micPos.load()*0.7f));
    micHP.set(0,55+micDist.load()*90,0.7f,sr);
    const float freqs[9]={63,125,250,500,1000,2000,4000,8000,12000};
    for(int i=0;i<9;i++)eq9B[i].set(1,freqs[i],1.1f,sr,(eq9[i].load()-0.5f)*24);
    eqHP.set(0,20+eqHp.load()*eqHp.load()*380,0.7f,sr);
    float lpv=1-eqLp.load();
    eqLP.set(3,18000-lpv*lpv*14000,0.7f,sr);
    rigDirty=false;
  }
  void applyCab(){
    int t=clampf(cabType.load(),0,15);
    const CabModel&model=kCabs[t];
    float bright=0.72f+amt[P_CAB]*0.62f;
    for(int i=0;i<model.count;i++){
      const CabSection&s=model.s[i];
      float f=s.type==3?s.freq*bright:s.freq;
      float g=(s.type==1&&s.freq>2000)?s.gain*(0.7f+amt[P_CAB]*0.6f):s.gain;
      cabSections[i].set(s.type,f,s.q,sr,g);
    }
    cabCount=model.count;cabGain=model.gain;
    cabAmtApplied=amt[P_CAB];cabDirty=false;
  }
  void resetPedal(int i){
    if(i==P_DELAY)delayLine.clear();
    else if(i==P_CHORUS){chorusLine.clear();chorusFb=0;}
    else if(i==P_HARM)harmLine.clear();
    else if(i==P_REVERB){for(auto&c:combs){std::fill(c.buf.begin(),c.buf.end(),0);c.lp=0;}
      for(auto&a:allpasses)std::fill(a.buf.begin(),a.buf.end(),0);verbPre.clear();}
    else if(i==P_VIBE)vibeFb=0;
    else if(i==P_SYNTH)synthEnv=0;
    else if(i==P_GATE){gateGain=1;gateEnv=0;}
    else if(i==P_COMP){compGain=1;compEnv=0;}
    else if(i==P_WAH)wahEnv=0;
  }
  void synthTrack(float x){
    if((synthCount++&1)==0){synthBuf[synthPos]=x;synthPos=(synthPos+1)%1024;}
    if(synthCount%512!=0)return;
    float sr2=sr/2;int minLag=(int)(sr2/800),maxLag=(int)std::ceil(sr2/55);
    float bestCorr=0.55f,energy=0;int bestLag=0;
    for(int i=0;i<384;i++){float v=synthBuf[(synthPos+i)%1024];energy+=v*v;}
    if(energy<1e-5f)return;
    for(int lag=minLag;lag<=maxLag;lag+=2){
      float corr=0;
      for(int i=0;i<384;i++)corr+=synthBuf[(synthPos+i)%1024]*synthBuf[(synthPos+i+lag)%1024];
      corr/=energy;
      if(corr>bestCorr){bestCorr=corr;bestLag=lag;}
    }
    if(bestLag>0){float target=sr2/bestLag;
      while(target>synthFreq*1.9f)target/=2;
      while(target<synthFreq*0.52f)target*=2;
      synthFreq+=(target-synthFreq)*0.5f;}
  }
};
} // namespace gt
