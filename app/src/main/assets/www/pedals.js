// Simulated guitar pedalboard for digital input — v0.13.0 (15 cabinets), lag pass v0.12.0
// (zero-cost bypass, precomputed coefficients, control-rate updates;
// see docs/LATENCY.md), quality pass v0.9.0,
// wah/vibe/EQ + delay-time added v0.10.0 for the preset system.
//
// Source repo provided originally: ToobAmp (rerdavies/ToobAmp, MIT) —
// high-quality LV2 guitar plugins. This is a Web Audio (AudioWorklet)
// reimplementation in that spirit, NOT ToobAmp code: CE-2-style chorus,
// damped-feedback delay, Freeverb-style reverb, oversampled gain stages.
// See docs/PEDALS-CABINETS.md for the audit, sources and licenses.
//
// One quality standard for every pedal:
//  - sample-rate-scaled coefficients (identical behaviour 44.1/48/96 kHz)
//  - 4x oversampling with windowed-sinc FIR interpolation/decimation on
//    every nonlinear stage (overdrive, distortion, fuzz)
//  - smoothed on/off crossfades + smoothed amounts (no clicks/zipper)
//  - level-matched outputs, DC blocking, soft-knee output limiter
//  - wah: resonant state-variable filter, envelope sweep around a
//    park position (parked = static filter, Morello/Jones style)
//  - vibe: Uni-Vibe-style 4-stage allpass phaser, asymmetric throb LFO
//  - EQ: 3-band (lowshelf/peak/highshelf), amount scales the curve
//  - cabinets: modeled multi-resonator biquad cascades (speaker resonance,
//    cone breakup peaks/notches, steep HF rolloff), full-wet when on.
//    These are MODELS, not captured impulse responses — labeled as such.
(function (global) {
  "use strict";

  var WORKLET_SRC = `
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const tauCoeff=(seconds,sr)=>1-Math.exp(-1/(seconds*sr));
class OnePole{constructor(){this.y=0;}lp(x,a){this.y+=a*(x-this.y);return this.y;}}
class Biquad{
  constructor(){this.x1=0;this.x2=0;this.y1=0;this.y2=0;this.b0=1;this.b1=0;this.b2=0;this.a1=0;this.a2=0;}
  set(type,freq,q,sr,gainDb){
    freq=clamp(freq,10,sr*0.49);
    const w=2*Math.PI*freq/sr,cw=Math.cos(w),sw=Math.sin(w),alpha=sw/(2*q);
    const A=Math.pow(10,(gainDb||0)/40);
    let b0,b1,b2,a0,a1,a2;
    if(type==='lowpass'){b0=(1-cw)/2;b1=1-cw;b2=(1-cw)/2;a0=1+alpha;a1=-2*cw;a2=1-alpha;}
    else if(type==='highpass'){b0=(1+cw)/2;b1=-(1+cw);b2=(1+cw)/2;a0=1+alpha;a1=-2*cw;a2=1-alpha;}
    else if(type==='peak'){b0=1+alpha*A;b1=-2*cw;b2=1-alpha*A;a0=1+alpha/A;a1=-2*cw;a2=1-alpha/A;}
    else if(type==='allpass'){b0=1-alpha;b1=-2*cw;b2=1+alpha;a0=1+alpha;a1=-2*cw;a2=1-alpha;}
    else if(type==='notch'){b0=1;b1=-2*cw;b2=1;a0=1+alpha;a1=-2*cw;a2=1-alpha;}
    else if(type==='lowshelf'){const t=2*Math.sqrt(A)*alpha;
      b0=A*((A+1)-(A-1)*cw+t);b1=2*A*((A-1)-(A+1)*cw);b2=A*((A+1)-(A-1)*cw-t);
      a0=(A+1)+(A-1)*cw+t;a1=-2*((A-1)+(A+1)*cw);a2=(A+1)+(A-1)*cw-t;}
    else if(type==='highshelf'){const t=2*Math.sqrt(A)*alpha;
      b0=A*((A+1)+(A-1)*cw+t);b1=-2*A*((A-1)+(A+1)*cw);b2=A*((A+1)+(A-1)*cw-t);
      a0=(A+1)-(A-1)*cw+t;a1=2*((A-1)-(A+1)*cw);a2=(A+1)-(A-1)*cw-t;}
    else{b0=1;b1=0;b2=0;a0=1;a1=0;a2=0;}
    this.b0=b0/a0;this.b1=b1/a0;this.b2=b2/a0;this.a1=a1/a0;this.a2=a2/a0;
  }
  tick(x){const y=this.b0*x+this.b1*this.x1+this.b2*this.x2-this.a1*this.y1-this.a2*this.y2;
    this.x2=this.x1;this.x1=x;this.y2=this.y1;this.y1=y;return y;}
}
class DelayLine{
  constructor(maxSamples){this.buf=new Float32Array(maxSamples);this.pos=0;}
  write(x){this.buf[this.pos]=x;this.pos=(this.pos+1)%this.buf.length;}
  read(d){let p=this.pos-d;const n=this.buf.length;p=((p%n)+n)%n;
    const i=Math.floor(p),f=p-i;return this.buf[i]*(1-f)+this.buf[(i+1)%n]*f;}
}
// 4x oversampler: Blackman windowed-sinc FIR (64 taps at 4x rate),
// polyphase interpolation + FIR decimation. Proper anti-aliasing for
// waveshapers, unlike zero-stuffing into a one-pole.
class Oversampler{
  constructor(){
    const N=64,fc=0.105; // cycles/sample at 4x rate (~0.42*sr passband)
    this.h=new Float32Array(N);let sum=0;
    for(let n=0;n<N;n++){
      const m=n-(N-1)/2;
      const sinc=m===0?2*fc:Math.sin(2*Math.PI*fc*m)/(Math.PI*m);
      const win=0.42-0.5*Math.cos(2*Math.PI*n/(N-1))+0.08*Math.cos(4*Math.PI*n/(N-1));
      this.h[n]=sinc*win;sum+=this.h[n];
    }
    for(let n=0;n<N;n++)this.h[n]/=sum;
    this.inHist=new Float32Array(32);this.inPos=0;
    this.outHist=new Float32Array(N);this.outPos=0;
  }
  // kind: 0=overdrive 1=distortion 2=fuzz. Shape inlined (the old code
  // allocated a closure per sample per drive). Rings are power-of-two
  // sized, so masks replace modulo in the hot loop. 4x quality unchanged.
  process(x,kind,k,invTanhK,pre,post,post2){
    this.inHist[this.inPos]=x;
    let result=0;
    for(let phase=0;phase<4;phase++){
      let up=0;
      for(let j=0;j<16;j++)up+=this.inHist[(this.inPos-j)&31]*this.h[phase+4*j];
      let v=pre.tick(up*4),y;
      if(kind===0)y=Math.tanh(k*(v+0.08*v*v))*invTanhK;
      else if(kind===1){y=k*v;y=y>1?1-0.16/y:y<-1?-1-0.16/y:y;}
      else{y=Math.tanh(k*(v+0.25*Math.abs(v)*v));
        y=(y<0?-1:1)*Math.pow(Math.abs(y),0.55);}
      this.outHist[this.outPos]=post2.tick(post.tick(y));
      this.outPos=(this.outPos+1)&63;
      if(phase===3){
        let acc=0;
        for(let n=0;n<64;n++)acc+=this.outHist[(this.outPos-1-n)&63]*this.h[n];
        result=acc;
      }
    }
    this.inPos=(this.inPos+1)&31;
    return result;
  }
}
// Modeled cabinets: [type,freq,Q,gainDb] cascades. Speaker resonance,
// box thump, mid character, cone-breakup presence peak + notch, then
// three lowpass biquads for the steep real-speaker HF rolloff.
const CAB_MODELS={
  twin:{gain:0.82,sections:[['highpass',72,0.8,0],['peak',108,1.1,3.0],['peak',420,1.0,-3.2],
    ['peak',900,1.2,-2.0],['peak',2400,1.4,2.2],['peak',4300,1.6,3.6],['notch',6600,2.5,0],
    ['lowpass',5600,0.7,0],['lowpass',6500,0.7,0],['lowpass',7500,0.7,0]]},
  ac30:{gain:0.78,sections:[['highpass',92,0.8,0],['peak',140,1.1,2.0],['peak',720,1.1,2.6],
    ['peak',1600,1.3,3.0],['peak',3200,1.5,4.6],['peak',4900,1.8,2.0],['notch',7200,2.5,0],
    ['lowpass',6000,0.7,0],['lowpass',6900,0.7,0],['lowpass',7900,0.7,0]]},
  greenback:{gain:0.86,sections:[['highpass',80,0.8,0],['peak',105,1.0,4.6],['peak',350,1.0,1.6],
    ['peak',820,1.2,2.6],['peak',1800,1.4,-1.6],['peak',2600,1.5,3.2],['peak',3900,1.8,-2.4],
    ['lowpass',4400,0.7,0],['lowpass',5100,0.7,0],['lowpass',5900,0.7,0]]},
  champ:{gain:0.80,sections:[['highpass',110,0.9,0],['peak',180,1.2,2.6],['peak',650,1.1,1.8],
    ['peak',1500,1.3,2.8],['peak',3000,1.6,3.4],['notch',5600,2.5,0],
    ['lowpass',4800,0.7,0],['lowpass',5600,0.7,0],['lowpass',6500,0.7,0]]},
  slant:{gain:0.84,sections:[['highpass',76,0.8,0],['peak',98,1.0,5.2],['peak',300,1.0,1.2],
    ['peak',760,1.2,2.2],['peak',1500,1.4,-2.2],['peak',2900,1.5,3.8],['peak',4600,1.8,1.0],
    ['lowpass',5200,0.7,0],['lowpass',6100,0.7,0],['lowpass',7100,0.7,0]]},
  // v0.13.0: 10 more popular/recommended cab styles (models, no logos).
  orange412:{gain:0.84,sections:[['highpass',78,0.8,0],['peak',95,1.0,5.0],['peak',650,1.1,2.2],
    ['peak',1400,1.3,1.2],['peak',2800,1.5,6.5],['notch',5200,2.5,0],['peak',3900,1.8,-1.0],
    ['lowpass',5000,0.7,0],['lowpass',5800,0.7,0],['lowpass',6700,0.7,0]]},
  tweed410:{gain:0.80,sections:[['highpass',95,0.8,0],['peak',160,1.1,2.4],['peak',500,1.0,-1.2],
    ['peak',1200,1.2,2.6],['peak',2800,1.5,3.2],['peak',4500,1.7,1.2],['notch',6200,2.5,0],
    ['lowpass',5200,0.7,0],['lowpass',6100,0.7,0],['lowpass',7100,0.7,0]]},
  britstack:{gain:0.82,sections:[['highpass',70,0.8,0],['peak',88,1.0,6.0],['peak',250,1.0,2.0],
    ['peak',700,1.2,2.2],['peak',1600,1.4,-2.0],['peak',3000,1.5,4.0],['peak',4700,1.8,0.8],
    ['lowpass',5000,0.7,0],['lowpass',5900,0.7,0],['lowpass',6900,0.7,0]]},
  recto412:{gain:0.85,sections:[['highpass',72,0.8,0],['peak',82,1.0,6.5],['peak',320,1.0,-2.0],
    ['peak',900,1.2,-2.5],['peak',2400,1.5,3.0],['peak',4200,1.8,2.0],['notch',5800,2.5,0],
    ['lowpass',4200,0.7,0],['lowpass',5000,0.7,0],['lowpass',5900,0.7,0]]},
  evh412:{gain:0.83,sections:[['highpass',80,0.8,0],['peak',100,1.0,4.2],['peak',450,1.0,1.2],
    ['peak',1100,1.2,2.0],['peak',2600,1.5,4.5],['peak',5000,1.8,1.2],['notch',6800,2.5,0],
    ['lowpass',5400,0.7,0],['lowpass',6300,0.7,0],['lowpass',7300,0.7,0]]},
  friedman412:{gain:0.85,sections:[['highpass',78,0.8,0],['peak',102,1.0,4.5],['peak',380,1.0,2.0],
    ['peak',850,1.2,2.8],['peak',2100,1.4,-1.2],['peak',3200,1.5,3.5],['peak',4400,1.8,-1.6],
    ['lowpass',4700,0.7,0],['lowpass',5500,0.7,0],['lowpass',6500,0.7,0]]},
  hiwatt412:{gain:0.80,sections:[['highpass',85,0.8,0],['peak',110,1.0,2.2],['peak',600,1.0,1.0],
    ['peak',1800,1.3,1.6],['peak',3500,1.5,2.6],['peak',5500,1.8,1.2],['notch',7400,2.5,0],
    ['lowpass',6200,0.7,0],['lowpass',7100,0.7,0],['lowpass',8100,0.7,0]]},
  deluxe112:{gain:0.80,sections:[['highpass',88,0.8,0],['peak',125,1.1,2.6],['peak',400,1.0,-3.0],
    ['peak',1000,1.2,-1.2],['peak',2600,1.5,3.0],['peak',4800,1.7,3.0],['notch',6600,2.5,0],
    ['lowpass',5800,0.7,0],['lowpass',6700,0.7,0],['lowpass',7700,0.7,0]]},
  bogner212:{gain:0.84,sections:[['highpass',76,0.8,0],['peak',92,1.0,5.0],['peak',300,1.0,1.6],
    ['peak',750,1.2,1.2],['peak',2000,1.4,-1.6],['peak',3000,1.5,3.2],['peak',4500,1.8,-1.0],
    ['lowpass',4800,0.7,0],['lowpass',5600,0.7,0],['lowpass',6600,0.7,0]]},
  bass810:{gain:0.88,sections:[['highpass',38,0.8,0],['peak',55,1.0,5.0],['peak',120,1.0,2.5],
    ['peak',400,1.0,-1.5],['peak',900,1.2,1.5],['peak',2500,1.5,2.0],['peak',4500,1.8,1.0],
    ['lowpass',5200,0.7,0],['lowpass',6500,0.7,0],['lowpass',8000,0.7,0]]},
  metalstack:{gain:0.82,sections:[['highpass',66,0.8,0],['peak',78,1.0,7.0],['peak',220,1.0,2.0],
    ['peak',600,1.1,-2.0],['peak',1400,1.3,-2.0],['peak',2800,1.5,4.2],['peak',4500,1.8,1.0],
    ['lowpass',4400,0.7,0],['lowpass',5200,0.7,0],['lowpass',6200,0.7,0]]}
};
const AMP_MODELS={clean:{drive:0.35,sag:0.25},tweed:{drive:0.8,sag:0.7},
chime:{drive:0.7,sag:0.4},crunch:{drive:1.25,sag:0.45},highgain:{drive:2.1,sag:0.3},
orange:{drive:1.5,sag:0.55},dumble:{drive:1.0,sag:0.6},plexi:{drive:1.6,sag:0.65},
bass:{drive:0.45,sag:0.2}};
class PedalProcessor extends AudioWorkletProcessor{
  constructor(){
    super();
    const sr=sampleRate;this.sr=sr;
    this.state={gate:{on:false,amount:.4},compressor:{on:false,amount:.45},
      wah:{on:false,amount:.55,park:.5},overdrive:{on:false,amount:.45},
      distortion:{on:false,amount:.55},fuzz:{on:false,amount:.6},
      vibe:{on:false,amount:.45},eq:{on:false,amount:.8,bass:.5,mid:.5,treble:.5},
      harmonizer:{on:false,amount:.71},synth:{on:false,amount:.5},
      chorus:{on:false,amount:.45},delay:{on:false,amount:.45,time:.55},
      reverb:{on:false,amount:.5},cab:{on:false,amount:.6,type:'greenback'}};
    this.mix={};this.amt={};
    for(const k in this.state){this.mix[k]=0;this.amt[k]=this.state[k].amount;}
    this.keys=Object.keys(this.state);this.smoothC=tauCoeff(0.012,sr);this.amtC=tauCoeff(0.03,sr);
    this.rig={amp:{on:false,type:'crunch',gain:.45,bass:.55,mid:.65,treble:.58,presence:.6,master:.7},
      transpose:0,doubler:0,mic:{type:'dynamic',distance:.3,position:.3,blend:.5},
      ir:{name:'',mix:0,taps:[]},order:['chorus','delay','reverb'],parallel:0,
      eq9:[.5,.5,.5,.5,.5,.5,.5,.5,.5],hp:0,lp:1};
    this.rigDirty=true;
    this.port.onmessage=(e)=>{const m=e.data;
      if(m.type==='rig'&&m.rig){this.rig=m.rig;this.rigDirty=true;this.cabDirty=true;this.eqDirty=true;return;}
      if(m.type==='set'&&this.state[m.pedal]){this.state[m.pedal][m.key]=m.value;
        if(m.pedal==='cab')this.cabDirty=true;
        if(m.pedal==='eq')this.eqDirty=true;}};
    // Latency pass: every coefficient/table the hot loop needs is
    // precomputed here. process() must not call exp/log/pow/trig or
    // allocate per sample (that was the lag: bypass alone burned ~19%
    // of a desktop core, forcing huge buffers on a tablet).
    const T=(sec)=>tauCoeff(sec,sr);
    this.cGateAtk=T(0.001);this.cGateRel=T(0.09);
    this.cGateUp=T(0.002);this.cGateDown=T(0.05);
    this.cCompAtk=T(0.004);this.cCompRel=T(0.14);this.cCompGain=T(0.01);
    this.cWahAtk=T(0.003);this.cWahRel=T(0.12);
    this.cWahFc16=1-Math.pow(1-T(0.008),16);
    this.cSynthEnv=T(0.02);
    this.cBb=1-Math.exp(-2*Math.PI*5200/sr);
    this.cDamp=1-Math.exp(-2*Math.PI*2800/sr);
    this.amtCBlock=1-Math.pow(1-this.amtC,128);
    this.hann=new Float32Array(1024);
    for(let i=0;i<1024;i++)this.hann[i]=Math.sin(Math.PI*i/1024);
    this.vibeBases=[180,520,1100,2400];
    this.wasActive={};this.eqDirty=true;this.eqAmtApplied=-1;
    // Numeric hot-loop state (string-keyed lookups per sample were
    // measurably expensive): index order = this.keys order.
    this.mixA=new Float32Array(14);this.amtA=new Float32Array(14);
    this.actA=new Uint8Array(14);this.trans=new Int8Array(14);
    this.mixStep=new Float32Array(14);this.amtStep=new Float32Array(14);
    for(let i=0;i<14;i++)this.amtA[i]=this.state[this.keys[i]].amount;
    this.synthAmtApplied=-1;this.compTarget=1;this.wahF=0.09;this.ctrl=0;
    // gate / compressor detectors (sr-scaled)
    this.gateEnv=0;this.gateGain=1;this.gateHold=0;
    this.gateSide=new Biquad();this.gateSide.set('highpass',120,0.7,sr);
    this.compEnv=0;this.compGain=1;
    // wah: state-variable resonant filter + envelope follower
    this.wahLow=0;this.wahBand=0;this.wahEnv=0;this.wahLogFc=Math.log(700);
    // vibe: 4 staggered allpass stages + feedback, throb LFO
    this.vibeStages=[new Biquad(),new Biquad(),new Biquad(),new Biquad()];
    this.vibeFb=0;this.vibePhase=0;this.vibeTick=0;
    // 3-band EQ
    this.eqBass=new Biquad();this.eqMid=new Biquad();this.eqTreble=new Biquad();
    this.eqApplied='';
    // smoothed delay time (seconds), preset-controllable
    this.delayTime=0.34;
    // drive stages: pre/post EQ at 4x + FIR oversampler each
    const mkDrive=(hp,lp)=>{const pre=new Biquad();pre.set('highpass',hp,0.7,sr*4);
      const post=new Biquad();post.set('lowpass',lp,0.7,sr*4);
      const post2=new Biquad();post2.set('lowpass',lp*1.5,0.7,sr*4);
      return{pre,post,post2,os:new Oversampler()};};
    this.od=mkDrive(140,4200);this.dist=mkDrive(90,5600);this.fuzzD=mkDrive(110,3300);
    // harmonizer
    this.harmLine=new DelayLine(Math.ceil(sr*0.16));this.harmPhase=0;
    this.harmLP=new Biquad();this.harmLP.set('lowpass',5200,0.7,sr);
    // synth: downsampled autocorrelation pitch track
    this.synthBuf=new Float32Array(1024);this.synthPos=0;this.synthCount=0;
    this.synthFreq=110;this.synthPhase=0;this.synthEnv=0;this.synthLP=new Biquad();
    this.synthLP.set('lowpass',1800,0.9,sr);
    // CE-2 chorus
    this.chorusLine=new DelayLine(Math.ceil(sr*0.06));this.lfoPhase=0;
    this.bbSmooth=new OnePole();this.chorusLP=new Biquad();
    this.chorusLP.set('lowpass',6500,0.7,sr);this.chorusFb=0;
    // delay: damped, saturated feedback loop
    this.delayLine=new DelayLine(Math.ceil(sr*1.5));this.delayDamp=new OnePole();
    this.delayHP=new Biquad();this.delayHP.set('highpass',180,0.7,sr);
    // Freeverb-style reverb: 8 combs + 4 allpasses, sr-scaled
    const scale=sr/44100;
    this.combs=[1116,1188,1277,1356,1422,1491,1557,1617].map(n=>(
      {buf:new Float32Array(Math.max(1,Math.round(n*scale))),pos:0,lp:0}));
    this.allpasses=[556,441,341,225].map(n=>(
      {buf:new Float32Array(Math.max(1,Math.round(n*scale))),pos:0}));
    this.verbPre=new DelayLine(Math.ceil(sr*0.03));
    // modeled cab cascade (10 biquads max)
    this.cabSections=[];for(let i=0;i<10;i++)this.cabSections.push(new Biquad());
    this.cabType='greenback';this.cabDirty=true;this.cabGain=1.2;this.cabAmtApplied=-1;
    // rig layer v0.16.0
    this.transLine=new DelayLine(Math.ceil(sr*0.16));this.transPhase=0;
    this.transLP=new Biquad();this.transLP.set('lowpass',7000,0.7,sr);
    this.ampBass=new Biquad();this.ampMid=new Biquad();this.ampTreble=new Biquad();
    this.ampPres=new Biquad();this.ampHP=new Biquad();this.ampLP=new Biquad();
    this.sagEnv=0;this.cSag=tauCoeff(0.08,sr);
    this.micLP=new Biquad();this.micPeak=new Biquad();this.micHP=new Biquad();
    this.eq9B=[];for(let i=0;i<9;i++)this.eq9B.push(new Biquad());
    this.eqHP=new Biquad();this.eqLP=new Biquad();
    this.irHist=new Float32Array(512);this.irPos=0;
    this.dblLine=new DelayLine(Math.ceil(sr*0.05));this.dblPhase=0;
    // output DC blocker
    this.dcX=0;this.dcY=0;
  }
  applyRig(){
    const r=this.rig,a=r.amp,sr=this.sr;
    const db=v=>(v-0.5)*20;
    this.ampHP.set('highpass',a.type==='bass'?35:70,0.7,sr);
    this.ampBass.set('lowshelf',180,0.8,sr,db(a.bass));
    this.ampMid.set('peak',650,0.8,sr,db(a.mid));
    this.ampTreble.set('highshelf',3200,0.8,sr,db(a.treble));
    this.ampPres.set('peak',5200,1.1,sr,db(a.presence)*0.7);
    this.ampLP.set('lowpass',a.type==='bass'?9000:7500,0.7,sr);
    const mic=r.mic;
    const micTop=mic.type==='ribbon'?6500:mic.type==='condenser'?11000:8500;
    this.micLP.set('lowpass',micTop*(1-mic.distance*0.45)*(1-mic.position*0.35),0.7,sr);
    this.micPeak.set('peak',2800-mic.position*1400,1.2,sr,
      (mic.type==='dynamic'?3:mic.type==='condenser'?1.5:-1)*(1-mic.position*0.7));
    this.micHP.set('highpass',55+mic.distance*90,0.7,sr);
    const freqs=[63,125,250,500,1000,2000,4000,8000,12000];
    for(let i=0;i<9;i++)this.eq9B[i].set('peak',freqs[i],1.1,sr,((r.eq9[i]||0.5)-0.5)*24);
    this.eqHP.set('highpass',20+Math.pow(r.hp||0,2)*380,0.7,sr);
    this.eqLP.set('lowpass',18000-Math.pow(1-(r.lp===undefined?1:r.lp),2)*14000,0.7,sr);
    this.rigDirty=false;
  }
  applyCab(){
    const type=this.state.cab.type||'greenback';
    const model=CAB_MODELS[type]||CAB_MODELS.greenback;
    const bright=0.72+this.amt.cab*0.62; // amount = darkness..brightness
    model.sections.forEach((s,i)=>{
      const f=s[0]==='lowpass'?s[1]*bright:s[1];
      const g=s[0]==='peak'&&s[1]>2000?s[3]*(0.7+this.amt.cab*0.6):s[3];
      this.cabSections[i].set(s[0],f,s[2],this.sr,g);
    });
    this.cabCount=model.sections.length;this.cabGain=model.gain;
    this.cabAmtApplied=this.amt.cab;this.cabDirty=false;
  }
  // Fresh state when a pedal is switched on after being skipped, so a
  // frozen delay/reverb tail from minutes ago doesn't burst back in.
  resetPedal(k){
    if(k==='delay')this.delayLine.buf.fill(0);
    else if(k==='chorus'){this.chorusLine.buf.fill(0);this.chorusFb=0;}
    else if(k==='harmonizer')this.harmLine.buf.fill(0);
    else if(k==='reverb'){for(let i=0;i<8;i++){this.combs[i].buf.fill(0);this.combs[i].lp=0;}
      for(let i=0;i<4;i++)this.allpasses[i].buf.fill(0);this.verbPre.buf.fill(0);}
    else if(k==='vibe')this.vibeFb=0;
    else if(k==='synth')this.synthEnv=0;
    else if(k==='gate'){this.gateGain=1;this.gateEnv=0;}
    else if(k==='compressor'){this.compGain=1;this.compEnv=0;}
    else if(k==='wah')this.wahEnv=0;
  }
  synthTrack(x){
    // collect at sr/2, autocorrelate every 512 input samples
    if((this.synthCount++&1)===0){
      this.synthBuf[this.synthPos]=x;this.synthPos=(this.synthPos+1)%1024;
    }
    if(this.synthCount%512!==0)return;
    const sr2=this.sr/2,buf=this.synthBuf;
    const minLag=Math.floor(sr2/800),maxLag=Math.ceil(sr2/55);
    let bestLag=0,bestCorr=0.55,energy=0;
    for(let i=0;i<384;i++){const v=buf[(this.synthPos+i)%1024];energy+=v*v;}
    if(energy<1e-5)return;
    for(let lag=minLag;lag<=maxLag;lag+=2){
      let corr=0;
      for(let i=0;i<384;i++)corr+=buf[(this.synthPos+i)%1024]*buf[(this.synthPos+i+lag)%1024];
      corr/=energy;
      if(corr>bestCorr){bestCorr=corr;bestLag=lag;}
    }
    if(bestLag>0){
      const f=sr2/bestLag;
      // octave guard: prefer continuity
      let target=f;
      while(target>this.synthFreq*1.9)target/=2;
      while(target<this.synthFreq*0.52)target*=2;
      this.synthFreq+=(target-this.synthFreq)*0.5;
    }
  }
  process(inputs,outputs){
    const input=inputs[0],output=outputs[0];
    if(!input||!input[0])return true;
    const sr=this.sr,s=this.state,mix=this.mix,amt=this.amt,keys=this.keys;
    // Zero-cost bypass: a pedal that is off (and finished its 12 ms
    // crossfade) is skipped entirely. Before this, all 14 pedals ran
    // every sample even in bypass.
    const mixA=this.mixA,amtA=this.amtA,actA=this.actA;
    let nTrans=0;
    for(let ki=0;ki<14;ki++){
      const k=keys[ki],st=s[k];
      actA[ki]=(st.on||mixA[ki]>0.001)?1:0;
      if(actA[ki]&&!this.wasActive[k])this.resetPedal(k);
      this.wasActive[k]=!!actA[ki];
      // Smooth mix/amount as a linear ramp across this block, but only
      // for pedals actually transitioning (usually none).
      const mixT=st.on?1:0;
      const mixEnd=mixA[ki]+(mixT-mixA[ki])*(1-Math.pow(1-this.smoothC,128));
      const amtEnd=amtA[ki]+(st.amount-amtA[ki])*this.amtCBlock;
      if(Math.abs(mixEnd-mixA[ki])>0.00001||Math.abs(amtEnd-amtA[ki])>0.00001){
        this.trans[nTrans++]=ki;
        this.mixStep[ki]=(mixEnd-mixA[ki])/128;
        this.amtStep[ki]=(amtEnd-amtA[ki])/128;
      }
      mix[k]=mixA[ki];amt[k]=amtA[ki]; // keep objects synced for applyCab/tests
    }
    if(this.rigDirty)this.applyRig();
    if(this.cabDirty||Math.abs(amtA[13]-this.cabAmtApplied)>0.02)this.applyCab();
    // Per-block control updates (were per-sample exp/log/trig/alloc):
    if(actA[7]&&(this.eqDirty||Math.abs(amtA[7]-this.eqAmtApplied)>0.02)){
      this.eqDirty=false;this.eqAmtApplied=amtA[7];
      const a=amtA[7],db=v=>((v===undefined?0.5:v)-0.5)*24*a;
      this.eqBass.set('lowshelf',160,0.8,sr,db(s.eq.bass));
      this.eqMid.set('peak',750,0.8,sr,db(s.eq.mid));
      this.eqTreble.set('highshelf',3400,0.8,sr,db(s.eq.treble));
    }
    if(actA[9]&&Math.abs(amtA[9]-this.synthAmtApplied)>0.01){
      this.synthAmtApplied=amtA[9];
      this.synthLP.set('lowpass',500+amtA[9]*3200,1.1,sr);
    }
    if(actA[11]){
      const tParam=s.delay.time===undefined?0.55:s.delay.time;
      const targetTime=0.06*Math.pow(23.3,tParam);
      this.delayTime+=this.amtCBlock*(targetTime-this.delayTime);
    }
    const odK=2+amtA[3]*16,odInv=0.9/Math.tanh(odK);
    const distK=3+amtA[4]*30,fuzzK=8+amtA[5]*60;
    const inp=input[0],out=output[0];
    for(let i=0;i<out.length;i++){
      for(let ti=0;ti<nTrans;ti++){
        const ki=this.trans[ti];
        mixA[ki]+=this.mixStep[ki];amtA[ki]+=this.amtStep[ki];
      }
      let x=inp[i];
      if(!isFinite(x))x=0;
      if(this.rig.transpose){
        const ratio=Math.pow(2,this.rig.transpose/12),win=0.11*sr;
        this.transLine.write(x);
        this.transPhase+=(1-ratio)/win;this.transPhase-=Math.floor(this.transPhase);
        const p1=this.transPhase,p2=p1<0.5?p1+0.5:p1-0.5;
        x=this.transLP.tick(this.transLine.read(96+p1*win)*this.hann[(p1*1024)|0]
          +this.transLine.read(96+p2*win)*this.hann[(p2*1024)|0])*1.15;
      }
      const ctrl16=(this.ctrl++&15)===0;
      if(actA[0]){
        const a=amtA[0],thresh=0.0035+a*a*0.085;
        const side=Math.abs(this.gateSide.tick(x));
        this.gateEnv+=(side>this.gateEnv?this.cGateAtk:this.cGateRel)*(side-this.gateEnv);
        if(this.gateEnv>thresh)this.gateHold=sr*0.06;
        else if(this.gateHold>0)this.gateHold--;
        const target=(this.gateEnv>thresh*0.6||this.gateHold>0)?1:0.04;
        this.gateGain+=(target>this.gateGain?this.cGateUp:this.cGateDown)*(target-this.gateGain);
        x*=1-mixA[0]*(1-this.gateGain);
      }
      if(actA[1]){
        const a=amtA[1],xx=x*x;
        this.compEnv+=(xx>this.compEnv?this.cCompAtk:this.cCompRel)*(xx-this.compEnv);
        if(ctrl16){
          const rmsDb=10*Math.log10(this.compEnv+1e-12);
          const thresh=-10-a*26,ratio=1.6+a*9,knee=8;let gr=0;
          if(rmsDb>thresh-knee/2){
            const over=rmsDb-thresh;
            const soft=over<knee/2?(over+knee/2)*(over+knee/2)/(2*knee):over;
            gr=soft*(1-1/ratio);
          }
          this.compTarget=Math.pow(10,-gr/20)*(1+a*4.6);
        }
        this.compGain+=this.cCompGain*(this.compTarget-this.compGain);
        x*=1-mixA[1]*(1-this.compGain);
      }
      if(actA[2]){
        const a=amtA[2],park=s.wah.park===undefined?0.5:s.wah.park;
        const ax=Math.abs(x);
        this.wahEnv+=(ax>this.wahEnv?this.cWahAtk:this.cWahRel)*(ax-this.wahEnv);
        if(ctrl16){
          const parkFc=320*Math.pow(2,park*2.2);
          const sweep=a*1.6*Math.min(1,this.wahEnv*4);
          const targetFc=clamp(parkFc*Math.pow(2,sweep),250,3200);
          this.wahLogFc+=this.cWahFc16*(Math.log(targetFc)-this.wahLogFc);
          this.wahF=2*Math.sin(Math.PI*Math.exp(this.wahLogFc)/sr);
        }
        const f=this.wahF;
        this.wahLow+=f*this.wahBand;
        const high=x-this.wahLow-0.28*this.wahBand;
        this.wahBand+=f*high;
        const wet=x*0.35+this.wahBand*1.6+this.wahLow*0.4;
        x=x*(1-mixA[2])+wet*mixA[2];
      }
      if(actA[3]){
        const wet=this.od.os.process(x,0,odK,odInv,this.od.pre,this.od.post,this.od.post2);
        x=x*(1-mixA[3])+wet*mixA[3]*(0.46-amtA[3]*0.14);
      }
      if(actA[4]){
        const wet=this.dist.os.process(x,1,distK,0,this.dist.pre,this.dist.post,this.dist.post2);
        x=x*(1-mixA[4])+wet*mixA[4]*(0.44-amtA[4]*0.13);
      }
      if(actA[5]){
        const wet=this.fuzzD.os.process(x,2,fuzzK,0,this.fuzzD.pre,this.fuzzD.post,this.fuzzD.post2);
        x=x*(1-mixA[5])+wet*mixA[5]*(0.42-amtA[5]*0.12);
      }
      if(actA[6]){
        const a=amtA[6],rate=0.25+a*a*3.2;
        this.vibePhase+=rate/sr;this.vibePhase-=Math.floor(this.vibePhase);
        if((this.vibeTick++&31)===0){
          const ph=this.vibePhase*2*Math.PI;
          const throb=Math.sign(Math.sin(ph))*Math.pow(Math.abs(Math.sin(ph)),0.7);
          const depth=0.25+a*0.85;
          for(let n=0;n<4;n++){
            const fc=this.vibeBases[n]*Math.pow(2,depth*throb*(0.7+n*0.15));
            this.vibeStages[n].set('allpass',clamp(fc,60,sr*0.45),0.9,sr);
          }
        }
        let wet=x+this.vibeFb*0.3;
        for(let n=0;n<4;n++)wet=this.vibeStages[n].tick(wet);
        this.vibeFb=wet;
        const m=mixA[6];
        x=x*(1-0.45*m)+(x*0.55+wet*0.6)*m;
      }
      if(actA[7]){
        let wet=this.eqTreble.tick(this.eqMid.tick(this.eqBass.tick(x)));
        wet=this.eqHP.tick(wet);
        for(let bi=0;bi<9;bi++)wet=this.eq9B[bi].tick(wet);
        wet=this.eqLP.tick(wet);
        x=x*(1-mixA[7])+wet*mixA[7];
      }
      if(this.rig.amp.on){
        const a=this.rig.amp,model=AMP_MODELS[a.type]||AMP_MODELS.crunch;
        let v=this.ampHP.tick(x);
        v=this.ampBass.tick(this.ampMid.tick(v));
        const ax=Math.abs(v);
        this.sagEnv+=this.cSag*(ax-this.sagEnv);
        const sag=1-model.sag*0.45*Math.min(1,this.sagEnv*3);
        const k=(0.4+a.gain*3.2)*model.drive*sag;
        v=Math.tanh(k*v+0.12*k*v*v)/(0.55+0.45*Math.tanh(k));
        v=this.ampPres.tick(this.ampTreble.tick(v));
        v=this.ampLP.tick(v);
        x=v*(0.35+a.master*0.95)/(0.65+model.drive*0.42);
      }
      if(actA[8]){
        const semis=Math.round(amtA[8]*24-12);
        const ratio=Math.pow(2,semis/12),win=0.11*sr;
        this.harmLine.write(x);
        this.harmPhase+=(1-ratio)/win;
        this.harmPhase-=Math.floor(this.harmPhase);
        const p1=this.harmPhase,p2=p1<0.5?p1+0.5:p1-0.5;
        const wet=this.harmLP.tick(
          this.harmLine.read(96+p1*win)*this.hann[(p1*1024)|0]+
          this.harmLine.read(96+p2*win)*this.hann[(p2*1024)|0]);
        const m=mixA[8];
        x=x*(1-0.25*m)+wet*0.62*m;
      }
      if(actA[9]){
        const a=amtA[9];
        if(mixA[9]>0.01)this.synthTrack(x);
        this.synthEnv+=this.cSynthEnv*(Math.min(1,Math.abs(x)*7)-this.synthEnv);
        this.synthPhase+=this.synthFreq/sr;this.synthPhase-=Math.floor(this.synthPhase);
        const saw=this.synthPhase*2-1;
        const sub=Math.sin(Math.PI*this.synthPhase);
        const osc=this.synthLP.tick(saw*0.62+sub*0.55);
        const m=mixA[9];
        x=x*(1-a*0.5*m)+osc*this.synthEnv*(0.16+a*0.5)*m;
      }
      const postDry=x;
      const fxChorus=()=>{
      if(actA[10]){
        const a=amtA[10],rate=0.25+a*2.2;
        this.lfoPhase+=rate/sr;this.lfoPhase-=Math.floor(this.lfoPhase);
        const tri=this.lfoPhase<0.5?this.lfoPhase*4-1:3-this.lfoPhase*4;
        const delaySamples=(7.5+tri*(1.2+a*3.4))*sr/1000;
        this.chorusLine.write(x+this.chorusFb*0.14);
        let wet=this.chorusLine.read(delaySamples);
        wet=this.bbSmooth.lp(wet,this.cBb);
        wet=this.chorusLP.tick(wet);this.chorusFb=wet;
        const m=mixA[10];
        x=x*(1-0.28*m)+wet*(0.4+a*0.3)*m;
      }
      };
      const fxDelay=()=>{
      if(actA[11]){
        const a=amtA[11];
        const echo=this.delayLine.read(this.delayTime*sr);
        const damped=this.delayDamp.lp(echo,this.cDamp);
        const fb=Math.tanh(this.delayHP.tick(damped)*1.4)*0.72;
        this.delayLine.write((this.rig.parallel>0?postDry:x)+fb*(0.16+a*0.6));
        x+=echo*(0.15+a*0.48)*mixA[11];
      }
      };
      const fxReverb=()=>{
      if(actA[12]){
        const a=amtA[12],fb=0.7+a*0.24;
        this.verbPre.write(this.rig.parallel>0?postDry:x);
        const pre=this.verbPre.read(0.012*sr);
        let wet=0;
        for(let ci=0;ci<8;ci++){
          const c=this.combs[ci],y=c.buf[c.pos];
          c.lp+=0.68*(y-c.lp);
          c.buf[c.pos]=pre*0.24+c.lp*fb;
          c.pos=c.pos+1===c.buf.length?0:c.pos+1;wet+=y;
        }
        wet*=0.125;
        for(let ai=0;ai<4;ai++){
          const ap=this.allpasses[ai],y=ap.buf[ap.pos];
          const v=wet+y*0.5;ap.buf[ap.pos]=v;
          ap.pos=ap.pos+1===ap.buf.length?0:ap.pos+1;
          wet=y-v*0.5;
        }
        const m=mixA[12];
        x=this.rig.parallel>0?x+wet*(0.55+a*1.5)*m*this.rig.parallel:x*(1-a*0.4*m)+wet*(0.55+a*1.5)*m;
      }
      };
      for(const fxName of this.rig.order){
        if(fxName==='chorus')fxChorus();else if(fxName==='delay')fxDelay();else fxReverb();
      }
      if(actA[13]){
        let y=x;
        for(let n=0;n<this.cabCount;n++)y=this.cabSections[n].tick(y);
        y*=this.cabGain;
        x=x*(1-mixA[13])+y*mixA[13];
      }
      if(actA[13]){
        const micWet=this.micLP.tick(this.micPeak.tick(this.micHP.tick(x)));
        x=x*(1-this.rig.mic.blend*0.7)+micWet*this.rig.mic.blend*0.7;
      }
      if(this.rig.ir&&this.rig.ir.mix>0&&this.rig.ir.taps&&this.rig.ir.taps.length){
        this.irHist[this.irPos]=x;
        let acc=0;const taps=this.rig.ir.taps;
        for(let ti=0;ti<taps.length;ti++)acc+=this.irHist[(this.irPos-ti)&511]*taps[ti];
        this.irPos=(this.irPos+1)&511;
        x=x*(1-this.rig.ir.mix)+acc*this.rig.ir.mix;
      }
      const dc=x-this.dcX+0.995*this.dcY;this.dcX=x;this.dcY=dc;
      let y=dc;
      const ay=Math.abs(y);
      if(ay>0.85)y=Math.sign(y)*(0.85+0.15*Math.tanh((ay-0.85)/0.15));
      const yy=isFinite(y)?clamp(y,-1,1):0;
      out[i]=yy;
      if(output[1]){
        this.dblLine.write(yy);
        this.dblPhase+=0.35/sr;this.dblPhase-=Math.floor(this.dblPhase);
        const dly=(11+Math.sin(this.dblPhase*2*Math.PI)*2.5)*sr/1000;
        const wet=this.dblLine.read(dly);
        const d=this.rig.doubler||0;
        output[1][i]=clamp(yy*(1-d*0.55)+wet*d*0.85,-1,1);
        out[i]=clamp(yy*(1-d*0.15)+this.dblLine.read(0.004*sr)*d*0.3,-1,1);
      }
    }
    return true;
  }
}
registerProcessor('guitar-pedals',PedalProcessor);
`;

  function Pedalboard(ctx) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = 0;
    this.master.connect(this.monitorGain);
    this.monitorGain.connect(ctx.destination);
    this.recordDestination = ctx.createMediaStreamDestination();
    this.master.connect(this.recordDestination);

    var self = this;
    this.pedals = {};
    ["gate", "compressor", "wah", "overdrive", "distortion", "fuzz", "vibe", "eq", "harmonizer", "synth", "chorus", "delay", "reverb", "cab"].forEach(function (name) {
      self.pedals[name] = {
        setOn: function (on) { self._send(name, "on", on); },
        setAmount: function (v) { self._send(name, "amount", v); },
        setType: function (v) { self._send(name, "type", v); },
        setParam: function (k, v) { self._send(name, k, v); }
      };
    });
    this._queue = [];
    this._node = null;
    this._init();
  }

  Pedalboard.prototype._send = function (pedal, key, value) {
    if (this._node) this._node.port.postMessage({ type: "set", pedal: pedal, key: key, value: value });
    else this._queue.push([pedal, key, value]);
  };

  Pedalboard.prototype._init = function () {
    var self = this, ctx = this.ctx;
    function fallback() {
      // No worklet: dry passthrough (pedals unavailable) rather than silence.
      self.input.connect(self.master);
    }
    if (!ctx.audioWorklet) { fallback(); return; }
    var blob = new Blob([WORKLET_SRC], { type: "application/javascript" });
    var url = URL.createObjectURL(blob);
    ctx.audioWorklet.addModule(url).then(function () {
      var node = new AudioWorkletNode(ctx, "guitar-pedals", {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2]
      });
      self._node = node;
      self._queue.forEach(function (m) { if (m[0] === '__rig') self.setRig(m[1]); else self._send(m[0], m[1], m[2]); });
      self._queue = [];
      self.input.connect(node);
      node.connect(self.master);
    }).catch(fallback);
  };

  Pedalboard.prototype.setRig = function (rig) {
    if (this._node) this._node.port.postMessage({ type: "rig", rig: rig });
    else this._queue.push(["__rig", rig]);
  };
  Pedalboard.prototype.setMonitor = function (on) {
    this.monitorGain.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.03);
  };
  Pedalboard.prototype.setMaster = function (v) { this.master.gain.value = v; };

  Pedalboard.WORKLET_SRC = WORKLET_SRC;
  global.Pedalboard = Pedalboard;
  if (typeof module !== "undefined" && module.exports) module.exports = Pedalboard;
})(typeof window !== "undefined" ? window : globalThis);
