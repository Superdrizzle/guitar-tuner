// Simulated guitar pedalboard for digital input — quality pass v0.9.0,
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
  process(x,shape){
    this.inHist[this.inPos]=x;
    let result=0;
    for(let phase=0;phase<4;phase++){
      let up=0;
      for(let k=0;k<16;k++){
        const idx=((this.inPos-k)%32+32)%32;
        up+=this.inHist[idx]*this.h[phase+4*k];
      }
      const y=shape(up*4);
      this.outHist[this.outPos]=y;this.outPos=(this.outPos+1)%64;
      if(phase===3){
        let acc=0;
        for(let n=0;n<64;n++){
          const idx=((this.outPos-1-n)%64+64)%64;
          acc+=this.outHist[idx]*this.h[n];
        }
        result=acc;
      }
    }
    this.inPos=(this.inPos+1)%32;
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
    ['lowpass',5200,0.7,0],['lowpass',6100,0.7,0],['lowpass',7100,0.7,0]]}
};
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
    this.port.onmessage=(e)=>{const m=e.data;
      if(m.type==='set'&&this.state[m.pedal]){this.state[m.pedal][m.key]=m.value;
        if(m.pedal==='cab')this.cabDirty=true;}};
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
    // output DC blocker
    this.dcX=0;this.dcY=0;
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
  drive(stage,x,shape){
    return stage.os.process(x,(v)=>stage.post2.tick(stage.post.tick(shape(stage.pre.tick(v)))));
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
    const sr=this.sr,s=this.state;
    if(this.cabDirty||Math.abs(this.amt.cab-this.cabAmtApplied)>0.02)this.applyCab();
    const inp=input[0],out=output[0];
    for(let i=0;i<out.length;i++){
      for(const k of this.keys){
        this.mix[k]+=this.smoothC*((s[k].on?1:0)-this.mix[k]);
        this.amt[k]+=this.amtC*(s[k].amount-this.amt[k]);
      }
      let x=inp[i];
      if(!isFinite(x))x=0;
      // --- noise gate: hysteresis + hold, sidechain highpass
      {
        const a=this.amt.gate,thresh=0.0035+a*a*0.085;
        const side=Math.abs(this.gateSide.tick(x));
        const c=side>this.gateEnv?tauCoeff(0.001,sr):tauCoeff(0.09,sr);
        this.gateEnv+=c*(side-this.gateEnv);
        if(this.gateEnv>thresh)this.gateHold=sr*0.06;
        else if(this.gateHold>0)this.gateHold--;
        const open=this.gateEnv>thresh*0.6||this.gateHold>0;
        const target=open?1:0.04;
        const gc=target>this.gateGain?tauCoeff(0.002,sr):tauCoeff(0.05,sr);
        this.gateGain+=gc*(target-this.gateGain);
        x*=1-this.mix.gate*(1-this.gateGain);
      }
      // --- compressor: soft-knee, sr-scaled attack/release, makeup
      {
        const a=this.amt.compressor;
        const c=x*x>this.compEnv?tauCoeff(0.004,sr):tauCoeff(0.14,sr);
        this.compEnv+=c*(x*x-this.compEnv);
        const rmsDb=10*Math.log10(this.compEnv+1e-12);
        const thresh=-10-a*26,ratio=1.6+a*9,knee=8;let gr=0;
        if(rmsDb>thresh-knee/2){
          const over=rmsDb-thresh;
          const soft=over<knee/2?(over+knee/2)*(over+knee/2)/(2*knee):over;
          gr=soft*(1-1/ratio);
        }
        const target=Math.pow(10,-gr/20)*(1+a*4.6);
        this.compGain+=tauCoeff(0.01,sr)*(target-this.compGain);
        x*=1-this.mix.compressor*(1-this.compGain);
      }
      // --- wah: resonant SVF, envelope sweeps up from park position.
      // amount = sweep sensitivity (near 0 = parked static filter),
      // park = treadle position the sweep starts from.
      {
        const a=this.amt.wah,park=s.wah.park===undefined?0.5:s.wah.park;
        const ax=Math.abs(x);
        const ec=ax>this.wahEnv?tauCoeff(0.003,sr):tauCoeff(0.12,sr);
        this.wahEnv+=ec*(ax-this.wahEnv);
        const parkFc=320*Math.pow(2,park*2.2);
        const sweep=a*1.6*Math.min(1,this.wahEnv*4);
        const targetFc=clamp(parkFc*Math.pow(2,sweep),250,3200);
        this.wahLogFc+=tauCoeff(0.008,sr)*(Math.log(targetFc)-this.wahLogFc);
        const fc=Math.exp(this.wahLogFc);
        const f=2*Math.sin(Math.PI*fc/sr),damp=0.28;
        this.wahLow+=f*this.wahBand;
        const high=x-this.wahLow-damp*this.wahBand;
        this.wahBand+=f*high;
        const wet=x*0.35+this.wahBand*1.6+this.wahLow*0.4;
        x=x*(1-this.mix.wah)+wet*this.mix.wah;
      }
      // --- overdrive: asymmetric soft clip, oversampled, level-matched
      if(this.mix.overdrive>0.001){
        const a=this.amt.overdrive,k=2+a*16;
        const wet=this.drive(this.od,x,(v)=>{
          const y=Math.tanh(k*(v+0.08*v*v));return y/Math.tanh(k)*0.9;});
        x=x*(1-this.mix.overdrive)+wet*this.mix.overdrive*(0.46-a*0.14);
      }
      // --- distortion: hard clip, soft shoulder, oversampled
      if(this.mix.distortion>0.001){
        const a=this.amt.distortion,g=3+a*30;
        const wet=this.drive(this.dist,x,(v)=>{
          const y=g*v;return y>1?1-0.16/(y):y<-1?-1-0.16/(y):y;});
        x=x*(1-this.mix.distortion)+wet*this.mix.distortion*(0.44-a*0.13);
      }
      // --- fuzz: saturated, oversampled, octave-ish asymmetry
      if(this.mix.fuzz>0.001){
        const a=this.amt.fuzz,g=8+a*60;
        const wet=this.drive(this.fuzzD,x,(v)=>{
          const y=Math.tanh(g*(v+0.25*Math.abs(v)*v));
          return Math.sign(y)*Math.pow(Math.abs(y),0.55);});
        x=x*(1-this.mix.fuzz)+wet*this.mix.fuzz*(0.42-a*0.12);
      }
      // --- vibe: Uni-Vibe-style 4-stage allpass phaser. Asymmetric
      // (throb) LFO, staggered stage frequencies, feedback, chorus mix.
      {
        const a=this.amt.vibe,rate=0.25+a*a*3.2;
        this.vibePhase+=rate/sr;this.vibePhase-=Math.floor(this.vibePhase);
        if((this.vibeTick++&31)===0){
          const ph=this.vibePhase*2*Math.PI;
          const throb=Math.sign(Math.sin(ph))*Math.pow(Math.abs(Math.sin(ph)),0.7);
          const depth=0.25+a*0.85;
          const bases=[180,520,1100,2400];
          for(let n=0;n<4;n++){
            const fc=bases[n]*Math.pow(2,depth*throb*(0.7+n*0.15));
            this.vibeStages[n].set('allpass',clamp(fc,60,sr*0.45),0.9,sr);
          }
        }
        let wet=x+this.vibeFb*0.3;
        for(let n=0;n<4;n++)wet=this.vibeStages[n].tick(wet);
        this.vibeFb=wet;
        const m=this.mix.vibe;
        x=x*(1-0.45*m)+(x*0.55+wet*0.6)*m;
      }
      // --- EQ: lowshelf / mid peak / highshelf, amount scales curve
      {
        const key=[this.amt.eq,s.eq.bass,s.eq.mid,s.eq.treble]
          .map(v=>Math.round((v===undefined?0.5:v)*50)).join(',');
        if(key!==this.eqApplied){
          this.eqApplied=key;
          const a=this.amt.eq;
          const db=v=>((v===undefined?0.5:v)-0.5)*24*a;
          this.eqBass.set('lowshelf',160,0.8,sr,db(s.eq.bass));
          this.eqMid.set('peak',750,0.8,sr,db(s.eq.mid));
          this.eqTreble.set('highshelf',3400,0.8,sr,db(s.eq.treble));
        }
        const wet=this.eqTreble.tick(this.eqMid.tick(this.eqBass.tick(x)));
        x=x*(1-this.mix.eq)+wet*this.mix.eq;
      }
      // --- harmonizer: dual Hann-crossfaded pitch-shift lines
      {
        const semis=Math.round(this.amt.harmonizer*24-12);
        const ratio=Math.pow(2,semis/12),win=0.11*sr;
        this.harmLine.write(x);
        this.harmPhase+=(1-ratio)/win;
        this.harmPhase-=Math.floor(this.harmPhase);
        const p1=this.harmPhase,p2=(this.harmPhase+0.5)%1;
        const wet=this.harmLP.tick(
          this.harmLine.read(96+p1*win)*Math.sin(Math.PI*p1)+
          this.harmLine.read(96+p2*win)*Math.sin(Math.PI*p2));
        const m=this.mix.harmonizer;
        x=x*(1-0.25*m)+wet*0.62*m;
      }
      // --- synth: autocorrelation-tracked saw+sub, resonant LP
      {
        const a=this.amt.synth;
        if(this.mix.synth>0.01)this.synthTrack(x);
        const envC=tauCoeff(0.02,sr);
        this.synthEnv+=envC*(Math.min(1,Math.abs(x)*7)-this.synthEnv);
        this.synthPhase+=this.synthFreq/sr;this.synthPhase-=Math.floor(this.synthPhase);
        const saw=this.synthPhase*2-1;
        const sub=Math.sin(Math.PI*this.synthPhase);
        this.synthLP.set('lowpass',500+a*3200,1.1,sr);
        const osc=this.synthLP.tick(saw*0.62+sub*0.55);
        const m=this.mix.synth;
        x=x*(1-a*0.5*m)+osc*this.synthEnv*(0.16+a*0.5)*m;
      }
      // --- CE-2 chorus: triangle LFO, BBD smoothing, gentle feedback
      {
        const a=this.amt.chorus,rate=0.25+a*2.2;
        this.lfoPhase+=rate/sr;this.lfoPhase-=Math.floor(this.lfoPhase);
        const tri=this.lfoPhase<0.5?this.lfoPhase*4-1:3-this.lfoPhase*4;
        const delaySamples=(7.5+tri*(1.2+a*3.4))*sr/1000;
        this.chorusLine.write(x+this.chorusFb*0.14);
        let wet=this.chorusLine.read(delaySamples);
        wet=this.bbSmooth.lp(wet,1-Math.exp(-2*Math.PI*5200/sr));
        wet=this.chorusLP.tick(wet);this.chorusFb=wet;
        const m=this.mix.chorus;
        x=x*(1-0.28*m)+wet*(0.4+a*0.3)*m;
      }
      // --- delay: damped, saturated, highpassed feedback
      {
        const a=this.amt.delay;
        const tParam=s.delay.time===undefined?0.55:s.delay.time;
        const targetTime=0.06*Math.pow(23.3,tParam); // 60ms..1.4s, .55=340ms
        this.delayTime+=this.amtC*(targetTime-this.delayTime);
        const echo=this.delayLine.read(this.delayTime*sr);
        const damped=this.delayDamp.lp(echo,1-Math.exp(-2*Math.PI*2800/sr));
        const fb=Math.tanh(this.delayHP.tick(damped)*1.4)*0.72;
        this.delayLine.write(x+fb*(0.16+a*0.6));
        x+=echo*(0.15+a*0.48)*this.mix.delay;
      }
      // --- Freeverb-style reverb
      {
        const a=this.amt.reverb,fb=0.7+a*0.24,damp=0.32;
        this.verbPre.write(x);
        const pre=this.verbPre.read(0.012*sr);
        let wet=0;
        for(const c of this.combs){
          const y=c.buf[c.pos];
          c.lp+=(1-damp)*(y-c.lp);
          c.buf[c.pos]=pre*0.24+c.lp*fb;
          c.pos=(c.pos+1)%c.buf.length;wet+=y;
        }
        wet/=this.combs.length;
        for(const ap of this.allpasses){
          const y=ap.buf[ap.pos];
          const v=wet+y*0.5;ap.buf[ap.pos]=v;ap.pos=(ap.pos+1)%ap.buf.length;
          wet=y-v*0.5;
        }
        const m=this.mix.reverb;
        x=x*(1-a*0.4*m)+wet*(0.55+a*1.5)*m;
      }
      // --- modeled cabinet: full-wet cascade when on
      {
        let y=x;
        for(let n=0;n<this.cabCount;n++)y=this.cabSections[n].tick(y);
        y*=this.cabGain;
        x=x*(1-this.mix.cab)+y*this.mix.cab;
      }
      // DC block + soft-knee limiter (transparent below 0.85)
      const dc=x-this.dcX+0.995*this.dcY;this.dcX=x;this.dcY=dc;
      let y=dc;
      const ay=Math.abs(y);
      if(ay>0.85)y=Math.sign(y)*(0.85+0.15*Math.tanh((ay-0.85)/0.15));
      out[i]=isFinite(y)?clamp(y,-1,1):0;
    }
    for(let ch=1;ch<output.length;ch++)output[ch].set(out);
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
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1]
      });
      self._node = node;
      self._queue.forEach(function (m) { self._send(m[0], m[1], m[2]); });
      self._queue = [];
      self.input.connect(node);
      node.connect(self.master);
    }).catch(fallback);
  };

  Pedalboard.prototype.setMonitor = function (on) {
    this.monitorGain.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.03);
  };
  Pedalboard.prototype.setMaster = function (v) { this.master.gain.value = v; };

  Pedalboard.WORKLET_SRC = WORKLET_SRC;
  global.Pedalboard = Pedalboard;
  if (typeof module !== "undefined" && module.exports) module.exports = Pedalboard;
})(typeof window !== "undefined" ? window : globalThis);
