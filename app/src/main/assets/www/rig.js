// Rig layer v0.16.0: amp models, transpose/doubler defaults, mic/IR,
// scenes, setlists, preset explorer, global lock, undo/redo, MIDI
// mapping and tone-match EQ. Pure logic, unit-tested in Node.
(function (global) {
  "use strict";
  // Style models (original recipes, no logos/endorsement). voicing:
// preHp/prePeak drive the front end, drive = gain staging, sag =
// power-supply compression depth, tone = default stack position.
  var AMP_MODELS = [
    { id:"clean", name:"American Clean", desc:"Blackface-style headroom, scooped mids, glassy top", drive:0.35, sag:0.25, bass:0.55, mid:0.42, treble:0.62, presence:0.6, cab:"twin", color:"#d8dde2" },
    { id:"tweed", name:"Tweed Combo", desc:"Loose lows, honking mids, touch breakup", drive:0.8, sag:0.7, bass:0.6, mid:0.65, treble:0.5, presence:0.45, cab:"tweed410", color:"#c9a35c" },
    { id:"chime", name:"British Chime", desc:"Vox-style alnico chime, bright upper mids", drive:0.7, sag:0.4, bass:0.45, mid:0.62, treble:0.7, presence:0.72, cab:"ac30", color:"#7a4a2b" },
    { id:"crunch", name:"British Crunch", desc:"Marshall-style crunch, forward mids, thump", drive:1.25, sag:0.45, bass:0.55, mid:0.68, treble:0.58, presence:0.6, cab:"greenback", color:"#22262b" },
    { id:"highgain", name:"Modern High Gain", desc:"Recto-style tight saturation, scooped, huge lows", drive:2.1, sag:0.3, bass:0.62, mid:0.42, treble:0.6, presence:0.65, cab:"recto412", color:"#15181c" },
    { id:"orange", name:"Orange-Style", desc:"Thick fuzzy bark, dense mids", drive:1.5, sag:0.55, bass:0.58, mid:0.7, treble:0.52, presence:0.5, cab:"orange412", color:"#e07b24" },
    { id:"dumble", name:"Boutique Smooth", desc:"Dumble-style singing sustain, smooth top", drive:1.0, sag:0.6, bass:0.52, mid:0.72, treble:0.48, presence:0.42, cab:"bogner212", color:"#3d4a5a" },
    { id:"plexi", name:"Plexi Stack", desc:"Non-master-volume roar, bright cap bite", drive:1.6, sag:0.65, bass:0.5, mid:0.66, treble:0.66, presence:0.7, cab:"britstack", color:"#2b2f36" },
    { id:"bass", name:"Bass Amp", desc:"Clean bass head, deep lows, tweeter top", drive:0.45, sag:0.2, bass:0.68, mid:0.55, treble:0.55, presence:0.5, cab:"bass810", color:"#1d2126" }
  ];
  var AMP_IDS = AMP_MODELS.map(function(a){return a.id;});
  function ampById(id){ return AMP_MODELS.find(function(a){return a.id===id;}) || AMP_MODELS[0]; }
  function clamp01(v,f){ v=Number(v); return isFinite(v)?Math.max(0,Math.min(1,v)):f; }
  function defaultRig(){
    return { amp:{on:false,type:"crunch",gain:0.45,bass:0.55,mid:0.65,treble:0.58,presence:0.6,master:0.7},
      transpose:0, doubler:0,
      mic:{type:"dynamic",distance:0.3,position:0.3,blend:0.5},
      ir:{name:"",mix:0,taps:[]},
      order:["chorus","delay","reverb"], parallel:0,
      eq9:[0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5], hp:0, lp:1 };
  }
  function normalizeRig(input){
    var d=defaultRig(), r=input||{}, a=r.amp||{}, m=r.mic||{}, ir=r.ir||{};
    var order=[];
    if(Array.isArray(r.order)) r.order.forEach(function(k){
      if(["chorus","delay","reverb"].indexOf(k)>=0&&order.indexOf(k)<0)order.push(k);});
    ["chorus","delay","reverb"].forEach(function(k){ if(order.indexOf(k)<0)order.push(k); });
    return {
      amp:{ on:!!a.on, type:AMP_IDS.indexOf(a.type)>=0?a.type:d.amp.type,
        gain:clamp01(a.gain,d.amp.gain), bass:clamp01(a.bass,d.amp.bass),
        mid:clamp01(a.mid,d.amp.mid), treble:clamp01(a.treble,d.amp.treble),
        presence:clamp01(a.presence,d.amp.presence), master:clamp01(a.master,d.amp.master) },
      transpose:Math.max(-12,Math.min(12,Math.round(Number(r.transpose)||0))),
      doubler:clamp01(r.doubler,0),
      mic:{ type:["dynamic","ribbon","condenser"].indexOf(m.type)>=0?m.type:"dynamic",
        distance:clamp01(m.distance,0.3), position:clamp01(m.position,0.3), blend:clamp01(m.blend,0.5) },
      ir:{ name:typeof ir.name==="string"?ir.name.slice(0,80):"",
        mix:clamp01(ir.mix,0),
        taps:Array.isArray(ir.taps)?ir.taps.slice(0,512).map(function(v){
          v=Number(v); return isFinite(v)?Math.max(-1,Math.min(1,v)):0; }):[] },
      order:order, parallel:clamp01(r.parallel,0),
      eq9:(Array.isArray(r.eq9)?r.eq9:d.eq9).slice(0,9).map(function(v){return clamp01(v,0.5);})
        .concat(d.eq9).slice(0,9),
      hp:clamp01(r.hp,0), lp:clamp01(r.lp,1)
    };
  }
  // Scenes: 8 snapshots of pedal on/off+amounts inside one preset.
  function normalizeScenes(scenes){
    if(!Array.isArray(scenes)) return [];
    return scenes.slice(0,8).map(function(s,i){
      s=s||{}; var pedals={};
      if(s.pedals) Object.keys(s.pedals).slice(0,20).forEach(function(k){
        var p=s.pedals[k]||{};
        pedals[k]={on:!!p.on, amount:clamp01(p.amount,0.5)}; });
      return { name:(typeof s.name==="string"&&s.name.trim())?s.name.trim().slice(0,30):"Scene "+(i+1),
        pedals:pedals };
    });
  }
  function applyScene(preset, scene){
    var p=JSON.parse(JSON.stringify(preset));
    if(!scene||!scene.pedals) return p;
    Object.keys(scene.pedals).forEach(function(k){
      if(p.pedals[k]){ p.pedals[k].on=!!scene.pedals[k].on;
        p.pedals[k].amount=clamp01(scene.pedals[k].amount,p.pedals[k].amount); }});
    return p;
  }
  // Setlists: ordered preset ids.
  function normalizeSetlists(list){
    if(!Array.isArray(list)) return [];
    return list.slice(0,20).map(function(s){
      s=s||{};
      return { name:(typeof s.name==="string"&&s.name.trim())?s.name.trim().slice(0,40):"Setlist",
        presetIds:Array.isArray(s.presetIds)?s.presetIds.filter(function(x){return typeof x==="string";}).slice(0,100):[] };
    });
  }
  // Preset Explorer: search + tag/favorite filter, recent-first option.
  function filterPresets(presets, query, opts){
    opts=opts||{}; var q=(query||"").trim().toLowerCase();
    var out=presets.filter(function(p){
      if(opts.favoritesOnly && !p.favorite) return false;
      if(opts.tag && (p.tags||[]).indexOf(opts.tag)<0) return false;
      if(!q) return true;
      var hay=(p.name+" "+(p.description||"")+" "+(p.tags||[]).join(" ")).toLowerCase();
      return q.split(/\s+/).every(function(w){return hay.indexOf(w)>=0;});
    });
    if(opts.recent && opts.recent.length){
      var rank={}; opts.recent.forEach(function(id,i){rank[id]=i;});
      out=out.slice().sort(function(a,b){
        return (rank[a.id]===undefined?999:rank[a.id])-(rank[b.id]===undefined?999:rank[b.id]);});
    }
    return out;
  }
  // Global Lock: keep input-side settings across preset loads.
  function applyGlobalLock(loaded, current, locks){
    if(!locks) return loaded;
    var p=JSON.parse(JSON.stringify(loaded));
    if(locks.gate && current.pedals.gate) p.pedals.gate=JSON.parse(JSON.stringify(current.pedals.gate));
    if(locks.transpose && p.rig && current.rig) p.rig.transpose=current.rig.transpose;
    if(locks.doubler && p.rig && current.rig) p.rig.doubler=current.rig.doubler;
    if(locks.output) p.master=current.master;
    return p;
  }
  // Undo/redo edit history (snapshots of preset JSON).
  function History(limit){
    this.limit=limit||50; this.stack=[]; this.index=-1;
  }
  History.prototype.push=function(state){
    var s=JSON.stringify(state);
    if(this.stack[this.index]===s) return;
    this.stack=this.stack.slice(0,this.index+1);
    this.stack.push(s);
    if(this.stack.length>this.limit) this.stack.shift();
    this.index=this.stack.length-1;
  };
  History.prototype.undo=function(){
    if(this.index<=0) return null;
    this.index--; return JSON.parse(this.stack[this.index]);
  };
  History.prototype.redo=function(){
    if(this.index>=this.stack.length-1) return null;
    this.index++; return JSON.parse(this.stack[this.index]);
  };
  // MIDI: CC learn mapping {cc: target}, note = preset/scene select.
  function midiAction(data, map){
    if(!data||data.length<2) return null;
    var status=data[0]&0xf0, d1=data[1], d2=data.length>2?data[2]:0;
    if(status===0xb0){
      var target=map&&map[d1];
      return target?{type:"cc",cc:d1,target:target,value:d2/127}:null;
    }
    if(status===0x90&&d2>0) return {type:"note",note:d1,velocity:d2/127};
    if(status===0xc0) return {type:"program",program:d1};
    return null;
  }
  // Tone-match (honest label: EQ match, NOT Neural Capture).
  // di/target: magnitude spectra (arrays, same length, log-spaced bins
  // assumed). Returns 9-band EQ positions 0..1 (±12 dB) that move the
  // DI spectrum toward the target, smoothed and clamped.
  function toneMatchEq(di, target){
    var bands=9, out=[];
    var n=Math.min(di.length,target.length);
    for(var b=0;b<bands;b++){
      var lo=Math.floor(Math.pow(n,b/bands)), hi=Math.max(lo+1,Math.floor(Math.pow(n,(b+1)/bands)));
      var d=0,t=0,c=0;
      for(var i=lo;i<hi&&i<n;i++){ d+=di[i]; t+=target[i]; c++; }
      var db=c?20*Math.log10(((t/c)+1e-9)/((d/c)+1e-9)):0;
      out.push(clamp01(0.5+Math.max(-12,Math.min(12,db))/24,0.5));
    }
    return out;
  }
  // Spectrum helper for tone-match wizard: simple DFT magnitudes at
  // 64 log-spaced frequencies from a mono buffer.
  function spectrum(samples, sampleRate){
    var out=[];
    for(var b=0;b<64;b++){
      var f=40*Math.pow(2,b/8); if(f>sampleRate*0.45)f=sampleRate*0.45;
      var w=2*Math.PI*f/sampleRate, re=0, im=0, N=Math.min(samples.length,8192);
      for(var i=0;i<N;i++){ var v=samples[i]*(0.5-0.5*Math.cos(2*Math.PI*i/N));
        re+=v*Math.cos(w*i); im-=v*Math.sin(w*i); }
      out.push(Math.sqrt(re*re+im*im)/Math.max(1,N));
    }
    return out;
  }
  var api={ AMP_MODELS:AMP_MODELS, AMP_IDS:AMP_IDS, ampById:ampById,
    defaultRig:defaultRig, normalizeRig:normalizeRig,
    normalizeScenes:normalizeScenes, applyScene:applyScene,
    normalizeSetlists:normalizeSetlists, filterPresets:filterPresets,
    applyGlobalLock:applyGlobalLock, History:History,
    midiAction:midiAction, toneMatchEq:toneMatchEq, spectrum:spectrum };
  global.Rig=api;
  if(typeof module!=="undefined"&&module.exports) module.exports=api;
})(typeof window!=="undefined"?window:globalThis);
