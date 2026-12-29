// Simulated guitar pedalboard for digital input.
//
// Higher-quality DSP inspired by ToobAmp (rerdavies/ToobAmp, MIT):
//  - CE-2 style chorus: triangle LFO, bucket-brigade smoothing of the
//    modulated delay line (Ce2Chorus in ToobAmp)
//  - Delay with interpolated, damped feedback loop (ToobDelay style)
//  - Overdrive/distortion: 4x oversampled waveshaping with pre/post
//    filtering (ToobAmp gain stages use oversampling anti-alias filters)
//  - Compressor: feedforward soft-knee with RMS detector + makeup gain
// Runs in an AudioWorklet (sample-accurate, low latency). If the worklet
// cannot load (older WebView), falls back to plain Web Audio nodes.
(function (global) {
  "use strict";

  var WORKLET_SRC = `
class OnePole { constructor(){this.y=0;} lp(x,a){this.y+=a*(x-this.y);return this.y;} }
class Biquad {
  constructor(){this.x1=0;this.x2=0;this.y1=0;this.y2=0;this.b0=1;this.b1=0;this.b2=0;this.a1=0;this.a2=0;}
  set(type,freq,q,sr){
    const w=2*Math.PI*freq/sr, cw=Math.cos(w), sw=Math.sin(w), alpha=sw/(2*q);
    let b0,b1,b2,a0,a1,a2;
    if(type==='lowpass'){b0=(1-cw)/2;b1=1-cw;b2=(1-cw)/2;a0=1+alpha;a1=-2*cw;a2=1-alpha;}
    else if(type==='highpass'){b0=(1+cw)/2;b1=-(1+cw);b2=(1+cw)/2;a0=1+alpha;a1=-2*cw;a2=1-alpha;}
    else {b0=1;b1=0;b2=0;a0=1;a1=0;a2=0;}
    this.b0=b0/a0;this.b1=b1/a0;this.b2=b2/a0;this.a1=a1/a0;this.a2=a2/a0;
  }
  tick(x){const y=this.b0*x+this.b1*this.x1+this.b2*this.x2-this.a1*this.y1-this.a2*this.y2;
    this.x2=this.x1;this.x1=x;this.y2=this.y1;this.y1=y;return y;}
}
class DelayLine {
  constructor(maxSamples){this.buf=new Float32Array(maxSamples);this.pos=0;}
  write(x){this.buf[this.pos]=x;this.pos=(this.pos+1)%this.buf.length;}
  read(delaySamples){ // interpolated
    let p=this.pos-delaySamples; const n=this.buf.length;
    p=((p%n)+n)%n; const i=Math.floor(p), f=p-i;
    return this.buf[i]*(1-f)+this.buf[(i+1)%n]*f;
  }
}
class PedalProcessor extends AudioWorkletProcessor {
  constructor(){
    super();
    const sr=sampleRate;
    this.state={compressor:{on:false,amount:.45},overdrive:{on:false,amount:.45},
      distortion:{on:false,amount:.55},chorus:{on:false,amount:.45},delay:{on:false,amount:.45},gate:{on:false,amount:.4},cab:{on:false,amount:.6},harmonizer:{on:false,amount:.71},reverb:{on:false,amount:.5},fuzz:{on:false,amount:.6},synth:{on:false,amount:.5}};
    this.port.onmessage=(e)=>{
      const m=e.data;
      if(m.type==='set'&&this.state[m.pedal]){this.state[m.pedal][m.key]=m.value;if(m.pedal==='cab'&&m.key==='type')this.setCab(m.value);}
    };
    // compressor
    this.compEnv=0; this.compGain=1;
    // drive filters (run at 4x inside oversampler)
    this.odPre=new Biquad(); this.odPre.set('highpass',140,0.7,sr*4);
    this.odPost=new Biquad(); this.odPost.set('lowpass',4200,0.7,sr*4);
    this.distPre=new Biquad(); this.distPre.set('highpass',90,0.7,sr*4);
    this.distPost=new Biquad(); this.distPost.set('lowpass',5600,0.7,sr*4);
    this.odAA=new OnePole(); this.distAA=new OnePole();
    // CE-2 chorus
    this.chorusLine=new DelayLine(Math.ceil(sr*0.06));
    this.lfoPhase=0; this.bbSmooth=new OnePole(); this.chorusLP=new Biquad();
    this.chorusLP.set('lowpass',6500,0.7,sr);
    // noise gate + cab sim
    this.gateEnv=0; this.gateGain=1;
    this.cabHP=new Biquad(); this.cabHP.set('highpass',85,0.8,sr);
    this.cabLP=new Biquad(); this.cabLP.set('lowpass',5200,0.9,sr);
    this.cabLP2=new Biquad(); this.cabLP2.set('lowpass',3800,0.7,sr);
    this.cabThump=new OnePole(); this.cabAir=new OnePole();
    // harmonizer: dual crossfading pitch-shift delay lines
    this.harmLine=new DelayLine(Math.ceil(sr*0.12)); this.harmPhase=0;
    // reverb: Schroeder combs + allpass
    this.combs=[1557,1617,1491,1422,1277,1356].map(n=>({buf:new Float32Array(Math.ceil(n*sr/44100)),pos:0,lp:0}));
    this.allpasses=[556,441].map(n=>({buf:new Float32Array(Math.ceil(n*sr/44100)),pos:0}));
    // fuzz
    this.fuzzPre=new Biquad(); this.fuzzPre.set('highpass',120,0.7,sr*4);
    this.fuzzPost=new Biquad(); this.fuzzPost.set('lowpass',3200,0.7,sr*4);
    this.fuzzAA=new OnePole();
    // synth: zero-crossing pitch track -> oscillator
    this.synthPhase=0; this.synthFreq=110; this.synthEnv=0;
    this.lastSign=1; this.sinceCross=0; this.synthLP=new OnePole();
    // delay
    this.delayLine=new DelayLine(Math.ceil(sr*1.5));
    this.delayDamp=new OnePole();
  }
  setCab(type){
    const sr=sampleRate;
    const v={twin:{hp:75,lp:6400,lp2:4600,thump:0.5,air:0.6},
             ac30:{hp:95,lp:5800,lp2:4200,thump:0.35,air:0.9},
             greenback:{hp:85,lp:4600,lp2:3400,thump:1.0,air:0.25}}[type]
      ||{hp:85,lp:5200,lp2:3800,thump:0.9,air:0.35};
    this.cabHP.set('highpass',v.hp,0.8,sr);
    this.cabLP.set('lowpass',v.lp,0.9,sr);
    this.cabLP2.set('lowpass',v.lp2,0.7,sr);
    this.cabVoice=v;
  }
  oversampled(x,pre,post,aa,shape){
    // 4x: zero-stuff + shape each sub-sample, anti-alias one-pole, decimate
    let acc=0;
    for(let i=0;i<4;i++){
      const up=(i===0?x*4:0);
      const y=post.tick(shape(pre.tick(up)));
      acc+=aa.lp(y,0.42);
    }
    return acc/4;
  }
  process(inputs,outputs){
    const input=inputs[0], output=outputs[0];
    if(!input||!input[0]) return true;
    const sr=sampleRate, s=this.state;
    for(let ch=0;ch<output.length;ch++){
      const inp=input[Math.min(ch,input.length-1)], out=output[ch];
      for(let i=0;i<out.length;i++){
        let x=inp[i];
        // --- noise gate: kills hiss/hum between notes
        if(s.gate.on){
          const a=s.gate.amount, thresh=0.004+a*a*0.09;
          const coeff=Math.abs(x)>this.gateEnv?0.02:0.0012;
          this.gateEnv+=coeff*(Math.abs(x)-this.gateEnv);
          const target=this.gateEnv>thresh?1:Math.max(0,this.gateEnv/thresh-0.25);
          this.gateGain+=(target>this.gateGain?0.05:0.004)*(target-this.gateGain);
          x*=this.gateGain;
        }
        // --- compressor: soft-knee feedforward, RMS-ish detector
        if(s.compressor.on){
          const a=s.compressor.amount;
          const coeff=x*x>this.compEnv?0.01:0.0006; // attack/release
          this.compEnv+=coeff*(x*x-this.compEnv);
          const rmsDb=10*Math.log10(this.compEnv+1e-12);
          const thresh=-10-a*26, ratio=1.6+a*9, knee=8;
          let gr=0;
          if(rmsDb>thresh-knee/2){
            const over=rmsDb-thresh;
            const soft=over<knee/2? (over+knee/2)*(over+knee/2)/(2*knee) : over;
            gr=soft*(1-1/ratio);
          }
          const target=Math.pow(10,-gr/20)*(1+a*1.9); // makeup
          this.compGain+=0.004*(target-this.compGain);
          x*=this.compGain;
        }
        // --- overdrive: soft tanh, oversampled
        if(s.overdrive.on){
          const a=s.overdrive.amount, k=2+a*16;
          x=this.oversampled(x,this.odPre,this.odPost,this.odAA,
            (v)=>Math.tanh(k*v)/Math.tanh(k)*0.92);
        }
        // --- distortion: hard clip with soft shoulder, oversampled
        if(s.distortion.on){
          const a=s.distortion.amount, g=3+a*30;
          x=this.oversampled(x,this.distPre,this.distPost,this.distAA,
            (v)=>{const y=g*v; return y>1?1-(1/(1+y-1))*0.18 : y<-1?-1+(1/(1-y-1))*0.18 : y;})*(0.85-a*0.3);
        }
        // --- fuzz: saturated square-ish clipping, oversampled
        if(s.fuzz.on){
          const a=s.fuzz.amount, g=8+a*60;
          x=this.oversampled(x,this.fuzzPre,this.fuzzPost,this.fuzzAA,
            (v)=>{const y=Math.tanh(g*v);return Math.sign(y)*Math.pow(Math.abs(y),0.55);})*(0.75-a*0.25);
        }
        // --- harmonizer: amount = interval -12..+12 semitones (71 ~ +5, 79 ~ +7)
        if(s.harmonizer.on){
          const semis=Math.round(s.harmonizer.amount*24-12);
          const ratio=Math.pow(2,semis/12);
          const win=0.09*sr;
          this.harmLine.write(x);
          this.harmPhase+=(1-ratio)/win; if(this.harmPhase>=1)this.harmPhase-=1;
          if(this.harmPhase<0)this.harmPhase+=1;
          const p1=this.harmPhase, p2=(this.harmPhase+0.5)%1;
          const g1=Math.sin(Math.PI*p1), g2=Math.sin(Math.PI*p2);
          const wet=this.harmLine.read(64+p1*win)*g1+this.harmLine.read(64+p2*win)*g2;
          x=x*0.75+wet*0.65;
        } else this.harmLine.write(x);
        // --- synthesizer: pitch-tracked saw/square blended under guitar
        if(s.synth.on){
          const a=s.synth.amount;
          const sign=x>=0?1:-1; this.sinceCross++;
          if(sign!==this.lastSign&&this.sinceCross>sr/900){
            const period=this.sinceCross*2;
            if(period>sr/900&&period<sr/55){
              const f=sr/period;
              this.synthFreq+=(f-this.synthFreq)*0.35;}
            this.sinceCross=0;}
          this.lastSign=sign;
          this.synthEnv+= (Math.min(1,Math.abs(x)*7)-this.synthEnv)*0.004;
          this.synthPhase+=this.synthFreq/sr; if(this.synthPhase>=1)this.synthPhase-=1;
          const saw=this.synthPhase*2-1;
          const sub=Math.sin(2*Math.PI*this.synthPhase*0.5);
          const osc=this.synthLP.lp(saw*0.7+sub*0.6,0.12+a*0.25);
          x=x*(1-a*0.55)+osc*this.synthEnv*(0.25+a*0.75);
        }
        // --- CE-2 chorus: triangle LFO + bucket-brigade smoothing
        if(s.chorus.on){
          const a=s.chorus.amount;
          const rate=0.25+a*2.2; // Hz
          this.lfoPhase+=rate/sr; if(this.lfoPhase>=1)this.lfoPhase-=1;
          const tri=this.lfoPhase<0.5? this.lfoPhase*4-1 : 3-this.lfoPhase*4;
          const baseMs=7.5, depthMs=1.2+a*3.4;
          const delaySamples=(baseMs+tri*depthMs)*sr/1000;
          this.chorusLine.write(x);
          let wet=this.chorusLine.read(delaySamples);
          wet=this.bbSmooth.lp(wet,0.35);      // bucket-brigade darkening
          wet=this.chorusLP.tick(wet);
          x=x*0.72+wet*(0.42+a*0.3);
        } else {
          this.chorusLine.write(x);
        }
        // --- delay: damped feedback, interpolated
        if(s.delay.on){
          const a=s.delay.amount;
          const delaySamples=0.34*sr;
          const echo=this.delayLine.read(delaySamples);
          const damped=this.delayDamp.lp(echo,0.38);
          this.delayLine.write(x+damped*(0.18+a*0.52));
          x=x+echo*(0.16+a*0.5);
        } else {
          this.delayLine.write(x);
        }
        // --- reverb: Schroeder comb/allpass network
        if(s.reverb.on){
          const a=s.reverb.amount, fb=0.72+a*0.22;
          let wet=0;
          for(const c of this.combs){
            const y=c.buf[c.pos];
            c.lp+=0.28*(y-c.lp);
            c.buf[c.pos]=x+c.lp*fb;
            c.pos=(c.pos+1)%c.buf.length; wet+=y;}
          wet/=this.combs.length;
          for(const ap of this.allpasses){
            const y=ap.buf[ap.pos];
            const v=wet+y*0.5; ap.buf[ap.pos]=v; ap.pos=(ap.pos+1)%ap.buf.length;
            wet=y-v*0.5;}
          x=x*(1-a*0.45)+wet*(0.3+a*1.1);
        }
        // --- cab sim: speaker rolloff + thump + presence (end of chain)
        if(s.cab.on){
          const a=s.cab.amount;
          let y=this.cabHP.tick(x);
          y=this.cabLP.tick(y); y=this.cabLP2.tick(y);
          const thump=this.cabThump.lp(y,0.012);
          const air=y-this.cabAir.lp(y,0.45);
          const cv=this.cabVoice||{thump:0.9,air:0.35};y=y*(1-a*0.25)+thump*a*cv.thump+air*a*cv.air;
          x=x*(1-a)+y*a*1.25;
        }
        out[i]=Math.max(-1,Math.min(1,x));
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
    ["gate", "compressor", "overdrive", "distortion", "fuzz", "harmonizer", "synth", "chorus", "delay", "reverb", "cab"].forEach(function (name) {
      self.pedals[name] = {
        setOn: function (on) { self._send(name, "on", on); },
        setAmount: function (v) { self._send(name, "amount", v); },
        setType: function (v) { self._send(name, "type", v); }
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

  global.Pedalboard = Pedalboard;
  if (typeof module !== "undefined" && module.exports) module.exports = Pedalboard;
})(typeof window !== "undefined" ? window : globalThis);
