(function(){
"use strict";
var $=function(id){return document.getElementById(id)};
window.addEventListener("error",function(e){var b=$("errBox");b.style.display="block";b.textContent="Something glitched: "+(e.message||"unknown error")+" — try reloading the page.";});
var reduced=window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches;
var clamp=function(v,a,b){return Math.max(a,Math.min(b,v))};
var rand=function(a,b){return a+Math.random()*(b-a)};
var TAU=Math.PI*2;

/* ================= AUDIO (layered synth, no files) =================
   iOS notes: the context is created/resumed inside tap handlers, a silent
   looping <audio> element flips the iOS audio session to "playback" so the
   ring/silent switch doesn't mute the game, and "interrupted" contexts are
   resumed automatically. Everything runs through a compressor so layered
   gunshots can be loud without clipping. */
var AC=null,master=null,muted=false,userVolume=0.95,audioUnlocked=false;
var noiseBuf=null,reverbNode=null,silentEl=null,lastHitSfx=0,musicTimer=null,musicStep=0;
var shotBufs=null,reloadBufs=null,shotIdx=[0,0,0],lastShotAt=0;
function makeSilentLoop(){
  try{
    if(silentEl)return;
    var sr=8000,len=sr/2,buf=new ArrayBuffer(44+len*2),v=new DataView(buf);
    function ws(o,s){for(var i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i));}
    ws(0,"RIFF");v.setUint32(4,36+len*2,true);ws(8,"WAVEfmt ");
    v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
    v.setUint32(24,sr,true);v.setUint32(28,sr*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);
    ws(36,"data");v.setUint32(40,len*2,true);
    silentEl=document.createElement("audio");
    silentEl.src=URL.createObjectURL(new Blob([buf],{type:"audio/wav"}));
    silentEl.loop=true;silentEl.volume=0.01;silentEl.setAttribute("playsinline","");
  }catch(e){}
}
function audioInit(){
  makeSilentLoop();
  if(silentEl&&silentEl.paused){var pp=silentEl.play();if(pp&&pp.catch)pp.catch(function(){});}
  if(AC){
    if(AC.state==="suspended"||AC.state==="interrupted"){
      var rp=AC.resume();if(rp&&rp.catch)rp.catch(function(){});
    }
    return;
  }
  try{
    AC=new (window.AudioContext||window.webkitAudioContext)();
    // Punchy but controlled: makeup gain into a fast limiter-style
    // compressor so gunshots hit hard without clipping or pumping.
    var comp=AC.createDynamicsCompressor();
    comp.threshold.value=-7;comp.knee.value=9;comp.ratio.value=8;
    comp.attack.value=0.0007;comp.release.value=0.14;
    comp.connect(AC.destination);
    var makeup=AC.createGain();makeup.gain.value=1.3;makeup.connect(comp);
    master=AC.createGain();master.gain.value=muted?0:userVolume;master.connect(makeup);
    // Outdoor impulse: 22ms pre-delay, sparse early slapback reflections,
    // then a low-passed diffuse tail (streets/ground, not a tiled room).
    var irLen=Math.floor(AC.sampleRate*1.5),ir=AC.createBuffer(2,irLen,AC.sampleRate);
    var pre=Math.floor(AC.sampleRate*0.022);
    var taps=[0.031,0.057,0.089,0.127,0.173];
    for(var ch=0;ch<2;ch++){var d=ir.getChannelData(ch),lp=0;
      for(var i=0;i<irLen;i++){
        if(i<pre){d[i]=0;continue;}
        var u=(i-pre)/(irLen-pre);
        lp+=(Math.random()*2-1-lp)*0.32;
        d[i]=lp*Math.pow(1-u,3.0)*1.6;
      }
      for(var ti=0;ti<taps.length;ti++){
        var idx=pre+Math.floor(AC.sampleRate*(taps[ti]+ch*0.004));
        if(idx<irLen)d[idx]+=(ti%2?-1:1)*(0.5-ti*0.09);
      }
    }
    reverbNode=AC.createConvolver();reverbNode.buffer=ir;
    var wet=AC.createGain();wet.gain.value=0.34;
    reverbNode.connect(wet);wet.connect(master);
    // shared white-noise buffer
    noiseBuf=AC.createBuffer(1,AC.sampleRate*2,AC.sampleRate);
    var nd=noiseBuf.getChannelData(0);
    for(var n=0;n<nd.length;n++)nd[n]=Math.random()*2-1;
    // Pre-render realistic gunshot + reload waveforms in the
    // background (one buffer per tick, default gun first) — playback
    // is a single buffer source, so firing is instant and the frame
    // budget never pays for synthesis.
    try{queueAudioRenders();}catch(e){shotBufs=null;reloadBufs=null;}
    // ambient bed: slow-breathing wind wash, no electronic hum
    var amb=AC.createBufferSource();amb.buffer=noiseBuf;amb.loop=true;
    var ambF=AC.createBiquadFilter();ambF.type="lowpass";ambF.frequency.value=420;
    var ambG=AC.createGain();ambG.gain.value=0.013;
    amb.connect(ambF);ambF.connect(ambG);ambG.connect(master);amb.start();
    var lfo=AC.createOscillator(),lfoG=AC.createGain();
    lfo.type="sine";lfo.frequency.value=0.06;lfoG.gain.value=0.006;
    lfo.connect(lfoG);lfoG.connect(ambG.gain);lfo.start();
    var city=AC.createBufferSource();city.buffer=noiseBuf;city.loop=true;
    city.playbackRate.value=0.5;
    var cityF=AC.createBiquadFilter();cityF.type="bandpass";cityF.frequency.value=190;cityF.Q.value=0.6;
    var cityG=AC.createGain();cityG.gain.value=0.004;
    city.connect(cityF);cityF.connect(cityG);cityG.connect(master);city.start();
    AC.onstatechange=function(){
      if((AC.state==="suspended"||AC.state==="interrupted")&&!document.hidden){
        var r=AC.resume();if(r&&r.catch)r.catch(function(){});
      }
    };
    var first=!audioUnlocked;audioUnlocked=true;
    var resumeP=AC.resume();
    if(resumeP&&resumeP.then)resumeP.then(function(){if(first)sfx.soundOn();});
    else if(first)sfx.soundOn();
    startMusicLoop();
  }catch(e){AC=null;}
}
/* Haptic feedback (Android Chrome). iOS Safari has no vibration API,
   so this degrades silently there — never throws. Reduced-intensity
   mode disables it. */
function haptic(pattern){
  try{
    if(typeof calmMode!=="undefined"&&calmMode)return;
    if(navigator.vibrate)navigator.vibrate(pattern);
  }catch(e){}
}
function setVolume(v){
  userVolume=clamp(v,0,1);muted=userVolume===0;
  if(master)master.gain.value=muted?0:userVolume;
}
function toggleMute(){
  audioInit();
  muted=!muted;
  if(master)master.gain.value=muted?0:userVolume;
  if(!muted)sfx.soundOn();
  return muted;
}
function panNode(pan){
  if(!AC||pan===undefined||pan===null||!AC.createStereoPanner)return master;
  var p=AC.createStereoPanner();p.pan.value=clamp(pan,-0.9,0.9);p.connect(master);return p;
}
function panForPos(pos){
  if(!pos||typeof playerPos==="undefined"||!playerPos)return 0;
  var bearing=Math.atan2(pos.x-playerPos.x,-(pos.z-playerPos.z));
  var rel=bearing-currentYaw();
  while(rel>Math.PI)rel-=TAU;while(rel<-Math.PI)rel+=TAU;
  return clamp(Math.sin(rel),-0.9,0.9);
}
function tone(f0,f1,dur,type,vol,delay,pan){
  if(!AC||muted)return;var t=AC.currentTime+(delay||0);
  var o=AC.createOscillator(),g=AC.createGain();
  o.type=type||"sine";o.frequency.setValueAtTime(Math.max(20,f0),t);
  o.frequency.exponentialRampToValueAtTime(Math.max(20,f1),t+dur);
  g.gain.setValueAtTime(0.0001,t);
  g.gain.exponentialRampToValueAtTime(vol||0.15,t+0.004);
  g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
  o.connect(g);g.connect(panNode(pan));o.start(t);o.stop(t+dur+0.03);
}
function noiseHit(dur,vol,filterType,freq,q,delay,pan,verbAmt){
  if(!AC||muted||!noiseBuf)return;var t=AC.currentTime+(delay||0);
  var s=AC.createBufferSource();s.buffer=noiseBuf;s.loop=true;
  s.playbackRate.value=rand(0.92,1.08);
  var f=AC.createBiquadFilter();f.type=filterType||"lowpass";
  f.frequency.setValueAtTime(freq||900,t);
  // brightness falls away as the sound decays, like a real blast/impact
  f.frequency.exponentialRampToValueAtTime(Math.max(60,(freq||900)*0.55),t+dur);
  f.Q.value=q||0.7;
  var g=AC.createGain();
  g.gain.setValueAtTime(0.0001,t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002,vol),t+0.0015);
  g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
  s.connect(f);f.connect(g);g.connect(panNode(pan));
  if(verbAmt&&reverbNode){var vg=AC.createGain();vg.gain.value=verbAmt;g.connect(vg);vg.connect(reverbNode);}
  s.start(t,rand(0,1.4));s.stop(t+dur+0.05);
}
function noiseBurst(dur,vol,freq){noiseHit(dur,vol,"lowpass",freq||900,0.7,0,null,0.25);}
function thump(f0,f1,dur,vol,delay){
  if(!AC||muted)return;var t=AC.currentTime+(delay||0);
  var o=AC.createOscillator(),g=AC.createGain();
  o.type="sine";o.frequency.setValueAtTime(f0,t);
  o.frequency.exponentialRampToValueAtTime(Math.max(24,f1),t+dur);
  g.gain.setValueAtTime(0.0001,t);
  g.gain.exponentialRampToValueAtTime(vol,t+0.003);
  g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
  o.connect(g);g.connect(master);o.start(t);o.stop(t+dur+0.03);
}
/* Realistic metal mechanism click: filtered noise transient plus
   inharmonic partials (steel ringing), never a square-wave beep. */
function metalClick(freq,vol,delay,pan){
  if(!AC||muted)return;
  freq=freq||2400;vol=vol||0.25;delay=delay||0;
  // steel clack: bright transient + hollow body knock, barely any
  // sine partial so mechanisms never sound like electronic beeps
  noiseHit(0.035,vol,"bandpass",freq,5,delay,pan,0.12);
  noiseHit(0.055,vol*0.75,"bandpass",freq*0.45,1.4,delay,pan,0.15);
  if(freq<1800)thump(freq*0.3,freq*0.15,0.055,vol*0.4,delay);
}
function click(freq,vol,delay,pan){metalClick(freq,vol,delay,pan);}
/* Magazine / pump slam: low body thud + steel click + blast of air. */
function slam(vol,delay,pan){
  vol=vol||0.4;delay=delay||0;
  thump(195,72,0.09,vol,delay);
  noiseHit(0.07,vol*0.85,"lowpass",680,0.8,delay,pan,0.3);
  metalClick(980,vol*0.75,delay,pan);
  metalClick(2600,vol*0.3,delay+0.012,pan);
}
/* Clean sine ping with a faint harmonic — hit/kill confirmation. */
function ping(freq,vol,delay,pan){
  tone(freq,freq,0.07,"sine",vol||0.1,delay||0,pan);
  tone(freq*2.76,freq*2.76,0.04,"sine",(vol||0.1)*0.25,delay||0,pan);
}
/* Low brass-like sting for announcements (filtered saw, soft attack). */
function brass(freq,dur,vol,delay){
  if(!AC||muted)return;var t=AC.currentTime+(delay||0);
  var o=AC.createOscillator(),o2=AC.createOscillator(),f=AC.createBiquadFilter(),g=AC.createGain();
  o.type="sawtooth";o.frequency.value=freq;
  o2.type="triangle";o2.frequency.value=freq/2;
  f.type="lowpass";f.Q.value=0.8;
  f.frequency.setValueAtTime(420,t);
  f.frequency.exponentialRampToValueAtTime(950,t+Math.min(0.12,dur*0.4));
  f.frequency.exponentialRampToValueAtTime(380,t+dur);
  g.gain.setValueAtTime(0.0001,t);
  g.gain.exponentialRampToValueAtTime(vol,t+0.035);
  g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
  o.connect(f);o2.connect(f);f.connect(g);g.connect(master);
  if(reverbNode){var vg=AC.createGain();vg.gain.value=0.35;g.connect(vg);vg.connect(reverbNode);}
  o.start(t);o2.start(t);o.stop(t+dur+0.03);o2.stop(t+dur+0.03);
}
/* ---- Pre-rendered realistic gunshots + reload foley ----
   Original DSP, nothing sampled or copied. Each shot is synthesized
   once at audio unlock into a short stereo buffer, so firing costs a
   single buffer source — no per-shot node graph, no frame cost.
   Acoustic model (how a real shot reaches the ear, in order):
     1. pressure snap — the muzzle blast front, a ~0.4ms pulse with
        undershoot (no DC thump, no sine kick-drum body);
     2. supersonic crack — high-passed noise, gone in 2-4ms;
     3. muzzle blast — broadband noise through a low-pass, decaying
        in tens of ms, plus a slower low-frequency pressure tail;
     4. bark — resonant band-pass noise (barrel/muzzle character),
        this is what a phone speaker actually reproduces;
     5. sub pressure — low-passed noise (not a tone) + a whisper of
        sine for headphone chest feel;
     6. mechanism — slide/bolt/pump scrapes and steel clacks made of
        filtered noise, timed to the hand animation;
     7. brass casing tinkle panned right, with a floor bounce;
     8. outdoor space — delayed, progressively low-passed copies of
        the blast itself (slapback off ground/walls) + a diffuse
        stereo tail. Brightness dies with time, like real air.
   Soft saturation glues the layers and raises body loudness against
   the transient peak, the way a recorder's limiter would. Several
   jittered variants per gun + playback-rate scatter keep full-auto
   from sounding looped. */
function clackInto(arr,sr,t0,freq,gain,decay,thudGain){
  var start=Math.floor(t0*sr),len=Math.floor(0.1*sr);
  var f=2*Math.sin(Math.PI*freq/sr),k=0.42,low=0,band=0;
  var aT=1-Math.exp(-2*Math.PI*Math.min(900,freq*0.55)/sr),lpT=0,prev=0;
  var dcy=Math.exp(-1/(sr*decay)),env=1,tickEnv=1,tickDcy=Math.exp(-1/(sr*0.0012));
  for(var i=0;i<len&&start+i<arr.length;i++){
    var n=(Math.random()*2-1);
    low+=f*band;var high=n-low-k*band;band+=f*high;
    lpT+=(n-lpT)*aT;
    var tick=(n-prev)*tickEnv*0.7;prev=n;tickEnv*=tickDcy;
    arr[start+i]+=(band*1.5+lpT*(thudGain||0)*2.2+tick)*gain*env;
    env*=dcy;
  }
}
function scrapeInto(arr,sr,t0,t1,f0,f1,gain){
  var start=Math.floor(t0*sr),len=Math.max(1,Math.floor((t1-t0)*sr));
  var k=0.55,low=0,band=0,lp=0;
  var aL=1-Math.exp(-2*Math.PI*620/sr);
  for(var i=0;i<len&&start+i<arr.length;i++){
    var u=i/len,n=(Math.random()*2-1);
    var freq=f0+(f1-f0)*u,f=2*Math.sin(Math.PI*freq/sr);
    low+=f*band;var high=n-low-k*band;band+=f*high;
    lp+=(n-lp)*aL;
    var env=Math.pow(Math.sin(Math.PI*u),1.4);
    arr[start+i]+=(band*1.35+lp*0.55)*gain*env;
  }
}
function casingInto(arr,sr,t0,freq,gain){
  clackInto(arr,sr,t0,freq,gain,0.028,0.05);
  clackInto(arr,sr,t0+0.085+Math.random()*0.05,freq*1.13,gain*0.45,0.02,0.03);
}
var SHOT_P=[
  {dur:0.62,crack:1.5,crackTau:0.0032,blast:2.0,blastCut:2400,blastTau:0.040,
   blast2:1.4,blast2Cut:450,blast2Tau:0.16,barkTau:0.052,
   bark:[[260,0.8],[700,0.85],[1600,0.6]],sub:1.0,subTau:0.13,
   subSine:0.22,subF0:100,subF1:40,snap:1.5,drive:1.15,tail:0.09,tailTau:0.26,refl:0.9},
  {dur:0.55,crack:2.2,crackTau:0.0026,blast:1.9,blastCut:3600,blastTau:0.028,
   blast2:1.1,blast2Cut:580,blast2Tau:0.11,barkTau:0.036,
   bark:[[380,0.9],[1050,1.0],[2400,0.7]],sub:0.8,subTau:0.09,
   subSine:0.18,subF0:112,subF1:46,snap:1.9,drive:1.2,tail:0.075,tailTau:0.20,refl:1.0},
  {dur:1.05,crack:1.5,crackTau:0.0045,blast:2.4,blastCut:1600,blastTau:0.065,
   blast2:1.8,blast2Cut:320,blast2Tau:0.26,barkTau:0.082,
   bark:[[180,0.95],[480,0.9],[1100,0.55]],sub:1.3,subTau:0.20,
   subSine:0.30,subF0:86,subF1:32,snap:1.7,drive:1.15,tail:0.12,tailTau:0.40,refl:1.1}
];
function renderShot(kind){
  var sr=44100,P=SHOT_P[kind];
  var v=function(){return 0.93+Math.random()*0.14;};
  var len=Math.floor(sr*P.dur),dry=new Float32Array(len),cas=new Float32Array(len);
  var aC=1-Math.exp(-2*Math.PI*3400/sr);
  var aB=1-Math.exp(-2*Math.PI*P.blastCut*v()/sr);
  var aB2=1-Math.exp(-2*Math.PI*P.blast2Cut/sr);
  var aS=1-Math.exp(-2*Math.PI*130/sr);
  var dCrack=Math.exp(-1/(sr*P.crackTau*v())),dBlast=Math.exp(-1/(sr*P.blastTau*v()));
  var dBlast2=Math.exp(-1/(sr*P.blast2Tau)),dBark=Math.exp(-1/(sr*P.barkTau*v()));
  var dSub=Math.exp(-1/(sr*P.subTau));
  var eCrack=1,eBlast=1,eBlast2=1,eBark=1,eSub=1;
  var lpC=0,lpB1=0,lpB2=0,lpL1=0,lpL2=0,lpS1=0,lpS2=0,phase=0;
  var bf0=2*Math.sin(Math.PI*P.bark[0][0]*v()/sr),bf1=2*Math.sin(Math.PI*P.bark[1][0]*v()/sr),
      bf2=2*Math.sin(Math.PI*P.bark[2][0]*v()/sr);
  var bg0=P.bark[0][1],bg1=P.bark[1][1],bg2=P.bark[2][1];
  var bl0=0,bl1=0,bl2=0,bb0=0,bb1=0,bb2=0;
  var eSubF=1,dSubF=Math.exp(-1/(sr*0.035)),eAtk=0,dAtk=Math.exp(-1/(sr*0.002));
  var crackG=P.crack*v(),blastG=P.blast,subF0=P.subF0*v();
  for(var i=0;i<len;i++){
    var t=i/sr,n=(Math.random()*2-1);
    lpC+=(n-lpC)*aC;
    var crack=(n-lpC)*crackG*eCrack;
    lpB1+=(n-lpB1)*aB;lpB2+=(lpB1-lpB2)*aB;
    lpL1+=(n-lpL1)*aB2;lpL2+=(lpL1-lpL2)*aB2;
    var blast=lpB2*blastG*eBlast+lpL2*P.blast2*eBlast2;
    bl0+=bf0*bb0;bb0+=bf0*(n-bl0-0.45*bb0);
    bl1+=bf1*bb1;bb1+=bf1*(n-bl1-0.45*bb1);
    bl2+=bf2*bb2;bb2+=bf2*(n-bl2-0.45*bb2);
    var bark=(bb0*bg0+bb1*bg1+bb2*bg2)*eBark;
    lpS1+=(n-lpS1)*aS;lpS2+=(lpS1-lpS2)*aS;
    phase+=6.283185307*(P.subF1+(subF0-P.subF1)*eSubF)/sr;
    eSubF*=dSubF;eAtk+=(1-eAtk)*0.011;
    var sub=lpS2*P.sub*eSub+Math.sin(phase)*P.subSine*eSub*eAtk;
    var snap=t<0.004?P.snap*(Math.exp(-t/0.0009)-Math.exp(-t/0.00018)):0;
    dry[i]=crack+blast+bark+sub+snap;
    eCrack*=dCrack;eBlast*=dBlast;eBlast2*=dBlast2;eBark*=dBark;eSub*=dSub;
  }
  // soft saturation + DC block: aggression without a DC thud
  var norm=1/Math.tanh(P.drive*0.85),yPrev=0,oPrev=0,R=0.9966;
  for(var s=0;s<len;s++){
    var y=Math.tanh(dry[s]*P.drive)*norm;
    var o=y-yPrev+R*oPrev;yPrev=y;oPrev=o;dry[s]=o;
  }
  // mechanism, timed to the hand animation; casing panned right
  if(kind===0){ // 1911: heavy slide back, slam home, brass
    scrapeInto(dry,sr,0.012,0.04,1400,2600,0.10);
    clackInto(dry,sr,0.042,2100,0.30,0.016,0.25);
    scrapeInto(dry,sr,0.075,0.105,2400,1300,0.09);
    clackInto(dry,sr,0.108,1500,0.42,0.02,0.55);
    casingInto(cas,sr,0.16,6200,0.10);
  }else if(kind===1){ // AK-47: bolt + gas-piston clatter, bolt slam
    scrapeInto(dry,sr,0.01,0.085,900,1800,0.07);
    clackInto(dry,sr,0.02,2300,0.28,0.014,0.2);
    clackInto(dry,sr,0.042,1700,0.21,0.013,0.18);
    clackInto(dry,sr,0.064,1950,0.17,0.012,0.15);
    clackInto(dry,sr,0.088,1250,0.44,0.018,0.5);
    casingInto(cas,sr,0.13,5800,0.11);
  }else{ // 12G: hull eject, pump back-chunk, forward-lock (anim: .26-.58)
    clackInto(dry,sr,0.05,1600,0.16,0.015,0.2);
    scrapeInto(dry,sr,0.27,0.39,700,1300,0.16);
    clackInto(dry,sr,0.40,950,0.48,0.022,0.6);
    scrapeInto(dry,sr,0.45,0.56,1300,700,0.16);
    clackInto(dry,sr,0.57,820,0.64,0.026,0.75);
    casingInto(cas,sr,0.18,3400,0.05);
  }
  // stereo: gun sits right of centre; slapback reflections are delayed
  // low-passed copies of the blast; diffuse tail decorrelates the ears
  var buf=AC.createBuffer(2,len,sr),L=buf.getChannelData(0),Rr=buf.getChannelData(1);
  var refl=[[0.037,0.30,2600],[0.071,0.20,1700],[0.118,0.12,1050],[0.176,0.07,680]];
  var aT=1-Math.exp(-2*Math.PI*650/sr);
  for(var ch=0;ch<2;ch++){
    var out=ch===0?L:Rr,delayMain=ch===0?5:0,mainG=ch===0?0.94:1.0;
    var casG=ch===0?0.35:1.0;
    var st0=0,st1=0,st2=0,st3=0;
    var cf0=1-Math.exp(-2*Math.PI*refl[0][2]/sr),cf1=1-Math.exp(-2*Math.PI*refl[1][2]/sr),
        cf2=1-Math.exp(-2*Math.PI*refl[2][2]/sr),cf3=1-Math.exp(-2*Math.PI*refl[3][2]/sr);
    var dl0=Math.floor(sr*(refl[0][0]+(ch===0?0.00045:0))),
        dl1=Math.floor(sr*(refl[1][0]+(ch===0?0.00045:0))),
        dl2=Math.floor(sr*(refl[2][0]+(ch===0?0.00045:0))),
        dl3=Math.floor(sr*(refl[3][0]+(ch===0?0.00045:0)));
    var rg0=refl[0][1]*P.refl*(ch===0?1:0.82),rg1=refl[1][1]*P.refl*(ch===0?0.82:1),
        rg2=refl[2][1]*P.refl*(ch===0?1:0.82),rg3=refl[3][1]*P.refl*(ch===0?0.82:1);
    var lpT1=0,lpT2=0,eTail=0,dTail=Math.exp(-1/(sr*P.tailTau));
    var tailStart=Math.floor(sr*0.025);
    for(var m=0;m<len;m++){
      var val=(m>=delayMain?dry[m-delayMain]:0)*mainG+cas[m]*casG;
      if(m>=dl0)st0+=(dry[m-dl0]-st0)*cf0;
      if(m>=dl1)st1+=(dry[m-dl1]-st1)*cf1;
      if(m>=dl2)st2+=(dry[m-dl2]-st2)*cf2;
      if(m>=dl3)st3+=(dry[m-dl3]-st3)*cf3;
      val+=st0*rg0+st1*rg1+st2*rg2+st3*rg3;
      if(m===tailStart)eTail=1;
      if(eTail>0){
        var nn=(Math.random()*2-1);
        lpT1+=(nn-lpT1)*aT;lpT2+=(lpT1-lpT2)*aT;
        val+=lpT2*P.tail*eTail*2.4;
        eTail*=dTail;
      }
      out[m]=val;
    }
  }
  var peak=0.0001;
  for(var c2=0;c2<2;c2++){var dd=buf.getChannelData(c2);
    for(var j2=0;j2<len;j2++)peak=Math.max(peak,Math.abs(dd[j2]));}
  var g=0.97/peak;
  for(var c3=0;c3<2;c3++){var d3=buf.getChannelData(c3);
    for(var k2=0;k2<len;k2++)d3[k2]*=g;}
  return buf;
}
function gunshot(kind){
  if(!AC||muted)return;
  if(shotBufs&&shotBufs[kind]&&shotBufs[kind].length){
    var variants=shotBufs[kind];
    var src=AC.createBufferSource();
    src.buffer=variants[shotIdx[kind]%variants.length];shotIdx[kind]++;
    // AK full-auto gets the widest pitch scatter so the rhythm barks
    // instead of looping; level scatter too, like real ammunition
    src.playbackRate.value=kind===1?rand(0.975,1.025):kind===2?rand(0.99,1.01):rand(0.985,1.015);
    var g=AC.createGain();g.gain.value=(kind===2?1.0:kind===1?0.94:0.97)*rand(0.95,1.0);
    src.connect(g);g.connect(master);
    var nowMs=performance.now(),rapid=nowMs-lastShotAt<160;lastShotAt=nowMs;
    if(reverbNode){var vg=AC.createGain();
      vg.gain.value=rapid?0.025:rand(0.05,0.1); // tail is baked in; just a breath of room
      g.connect(vg);vg.connect(reverbNode);}
    src.start();
    return;
  }
  // fallback if pre-render failed: layered noise, still no beeps
  noiseHit(0.05,0.95,"highpass",2000,0.6,0,null,0.3);
  noiseHit(0.16,0.9,"lowpass",1000,0.7,0,null,0.5);
  thump(kind===2?128:kind===1?145:160,38,0.22,0.95);
  metalClick(3000,0.16,0.04);metalClick(2100,0.13,0.075);
}
/* Reload foley, pre-rendered mono (one buffer per gun per reload
   type), timed to animateHands: mag out .1-.34, fresh mag slam .56,
   rack .72-.9 / tactical tap .74; shotgun shells .2-.65, pump .83-.92.
   Playback rate scales to the actual reload duration. */
var RELOAD_DUR=[[1.0,1.35],[1.35,1.8],[1.6,2.0]];
function renderReload(kind,empty){
  var sr=44100,dur=RELOAD_DUR[kind][empty?1:0];
  var len=Math.floor(sr*(dur+0.12)),a=new Float32Array(len);
  function at(frac){return frac*dur;}
  if(kind===2){ // 12G: pump open, shells thumbed in, pump slam
    clackInto(a,sr,at(0.02),1500,0.5,0.018,0.4);
    scrapeInto(a,sr,at(0.04),at(0.14),900,500,0.18);
    var shells=empty?[0.20,0.35,0.50,0.65]:[0.22,0.38,0.54];
    for(var i=0;i<shells.length;i++){
      clackInto(a,sr,at(shells[i]),1900+i*110,0.5,0.014,0.15);       // shell rim
      clackInto(a,sr,at(shells[i])+0.018,520,0.38,0.02,0.7);         // seats home
      scrapeInto(a,sr,at(shells[i])+0.004,at(shells[i])+0.05,1200,700,0.07);
    }
    scrapeInto(a,sr,at(0.83),at(0.905),600,1400,0.22);               // pump forward
    clackInto(a,sr,at(0.92),800,1.0,0.028,0.9);                      // pump locks
    clackInto(a,sr,at(0.97),2400,0.16,0.012,0.1);
  }else if(kind===1){ // AK-47: release, rock mag out/in, charging handle
    clackInto(a,sr,at(0.02),1100,0.6,0.018,0.6);                     // mag release
    scrapeInto(a,sr,at(0.05),at(0.2),900,450,0.22);                  // mag rocks out
    clackInto(a,sr,at(0.3),950,0.35,0.016,0.4);
    scrapeInto(a,sr,at(0.4),at(0.5),500,1100,0.2);                   // fresh mag hooks
    clackInto(a,sr,at(0.56),650,0.95,0.03,1.0);                      // rocked home
    if(empty){
      scrapeInto(a,sr,at(0.72),at(0.8),800,2000,0.24);               // charge back
      clackInto(a,sr,at(0.81),1400,0.65,0.018,0.5);
      scrapeInto(a,sr,at(0.82),at(0.88),1900,800,0.2);               // bolt flies
      clackInto(a,sr,at(0.9),1200,1.0,0.024,0.85);                   // bolt slams home
    }else{
      clackInto(a,sr,at(0.74),700,0.5,0.024,0.8);                    // tactical tap
    }
    clackInto(a,sr,at(0.96),2600,0.18,0.012,0.1);
  }else{ // 1911: release, mag drops, baseplate slam, slide rack
    clackInto(a,sr,at(0.02),2400,0.55,0.014,0.3);                    // mag release
    scrapeInto(a,sr,at(0.05),at(0.16),1600,700,0.16);                // mag slides out
    clackInto(a,sr,at(0.3),1300,0.3,0.014,0.35);
    scrapeInto(a,sr,at(0.4),at(0.52),700,1500,0.15);                 // fresh mag in
    clackInto(a,sr,at(0.56),850,0.9,0.028,0.95);                     // baseplate slam
    if(empty){
      scrapeInto(a,sr,at(0.72),at(0.8),1000,2400,0.2);               // slide back
      clackInto(a,sr,at(0.81),2600,0.6,0.016,0.35);
      scrapeInto(a,sr,at(0.82),at(0.88),2400,1100,0.18);             // slide flies
      clackInto(a,sr,at(0.9),1500,0.95,0.022,0.8);                   // slide slams home
    }else{
      clackInto(a,sr,at(0.74),750,0.45,0.022,0.75);                  // tactical tap
    }
    clackInto(a,sr,at(0.96),3100,0.16,0.011,0.08);
  }
  var buf=AC.createBuffer(1,len,sr),d=buf.getChannelData(0),peak=0.0001;
  for(var j=0;j<len;j++){d[j]=a[j];peak=Math.max(peak,Math.abs(a[j]));}
  var g=0.92/peak;
  for(var k=0;k<len;k++)d[k]*=g;
  return buf;
}
function playReloadBuf(dur,empty,kind){
  if(!AC||muted||!reloadBufs||!reloadBufs[kind])return false;
  var buf=reloadBufs[kind][empty?1:0];
  if(!buf)return false;
  var src=AC.createBufferSource();src.buffer=buf;
  src.playbackRate.value=clamp(RELOAD_DUR[kind][empty?1:0]/(dur||RELOAD_DUR[kind][empty?1:0]),0.8,1.25);
  var g=AC.createGain();g.gain.value=0.95;
  src.connect(g);g.connect(master);
  if(reverbNode){var vg=AC.createGain();vg.gain.value=0.1;g.connect(vg);vg.connect(reverbNode);}
  src.start();
  return true;
}

/* Render queue: one buffer per macrotask after unlock, default gun
   first, so the first tap never freezes and fast start is preserved.
   Firing before a variant lands uses the layered-noise fallback. */
function queueAudioRenders(){
  shotBufs=[[],[],[]];reloadBufs=[[null,null],[null,null],[null,null]];
  var jobs=[
    function(){shotBufs[1].push(renderShot(1));},
    function(){shotBufs[0].push(renderShot(0));},
    function(){shotBufs[2].push(renderShot(2));},
    function(){shotBufs[1].push(renderShot(1));},
    function(){reloadBufs[1][0]=renderReload(1,false);},
    function(){reloadBufs[1][1]=renderReload(1,true);},
    function(){reloadBufs[0][0]=renderReload(0,false);},
    function(){reloadBufs[0][1]=renderReload(0,true);},
    function(){reloadBufs[2][0]=renderReload(2,false);},
    function(){reloadBufs[2][1]=renderReload(2,true);},
    function(){shotBufs[1].push(renderShot(1));},
    function(){shotBufs[0].push(renderShot(0));},
    function(){shotBufs[2].push(renderShot(2));},
    function(){shotBufs[1].push(renderShot(1));},
    function(){shotBufs[0].push(renderShot(0));},
    function(){shotBufs[2].push(renderShot(2));},
    function(){shotBufs[1].push(renderShot(1));}
  ];
  (function step(){
    var job=jobs.shift();if(!job)return;
    try{job();}catch(e){}
    setTimeout(step,0);
  })();
}
function mechNoise(dur,vol,f0,f1,delay){
  // short filtered-noise sweep for mag slides / pump / charge handle
  if(!AC||muted||!noiseBuf)return;var t=AC.currentTime+(delay||0);
  var src=AC.createBufferSource();src.buffer=noiseBuf;src.loop=true;
  var f=AC.createBiquadFilter();f.type="bandpass";f.Q.value=2.2;
  f.frequency.setValueAtTime(f0,t);
  f.frequency.exponentialRampToValueAtTime(Math.max(80,f1),t+dur);
  var g=AC.createGain();
  g.gain.setValueAtTime(0.0001,t);
  g.gain.exponentialRampToValueAtTime(vol,t+dur*0.3);
  g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
  src.connect(f);f.connect(g);g.connect(master);
  src.start(t,Math.random());src.stop(t+dur+0.05);
  noiseHit(dur,vol*0.45,"lowpass",520,0.8,delay||0,null,0.15);
}
function startMusicLoop(){
  if(musicTimer)return;
  var bass=[55,55,65.4,55,49,49,73.4,82.4];
  var lobby=[110,0,130.8,0,98,0,146.8,0];
  musicTimer=setInterval(function(){
    if(!AC||muted||document.hidden)return;
    if(typeof state==="undefined")return;
    musicStep++;
    if(state==="playing"){
      var f=bass[musicStep%bass.length];
      tone(f,f,0.22,"triangle",0.1);
      if(musicStep%4===0)tone(f*4,f*4,0.12,"sine",0.028,0.02);
      if(musicStep%8===4)noiseHit(0.04,0.03,"highpass",6500,0.7);
      if(musicStep%16===12)thump(82,41,0.3,0.16);               // war-drum accent
    }else if(state==="title"||state==="paused"){
      if(musicStep%2)return;                                      // half-time lobby pulse
      var lf=lobby[(musicStep>>1)%lobby.length];
      if(lf){tone(lf,lf,0.5,"triangle",0.055);tone(lf*2,lf*2,0.4,"sine",0.02,0.03);}
      if(musicStep%32===0)thump(65,38,0.7,0.12);                  // distant boom
    }
  },255);
}
var sfx={
  soundOn:function(){metalClick(2600,0.14);ping(880,0.1,0.03);ping(1318,0.1,0.12);},
  ui:function(){metalClick(2400,0.13);ping(880,0.045,0.02);},
  shoot:function(){gunshot(0);},
  weapon:function(kind){gunshot(kind);},
  rack:function(kind){ // slide / charging-handle / pump rack on select
    if(kind===0){mechNoise(0.07,0.2,900,2600,0);metalClick(2400,0.34,0.08);slam(0.36,0.16);}
    else if(kind===1){mechNoise(0.09,0.22,700,1800,0);metalClick(1500,0.38,0.1);slam(0.44,0.2);}
    else{mechNoise(0.1,0.22,600,1400,0);slam(0.5,0.14);metalClick(2100,0.3,0.14);}
  },
  hit:function(){ // BGMI-style hit tick: short steel tick, no beep
    var now=performance.now();if(now-lastHitSfx<45)return;lastHitSfx=now;
    noiseHit(0.035,0.26,"bandpass",3400,5);
    ping(1900,0.09);
  },
  crit:function(){metalClick(4200,0.2);ping(2600,0.13);ping(3400,0.1,0.035);},
  kill:function(){
    thump(150,42,0.32,0.62);
    noiseHit(0.2,0.3,"lowpass",720,0.7,0,null,0.55);
    ping(2100,0.12,0.01);ping(2100,0.12,0.1);          // double confirm tick
    metalClick(3200,0.16,0.01);
  },
  hurt:function(){
    thump(125,46,0.26,0.6);
    noiseHit(0.18,0.34,"bandpass",440,1);
    tone(185,92,0.22,"triangle",0.13);
  },
  zap:function(pan){
    noiseHit(0.14,0.13,"bandpass",2600,3,0,pan,0.3);
    tone(1900,480,0.13,"sine",0.05,0,pan);
  },
  enemyCharge:function(pan){
    tone(620,1520,0.32,"sine",0.045,0,pan);
    noiseHit(0.3,0.05,"bandpass",1900,4,0,pan,0.25);
  },
  diveWarn:function(pan){ping(1568,0.1,0,pan);ping(1568,0.1,0.13,pan);metalClick(3000,0.1,0,pan);},
  beep:function(pan){ping(2093,0.07,0,pan);},
  spawn:function(pan){
    noiseHit(0.22,0.07,"bandpass",1700,3,0,pan,0.45);
    tone(480,1080,0.22,"sine",0.05,0,pan);
  },
  reload:function(dur,empty,kind){
    if(playReloadBuf(dur,empty,kind))return;
    // Fallback foley (buffers still rendering), timed to animateHands.
    var d=dur||1.1;
    if(kind===2){ // 12G pump: open, shells thumbed in, pump slam
      metalClick(1500,0.34,0.02);mechNoise(0.13,0.22,900,480,0.05);
      var shells=empty?4:3;
      for(var i=0;i<shells;i++){
        var at=d*(0.24+i*0.15);
        metalClick(1750+i*120,0.34,at);                 // shell rim click
        thump(285,132,0.06,0.22,at);                    // shell seats home
        noiseHit(0.05,0.12,"lowpass",900,0.8,at);
      }
      mechNoise(0.11,0.24,580,1500,d*0.8);              // pump forward
      slam(0.62,d*0.89);metalClick(1650,0.4,d*0.89);    // pump locks with a chunk
    }else if(kind===1){ // AK-47: release, rock mag out, rock fresh mag in, rack
      metalClick(1050,0.44,0.02);                       // mag release lever
      mechNoise(0.18,0.26,1100,420,0.06);               // curved mag rocks out
      metalClick(950,0.28,d*0.32);thump(220,100,0.07,0.22,d*0.32);
      mechNoise(0.15,0.24,520,1300,d*0.42);             // fresh mag hooks in
      slam(0.66,d*0.57);metalClick(700,0.4,d*0.57);     // rocked home, steel clunk
      if(empty){                                        // charging handle rack
        mechNoise(0.11,0.26,750,2100,d*0.68);
        metalClick(1250,0.48,d*0.79);
        mechNoise(0.09,0.22,2000,800,d*0.81);
        slam(0.56,d*0.9);metalClick(1450,0.46,d*0.9);   // bolt slams forward
      }else{
        slam(0.32,d*0.76);metalClick(1250,0.26,d*0.76); // tap + selector check
      }
      metalClick(2400,0.16,d*0.96);
    }else{ // 1911 handgun: release, mag drops, fresh mag slam, slide rack
      metalClick(2200,0.38,0.02);                       // mag release button
      mechNoise(0.14,0.22,1600,600,0.06);               // mag slides out of grip
      metalClick(1250,0.22,d*0.3);thump(250,115,0.05,0.16,d*0.3);
      mechNoise(0.12,0.2,700,1700,d*0.4);               // fresh mag in
      slam(0.58,d*0.54);metalClick(900,0.36,d*0.54);    // baseplate slam
      if(empty){                                        // slide rack
        mechNoise(0.09,0.24,950,2600,d*0.66);
        metalClick(2500,0.42,d*0.76);
        mechNoise(0.07,0.2,2400,1000,d*0.78);
        slam(0.52,d*0.87);metalClick(2300,0.44,d*0.87); // slide slams home
      }else{
        slam(0.28,d*0.72);                              // tactical tap
      }
      metalClick(3100,0.16,d*0.95);
    }
  },
  select:function(kind){
    metalClick(1700,0.28,0);mechNoise(0.09,0.17,780,2000,0.05);
    sfx.rack(kind);
  },
  announce:function(){ // low brass two-hit sting, war-drum under
    brass(98,0.5,0.2,0);brass(147,0.5,0.14,0.02);thump(92,44,0.5,0.5);
    brass(131,0.62,0.2,0.2);brass(196,0.62,0.14,0.22);thump(123,54,0.6,0.5,0.2);
    noiseHit(0.32,0.1,"bandpass",680,1,0.2,null,0.7);
  },
  step:function(run){ // boot on ground: thud + gravel crunch
    noiseHit(0.08,run?0.12:0.07,"lowpass",380,0.8);
    noiseHit(0.05,run?0.045:0.028,"bandpass",1450,1.2);
    thump(88,52,0.08,run?0.11:0.065);
  },
  empty:function(){metalClick(2950,0.36);thump(245,118,0.055,0.2,0.005);},
  wave:function(){
    sfx.announce();
    brass(196,0.34,0.15,0.38);brass(294,0.34,0.15,0.55);brass(392,0.55,0.17,0.72);
    thump(98,48,0.55,0.42,0.72);
  },
  waveClear:function(){
    [392,523,659,784].forEach(function(f,i){brass(f,0.34,0.11,i*0.11);ping(f*2,0.04,i*0.11);});
    thump(131,62,0.5,0.3,0.34);
  },
  boss:function(){
    brass(65,0.7,0.24,0);brass(69,0.7,0.2,0.05);
    brass(98,1.0,0.22,0.44);thump(62,30,1.05,0.65,0.44);
    noiseHit(0.8,0.16,"lowpass",420,0.7,0.4,null,0.9);
  },
  shieldHit:function(){ping(2350,0.1);metalClick(4300,0.13);},
  shieldBreak:function(){
    noiseHit(0.3,0.4,"highpass",3200,0.7,0,null,0.65);
    tone(2600,680,0.3,"sine",0.12);
    metalClick(5200,0.26,0.02);metalClick(4100,0.2,0.09);metalClick(3400,0.15,0.17);
  },
  grenade:function(){ // explosion: crack, blast, sub-bass, debris, tail
    noiseHit(0.14,0.7,"highpass",1700,0.6,0,null,0.5);
    noiseHit(0.85,1.0,"lowpass",820,0.7,0,null,1.0);
    thump(122,24,0.95,1.05);
    noiseHit(1.15,0.34,"lowpass",300,0.7,0.05,null,1.0);
    metalClick(2400,0.12,0.19);metalClick(1750,0.1,0.31);metalClick(2900,0.08,0.46);
  },
  pickup:function(){ping(1046,0.11);ping(1568,0.11,0.09);metalClick(3600,0.1,0.02);},
  streak:function(n){for(var i=0;i<Math.min(n,6);i++)ping(784+i*196,0.1,i*0.09);},
  count:function(final){
    ping(final?1318:740,final?0.17:0.13);
    metalClick(final?3200:2400,0.14);
    if(final)thump(131,62,0.42,0.34);
  },
  heartbeat:function(){thump(72,44,0.14,0.5);thump(66,40,0.12,0.36,0.18);},
  intercept:function(){metalClick(4800,0.24);ping(2093,0.1,0.02);},
  over:function(){
    brass(392,0.42,0.16,0);brass(311,0.42,0.16,0.34);brass(262,1.05,0.18,0.68);
    thump(98,40,1.1,0.42,0.68);
  },
  victory:function(){
    sfx.announce();
    [523,659,784,1046,1318].forEach(function(f,i){
      brass(f,0.42,0.13,0.42+i*0.15);ping(f*2,0.045,0.42+i*0.15);
    });
    thump(131,62,0.9,0.42,1.05);
    noiseHit(0.65,0.11,"highpass",5200,0.7,1.05,null,0.85);
  }

};

/* ================= THREE SETUP ================= */
var noGL=false;
var renderer,scene,camera,worldGroup,gun,muzzle,muzzleLight,flashSprite;
var clock={last:performance.now()};
function glowTexture(inner,outer){
  var c=document.createElement("canvas");c.width=c.height=128;
  var g=c.getContext("2d"),gr=g.createRadialGradient(64,64,2,64,64,64);
  gr.addColorStop(0,inner);gr.addColorStop(0.35,outer);gr.addColorStop(1,"rgba(0,0,0,0)");
  g.fillStyle=gr;g.fillRect(0,0,128,128);
  var t=new THREE.CanvasTexture(c);return t;
}
var texGlowCyan,texGlowRed,texGlowAmber,texSoft;
function initGL(){
  try{renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:"high-performance"});}
  catch(e){
    noGL=true;
    const noop=()=>{};
    renderer={setSize:noop,setClearColor:noop,setPixelRatio:noop,domElement:document.createElement("canvas")};
    for(const id of ["playVirtual","playAR","playAIMatch","kindArenaBtn"]){$(id).disabled=true;$(id).style.opacity=.42}
    setText("startNote","3D unavailable in this browser. Camera duels still work in lightweight mode.");
    setText("mpStatus","Lightweight mode · Camera duels available. Use a WebGL 2 browser for 3D arenas.");
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,window.innerWidth<700?1.6:2));
  renderer.setClearColor(0x000000,1);
  renderer.setSize(window.innerWidth,window.innerHeight);
  renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure=1.12;
  $("gl").appendChild(renderer.domElement);
  scene=new THREE.Scene();
  camera=new THREE.PerspectiveCamera(72,window.innerWidth/window.innerHeight,0.05,240);
  camera.position.set(0,1.6,0);camera.rotation.order="YXZ";
  scene.add(camera);
  texGlowCyan=glowTexture("rgba(220,255,255,1)","rgba(60,200,255,.55)");
  texGlowRed=glowTexture("rgba(255,230,230,1)","rgba(255,45,85,.55)");
  texGlowAmber=glowTexture("rgba(255,250,220,1)","rgba(255,180,40,.55)");
  texSoft=glowTexture("rgba(255,255,255,1)","rgba(255,255,255,.4)");

  scene.add(new THREE.HemisphereLight(0x9fd8ff,0x1a1030,1.05));
  var key=new THREE.DirectionalLight(0xffffff,1.95);key.position.set(6,12,4);scene.add(key);
  var rim=new THREE.DirectionalLight(0x3ec6ff,1.1);rim.position.set(-8,4,-10);scene.add(rim);
  var fill=new THREE.PointLight(0xff5c8a,12,40);fill.position.set(0,6,-14);scene.add(fill);

  buildWorld();
  buildGun();
  initParticles();
  initTracers();
  initFxPools();
  window.addEventListener("resize",onResize);
}
function onResize(){
  if(!camera||!renderer)return;
  camera.aspect=window.innerWidth/window.innerHeight;
  baseFov=(isPortrait()&&portraitOverride)?98:
    camera.aspect<0.8?88:(camera.aspect>1.9?66:72);
  if(adsT<0.02)camera.fov=baseFov;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth,window.innerHeight);
}
function windowTexture(){
  var c=document.createElement("canvas");c.width=64;c.height=128;
  var g=c.getContext("2d");g.fillStyle="#0a1424";g.fillRect(0,0,64,128);
  for(var y=6;y<122;y+=10)for(var x=6;x<58;x+=10){
    if(Math.random()<0.55){g.fillStyle=Math.random()<0.8?"rgba(140,225,255,.95)":"rgba(255,205,110,.95)";g.fillRect(x,y,5,6);}
  }
  return new THREE.CanvasTexture(c);
}
function buildWorld(){
  worldGroup=new THREE.Group();scene.add(worldGroup);
  scene.background=new THREE.Color(0x0a1834);
  scene.fog=new THREE.Fog(0x101f42,34,125);
  // sky dome
  var skyC=document.createElement("canvas");skyC.width=16;skyC.height=256;
  var sg=skyC.getContext("2d"),grad=sg.createLinearGradient(0,0,0,256);
  grad.addColorStop(0,"#02040e");grad.addColorStop(0.45,"#0a1a3d");grad.addColorStop(0.72,"#27356e");grad.addColorStop(0.88,"#7a2d5e");grad.addColorStop(1,"#1a0f2e");
  sg.fillStyle=grad;sg.fillRect(0,0,16,256);
  var sky=new THREE.Mesh(new THREE.SphereGeometry(150,24,16),
    new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(skyC),side:THREE.BackSide,fog:false}));
  worldGroup.add(sky);
  // stars
  var n=700,pos=new Float32Array(n*3);
  for(var i=0;i<n;i++){var th=rand(0,TAU),ph=rand(0.08,1.35),r=135;
    pos[i*3]=r*Math.sin(ph)*Math.cos(th);pos[i*3+1]=r*Math.cos(ph);pos[i*3+2]=r*Math.sin(ph)*Math.sin(th);}
  var sg2=new THREE.BufferGeometry();sg2.setAttribute("position",new THREE.BufferAttribute(pos,3));
  worldGroup.add(new THREE.Points(sg2,new THREE.PointsMaterial({size:1.6,sizeAttenuation:false,map:texSoft,transparent:true,opacity:0.85,depthWrite:false,fog:false,color:0xcfeaff})));
  // moon
  var moon=new THREE.Sprite(new THREE.SpriteMaterial({map:texGlowCyan,transparent:true,opacity:0.9,fog:false,depthWrite:false}));
  moon.position.set(-55,52,-110);moon.scale.set(46,46,1);worldGroup.add(moon);
  var moonCore=new THREE.Mesh(new THREE.CircleGeometry(6.5,32),new THREE.MeshBasicMaterial({color:0xeaf7ff,fog:false}));
  moonCore.position.copy(moon.position);moonCore.lookAt(0,1.6,0);worldGroup.add(moonCore);
  // ground
  var ground=new THREE.Mesh(new THREE.CircleGeometry(90,48),
    new THREE.MeshBasicMaterial({color:0x16294e}));
  ground.rotation.x=-Math.PI/2;ground.position.y=0;worldGroup.add(ground);
  var grid=new THREE.PolarGridHelper(46,16,9,64,0x1e7fa8,0x14405e);
  grid.position.y=0.03;grid.material.transparent=true;grid.material.opacity=0.85;worldGroup.add(grid);
  // defence ring around player
  var ring=new THREE.Mesh(new THREE.TorusGeometry(3.4,0.045,10,72),
    new THREE.MeshBasicMaterial({color:0x37d5ff}));
  ring.rotation.x=Math.PI/2;ring.position.y=0.06;worldGroup.add(ring);worldGroup.userData.ring=ring;
  // city ring
  var winTex=windowTexture();
  var bMat=new THREE.MeshStandardMaterial({map:winTex,emissive:0xffffff,emissiveMap:winTex,emissiveIntensity:0.75,roughness:0.8,metalness:0.2});
  var bGeo=new THREE.BoxGeometry(1,1,1);
  var city=new THREE.InstancedMesh(bGeo,bMat,150);
  var m=new THREE.Matrix4(),q=new THREE.Quaternion(),e=new THREE.Euler(),s=new THREE.Vector3(),p=new THREE.Vector3();
  for(var b=0;b<150;b++){
    var ang=(b/150)*TAU+rand(-0.03,0.03),rad=rand(48,82),h=rand(9,38);
    p.set(Math.cos(ang)*rad,h/2,Math.sin(ang)*rad);
    e.set(0,-ang+Math.PI/2,0);q.setFromEuler(e);
    s.set(rand(5,10),h,rand(5,10));
    m.compose(p,q,s);city.setMatrixAt(b,m);
  }
  worldGroup.add(city);
  // holo pillars
  var pilMat=new THREE.MeshStandardMaterial({color:0x12233f,roughness:0.35,metalness:0.85,emissive:0x0a4d6e,emissiveIntensity:0.7});
  for(var k=0;k<8;k++){
    var a2=(k/8)*TAU+0.39;
    var pil=new THREE.Mesh(new THREE.CylinderGeometry(0.32,0.55,9,6),pilMat);
    pil.position.set(Math.cos(a2)*17,4.5,Math.sin(a2)*17);worldGroup.add(pil);
    var orb=new THREE.Sprite(new THREE.SpriteMaterial({map:texGlowCyan,transparent:true,opacity:0.85,depthWrite:false}));
    orb.position.set(pil.position.x,9.5,pil.position.z);orb.scale.set(3.2,3.2,1);worldGroup.add(orb);
  }
  // drifting holo rings
  worldGroup.userData.holo=[];
  for(var r2=0;r2<4;r2++){
    var hr=new THREE.Mesh(new THREE.TorusGeometry(rand(6,11),0.07,8,64),
      new THREE.MeshBasicMaterial({color:r2%2?0xff2d7e:0x37d5ff,transparent:true,opacity:0.5}));
    hr.position.set(rand(-26,26),rand(10,20),rand(-30,-14));
    hr.rotation.set(rand(0,3),rand(0,3),0);
    worldGroup.add(hr);worldGroup.userData.holo.push(hr);
  }
}
/* ================= WEAPON VIEWMODELS =================
   Three detailed rifles built from layered parts: receiver, railed
   handguard, barrel + muzzle brake, optic, curved magazine, grip, stock.
   Each has a moving bolt and magazine for cycle/reload animation. */
var gunModels=[],accentMats=[],adsHeld=false,adsT=0,baseFov=72;
var gunScene=null,gunCamera=null,worldMuzzleLight=null;
var gunKick=0,recoilPitch=0,boltT=0,switchT=0,pendingGun=-1,bloom=0;
var pumpAge=9,triggerSqueeze=0; // shotgun pump cycle timer / trigger finger
var GUN_ACCENTS=[0xffd27a,0xff8a3c,0xff2d55];
var _woodTex=null,_metalTex=null,_polyTex=null;
function woodTexture(){
  if(_woodTex)return _woodTex;
  var c=document.createElement("canvas");c.width=c.height=128;
  var x=c.getContext("2d");
  var gr=x.createLinearGradient(0,0,128,0);
  gr.addColorStop(0,"#6e421f");gr.addColorStop(0.5,"#83552b");gr.addColorStop(1,"#5f3818");
  x.fillStyle=gr;x.fillRect(0,0,128,128);
  for(var i=0;i<52;i++){ // grain lines running along the furniture
    var y0=Math.random()*128;
    x.strokeStyle=Math.random()<0.62?"rgba(58,30,12,0.6)":"rgba(178,120,68,0.45)";
    x.lineWidth=0.8+Math.random()*1.8;
    x.beginPath();x.moveTo(0,y0);
    for(var px=0;px<=128;px+=16)
      x.lineTo(px,y0+Math.sin(px*0.08+i)*2.4+(Math.random()-0.5)*2);
    x.stroke();
  }
  for(var k=0;k<5;k++){ // knots / wear patches
    x.fillStyle="rgba(48,26,10,0.35)";
    x.beginPath();x.ellipse(Math.random()*128,Math.random()*128,4+Math.random()*7,2+Math.random()*3,0.4,0,TAU);x.fill();
  }
  _woodTex=new THREE.CanvasTexture(c);
  _woodTex.wrapS=_woodTex.wrapT=THREE.RepeatWrapping;
  if(THREE.SRGBColorSpace)_woodTex.colorSpace=THREE.SRGBColorSpace;
  return _woodTex;
}
function metalTexture(){
  // Blued steel: dark base, fine scratches, bright worn speckles.
  // Used as map + roughnessMap so highlights break up like real metal.
  if(_metalTex)return _metalTex;
  var c=document.createElement("canvas");c.width=c.height=256;
  var x=c.getContext("2d");
  x.fillStyle="#33383f";x.fillRect(0,0,256,256);
  for(var i=0;i<2600;i++){
    var g=38+Math.random()*46;
    x.fillStyle="rgba("+g+","+(g+5)+","+(g+12)+",0.5)";
    x.fillRect(Math.random()*256,Math.random()*256,1.6,1.6);
  }
  for(var j=0;j<130;j++){ // scratches
    x.strokeStyle=Math.random()<0.7?"rgba(150,162,178,0.34)":"rgba(18,20,24,0.5)";
    x.lineWidth=Math.random()<0.85?0.7:1.4;
    var sx=Math.random()*256,sy=Math.random()*256,a=Math.random()*TAU,l=6+Math.random()*44;
    x.beginPath();x.moveTo(sx,sy);x.lineTo(sx+Math.cos(a)*l,sy+Math.sin(a)*l);x.stroke();
  }
  for(var k=0;k<26;k++){ // worn bright spots on edges/high points
    x.fillStyle="rgba(172,184,198,0.28)";
    x.beginPath();x.ellipse(Math.random()*256,Math.random()*256,2+Math.random()*6,1+Math.random()*2.4,Math.random()*3,0,TAU);x.fill();
  }
  _metalTex=new THREE.CanvasTexture(c);
  _metalTex.wrapS=_metalTex.wrapT=THREE.RepeatWrapping;
  _metalTex.repeat.set(2,2);
  if(THREE.SRGBColorSpace)_metalTex.colorSpace=THREE.SRGBColorSpace;
  return _metalTex;
}
function polymerTexture(){
  if(_polyTex)return _polyTex;
  var c=document.createElement("canvas");c.width=c.height=128;
  var x=c.getContext("2d");
  x.fillStyle="#24272c";x.fillRect(0,0,128,128);
  for(var i=0;i<5200;i++){
    var g=26+Math.random()*30;
    x.fillStyle="rgba("+g+","+(g+2)+","+(g+6)+",0.65)";
    x.fillRect(Math.random()*128,Math.random()*128,1.3,1.3);
  }
  _polyTex=new THREE.CanvasTexture(c);
  _polyTex.wrapS=_polyTex.wrapT=THREE.RepeatWrapping;
  _polyTex.repeat.set(3,3);
  if(THREE.SRGBColorSpace)_polyTex.colorSpace=THREE.SRGBColorSpace;
  return _polyTex;
}
function gunMaterials(accent){
  var accentMat=new THREE.MeshBasicMaterial({color:accent});
  accentMats.push(accentMat);
  var metal=metalTexture();
  function std(o){var m=new THREE.MeshStandardMaterial(o);return m;}
  return {
    blued:std({map:metal,roughnessMap:metal,color:0x9aa4b2,roughness:0.42,metalness:0.86,envMapIntensity:0.85}),
    steel:std({map:metal,roughnessMap:metal,color:0xd4dbe4,roughness:0.34,metalness:0.9,envMapIntensity:0.95}),
    steelDark:std({map:metal,roughnessMap:metal,color:0x767f8c,roughness:0.48,metalness:0.82,envMapIntensity:0.75}),
    polymer:std({map:polymerTexture(),roughnessMap:polymerTexture(),color:0xb8bcc2,roughness:0.82,metalness:0.06,envMapIntensity:0.3}),
    wood:std({map:woodTexture(),color:0xcdb49a,roughness:0.68,metalness:0.02,envMapIntensity:0.35}),
    woodDark:std({map:woodTexture(),color:0x8f7a64,roughness:0.76,metalness:0.02,envMapIntensity:0.28}),
    bakelite:std({map:polymerTexture(),color:0xa06844,roughness:0.52,metalness:0.05,envMapIntensity:0.45}),
    rubber:std({map:polymerTexture(),color:0x555a60,roughness:0.95,metalness:0.02,envMapIntensity:0.18}),
    brass:std({color:0xc9973f,roughness:0.28,metalness:0.96,envMapIntensity:1.0}),
    marking:new THREE.MeshBasicMaterial({color:0xc9d2dc}),
    accent:accentMat
  };
}
function box(parent,mat,w,h,d,x,y,z,rx,ry,rz){
  var m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat);
  m.position.set(x,y,z);m.rotation.set(rx||0,ry||0,rz||0);parent.add(m);return m;
}
function cyl(parent,mat,r1,r2,len,x,y,z,rx,ry,rz,seg){
  var m=new THREE.Mesh(new THREE.CylinderGeometry(r1,r2,len,seg||16),mat);
  m.position.set(x,y,z);m.rotation.set(rx||0,ry||0,rz||0);parent.add(m);return m;
}
/* ---- first-person hands & arms (COD muscle-man style) ----
   Thick muscular forearms with rolled-up camo sleeves, big meaty
   hands, pronounced knuckles and thick fingers wrapping the grip /
   forend, full-finger black tactical gloves (matte stitched
   fabric, glossy knuckle armour); skin shows only on the muscular
   forearms between glove cuff and rolled sleeve.
   Hands are children of each rifle, so sway, bob, recoil, ADS and the
   weapon-switch dip carry them for free. The left hand is pose-animated
   through each weapon's reload (see animateHands). All geometries and
   materials are shared/cached, so frame cost stays negligible. */
var _handMats=null,_geoCache={},_unitSphere=null;
function handTexture(base,blobs,n,size){
  var c=document.createElement("canvas");c.width=c.height=128;
  var x=c.getContext("2d");x.fillStyle=base;x.fillRect(0,0,128,128);
  for(var i=0;i<n;i++){
    x.fillStyle=blobs[i%blobs.length];
    x.globalAlpha=0.25+Math.random()*0.4;
    var r=size*(0.5+Math.random());
    x.beginPath();
    x.ellipse(Math.random()*128,Math.random()*128,r,r*(0.45+Math.random()*0.6),Math.random()*3,0,TAU);
    x.fill();
  }
  x.globalAlpha=1;
  var t=new THREE.CanvasTexture(c);
  t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(2,2);
  if(THREE.SRGBColorSpace)t.colorSpace=THREE.SRGBColorSpace;
  return t;
}
function gloveTexture(){
  // matte black tactical fabric: tonal panels, speckle weave and
  // pale stitch seams so the glove reads as black cloth, not a void
  var c=document.createElement("canvas");c.width=c.height=256;
  var x=c.getContext("2d");x.fillStyle="#1a1b1e";x.fillRect(0,0,256,256);
  var tones=["#141518","#202227","#101114","#26282e"];
  for(var i=0;i<130;i++){
    x.fillStyle=tones[i%tones.length];
    x.globalAlpha=0.25+Math.random()*0.4;
    var r=5*(0.5+Math.random());
    x.beginPath();
    x.ellipse(Math.random()*256,Math.random()*256,r,r*(0.45+Math.random()*0.6),Math.random()*3,0,TAU);
    x.fill();
  }
  x.globalAlpha=0.5;
  for(var d=0;d<2600;d++){ // woven speckle
    x.fillStyle=Math.random()<0.5?"#2b2e34":"#0c0d0f";
    x.fillRect(Math.random()*256,Math.random()*256,1.4,1.4);
  }
  x.globalAlpha=0.4;x.strokeStyle="#33373e";x.lineWidth=1.6;
  x.setLineDash([5,4]); // stitched panel seams
  [64,192].forEach(function(p){
    x.beginPath();x.moveTo(0,p);x.lineTo(256,p);x.stroke();
    x.beginPath();x.moveTo(p,0);x.lineTo(p,256);x.stroke();
  });
  x.setLineDash([]);x.globalAlpha=1;
  var t=new THREE.CanvasTexture(c);
  t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(2,2);
  if(THREE.SRGBColorSpace)t.colorSpace=THREE.SRGBColorSpace;
  return t;
}
function handMaterials(){
  if(_handMats)return _handMats;
  var gt=gloveTexture();
  _handMats={
    glove:new THREE.MeshStandardMaterial({map:gt,bumpMap:gt,bumpScale:0.03,color:0x4a4b4f,
      roughness:0.94,metalness:0.0,envMapIntensity:0.1,emissive:0x050506,emissiveIntensity:0.5}),
    pad:new THREE.MeshStandardMaterial({color:0x151619,roughness:0.45,metalness:0.05,
      envMapIntensity:0.35,emissive:0x030304,emissiveIntensity:0.5}),
    skin:new THREE.MeshStandardMaterial({map:handTexture("#96603a",["#7f4f2c","#ab7147","#8a5732"],140,7),
      roughness:0.62,metalness:0.0,envMapIntensity:0.22,emissive:0x201106,emissiveIntensity:0.35}),
    vein:new THREE.MeshStandardMaterial({color:0x6e4526,roughness:0.5,metalness:0.0,
      emissive:0x180b04,emissiveIntensity:0.35}),
    sleeve:new THREE.MeshStandardMaterial({map:handTexture("#252d1e",["#1c2317","#323b28","#151b11","#3d4631"],90,17),
      roughness:0.95,metalness:0.0,envMapIntensity:0.12,emissive:0x080a05,emissiveIntensity:0.35})
  };
  return _handMats;
}
function cachedGeo(key,make){
  if(!_geoCache[key])_geoCache[key]=make();
  return _geoCache[key];
}
function ell(parent,mat,rx,ry,rz,x,y,z,erx,ery,erz){
  if(!_unitSphere)_unitSphere=new THREE.SphereGeometry(1,16,12);
  var m=new THREE.Mesh(_unitSphere,mat);
  m.scale.set(rx,ry,rz);m.position.set(x,y,z);
  m.rotation.set(erx||0,ery||0,erz||0);parent.add(m);return m;
}
var _vA=new THREE.Vector3(),_vB=new THREE.Vector3(),_vUp=new THREE.Vector3(0,1,0),_vZ=new THREE.Vector3(0,0,1);
function limb(parent,mat,ax,ay,az,bx,by,bz,r){
  _vA.set(ax,ay,az);_vB.set(bx,by,bz);
  var len=_vA.distanceTo(_vB);
  var geo=cachedGeo("cap"+r.toFixed(3)+"_"+len.toFixed(3),function(){
    return new THREE.CapsuleGeometry(r,len,4,10);});
  var m=new THREE.Mesh(geo,mat);
  m.position.copy(_vA).add(_vB).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(_vUp,_vB.sub(_vA).normalize());
  parent.add(m);return m;
}
/* Curled finger wrapping a grip whose axis is the parent frame's +Y.
   Angles: 0=+X side, 90=back (+Z), 180=-X side, 270=front (-Z). */
function fingerArc(parent,mat,R,tube,startDeg,arcDeg,y){
  var arc=arcDeg*Math.PI/180;
  var geo=cachedGeo("tor"+R.toFixed(3)+"_"+tube.toFixed(3)+"_"+arcDeg,function(){
    return new THREE.TorusGeometry(R,tube,9,22,arc);});
  var m=new THREE.Mesh(geo,mat);
  m.rotation.order="YXZ";
  m.rotation.y=-startDeg*Math.PI/180;m.rotation.x=Math.PI/2;
  m.position.y=y;parent.add(m);return m;
}
function arcPoint(R,deg,y){
  var a=deg*Math.PI/180;
  return [R*Math.cos(a),y,R*Math.sin(a)];
}
function cuffRing(parent,mat,ax,ay,az,bx,by,bz,t,R,tube){
  _vA.set(ax,ay,az);_vB.set(bx,by,bz);
  var geo=cachedGeo("cuff"+R.toFixed(3)+"_"+tube.toFixed(3),function(){
    return new THREE.TorusGeometry(R,tube,8,20);});
  var m=new THREE.Mesh(geo,mat);
  m.position.copy(_vA).lerp(_vB,t);
  m.quaternion.setFromUnitVectors(_vZ,_vB.sub(_vA).normalize());
  parent.add(m);return m;
}
/* Muscular forearm: thick wrist, bulging extensor/flexor masses with
   surface veins, then a rolled-up camo sleeve cuff and the upper arm
   running out of frame. Radius is ~1.5x the old slim arm. */
function buildForearm(parent,H,accent,wx,wy,wz,ex,ey,ez){
  var dir=new THREE.Vector3(ex-wx,ey-wy,ez-wz);dir.normalize();
  var side=new THREE.Vector3().crossVectors(dir,new THREE.Vector3(0,0,1));
  if(side.lengthSq()<0.01)side.set(1,0,0);
  side.normalize();
  function P(t,offSide,offZ){
    return [wx+(ex-wx)*t+side.x*(offSide||0),
            wy+(ey-wy)*t+side.y*(offSide||0),
            wz+(ez-wz)*t+side.z*(offSide||0)+(offZ||0)];
  }
  function seg(t0,t1,r,mat,offSide,offZ){
    var a=P(t0,offSide,offZ),b=P(t1,offSide,offZ);
    limb(parent,mat,a[0],a[1],a[2],b[0],b[1],b[2],r);
  }
  seg(0,0.34,0.06,H.skin);                     // thick wrist
  seg(0.16,0.62,0.076,H.skin);                 // main forearm mass
  seg(0.2,0.58,0.06,H.skin,0.032);             // extensor bulge
  seg(0.2,0.58,0.06,H.skin,-0.032);            // flexor bulge
  seg(0.5,0.8,0.07,H.skin);                    // toward the elbow
  seg(0.22,0.58,0.0065,H.vein,0.018,0.056);    // surface veins
  seg(0.3,0.64,0.0055,H.vein,-0.02,0.058);
  seg(0.74,1.04,0.092,H.sleeve);               // rolled sleeve + upper arm
  cuffRing(parent,H.sleeve,wx,wy,wz,ex,ey,ez,0.74,0.09,0.032);   // thick roll
  cuffRing(parent,H.pad,wx,wy,wz,ex,ey,ez,0.81,0.094,0.016);
  cuffRing(parent,accent,wx,wy,wz,ex,ey,ez,0.89,0.094,0.008);
  cuffRing(parent,H.pad,wx,wy,wz,ex,ey,ez,0.07,0.064,0.02);     // glove strap
  ell(parent,H.sleeve,0.094,0.094,0.094,ex,ey,ez);
}
/* Right hand on the pistol grip (same grip on all three rifles).
   Origin = grip centre. Returns {group, triggerJoint}. */
function buildRightHand(accent){
  var H=handMaterials();
  var arm=new THREE.Group();
  var grip=new THREE.Group();grip.rotation.x=0.42;arm.add(grip);
  // middle / ring / pinky: thick fingers wrap the grip front
  var fingers=[[0.058,0.05,0.024],[0.016,0.049,0.023],[-0.026,0.047,0.021]];
  fingers.forEach(function(f){
    fingerArc(grip,H.glove,f[1],f[2],140,235,f[0]);
    fingerArc(grip,H.glove,f[1],f[2]*0.94,140,48,f[0]);       // gloved fingertip
    var tip=arcPoint(f[1],140,f[0]),kn=arcPoint(f[1],15,f[0]),jt=arcPoint(f[1],255,f[0]);
    ell(grip,H.glove,f[2]*0.95,f[2]*0.95,f[2]*0.95,tip[0],tip[1],tip[2]);
    ell(grip,H.glove,f[2]*1.28,f[2]*1.28,f[2]*1.28,kn[0],kn[1],kn[2]); // big knuckle
    ell(grip,H.glove,f[2]*1.15,f[2]*1.15,f[2]*1.15,jt[0],jt[1],jt[2]); // finger joint
  });
  // big palm + padded back of hand + thumb mound behind the grip
  ell(grip,H.glove,0.068,0.102,0.052,0.01,-0.005,0.066,0.1,0,-0.12);
  ell(grip,H.pad,0.056,0.08,0.026,0.004,-0.008,0.102,0.1,0,-0.12);
  ell(grip,H.glove,0.04,0.056,0.042,-0.036,0.028,0.056);      // thumb mound
  ell(grip,H.pad,0.04,0.06,0.058,0.054,0.064,0.024);          // knuckle armour
  // thick thumb along the left side of the grip, tip pointing forward
  ell(grip,H.glove,0.034,0.034,0.034,-0.012,0.08,0.048);
  limb(grip,H.glove,-0.012,0.08,0.048,-0.056,0.09,-0.008,0.021);
  limb(grip,H.glove,-0.056,0.09,-0.008,-0.058,0.058,-0.05,0.0175);
  ell(grip,H.glove,0.0175,0.0175,0.0175,-0.058,0.058,-0.05);
  // index finger: knuckle -> joint -> tip resting on the trigger
  ell(grip,H.glove,0.027,0.027,0.027,0.046,0.088,0.006);
  limb(grip,H.glove,0.044,0.09,-0.012,0.034,0.048,-0.072,0.02);
  var joint=new THREE.Group();joint.position.set(0.034,0.048,-0.072);grip.add(joint);
  limb(joint,H.glove,0,0,0,-0.032,-0.027,-0.024,0.0165);
  ell(joint,H.glove,0.0165,0.0165,0.0165,-0.032,-0.027,-0.024);
  // thick wrist + muscular forearm out of the bottom-right corner
  ell(arm,H.glove,0.054,0.058,0.054,0.022,-0.092,0.058);
  buildForearm(arm,H,accent,0.028,-0.095,0.062,0.42,-0.56,0.46); // out the bottom-right, mostly off-frame
  return {group:arm,triggerJoint:joint};
}
/* Left hand per gun: two-hand support grip (1911), cradle under the
   wood handguard (AK-47), cradle under the ribbed pump (12G).
   Origin = hand centre at its home position; animateHands moves this
   group through the reload. */
function buildLeftHand(kind,accent){
  var H=handMaterials();
  var arm=new THREE.Group();
  if(kind===0){
    // support hand wrapped around the front of the pistol grip,
    // fingers interleaved under the right hand, thumb pointing forward
    var grip=new THREE.Group();grip.rotation.x=0.32;arm.add(grip);
    var fingers=[[0.04,0.022],[0.0,0.023],[-0.04,0.021]];
    fingers.forEach(function(f){
      fingerArc(grip,H.glove,0.052,f[1],160,225,f[0]);
      fingerArc(grip,H.glove,0.052,f[1]*0.94,20,45,f[0]);
      var tip=arcPoint(0.052,25,f[0]),kn=arcPoint(0.052,160,f[0]);
      ell(grip,H.glove,f[1]*0.95,f[1]*0.95,f[1]*0.95,tip[0],tip[1],tip[2]);
      ell(grip,H.glove,f[1]*1.28,f[1]*1.28,f[1]*1.28,kn[0],kn[1],kn[2]);
    });
    ell(grip,H.glove,0.04,0.078,0.056,-0.062,-0.01,0.03,0,0,0.12);
    ell(grip,H.pad,0.02,0.06,0.046,-0.096,-0.01,0.032,0,0,0.12);
    ell(grip,H.glove,0.036,0.05,0.05,-0.05,0.055,0.03);       // thumb mound
    limb(grip,H.glove,-0.055,0.06,0.02,-0.052,0.078,-0.045,0.02);
    limb(grip,H.glove,-0.052,0.078,-0.045,-0.048,0.07,-0.1,0.0165);
    ell(grip,H.glove,0.0165,0.0165,0.0165,-0.048,0.07,-0.1);
    ell(arm,H.glove,0.054,0.056,0.054,-0.07,-0.1,0.06);
    buildForearm(arm,H,accent,-0.075,-0.105,0.065,-0.34,-0.52,0.4); // diagonal from bottom-centre
    return arm;
  }
  // cradle hands (AK handguard / shotgun pump)
  var isPump=kind===2;
  var R=isPump?0.056:0.062;
  ell(arm,H.glove,0.066,0.046,isPump?0.105:0.12,-0.01,-0.062,0.01);
  ell(arm,H.pad,0.052,0.026,isPump?0.085:0.1,-0.014,-0.098,0.012);
  ell(arm,H.glove,0.04,0.04,0.06,-0.048,-0.032,0.06);         // thumb mound
  var zs=isPump?[-0.068,-0.023,0.023,0.068]:[-0.09,-0.03,0.03,0.09];
  var tubes=[0.022,0.023,0.022,0.02];
  for(var i=0;i<4;i++){
    var tube=tubes[i];
    var geo=cachedGeo("cradle"+R.toFixed(3)+"_"+tube.toFixed(3),function(){
      return new THREE.TorusGeometry(R,tube,9,20,165*Math.PI/180);});
    var m=new THREE.Mesh(geo,H.glove);
    m.rotation.z=188*Math.PI/180;m.position.z=zs[i];arm.add(m);
    var a1=353*Math.PI/180,a2=188*Math.PI/180;
    ell(arm,H.glove,tube*0.95,tube*0.95,tube*0.95,R*Math.cos(a1),R*Math.sin(a1),zs[i]);
    ell(arm,H.glove,tube*1.28,tube*1.28,tube*1.28,R*Math.cos(a2),R*Math.sin(a2),zs[i]);
  }
  // thumb over the top, pointing forward along the furniture
  limb(arm,H.glove,-0.055,-0.014,0.08,-0.058,0.026,-0.01,0.021);
  limb(arm,H.glove,-0.058,0.026,-0.01,-0.054,0.04,-0.085,0.017);
  ell(arm,H.glove,0.017,0.017,0.017,-0.054,0.04,-0.085);
  ell(arm,H.glove,0.054,0.056,0.054,-0.045,-0.1,0.06);
  buildForearm(arm,H,accent,-0.048,-0.102,0.065,-0.26,-0.68,0.54); // diagonal from bottom-centre, COD-style
  return arm;
}
function ss01(a,b,x){var u=clamp((x-a)/(b-a),0,1);return u*u*(3-2*u);}
/* Realistic viewmodels from real-world proportions (original models,
   no copied assets): 1911 handgun, AK-47 type rifle, pump shotgun.
   Shared frame: -Z forward, pistol-grip centre at (0,-0.15,0.14) so
   the muscular right hand aligns on all three. */
function finishGun(g,kind,M,parts){
  var rightHand=buildRightHand(M.accent);
  rightHand.group.position.set(0,-0.15,0.14);
  g.add(rightHand.group);
  var leftHand=buildLeftHand(kind,M.accent);
  var home=parts.poses.home;
  leftHand.position.set(home[0],home[1],home[2]);
  leftHand.rotation.set(home[3],home[4],home[5]);
  g.add(leftHand);
  var shell=null;
  if(kind===2){ // red shell thumbed in during the shotgun reload
    shell=new THREE.Group();
    cyl(shell,new THREE.MeshStandardMaterial({color:0xb3232a,roughness:0.5,metalness:0.1,
      emissive:0x2a0508,emissiveIntensity:0.7}),0.013,0.013,0.045,0,0,0,0.5,0,0.2,10);
    cyl(shell,M.brass,0.014,0.014,0.014,0.004,-0.026,-0.01,0.5,0,0.2,10);
    shell.position.set(0.01,-0.03,0.03);shell.visible=false;leftHand.add(shell);
  }
  g.userData={bolt:parts.bolt,boltZ:parts.bolt.position.z,boltTravel:parts.boltTravel,
    mag:parts.mag,magY:parts.mag.position.y,magDrop:parts.magDrop,magRot:parts.magRot,
    sightY:parts.sightY,kind:kind,
    pump:parts.pump||null,pumpZ:parts.pump?parts.pump.position.z:0,shell:shell,
    leftHand:leftHand,triggerJoint:rightHand.triggerJoint,
    poses:parts.poses,_pose:home.slice(),
    muzzlePos:parts.muzzlePos,ejectPos:parts.ejectPos,accent:M.accent};
  g.visible=false;
  return g;
}
function triggerGroup(g,M,gy,gz){
  var guard=new THREE.Mesh(new THREE.TorusGeometry(0.042,0.007,8,20,Math.PI),M.blued);
  guard.position.set(0,gy,gz);guard.rotation.set(0,Math.PI/2,Math.PI);g.add(guard);
  box(g,M.steelDark,0.01,0.045,0.013,0,gy+0.005,gz+0.012,0.3,0,0); // trigger blade
}
function buildPistol(M){
  var g=new THREE.Group();
  // frame + dust cover
  box(g,M.blued,0.052,0.055,0.34,0,-0.045,-0.02);
  box(g,M.blued,0.046,0.03,0.2,0,-0.075,-0.08);              // accessory rail underside
  for(var ri=0;ri<3;ri++)box(g,M.steelDark,0.05,0.012,0.016,0,-0.088,-0.02-ri*0.045);
  // slide (animated: cycles + racks)
  var slide=new THREE.Group();slide.position.set(0,0,0);g.add(slide);
  box(slide,M.blued,0.056,0.062,0.4,0,0.015,-0.03);
  box(slide,M.blued,0.03,0.014,0.38,0,0.053,-0.03);          // top rib
  box(slide,M.steel,0.012,0.01,0.39,0.026,0.042,-0.03,0,0,0.6);   // worn chamfers
  box(slide,M.steel,0.012,0.01,0.39,-0.026,0.042,-0.03,0,0,-0.6);
  box(slide,M.steelDark,0.058,0.02,0.05,0,-0.008,-0.21);    // front bevel
  for(var si=0;si<5;si++){                                   // rear serrations
    box(slide,M.steelDark,0.004,0.04,0.008,0.029,0.012,0.1+si*0.014);
    box(slide,M.steelDark,0.004,0.04,0.008,-0.029,0.012,0.1+si*0.014);
  }
  for(var fi=0;fi<4;fi++){                                   // front serrations
    box(slide,M.steelDark,0.004,0.036,0.008,0.029,0.01,-0.15-fi*0.014);
    box(slide,M.steelDark,0.004,0.036,0.008,-0.029,0.01,-0.15-fi*0.014);
  }
  box(slide,M.steelDark,0.006,0.03,0.09,0.029,0.02,-0.02);  // ejection port
  box(slide,M.steel,0.007,0.022,0.06,0.029,0.018,-0.02);    // barrel hood in port
  cyl(slide,M.steel,0.015,0.015,0.05,0,0.012,-0.245,Math.PI/2,0,0,14); // barrel muzzle
  cyl(slide,M.blued,0.023,0.023,0.022,0,0.012,-0.232,Math.PI/2,0,0,16); // bushing
  box(slide,M.blued,0.008,0.028,0.012,0,0.072,-0.2);        // front sight post
  var bead=new THREE.Mesh(new THREE.SphereGeometry(0.006,8,8),M.accent);
  bead.position.set(0,0.082,-0.2);slide.add(bead);
  box(slide,M.blued,0.012,0.026,0.03,0.015,0.07,0.145);     // rear sight ears
  box(slide,M.blued,0.012,0.026,0.03,-0.015,0.07,0.145);
  for(var mi=0;mi<3;mi++)box(slide,M.marking,0.003,0.006,0.05-mi*0.012,-0.029,0.028,-0.05+mi*0.001); // slide markings
  // hammer + beavertail + controls
  box(g,M.steelDark,0.014,0.052,0.03,0,0.008,0.185,-0.5,0,0);
  box(g,M.blued,0.04,0.02,0.075,0,-0.048,0.175,0.25,0,0);
  box(g,M.steelDark,0.01,0.016,0.045,-0.032,-0.012,0.1);    // thumb safety
  cyl(g,M.steelDark,0.009,0.009,0.012,-0.032,-0.03,0.02,0,0,Math.PI/2,10); // slide stop
  cyl(g,M.steelDark,0.011,0.011,0.012,-0.033,-0.055,0.075,0,0,Math.PI/2,10); // mag release
  // grip with wood panels + checkering
  box(g,M.blued,0.055,0.17,0.08,0,-0.15,0.14,0.32,0,0);
  box(g,M.wood,0.013,0.13,0.066,0.031,-0.152,0.142,0.32,0,0);
  box(g,M.wood,0.013,0.13,0.066,-0.031,-0.152,0.142,0.32,0,0);
  for(var ci=0;ci<4;ci++){
    box(g,M.woodDark,0.004,0.008,0.06,0.038,-0.105-ci*0.032,0.128+ci*0.01,0.32,0,0);
    box(g,M.woodDark,0.004,0.008,0.06,-0.038,-0.105-ci*0.032,0.128+ci*0.01,0.32,0,0);
  }
  box(g,M.steelDark,0.04,0.12,0.02,0,-0.155,0.185,0.32,0,0); // mainspring housing
  triggerGroup(g,M,-0.105,0.045);
  // magazine (animated: drops from the grip)
  var mag=new THREE.Group();mag.position.set(0,-0.16,0.145);g.add(mag);
  box(mag,M.steel,0.042,0.15,0.06,0,-0.02,0,0.32,0,0);
  box(mag,M.polymer,0.056,0.024,0.076,0,-0.108,0.028,0.32,0,0); // baseplate
  box(mag,M.steel,0.057,0.005,0.077,0,-0.096,0.024,0.32,0,0);
  return finishGun(g,0,M,{bolt:slide,boltTravel:0.075,mag:mag,magDrop:0.34,magRot:0.18,
    sightY:0.082,muzzlePos:new THREE.Vector3(0,0.012,-0.29),
    ejectPos:new THREE.Vector3(0.045,0.03,-0.02),
    poses:{home:[-0.03,-0.16,0.13,0,0.3,0.12],
      mag:[0,-0.37,0.18,0.5,0,0.15],pouch:[-0.08,-0.58,0.1,0.8,0,0.3],
      tap:[0,-0.43,0.13,0.7,0,0.1],charge:[-0.03,0.035,0.15,-0.35,0.3,0],
      load:[0,-0.2,0.05,1.1,0,-0.2]}});
}
function buildAK(M){
  var g=new THREE.Group();
  // stamped receiver + top cover + rivets
  box(g,M.blued,0.06,0.09,0.46,0,-0.01,-0.02);
  box(g,M.blued,0.055,0.035,0.44,0,0.05,-0.02);
  box(g,M.steel,0.01,0.008,0.43,0.026,0.062,-0.02,0,0,0.5);  // worn cover edges
  box(g,M.steel,0.01,0.008,0.43,-0.026,0.062,-0.02,0,0,-0.5);
  box(g,M.steelDark,0.062,0.07,0.05,0,-0.005,0.2);          // rear trunnion
  for(var rvi=0;rvi<4;rvi++){
    cyl(g,M.steel,0.006,0.006,0.066,0,0.015,0.16-rvi*0.13,0,0,Math.PI/2,8);
  }
  box(g,M.steelDark,0.006,0.035,0.12,0.031,0.02,0.03);      // ejection port
  // selector lever + markings (right side)
  box(g,M.steelDark,0.008,0.024,0.17,0.037,0.005,0.03,-0.45,0,0);
  cyl(g,M.steel,0.011,0.011,0.014,0.035,0.025,0.1,0,0,Math.PI/2,10);
  for(var mi=0;mi<3;mi++)box(g,M.marking,0.003,0.005,0.028,0.031,0.038-mi*0.02,0.14);
  for(var mj=0;mj<3;mj++)box(g,M.marking,0.003,0.005,0.04-mj*0.01,-0.031,0.02,-0.08);
  // bolt carrier + charging handle (animated)
  var bolt=new THREE.Group();bolt.position.set(0,0,0.08);g.add(bolt);
  box(bolt,M.steel,0.04,0.038,0.12,0,0.032,0);
  cyl(bolt,M.steel,0.01,0.01,0.07,0.055,0.025,0.03,0,0,Math.PI/2,10);
  ell(bolt,M.steelDark,0.02,0.016,0.026,0.092,0.025,0.03);
  // rear sight block + leaf
  box(g,M.blued,0.05,0.05,0.07,0,0.075,-0.2);
  box(g,M.steelDark,0.034,0.008,0.13,0,0.102,-0.135,-0.1,0,0);
  box(g,M.blued,0.01,0.024,0.02,0.016,0.105,-0.075);
  box(g,M.blued,0.01,0.024,0.02,-0.016,0.105,-0.075);
  // gas tube with wood upper handguard, wood lower handguard
  cyl(g,M.steelDark,0.019,0.019,0.3,0,0.058,-0.42,Math.PI/2,0,0,12);
  box(g,M.wood,0.056,0.042,0.26,0,0.052,-0.42);
  box(g,M.wood,0.07,0.075,0.3,0,-0.035,-0.42);
  ell(g,M.wood,0.02,0.034,0.11,0.04,-0.035,-0.42);          // palm swells
  ell(g,M.wood,0.02,0.034,0.11,-0.04,-0.035,-0.42);
  box(g,M.blued,0.074,0.085,0.03,0,-0.02,-0.575);           // handguard retainer
  // barrel, gas block, front sight, cleaning rod, muzzle nut
  cyl(g,M.blued,0.014,0.014,0.42,0,0.01,-0.72,Math.PI/2,0,0,14);
  box(g,M.blued,0.045,0.07,0.06,0,0.035,-0.6);
  cyl(g,M.blued,0.013,0.013,0.09,0,0.062,-0.585,Math.PI/2-0.5,0,0,10);
  box(g,M.blued,0.04,0.06,0.04,0,0.045,-0.84);
  box(g,M.blued,0.008,0.05,0.03,0.021,0.09,-0.84);
  box(g,M.blued,0.008,0.05,0.03,-0.021,0.09,-0.84);
  cyl(g,M.steel,0.004,0.004,0.05,0,0.095,-0.84,0,0,0,8);    // front post
  var hood=new THREE.Mesh(new THREE.TorusGeometry(0.028,0.005,8,20),M.blued);
  hood.position.set(0,0.098,-0.84);g.add(hood);
  var bead=new THREE.Mesh(new THREE.SphereGeometry(0.005,8,8),M.accent);
  bead.position.set(0,0.12,-0.84);g.add(bead);
  cyl(g,M.steel,0.005,0.005,0.34,0,-0.035,-0.72,Math.PI/2,0,0,8); // cleaning rod
  cyl(g,M.steelDark,0.02,0.02,0.06,0,0.01,-0.945,Math.PI/2,0,0,14); // muzzle nut
  box(g,M.blued,0.02,0.03,0.03,0,-0.025,-0.86);             // bayonet lug
  // wood stock + buttplate + sling swivel
  box(g,M.wood,0.055,0.085,0.2,0,-0.015,0.3,0.1,0,0);
  box(g,M.wood,0.052,0.105,0.2,0,-0.045,0.47,0.04,0,0);
  box(g,M.steelDark,0.058,0.125,0.025,0,-0.055,0.575,0.04,0,0);
  var swivel=new THREE.Mesh(new THREE.TorusGeometry(0.02,0.005,8,16),M.steel);
  swivel.position.set(0,-0.095,0.45);swivel.rotation.x=0.4;g.add(swivel);
  // bakelite grip + trigger
  box(g,M.bakelite,0.05,0.15,0.07,0,-0.15,0.14,0.42,0,0);
  for(var gi=0;gi<3;gi++)box(g,M.woodDark,0.053,0.012,0.073,0,-0.11-gi*0.04,0.125+gi*0.018,0.42,0,0);
  triggerGroup(g,M,-0.1,0.045);
  box(g,M.blued,0.045,0.04,0.06,0,-0.07,-0.02);             // mag well
  // curved steel magazine with ribs (animated: rocks out/in)
  var mag=new THREE.Group();mag.position.set(0,-0.07,-0.055);g.add(mag);
  for(var si=0;si<5;si++){
    box(mag,M.steelDark,0.045,0.082,0.075,0,-0.04-si*0.064,-si*si*0.011,0.15+si*0.13,0,0);
    box(mag,M.blued,0.048,0.014,0.078,0,-0.07-si*0.064,-si*si*0.011-0.004,0.15+si*0.13,0,0);
  }
  box(mag,M.blued,0.052,0.024,0.085,0,-0.375,-0.185,0.72,0,0); // baseplate
  return finishGun(g,1,M,{bolt:bolt,boltTravel:0.09,mag:mag,magDrop:0.4,magRot:0.75,
    sightY:0.105,muzzlePos:new THREE.Vector3(0,0.01,-0.99),
    ejectPos:new THREE.Vector3(0.05,0.03,0.04),
    poses:{home:[-0.01,-0.078,-0.42,0,-0.1,0],
      mag:[0,-0.38,-0.1,0.55,0,0.15],pouch:[-0.08,-0.6,0.08,0.8,0,0.3],
      tap:[0,-0.46,-0.14,0.7,0,0.1],charge:[0.11,0.02,0.16,-0.4,0.5,0.3],
      load:[0,-0.2,0.02,1.1,0,-0.2]}});
}
function buildShotgun(M){
  var g=new THREE.Group();
  // receiver + top rib + ejection port with bolt
  box(g,M.blued,0.065,0.1,0.36,0,0,0.02);
  box(g,M.blued,0.03,0.015,0.3,0,0.056,0.0);
  box(g,M.steelDark,0.006,0.04,0.11,0.034,0.015,-0.02);     // ejection port
  var bolt=new THREE.Group();bolt.position.set(0,0,0.02);g.add(bolt);
  box(bolt,M.steel,0.008,0.032,0.08,0.034,0.015,-0.04);
  cyl(bolt,M.steelDark,0.009,0.009,0.04,0.045,0.0,0.02,0,0,Math.PI/2,10);
  box(g,M.steelDark,0.04,0.02,0.12,0,-0.055,-0.02);         // loading port / carrier
  for(var mi=0;mi<3;mi++)box(g,M.marking,0.003,0.005,0.045-mi*0.011,-0.034,0.025,0.05);
  cyl(g,M.steelDark,0.01,0.01,0.07,0,-0.02,0.14,0,0,Math.PI/2,10); // trigger pins
  // barrel + rib + bead, magazine tube below
  cyl(g,M.blued,0.021,0.023,0.78,0,0.035,-0.55,Math.PI/2,0,0,16);
  box(g,M.blued,0.018,0.012,0.72,0,0.062,-0.55);
  var bead=new THREE.Mesh(new THREE.SphereGeometry(0.008,10,8),M.accent);
  bead.position.set(0,0.078,-0.9);g.add(bead);
  cyl(g,M.steelDark,0.024,0.024,0.05,0,0.035,-0.95,Math.PI/2,0,0,16); // choke
  cyl(g,M.steelDark,0.019,0.019,0.7,0,-0.04,-0.52,Math.PI/2,0,0,14);  // mag tube
  cyl(g,M.blued,0.023,0.023,0.04,0,-0.04,-0.885,Math.PI/2,0,0,14);     // tube cap
  box(g,M.blued,0.05,0.09,0.04,0,0.0,-0.84);                // barrel clamp
  // ribbed wood pump forend (animated)
  var pump=new THREE.Group();pump.position.set(0,-0.04,-0.5);g.add(pump);
  box(pump,M.wood,0.075,0.08,0.24,0,0,0);
  for(var pi=0;pi<6;pi++)box(pump,M.woodDark,0.08,0.085,0.018,0,0,0.095-pi*0.038);
  box(g,M.steelDark,0.008,0.02,0.3,0.04,-0.03,-0.32);       // action bars
  box(g,M.steelDark,0.008,0.02,0.3,-0.04,-0.03,-0.32);
  // wood stock, rubber buttpad, wrist grip
  box(g,M.wood,0.058,0.09,0.2,0,-0.02,0.3,0.09,0,0);
  box(g,M.wood,0.055,0.115,0.2,0,-0.05,0.47,0.03,0,0);
  box(g,M.rubber,0.062,0.145,0.03,0,-0.06,0.575,0.03,0,0);
  box(g,M.wood,0.055,0.14,0.075,0,-0.145,0.145,0.42,0,0);
  for(var gi=0;gi<3;gi++)box(g,M.woodDark,0.058,0.012,0.078,0,-0.105-gi*0.04,0.13+gi*0.018,0.42,0,0);
  triggerGroup(g,M,-0.1,0.045);
  cyl(g,M.steelDark,0.009,0.009,0.07,0,-0.075,0.1,0,0,Math.PI/2,10); // safety
  var mag=new THREE.Group();mag.position.set(0,-0.06,-0.02);g.add(mag); // no detachable mag
  return finishGun(g,2,M,{bolt:bolt,boltTravel:0.03,mag:mag,magDrop:0,magRot:0,
    pump:pump,sightY:0.08,muzzlePos:new THREE.Vector3(0,0.035,-0.99),
    ejectPos:new THREE.Vector3(0.05,0.02,-0.02),
    poses:{home:[0,-0.058,-0.5,0,-0.08,0],
      mag:[0,-0.2,0.0,1.15,0,-0.2],pouch:[-0.08,-0.58,0.08,0.8,0,0.3],
      tap:[0,-0.3,-0.2,0.8,0,0.1],charge:[0,-0.058,-0.42,0,-0.08,0],
      load:[0,-0.2,0.0,1.15,0,-0.2]}});
}
function buildRifle(kind){
  var M=gunMaterials(GUN_ACCENTS[kind]);
  return kind===0?buildPistol(M):kind===1?buildAK(M):buildShotgun(M);
}
function flashTexture(){
  var c=document.createElement("canvas");c.width=c.height=256;
  var x=c.getContext("2d");x.translate(128,128);
  function spike(len,wid,rot,alpha){
    x.save();x.rotate(rot);x.globalAlpha=alpha;
    var gr=x.createLinearGradient(0,0,len,0);
    gr.addColorStop(0,"rgba(255,255,255,1)");
    gr.addColorStop(0.25,"rgba(255,220,150,.95)");
    gr.addColorStop(1,"rgba(255,140,40,0)");
    x.fillStyle=gr;x.beginPath();
    x.moveTo(0,-wid);x.lineTo(len,0);x.lineTo(0,wid);x.closePath();x.fill();x.restore();
  }
  spike(126,17,0,1);spike(126,17,Math.PI,1);
  spike(88,13,Math.PI/2,0.9);spike(88,13,-Math.PI/2,0.9);
  spike(66,9,Math.PI/4,0.7);spike(66,9,-Math.PI*0.75,0.7);
  spike(66,9,-Math.PI/4,0.7);spike(66,9,Math.PI*0.75,0.7);
  var core=x.createRadialGradient(0,0,0,0,0,42);
  core.addColorStop(0,"rgba(255,255,255,1)");
  core.addColorStop(0.5,"rgba(255,200,110,.9)");
  core.addColorStop(1,"rgba(255,140,40,0)");
  x.globalAlpha=1;x.fillStyle=core;
  x.beginPath();x.arc(0,0,42,0,TAU);x.fill();
  return new THREE.CanvasTexture(c);
}
function buildGun(){
  gun=new THREE.Group();           // rig attached to camera
  gunModels=[buildRifle(0),buildRifle(1),buildRifle(2)];
  gunModels.forEach(function(m){gun.add(m);});
  gunModels[1].visible=true;
  muzzle=new THREE.Object3D();
  muzzle.position.copy(gunModels[1].userData.muzzlePos);gun.add(muzzle);
  flashSprite=new THREE.Sprite(new THREE.SpriteMaterial({map:flashTexture(),
    transparent:true,opacity:0,depthWrite:false,blending:THREE.AdditiveBlending}));
  flashSprite.scale.set(0.6,0.6,1);flashSprite.position.copy(muzzle.position);gun.add(flashSprite);
  muzzleLight=new THREE.PointLight(0xffc37a,0,20,1.6);
  muzzleLight.position.copy(muzzle.position);gun.add(muzzleLight);
  // dedicated viewmodel scene: rendered after the world with cleared
  // depth, so the rifle is never clipped by ground/walls/enemies
  gunScene=new THREE.Scene();
  gunCamera=new THREE.PerspectiveCamera(60,window.innerWidth/window.innerHeight,0.02,10);
  // Studio reflections for blued steel, generated after first paint
  // so startup stays instant even on slow GPUs.
  setTimeout(function(){
    try{
      var pmrem=new THREE.PMREMGenerator(renderer);
      gunScene.environment=pmrem.fromScene(new THREE.RoomEnvironment(),0.04).texture;
      gunModels.forEach(function(m){m.traverse(function(o){
        if(o.material)o.material.needsUpdate=true;});});
    }catch(e){}
  },700);
  gunScene.add(new THREE.HemisphereLight(0xbdd8f2,0x141a24,0.55));
  var gunKey=new THREE.DirectionalLight(0xfff2e0,2.1);
  gunKey.position.set(1.6,2.6,1.2);gunScene.add(gunKey);
  var gunRim=new THREE.DirectionalLight(0x7fc4ff,1.5);
  gunRim.position.set(-2.2,1.4,-1.8);gunScene.add(gunRim);
  var gunFill=new THREE.PointLight(0xffd9b0,5,6,1.2);
  gunFill.position.set(-0.5,-0.2,0.6);gunScene.add(gunFill);
  var gunTop=new THREE.PointLight(0xdfeaff,7,6,1.1);
  gunTop.position.set(0.25,0.5,0.25);gunScene.add(gunTop);
  gun.position.set(0.24,-0.28,-0.98);
  gun.rotation.y=0.03;
  gunScene.add(gun);
  worldMuzzleLight=new THREE.PointLight(0xffb45e,0,20,1.6);
  scene.add(worldMuzzleLight);
}
function muzzleWorldPos(){
  var p=new THREE.Vector3();
  muzzle.getWorldPosition(p);
  return p.applyMatrix4(camera.matrixWorld);
}
function showGunModel(i){
  gunModels.forEach(function(m,j){m.visible=j===i;});
  var u=gunModels[i].userData;
  muzzle.position.copy(u.muzzlePos);
  flashSprite.position.copy(u.muzzlePos);
  muzzleLight.position.copy(u.muzzlePos);
}
/* Left-hand choreography. reloadP is reload progress 0..1 (or -1),
   magOff is how far the magazine is out (0 seated, 1 gone).
   Timings line up with sfx.reload: pistol mag + slide rack, AK rock-in
   mag + charging handle, shotgun shells + pump slam. */
function animateHands(dt,t,u,reloadP,magOff){
  pumpAge+=dt;
  var P=u.poses,pose=u._pose,tmp=u._tmp||(u._tmp=[0,0,0,0,0,0]);
  function copyPose(p){for(var i=0;i<6;i++)pose[i]=p[i];}
  function blendPose(p,k){for(var i=0;i<6;i++)pose[i]+=(p[i]-pose[i])*k;}
  function magPullPose(){ // hand locked onto the magazine as it moves
    for(var i=0;i<6;i++)tmp[i]=P.mag[i];
    tmp[1]-=magOff*(u.magDrop||0.4);tmp[2]+=magOff*0.1;tmp[3]+=magOff*0.4;
    return tmp;
  }
  copyPose(P.home);
  if(reloadP>=0){
    var p=reloadP;
    if(u.kind===2){ // 12G: thumb shells into the loading port, then pump
      blendPose(P.load,ss01(0,0.14,p));
      var cyc=(p-0.165)/0.15;
      if(cyc>0&&cyc<4){
        var bob=Math.sin((cyc%1)*Math.PI);
        pose[1]+=bob*0.035;pose[3]+=bob*0.16;
      }
      if(u.shell)u.shell.visible=p>0.15&&p<0.72&&cyc>0&&(cyc%1)<0.75;
      blendPose(P.home,ss01(0.72,0.82,p));
      var pumpOff=ss01(0.82,0.9,p)*(1-ss01(0.9,0.975,p))*0.08;
      pose[2]+=pumpOff;
      if(u.pump)u.pump.position.z=u.pumpZ+pumpOff;
    }else{ // pistol / AK: mag out, fresh mag slam, tap or rack
      blendPose(P.mag,ss01(0,0.1,p));
      if(p>=0.1&&p<0.34)copyPose(magPullPose());
      else if(p>=0.34&&p<0.4){copyPose(magPullPose());blendPose(P.pouch,ss01(0.34,0.4,p));}
      else if(p>=0.4&&p<0.46){copyPose(P.pouch);blendPose(magPullPose(),ss01(0.4,0.46,p));}
      else if(p>=0.46&&p<0.6)copyPose(magPullPose());
      else if(p>=0.6){
        copyPose(P.mag);
        if(reloadEmpty){
          blendPose(P.charge,ss01(0.62,0.74,p));
          var rack=ss01(0.74,0.82,p)*(1-ss01(0.82,0.9,p));
          pose[2]+=rack*0.09;pose[3]-=rack*0.2;      // haul slide / charging handle
          blendPose(P.home,ss01(0.9,1,p));
        }else{
          blendPose(P.tap,ss01(0.6,0.67,p));
          pose[1]+=ss01(0.7,0.76,p)*(1-ss01(0.76,0.84,p))*0.07; // tap the mag home
          blendPose(P.home,ss01(0.8,0.97,p));
        }
      }
    }
  }else{
    if(u.shell)u.shell.visible=false;
    if(u.kind===2){ // pump cycle after each shot, synced to the pump sounds
      var off=ss01(0.26,0.4,pumpAge)*(1-ss01(0.44,0.58,pumpAge))*0.08;
      pose[2]+=off;
      if(u.pump)u.pump.position.z=u.pumpZ+off;
    }
    pose[5]+=Math.sin(t*1.8)*0.018*(1-adsT); // breathing micro-sway
  }
  // weapon switch: left hand releases down, re-grips on the raise
  var dip=switchT>0?Math.sin((1-switchT)*Math.PI):0;
  pose[1]-=dip*0.17;pose[3]+=dip*0.55;
  u.leftHand.position.set(pose[0],pose[1],pose[2]);
  u.leftHand.rotation.set(pose[3],pose[4],pose[5]);
  // keep the hidden guns' hands at home (visible one dips during switch)
  gunModels.forEach(function(m){
    var mu=m.userData;
    if(mu===u)return;
    var h=mu.poses.home;
    mu.leftHand.position.set(h[0],h[1]-dip*0.17,h[2]);
    mu.leftHand.rotation.set(h[3]+dip*0.55,h[4],h[5]);
    if(mu.shell)mu.shell.visible=false;
    if(mu.pump)mu.pump.position.z=mu.pumpZ;
  });
  // trigger finger squeeze
  var squeezeTarget=((typeof firing!=="undefined"&&firing)||gunKick>0.3)?1:0;
  triggerSqueeze+=(squeezeTarget-triggerSqueeze)*Math.min(1,dt*18);
  u.triggerJoint.rotation.x=-0.38*triggerSqueeze;
}
function updateGun(dt,t){
  if(!gun)return;
  // weapon switch: lower, swap at midpoint, raise
  var switchDip=0;
  if(switchT>0){
    switchT=Math.max(0,switchT-dt*2.6);
    switchDip=Math.sin((1-switchT)*Math.PI)*0.34;
    if(pendingGun>=0&&switchT<0.55){showGunModel(pendingGun);pendingGun=-1;}
  }
  adsT+=(((adsHeld&&state==="playing"&&!localDead)?1:0)-adsT)*Math.min(1,dt*11);
  if(adsT<0.001)adsT=0;if(adsT>0.999)adsT=1;
  var model=gunModels[curWeapon],u=model.userData;
  var moving=(Math.abs(joyVec.x)+Math.abs(joyVec.y)>0.15)||keys.KeyW||keys.KeyA||keys.KeyS||keys.KeyD;
  var bobA=moving?0.014:0.004,bobF=moving?10.5:1.7;
  var swayX=mouseAim?aimNDC.x*0.028*(1-adsT):0;
  var swayY=mouseAim?aimNDC.y*0.022*(1-adsT):0;
  gunKick=Math.max(0,gunKick-dt*8.5);
  var kickZ=gunKick*gunKick*(0.055+WEAPONS[curWeapon].kick*0.11);
  var narrow=camera.aspect<0.85;
  // COD POV framing: viewmodel big and close in the lower-right,
  // receiver cropped by the frame edge, barrel tapering toward the
  // centre crosshair; ADS slides the sight onto the crosshair.
  var gs=narrow?0.74:0.96;
  gun.scale.setScalar(gs);
  var hipX=narrow?0.19:[0.15,0.28,0.29][curWeapon];
  var hipY=narrow?-0.2:[-0.13,-0.32,-0.33][curWeapon]; // pistol higher: two-hand grip in frame
  var hipZ=[-0.74,-0.7,-0.72][curWeapon]+(narrow?0.06:0);
  var adsX=0,adsY=-(u.sightY*gs)-0.01,adsZ=-0.74;
  var px=hipX+(adsX-hipX)*adsT+swayX+Math.sin(t*bobF)*bobA*(1-adsT*0.8);
  var py=hipY+(adsY-hipY)*adsT+swayY+Math.abs(Math.cos(t*bobF))*bobA*0.8
         +Math.sin(t*1.8)*0.004*(1-adsT)-switchDip;
  var pz=hipZ+(adsZ-hipZ)*adsT+kickZ;
  // reload choreography — COD-style: cant the gun, mag drops free,
  // fresh mag slams home with overshoot, charge rack, back on target.
  var reloadDip=0,reloadRoll=0,reloadYaw=0,reloadPitch=0;
  var reloadP=-1,magOff=0;
  function ss(a,b,x){var u=clamp((x-a)/(b-a),0,1);return u*u*(3-2*u);}
  if(reloading>0&&reloadTotal>0){
    var p=clamp(1-reloading/reloadTotal,0,1);
    reloadP=p;
    var cant=ss(0,0.16,p)*(1-ss(0.82,1,p));            // tilt in, level out
    reloadRoll=cant*0.62;                               // roll toward camera
    reloadYaw=cant*0.34;                                // mag well toward viewer
    reloadPitch=cant*0.3;
    reloadDip=Math.sin(Math.min(p*1.08,1)*Math.PI)*0.11;
    // magazine: release -> pulled/rocked clear -> fresh mag -> slam.
    // Windows match each gun's reload sounds; the shotgun has no
    // detachable magazine (shells + pump instead — see hands).
    if(u.kind===2){
      u.mag.position.y=u.magY;u.mag.position.z=0;
      u.mag.rotation.x=0;u.mag.rotation.z=0;u.mag.visible=true;
    }else{
      var dropW=u.kind===0?[0.08,0.3]:[0.1,0.34];
      var riseW=u.kind===0?[0.4,0.55]:[0.44,0.6];
      var hideW=u.kind===0?[0.32,0.4]:[0.36,0.44];
      var drop=ss(dropW[0],dropW[1],p),rise=ss(riseW[0],riseW[1],p);
      var slam=p>riseW[1]?Math.sin(Math.min((p-riseW[1])/0.14,1)*Math.PI)*0.02:0;
      magOff=drop*(1-rise);
      u.mag.position.y=u.magY-magOff*u.magDrop+slam;
      u.mag.position.z=(u.kind===0?0.145:-0.055)+magOff*0.08;
      u.mag.rotation.x=magOff*u.magRot;
      u.mag.rotation.z=magOff*0.3;
      u.mag.visible=!(p>hideW[0]&&p<hideW[1]);          // old mag gone, fresh in hand
    }
    // slide / bolt rack near the end (empty reload racks harder);
    // the shotgun cycles its pump instead, driven by the left hand
    if(u.kind!==2){
      var rackAt=reloadEmpty?0.72:0.8;
      var rack=p>rackAt&&p<0.97?Math.sin((p-rackAt)/(0.97-rackAt)*Math.PI):0;
      u.bolt.position.z=u.boltZ+rack*u.boltTravel*(reloadEmpty?1.15:0.6);
    }
  }else{
    u.mag.position.y=u.magY;
    u.mag.position.z=(u.kind===0?0.145:u.kind===1?-0.055:-0.02);
    u.mag.rotation.x=0;u.mag.rotation.z=0;u.mag.visible=true;
    boltT=Math.max(0,boltT-dt*11);
    u.bolt.position.z=u.boltZ+Math.sin(Math.min(boltT,1)*Math.PI)*u.boltTravel;
  }
  animateHands(dt,t,u,reloadP,magOff);
  gun.position.set(px,py-reloadDip,pz);
  gun.rotation.set(
    gunKick*gunKick*(0.1+WEAPONS[curWeapon].kick*0.35)-reloadPitch+(adsT*-0.01)+0.02*(1-adsT),
    [0.1,0.2,0.2][curWeapon]*(1-adsT)+swayX*-0.7+reloadYaw,
    reloadRoll+gunKick*0.03-0.05*(1-adsT));
  // accent colour = ammo state
  var accentHex=reloading>0?0xffb02e:(ammo<=Math.ceil(WEAPONS[curWeapon].mag*0.2)?0xff2d55:GUN_ACCENTS[curWeapon]);
  u.accent.color.setHex(accentHex);
  flashSprite.material.opacity=Math.max(0,flashSprite.material.opacity-dt*13);
  muzzleLight.intensity=Math.max(0,muzzleLight.intensity-dt*340);
  if(worldMuzzleLight)worldMuzzleLight.intensity=Math.max(0,worldMuzzleLight.intensity-dt*340);
  // ADS field of view
  var targetFov=baseFov-adsT*17;
  if(Math.abs(camera.fov-targetFov)>0.05){
    camera.fov+=(targetFov-camera.fov)*Math.min(1,dt*12);
    camera.updateProjectionMatrix();
  }
  // crosshair bloom
  bloom=Math.max(0,bloom-dt*5.5);
  var crossScale=(1+bloom*0.55)*(1-adsT*0.32);
  var crossEl=$("cross");
  crossEl.style.transform="translate(-50%,-50%) scale("+crossScale.toFixed(3)+")";
}


/* ================= PARTICLES & TRACERS ================= */
var PMAX=900,pGeo,pPos,pCol,pVel,pLife,pPoints,pCursor=0;
function initParticles(){
  pPos=new Float32Array(PMAX*3);pCol=new Float32Array(PMAX*3);
  pVel=new Float32Array(PMAX*3);pLife=new Float32Array(PMAX);
  for(var i=0;i<PMAX;i++){pPos[i*3+1]=-100;}
  pGeo=new THREE.BufferGeometry();
  pGeo.setAttribute("position",new THREE.BufferAttribute(pPos,3));
  pGeo.setAttribute("color",new THREE.BufferAttribute(pCol,3));
  pPoints=new THREE.Points(pGeo,new THREE.PointsMaterial({size:0.22,map:texSoft,vertexColors:true,transparent:true,opacity:0.95,depthWrite:false,blending:THREE.AdditiveBlending}));
  pPoints.frustumCulled=false;scene.add(pPoints);
}
var tmpColor=new THREE.Color();
function burst(pos,hex,count,speed,up){
  tmpColor.setHex(hex);
  for(var n=0;n<count;n++){
    var i=pCursor;pCursor=(pCursor+1)%PMAX;
    pPos[i*3]=pos.x;pPos[i*3+1]=pos.y;pPos[i*3+2]=pos.z;
    var th=rand(0,TAU),ph=Math.acos(rand(-1,1)),sp=rand(0.3,1)*speed;
    pVel[i*3]=sp*Math.sin(ph)*Math.cos(th);
    pVel[i*3+1]=sp*Math.cos(ph)+(up||0);
    pVel[i*3+2]=sp*Math.sin(ph)*Math.sin(th);
    var jitter=rand(0.65,1.25);
    pCol[i*3]=tmpColor.r*jitter;pCol[i*3+1]=tmpColor.g*jitter;pCol[i*3+2]=tmpColor.b*jitter;
    pLife[i]=rand(0.35,0.95);
  }
}
function updateParticles(dt){
  for(var i=0;i<PMAX;i++){
    if(pLife[i]<=0)continue;
    pLife[i]-=dt;
    if(pLife[i]<=0){pPos[i*3+1]=-100;continue;}
    pVel[i*3+1]-=5.5*dt;
    var drag=1-1.6*dt;
    pVel[i*3]*=drag;pVel[i*3+2]*=drag;
    pPos[i*3]+=pVel[i*3]*dt;pPos[i*3+1]+=pVel[i*3+1]*dt;pPos[i*3+2]+=pVel[i*3+2]*dt;
    if(pPos[i*3+1]<0.05&&!arMode){pPos[i*3+1]=0.05;pVel[i*3+1]*=-0.45;}
  }
  pGeo.attributes.position.needsUpdate=true;
  pGeo.attributes.color.needsUpdate=true;
}
var tracers=[];
function initTracers(){
  for(var i=0;i<24;i++){
    var mesh=new THREE.Mesh(new THREE.CylinderGeometry(0.02,0.02,1,6,1,true),
      new THREE.MeshBasicMaterial({color:0x9df2ff,transparent:true,opacity:0,blending:THREE.AdditiveBlending,depthWrite:false}));
    mesh.visible=false;scene.add(mesh);
    tracers.push({mesh:mesh,life:0});
  }
}
var _v1=new THREE.Vector3(),_v2=new THREE.Vector3(),_up=new THREE.Vector3(0,1,0);
function tracer(from,to,hex,radius){
  for(var i=0;i<tracers.length;i++){
    var t=tracers[i];if(t.life>0)continue;
    t.life=0.13;t.mesh.visible=true;
    t.mesh.material.color.setHex(hex);
    t.mesh.material.opacity=0.95;
    _v1.addVectors(from,to).multiplyScalar(0.5);
    t.mesh.position.copy(_v1);
    _v2.subVectors(to,from);
    var len=_v2.length();
    t.mesh.scale.set(radius?radius/0.02:1,len,radius?radius/0.02:1);
    t.mesh.quaternion.setFromUnitVectors(_up,_v2.normalize());
    return;
  }
}
function updateTracers(dt){
  for(var i=0;i<tracers.length;i++){
    var t=tracers[i];if(t.life<=0)continue;
    t.life-=dt;
    t.mesh.material.opacity=Math.max(0,t.life/0.13)*0.95;
    if(t.life<=0)t.mesh.visible=false;
  }
}

/* ================= FX POOLS: smoke, shells, shockwaves, enemy orbs ================= */
var smokePool=[],shellPool=[],ringPool=[],enemyShots=[];
var arRing=null;
function initFxPools(){
  for(var i=0;i<26;i++){
    var sm=new THREE.Sprite(new THREE.SpriteMaterial({map:texSoft,color:0x9aa7b5,
      transparent:true,opacity:0,depthWrite:false}));
    sm.visible=false;scene.add(sm);
    smokePool.push({sprite:sm,life:0,max:1,vel:new THREE.Vector3()});
  }
  var shellGeo=new THREE.BoxGeometry(0.016,0.016,0.045);
  for(var j=0;j<24;j++){
    var sh=new THREE.Mesh(shellGeo,new THREE.MeshStandardMaterial({
      color:0xc9973f,roughness:0.3,metalness:0.95,emissive:0x000000}));
    sh.visible=false;scene.add(sh);
    shellPool.push({mesh:sh,life:0,vel:new THREE.Vector3(),spin:rand(8,16)});
  }
  for(var k=0;k<10;k++){
    var ring=new THREE.Mesh(new THREE.TorusGeometry(1,0.045,8,44),
      new THREE.MeshBasicMaterial({color:0xffb02e,transparent:true,opacity:0,
        depthWrite:false,blending:THREE.AdditiveBlending}));
    ring.visible=false;scene.add(ring);
    ringPool.push({mesh:ring,life:0,max:0.45,size:3});
  }
  // AR ground ring: anchors the play space in the real room
  arRing=new THREE.Group();
  var rr=new THREE.Mesh(new THREE.TorusGeometry(2.6,0.035,8,64),
    new THREE.MeshBasicMaterial({color:0x37d5ff,transparent:true,opacity:0.8}));
  rr.rotation.x=Math.PI/2;arRing.add(rr);
  var rr2=new THREE.Mesh(new THREE.TorusGeometry(1.7,0.02,8,48),
    new THREE.MeshBasicMaterial({color:0xff2d7e,transparent:true,opacity:0.55}));
  rr2.rotation.x=Math.PI/2;rr2.position.y=0.02;arRing.add(rr2);
  arRing.position.y=0.05;arRing.visible=false;scene.add(arRing);
}
function puffSmoke(pos,scale,life,dark){
  for(var i=0;i<smokePool.length;i++){
    var p=smokePool[i];if(p.life>0)continue;
    p.life=p.max=life||0.9;
    p.sprite.visible=true;
    p.sprite.position.copy(pos);
    p.sprite.scale.set(scale||0.4,scale||0.4,1);
    p.sprite.material.color.setHex(dark?0x3a4149:0x9aa7b5);
    p.sprite.material.opacity=dark?0.5:0.34;
    p.vel.set(rand(-0.25,0.25),rand(0.5,1.0),rand(-0.25,0.25));
    return;
  }
}
function ejectShell(kind){
  var u=gunModels[kind].userData;
  var origin=u.ejectPos.clone();
  gun.localToWorld(origin);
  origin.applyMatrix4(camera.matrixWorld);
  for(var i=0;i<shellPool.length;i++){
    var s=shellPool[i];if(s.life>0)continue;
    s.life=0.85;s.mesh.visible=true;
    s.mesh.position.copy(origin);
    s.mesh.material.emissive.setHex(kind===2?0x2a0508:0x000000);
    s.mesh.material.color.setHex(kind===2?0xb3232a:0xc9973f);
    s.mesh.scale.setScalar(kind===2?1.5:1);
    var right=new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
    var up=new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion);
    var back=new THREE.Vector3(0,0,1).applyQuaternion(camera.quaternion);
    s.vel.copy(right).multiplyScalar(rand(1.1,1.7))
      .addScaledVector(up,rand(1.4,2.1)).addScaledVector(back,rand(0.2,0.6));
    return;
  }
}
function shockwave(pos,hex,size){
  for(var i=0;i<ringPool.length;i++){
    var r=ringPool[i];if(r.life>0)continue;
    r.life=r.max=0.45;r.size=size||3;
    r.mesh.visible=true;
    r.mesh.position.copy(pos);
    r.mesh.material.color.setHex(hex);
    r.mesh.material.opacity=0.9;
    r.mesh.scale.setScalar(0.25);
    r.mesh.lookAt(camera.position);
    return;
  }
}
function updateFxPools(dt){
  smokePool.forEach(function(p){
    if(p.life<=0)return;
    p.life-=dt;
    if(p.life<=0){p.sprite.visible=false;return;}
    p.sprite.position.addScaledVector(p.vel,dt);
    var sc=p.sprite.scale.x+dt*0.85;
    p.sprite.scale.set(sc,sc,1);
    p.sprite.material.opacity=Math.min(p.sprite.material.opacity,(p.life/p.max)*0.4);
  });
  shellPool.forEach(function(s){
    if(s.life<=0)return;
    s.life-=dt;
    if(s.life<=0){s.mesh.visible=false;return;}
    s.vel.y-=7.5*dt;
    s.mesh.position.addScaledVector(s.vel,dt);
    s.mesh.rotation.x+=dt*s.spin;s.mesh.rotation.z+=dt*s.spin*0.7;
  });
  ringPool.forEach(function(r){
    if(r.life<=0)return;
    r.life-=dt;
    if(r.life<=0){r.mesh.visible=false;return;}
    var p=1-r.life/r.max;
    r.mesh.scale.setScalar(0.25+p*r.size);
    r.mesh.material.opacity=(1-p)*0.9;
  });
  if(arRing&&arRing.visible){
    arRing.position.x=playerPos.x;arRing.position.z=playerPos.z;
    arRing.rotation.y+=dt*0.35;
  }
}
/* Enemy / AI projectiles: visible, dodgeable, and shootable (intercept). */
function spawnEnemyShot(from,to,speed,dmg,hex,attacker){
  var mesh=new THREE.Mesh(new THREE.SphereGeometry(0.17,14,10),
    new THREE.MeshBasicMaterial({color:0xffffff}));
  mesh.position.copy(from);
  var glow=new THREE.Sprite(new THREE.SpriteMaterial({map:texGlowRed,color:hex,
    transparent:true,opacity:0.95,depthWrite:false,blending:THREE.AdditiveBlending}));
  glow.scale.set(1.15,1.15,1);mesh.add(glow);
  var hit=new THREE.Mesh(new THREE.SphereGeometry(0.55,10,8),
    new THREE.MeshBasicMaterial({visible:false}));
  mesh.add(hit);
  scene.add(mesh);
  var dir=to.clone().sub(from).normalize();
  var shot={mesh:mesh,hit:hit,vel:dir.multiplyScalar(speed),life:4.5,
    dmg:dmg,attacker:attacker||null,dead:false};
  hit.userData.orb=shot;
  enemyShots.push(shot);
  sfx.zap(panForPos(from));
  return shot;
}
function orbHitMeshes(){
  return enemyShots.filter(function(s){return !s.dead;}).map(function(s){return s.hit;});
}
function destroyShot(shot,intercepted){
  if(shot.dead)return;
  shot.dead=true;
  burst(shot.mesh.position,0xffb02e,intercepted?20:8,3.4,0.5);
  scene.remove(shot.mesh);
  var i=enemyShots.indexOf(shot);if(i>=0)enemyShots.splice(i,1);
  if(intercepted){
    score+=25;hits++;
    sfx.intercept();hitmarker(false);
    popup(shot.mesh.position,"INTERCEPT +25","#7dffc9",16);
    updateHUD();
  }
}
function clearEnemyShots(){
  enemyShots.slice().forEach(function(s){destroyShot(s,false);});
}
function updateEnemyShots(dt){
  var eye=new THREE.Vector3(playerPos.x,1.5,playerPos.z);
  for(var i=enemyShots.length-1;i>=0;i--){
    var s=enemyShots[i];
    s.life-=dt;
    s.mesh.position.addScaledVector(s.vel,dt);
    if(Math.random()<0.8)burst(s.mesh.position,0xff5c7a,1,0.35,0);
    var p=s.mesh.position;
    if(s.life<=0||p.y<0.05&&!arMode){destroyShot(s,false);continue;}
    if(state!=="playing"||localDead||countdownT>0)continue;
    if(p.distanceTo(eye)<1.12){
      var fromPos=s.attacker&&s.attacker.pos?s.attacker.pos:p;
      destroyShot(s,false);
      hurtPlayer(s.dmg,fromPos,s.attacker&&s.attacker.isAI!==undefined?s.attacker:null);
      continue;
    }
    // AI-vs-AI orbs can down participants
    if(gameMode==="match"&&s.attacker){
      for(var j=0;j<participants.length;j++){
        var pt=participants[j];
        if(!pt.alive||pt.isLocal||!isEnemyOf(s.attacker,pt))continue;
        if(Math.hypot(p.x-pt.pos.x,p.z-pt.pos.z)<0.95&&p.y>0.3&&p.y<2.3){
          destroyShot(s,false);
          applyDamage(pt,s.dmg,s.attacker,false);
          break;
        }
      }
    }
  }
}


/* ================= ENEMIES ================= */
var TYPES={
  drone:   {hp:55, speed:2.7, score:100, radius:0.85, dmg:6,  range:9,    scale:1,   eye:0xff2d55, hull:0x2a3448, label:"DRONE"},
  stinger: {hp:42, speed:4.7, score:150, radius:0.7,  dmg:5,  range:8,    scale:0.85,eye:0xffb02e, hull:0x3d2c18, label:"STINGER"},
  kamikaze:{hp:34, speed:5.4, score:175, radius:0.62, dmg:17, range:0,    scale:0.78,eye:0xff2244, hull:0x4a1420, label:"KAMIKAZE"},
  splitter:{hp:95, speed:2.2, score:200, radius:1.05, dmg:6,  range:9.5,  scale:1.25,eye:0x37ffa8, hull:0x173d2c, label:"SPLITTER"},
  mini:    {hp:26, speed:5.0, score:75,  radius:0.5,  dmg:4,  range:7,    scale:0.58,eye:0x37ffa8, hull:0x1d4a36, label:"MINI"},
  shielded:{hp:120,speed:2.0, score:300, radius:1.0,  dmg:8,  range:10,   scale:1.2, eye:0x53e6ff, hull:0x1d3550, label:"AEGIS", shield:95},
  sniper:  {hp:60, speed:2.4, score:325, radius:0.8,  dmg:15, range:25,   scale:1.0, eye:0xff2d7e, hull:0x35204a, label:"SNIPER"},
  brute:   {hp:300,speed:1.55,score:400, radius:1.7,  dmg:11, range:11,   scale:1.9, eye:0xff2d7e, hull:0x33203e, label:"BRUTE"},
  boss:    {hp:1650,speed:1.1,score:2500,radius:3.1,  dmg:14, range:14,   scale:3.4, eye:0xff2244, hull:0x241428, label:"DREADNOUGHT"}
};
var seenTypes={};
function makeEnemy(type){
  var cfg=TYPES[type];
  var g=new THREE.Group();
  var hullMat=new THREE.MeshStandardMaterial({color:cfg.hull,roughness:0.38,metalness:0.55,emissive:new THREE.Color(cfg.hull).multiplyScalar(0.55)});
  var darkMat=new THREE.MeshStandardMaterial({color:0x2a3648,roughness:0.45,metalness:0.5,emissive:0x0d1420});
  var eyeMat=new THREE.MeshBasicMaterial({color:cfg.eye});
  var trimMat=new THREE.MeshBasicMaterial({color:cfg.eye});
  var mats=[hullMat,darkMat];
  // main hull — flattened sphere with a dome
  var hull=new THREE.Mesh(new THREE.SphereGeometry(0.62,26,18),hullMat);
  hull.scale.set(1,0.72,1.18);g.add(hull);
  var dome=new THREE.Mesh(new THREE.SphereGeometry(0.4,22,14,0,TAU,0,Math.PI/2),darkMat);
  dome.position.y=0.3;dome.scale.set(1,0.8,1);g.add(dome);
  var belly=new THREE.Mesh(new THREE.CylinderGeometry(0.3,0.16,0.34,14),darkMat);
  belly.position.y=-0.42;g.add(belly);
  // glowing eye (weak point) + iris ring
  var eye=new THREE.Mesh(new THREE.SphereGeometry(0.21,20,14),eyeMat);
  eye.position.set(0,0.02,0.62);eye.scale.set(1,1,0.55);g.add(eye);
  var iris=new THREE.Mesh(new THREE.TorusGeometry(0.3,0.045,10,28),darkMat);
  iris.position.set(0,0.02,0.6);g.add(iris);
  var eyeGlow=new THREE.Sprite(new THREE.SpriteMaterial({map:texGlowRed,color:cfg.eye,transparent:true,opacity:0.85,depthWrite:false,blending:THREE.AdditiveBlending}));
  eyeGlow.scale.set(1.5,1.5,1);eyeGlow.position.set(0,0.02,0.72);g.add(eyeGlow);
  // rotating gyro ring with nodes
  var ring=new THREE.Mesh(new THREE.TorusGeometry(0.92,0.055,10,44),darkMat);
  ring.rotation.x=Math.PI/2.25;g.add(ring);
  for(var ri=0;ri<4;ri++){
    var node=new THREE.Mesh(new THREE.SphereGeometry(0.09,10,8),trimMat);
    var ra=ri/4*TAU;node.position.set(Math.cos(ra)*0.92,0,Math.sin(ra)*0.92);ring.add(node);
  }
  // side pods + thrusters + fins + claws
  [-1,1].forEach(function(side){
    var pod=new THREE.Mesh(new THREE.CylinderGeometry(0.17,0.21,0.72,14),hullMat);
    pod.rotation.x=Math.PI/2;pod.position.set(side*0.78,-0.05,-0.05);g.add(pod);
    var cap=new THREE.Mesh(new THREE.SphereGeometry(0.17,14,10),darkMat);
    cap.position.set(side*0.78,-0.05,0.32);g.add(cap);
    var thr=new THREE.Sprite(new THREE.SpriteMaterial({map:texGlowAmber,transparent:true,opacity:0.8,depthWrite:false,blending:THREE.AdditiveBlending}));
    thr.scale.set(0.75,0.75,1);thr.position.set(side*0.78,-0.05,-0.48);g.add(thr);
    var fin=new THREE.Mesh(new THREE.BoxGeometry(0.5,0.05,0.34),darkMat);
    fin.position.set(side*0.72,0.28,-0.28);fin.rotation.z=side*0.5;g.add(fin);
    var claw=new THREE.Mesh(new THREE.ConeGeometry(0.09,0.5,8),darkMat);
    claw.position.set(side*0.34,-0.72,0.24);claw.rotation.x=Math.PI;claw.rotation.z=side*0.35;g.add(claw);
  });
  var ant=new THREE.Mesh(new THREE.CylinderGeometry(0.02,0.02,0.55,6),darkMat);
  ant.position.set(0.22,0.78,-0.1);ant.rotation.z=-0.25;g.add(ant);
  var beacon=new THREE.Mesh(new THREE.SphereGeometry(0.06,10,8),trimMat);
  beacon.position.set(0.29,1.05,-0.1);g.add(beacon);
  var shieldBubble=null;
  if(type==="stinger"||type==="mini"){
    var spike=new THREE.Mesh(new THREE.ConeGeometry(0.16,1.15,10),hullMat);
    spike.rotation.x=Math.PI/2;spike.position.set(0,0,1.05);g.add(spike);
    hull.scale.set(0.8,0.62,1.5);
  }
  if(type==="kamikaze"){
    hull.scale.set(0.92,0.92,0.92);
    for(var ki=0;ki<8;ki++){
      var ka=ki/8*TAU;
      var kspike=new THREE.Mesh(new THREE.ConeGeometry(0.09,0.55,7),darkMat);
      kspike.position.set(Math.cos(ka)*0.62,Math.sin(ka)*0.5,0.1);
      kspike.rotation.z=ka-Math.PI/2;g.add(kspike);
    }
    var core=new THREE.Mesh(new THREE.SphereGeometry(0.3,16,12),eyeMat);
    core.position.set(0,0,0.45);g.add(core);
  }
  if(type==="splitter"){
    [-0.42,0.42].forEach(function(off){
      var lobe=new THREE.Mesh(new THREE.SphereGeometry(0.44,20,14),hullMat);
      lobe.position.set(off,0.12,-0.05);lobe.scale.set(1,0.85,1.1);g.add(lobe);
      var lobeEye=new THREE.Mesh(new THREE.SphereGeometry(0.12,14,10),eyeMat);
      lobeEye.position.set(off,0.14,0.42);g.add(lobeEye);
    });
    var seam=new THREE.Mesh(new THREE.TorusGeometry(0.62,0.035,8,36),trimMat);
    seam.rotation.y=Math.PI/2;g.add(seam);
  }
  if(type==="shielded"||type==="boss"){
    shieldBubble=new THREE.Mesh(new THREE.SphereGeometry(1.18,24,16),
      new THREE.MeshBasicMaterial({color:0x53e6ff,transparent:true,opacity:0.16,
        depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending}));
    shieldBubble.visible=(type==="shielded");
    g.add(shieldBubble);
    var hexRing=new THREE.Mesh(new THREE.TorusGeometry(1.18,0.022,6,6),trimMat);
    hexRing.rotation.x=Math.PI/2.6;shieldBubble.add(hexRing);
  }
  if(type==="sniper"){
    var longBarrel=new THREE.Mesh(new THREE.CylinderGeometry(0.05,0.07,1.5,12),darkMat);
    longBarrel.rotation.x=Math.PI/2;longBarrel.position.set(0,-0.12,1.05);g.add(longBarrel);
    var scope=new THREE.Mesh(new THREE.CylinderGeometry(0.11,0.13,0.5,14),hullMat);
    scope.rotation.x=Math.PI/2;scope.position.set(0,0.42,0.25);g.add(scope);
    var scopeLens=new THREE.Mesh(new THREE.CircleGeometry(0.09,16),eyeMat);
    scopeLens.position.set(0,0.42,0.51);g.add(scopeLens);
    [-1,1].forEach(function(side){
      var wing=new THREE.Mesh(new THREE.BoxGeometry(1.15,0.04,0.4),darkMat);
      wing.position.set(side*1.05,0.22,-0.35);wing.rotation.z=side*-0.22;g.add(wing);
      var wingTip=new THREE.Mesh(new THREE.BoxGeometry(0.08,0.3,0.34),trimMat);
      wingTip.position.set(side*1.6,0.32,-0.35);g.add(wingTip);
    });
  }
  if(type==="brute"||type==="boss"){
    for(var pi=0;pi<6;pi++){
      var pa=pi/6*TAU;
      var plate=new THREE.Mesh(new THREE.BoxGeometry(0.5,0.62,0.12),darkMat);
      plate.position.set(Math.cos(pa)*0.68,0.12,Math.sin(pa)*0.68);
      plate.lookAt(Math.cos(pa)*3,0.12,Math.sin(pa)*3);g.add(plate);
    }
    [-1,1].forEach(function(side){
      var horn=new THREE.Mesh(new THREE.ConeGeometry(0.13,0.85,8),darkMat);
      horn.position.set(side*0.55,0.62,0.1);horn.rotation.z=side*-0.7;g.add(horn);
    });
    var crown=new THREE.Mesh(new THREE.TorusGeometry(0.5,0.06,8,32),trimMat);
    crown.rotation.x=Math.PI/2;crown.position.y=0.72;g.add(crown);
  }
  g.scale.setScalar(cfg.scale);
  // health bar
  var barBg=new THREE.Mesh(new THREE.PlaneGeometry(1.3,0.13),
    new THREE.MeshBasicMaterial({color:0x0a0f1c,transparent:true,opacity:0.72,depthWrite:false}));
  barBg.position.y=1.32;g.add(barBg);
  var barFg=new THREE.Mesh(new THREE.PlaneGeometry(1.24,0.085),
    new THREE.MeshBasicMaterial({color:0xff2d55,depthWrite:false}));
  barFg.position.set(0,1.32,0.01);g.add(barFg);
  var hit=new THREE.Mesh(new THREE.SphereGeometry(cfg.radius/cfg.scale*1.18,10,8),
    new THREE.MeshBasicMaterial({visible:false}));
  g.add(hit);
  var enemy={type:type,cfg:cfg,group:g,hit:hit,hp:cfg.hp,maxHp:cfg.hp,mats:mats,eyeMat:eyeMat,
    ring:ring,beacon:beacon,barFg:barFg,barBg:barBg,phase:rand(0,TAU),flash:0,flinch:0,
    attackCd:rand(1.4,2.8),chargeT:0,mode:"approach",modeT:0,vel:new THREE.Vector3(),
    strafeDir:Math.random()<0.5?-1:1,dead:false,wobble:rand(0.7,1.4),
    dodgeCd:rand(0.4,1.4),smokeT:0,beepT:0,shieldHp:cfg.shield||0,shieldBubble:shieldBubble,
    phaseFlags:{},laser:null,baseY:3,demo:false};
  hit.userData.enemy=enemy;
  return enemy;
}

/* ================= GAME STATE ================= */
var state="title"; // title | playing | paused | over
var arMode=false,endless=false;
var enemies=[],hitMeshes=[];
var score=0,kills=0,shots=0,hits=0,wave=1,toSpawn=0,spawnTimer=0,bossSpawned=false;
var hp=100,shield=50,lastHurt=-99,combo=0,comboTimer=0,bestCombo=0;
var ammo=24,AMMO_MAX=30,reloading=0,fireCd=0,firing=false;
var yaw=0,pitch=0,yawVel=0,shake=0,gunKick=0,timeAlive=0;
var aimNDC={x:0,y:0},mouseAim=false;
var keys={};
var waveQuota=0,waveKilled=0;
var playerPos=null; // set after THREE loads (boot)
var gameMode="survival",matchMode="tdm",matchTimeLeft=0,countdownT=0,roundNum=1;
var myName="Pilot",myTeam="cyan",myColor="#37d5ff",aiFill=true;
var grenades=2,grenadeCd=0,rapidT=0,damageT=0,calmMode=false;
var localDead=false,respawnT=0,streak=0,assists=0,deaths=0;

function waveConfig(w){
  return {
    quota: 4+w*2,
    concurrent: Math.min(2+w,7),
    interval: Math.max(0.7,2.0-w*0.18),
    boss: (w%5===0)
  };
}
function pickType(w){
  var pool=[["drone",10]];
  if(w>=1)pool.push(["stinger",2.2]);
  if(w>=2){pool.push(["kamikaze",2.4]);pool.push(["splitter",1.8]);}
  if(w>=3){pool.push(["shielded",1.7]);pool.push(["sniper",1.5]);pool.push(["stinger",1.2]);}
  if(w>=4){pool.push(["brute",1.6]);pool.push(["kamikaze",1.2]);}
  if(w>=6)pool.push(["brute",1.2],["shielded",1.0],["sniper",0.9]);
  var total=0;pool.forEach(function(p){total+=p[1];});
  var r=Math.random()*total;
  for(var i=0;i<pool.length;i++){r-=pool[i][1];if(r<=0)return pool[i][0];}
  return "drone";
}
function registerEnemy(e){
  scene.add(e.group);
  enemies.push(e);hitMeshes.push(e.hit);
  burst(e.group.position,e.cfg.eye,18,3.5,0);
  shockwave(e.group.position,e.cfg.eye,e.cfg.radius*1.8);
  if(state==="playing"&&!e.demo){
    sfx.spawn(panForPos(e.group.position));
    if(!seenTypes[e.type]&&e.type!=="drone"){
      seenTypes[e.type]=true;
      var tips={stinger:"Stinger — it telegraphs, then dives",
        kamikaze:"Kamikaze — shoot it before it reaches you",
        splitter:"Splitter — bursts into minis when killed",
        shielded:"Aegis — crit the eye to bypass its shield",
        sniper:"Sniper — laser means move, now",
        brute:"Brute — heavy hull, burst fire",
        boss:"DREADNOUGHT — phases ahead"};
      if(tips[e.type])addFeed(tips[e.type],"#ffb02e");
    }
  }
  return e;
}
function spawnEnemyAt(type,pos){
  var e=makeEnemy(type);
  e.group.position.copy(pos);
  e.baseY=clamp(pos.y,1.2,9);
  return registerEnemy(e);
}
function spawnEnemy(type,angleOverride,distOverride){
  var e=makeEnemy(type);
  var frontArc=arMode||portraitOverride;
  var ang=angleOverride!==undefined?angleOverride:
    frontArc?currentYaw()+rand(-1,1)*(window.innerHeight>window.innerWidth?0.48:0.85):rand(0,TAU);
  var dist=distOverride||(arMode?rand(11,17):portraitOverride?rand(14,21):rand(26,37));
  var y=type==="boss"?(arMode?4.5:7.5):
    arMode?rand(1.4,4.2):portraitOverride?rand(1.8,5.5):rand(2.2,8.5);
  e.group.position.set(playerPos.x+Math.sin(ang)*dist,y,playerPos.z-Math.cos(ang)*dist);
  e.baseY=y;
  return registerEnemy(e);
}
function removeEnemy(e){
  if(e.laser){scene.remove(e.laser);e.laser=null;}
  scene.remove(e.group);
  var i=enemies.indexOf(e);if(i>=0)enemies.splice(i,1);
  var j=hitMeshes.indexOf(e.hit);if(j>=0)hitMeshes.splice(j,1);
}
function clearEnemies(){while(enemies.length)removeEnemy(enemies[0]);}

/* ================= HUD ================= */
var pipsEl=$("ammoPips");
for(var pi2=0;pi2<AMMO_MAX;pi2++){var pip=document.createElement("i");pipsEl.appendChild(pip);}
function fmt(n){return n.toLocaleString("en-IN");}
function updateHUD(){
  $("hpFill").style.width=clamp(hp,0,100)+"%";
  $("shFill").style.width=clamp(shield/50*100,0,100)+"%";
  $("hpNum").textContent=Math.ceil(Math.max(0,hp));
  $("shNum").textContent=Math.ceil(Math.max(0,shield));
  $("score").textContent=fmt(score);
  $("waveLabel").textContent="WAVE "+wave+(endless?" · ∞":"");
  var left=enemies.length+toSpawn;
  $("waveSub").textContent=state==="playing"?(left>0?left+" hostile"+(left===1?"":"s")+" remaining":"Wave clear"):"Hostiles inbound";
  $("ammoNum").innerHTML=ammo+"<small> / "+WEAPONS[curWeapon].mag+"</small>";
  for(var i=0;i<pipsEl.children.length;i++){pipsEl.children[i].style.display=i<WEAPONS[curWeapon].mag?"":"none";pipsEl.children[i].className=i<ammo?"":"spent";}
  $("reloadMsg").textContent=reloading>0?(reloadEmpty?"EMPTY RELOAD…":"TACTICAL RELOAD…"):(ammo===0?"PRESS R / RELOAD":WEAPONS[curWeapon].name+(ammo>WEAPONS[curWeapon].mag?" +1":"")+(rapidT>0?" · RAPID":"")+(damageT>0?" · DMG×2":""));
  $("grenadeCount").textContent="×"+grenades;
  var gb=$("grenadeBtn");
  if(gb){gb.style.opacity=grenades>0?"0.85":"0.38";
    gb.style.filter=grenadeCd>0?"grayscale(0.7)":"";}
  if(gameMode==="match"){
    var mm=Math.max(0,Math.ceil(matchTimeLeft));
    $("matchTimer").textContent=Math.floor(mm/60)+":"+("0"+(mm%60)).slice(-2)+"  ·  CYAN "+teamScores.cyan+" — "+teamScores.magenta+" MAGENTA";
    $("waveLabel").textContent=matchMode==="ffa"?"FREE-FOR-ALL":matchMode==="elim"?"ELIMINATION · ROUND "+roundNum:matchMode==="zone"?"CAPTURE THE ZONE":"TEAM DEATHMATCH";
    $("waveSub").textContent=localDead?"Respawning in "+Math.ceil(respawnT)+"s":participants.filter(function(p){return p.alive;}).length+" combatants active";
  }else if(gameMode==="versus"){
    versusHud();
  }else if(gameMode==="marker"){
    var ms=Math.max(0,Math.ceil(matchTimeLeft));
    $("matchTimer").textContent=Math.floor(ms/60)+":"+("0"+(ms%60)).slice(-2);
    $("waveLabel").textContent="MARKER DUEL";
    $("waveSub").textContent="Target hull "+Math.max(0,Math.ceil(markerTargetHp))+" · "+markerStatus;
  }else{
    $("matchTimer").textContent="";
  }
  var c=$("combo");
  c.textContent=combo>=2?"COMBO ×"+Math.min(combo,5)+"  ("+combo+" chain)":"";
  document.body.classList.toggle("low-hp",state==="playing"&&hp<30&&!localDead);
}
function banner(title,sub){
  $("bannerTitle").textContent=title;$("bannerSub").textContent=sub;
  var b=$("banner");b.classList.remove("show");void b.offsetWidth;b.classList.add("show");
}
function popup(worldPos,text,color,size){
  _v1.copy(worldPos).project(camera);
  if(_v1.z>1)return;
  var el=document.createElement("div");el.className="popup";el.textContent=text;
  el.style.left=((_v1.x*0.5+0.5)*window.innerWidth)+"px";
  el.style.top=((-_v1.y*0.5+0.5)*window.innerHeight)+"px";
  el.style.fontSize=(size||20)+"px";if(color)el.style.color=color;
  document.body.appendChild(el);
  setTimeout(function(){el.remove();},920);
}
function hitmarker(kill){
  var h=$("hitmark");
  h.style.left=((aimNDC.x*0.5+0.5)*window.innerWidth)+"px";
  h.style.top=((-aimNDC.y*0.5+0.5)*window.innerHeight)+"px";
  h.className=kill?"kill":"";h.style.opacity=1;
  clearTimeout(hitmarker._t);
  hitmarker._t=setTimeout(function(){h.style.opacity=0;},kill?220:110);
}

/* ================= COMBAT ================= */
var raycaster=new THREE.Raycaster();
function startReload(){
  if(reloading>0||ammo>WEAPONS[curWeapon].mag||state!=="playing"||localDead)return;
  reloadEmpty=(ammo===0);
  reloading=reloadTotal=reloadEmpty?WEAPONS[curWeapon].reloadEmpty:WEAPONS[curWeapon].reload;
  sfx.reload(reloading,reloadEmpty,curWeapon);
  haptic([10,50,10]);                                   // mag release click
  var rd=reloading*1000;
  setTimeout(function(){if(state==="playing"&&reloading>0)haptic(18);},rd*0.57);       // mag slam
  setTimeout(function(){if(state==="playing"&&reloading>0)haptic([14,40,22]);},rd*0.88); // rack / pump lock
  updateReloadRing(0);updateHUD();
}
function updateReloadRing(p){
  var ring=$("reloadRing");if(!ring)return;
  if(p===null){ring.classList.remove("on");$("reloadBar").style.display="none";return;}
  ring.classList.add("on");
  $("reloadProg").style.strokeDashoffset=(163.4*(1-clamp(p,0,1))).toFixed(1);
  $("reloadPct").textContent=(reloadEmpty?"EMPTY · ":"")+"RELOADING "+Math.round(clamp(p,0,1)*100)+"%";
  var bar=$("reloadBar");bar.style.display="block";
  $("reloadBarFill").style.width=(clamp(p,0,1)*100).toFixed(1)+"%";
}
function shoot(){
  if(gameMode==="versus"&&(!round||round.ended||!arMode||waiting||camState!=="live"))return;
  if(state!=="playing"||fireCd>0||countdownT>0||localDead||isBlockedPortrait())return;
  if(reloading>0)return;
  var W=WEAPONS[curWeapon];
  if(ammo<=0){sfx.empty();fireCd=0.28;startReload();return;}
  fireCd=W.rate*(rapidT>0?0.55:1);ammo--;weaponAmmo[curWeapon]=ammo;shots++;
  sfx.weapon(curWeapon);
  gunKick=1;boltT=1;bloom=Math.min(bloom+W.bloom,1.4);
  if(curWeapon===2)pumpAge=0; // left hand pumps the shotgun after the shot
  recoilPitch=Math.min(recoilPitch+W.climb,0.16);
  shake=Math.min(shake+W.kick,0.6);
  flashSprite.material.opacity=1;
  flashSprite.material.rotation=rand(0,TAU);
  flashSprite.material.color.setHex(0xffd9a0);
  var fs=W.flash*(0.9+Math.random()*0.25);
  flashSprite.scale.set(fs,fs,1);
  muzzleLight.color.setHex(0xffb45e);
  muzzleLight.intensity=42;
  if(!noGL&&!(gameMode==="versus"&&round.lite))ejectShell(curWeapon);
  var muzzleWorld=muzzleWorldPos();
  if(worldMuzzleLight){worldMuzzleLight.position.copy(muzzleWorld);
    worldMuzzleLight.color.copy(muzzleLight.color);worldMuzzleLight.intensity=42;}
  if(!noGL&&!(gameMode==="versus"&&round.lite))puffSmoke(muzzleWorld,0.34,0.75,false);
  haptic(curWeapon===2?[30,25,20]:curWeapon===1?8:12); // shotgun thump / AK buzz / pistol snap
  if(gameMode==="marker"){markerShoot(W);updateHUD();if(ammo===0)startReload();return;}
  if(gameMode==="versus"){versusShoot(W);updateHUD();if(ammo===0)startReload();return;}
  var targets=hitMeshes.concat(participantHitMeshes()).concat(pickupHitMeshes()).concat(orbHitMeshes());
  var spread=W.spread*(1-adsT*0.68)*(1+bloom*0.5);
  for(var p=0;p<W.pellets;p++){
    var ndc={x:aimNDC.x+rand(-spread,spread),y:aimNDC.y+rand(-spread,spread)};
    raycaster.setFromCamera(ndc,camera);
    raycaster.far=180;
    var intersects=raycaster.intersectObjects(targets,false);
    var endPoint,hitSomething=false;
    if(intersects.length){
      endPoint=intersects[0].point;hitSomething=true;
      var maxHits=1;
      for(var hi=0;hi<maxHits;hi++){
        var ud=intersects[hi].object.userData;
        var hp2=intersects[hi].point;
        if(ud.enemy)damageEnemy(ud.enemy,hp2,W.dmg,raycaster.ray.direction);
        else if(ud.participant)shootParticipant(ud.participant,hp2,W);
        else if(ud.pickup)collectPickup(ud.pickup);
        else if(ud.orb)destroyShot(ud.orb,true);
      }
    }else{
      endPoint=raycaster.ray.at(78,new THREE.Vector3());
    }
    tracer(muzzleWorld,endPoint,0xffd27a,
      curWeapon===2?0.014:curWeapon===0?0.016:0.018);
    burst(endPoint,hitSomething?0xffb02e:W.color,hitSomething?7:2,2.1,0.4);
  }
  updateHUD();
  if(ammo===0)startReload();
}
function damageEnemy(e,hitP,dmgAmt,dir){
  if(e.dead)return;
  hits++;
  var crit=hitP&&hitP.distanceTo(e.group.position)<e.cfg.radius*0.45;
  var dmg=(dmgAmt||34)*(crit?1.7:1)*(damageT>0?2:1);
  e.flash=1;e.flinch=1;
  if(dir&&e.type!=="boss"&&e.type!=="brute")
    e.vel.addScaledVector(dir,crit?3.2:1.7);
  // dodge reaction: getting hit makes nimble types jink sideways
  if((e.type==="stinger"||e.type==="mini"||e.type==="drone")&&e.dodgeCd<=0&&Math.random()<0.55){
    e.dodgeCd=rand(0.9,1.8);
    var side=new THREE.Vector3(rand(-1,1),rand(-0.3,0.7),rand(-1,1)).normalize();
    e.vel.addScaledVector(side,rand(4.5,7));
  }
  if(e.shieldHp>0&&!crit){
    e.shieldHp-=dmg;
    burst(hitP||e.group.position,0x53e6ff,12,3.6,0.4);
    if(e.shieldHp<=0){
      e.shieldHp=0;
      if(e.shieldBubble)e.shieldBubble.visible=false;
      sfx.shieldBreak();hitmarker(false);
      popup(e.group.position,"SHIELD DOWN","#6ef3ff",18);
      shockwave(e.group.position,0x53e6ff,e.cfg.radius*1.6);
      score+=50;
    }else{
      sfx.shieldHit();hitmarker(false);
      popup(hitP||e.group.position,"SHIELD "+Math.ceil(e.shieldHp),"#6ef3ff",13);
    }
    updateHUD();
    return;
  }
  e.hp-=dmg;
  burst(hitP||e.group.position,crit?0xffe95e:0xff7a59,crit?20:11,4.4,1);
  burst(hitP||e.group.position,0xffd27a,crit?10:5,5.5,0.2);
  if(e.hp<=0){killEnemy(e,crit);return;}
  if(crit)sfx.crit();else sfx.hit();
  hitmarker(false);
  var nowMs=performance.now();
  if(!e._dmgPopAt||nowMs-e._dmgPopAt>110){
    e._dmgPopAt=nowMs;
    popup(hitP||e.group.position,(crit?"CRIT ":"")+Math.round(dmg),
      crit?"#ffe95e":"#ffffff",crit?19:15);
  }
  var frac=clamp(e.hp/e.maxHp,0,1);
  e.barFg.scale.x=Math.max(frac,0.001);
  e.barFg.position.x=-(1-frac)*0.62;
  // boss phases
  if(e.type==="boss"){
    if(frac<0.66&&!e.phaseFlags.p2){
      e.phaseFlags.p2=true;
      banner("DREADNOUGHT ENRAGED","It is launching minis — clear them");
      sfx.boss();shake=Math.min(shake+0.5,1);
      for(var mi=0;mi<3;mi++)spawnEnemyAt("mini",
        e.group.position.clone().add(new THREE.Vector3(rand(-4,4),rand(-1,2),rand(-4,4))));
    }
    if(frac<0.33&&!e.phaseFlags.p3){
      e.phaseFlags.p3=true;e.shieldHp=260;
      if(e.shieldBubble)e.shieldBubble.visible=true;
      banner("AEGIS SHIELD UP","Crit the eye to bypass it, or burn it down");
      sfx.shieldBreak();
    }
  }
}
function killEnemy(e,crit){
  e.dead=true;kills++;waveKilled++;
  combo++;comboTimer=3.2;bestCombo=Math.max(bestCombo,combo);
  var mult=Math.min(combo,5);
  var gained=e.cfg.score*mult+(crit?50:0);
  score+=gained;
  sfx.kill();hitmarker(true);
  var cEl=$("combo");cEl.classList.remove("pop");void cEl.offsetWidth;cEl.classList.add("pop");
  if(combo===3||combo===5||combo===8||combo===12){
    banner(combo+" KILL CHAIN","Combo ×"+Math.min(combo,5)+" — keep it alive");
    sfx.streak(combo);
  }
  popup(e.group.position,"+"+fmt(gained),e.type==="boss"?"#ff9ecb":"#ffe95e",e.type==="boss"?34:21);
  var big=e.type==="boss"||e.type==="brute";
  burst(e.group.position,0xff2d55,big?150:48,big?11:7.5,2);
  burst(e.group.position,0xffb02e,big?85:28,5.8,1);
  burst(e.group.position,0xffffff,20,4.5,0);
  burst(e.group.position,0x9df2ff,18,4,0);
  puffSmoke(e.group.position,big?2.6:1.3,1.3,true);
  puffSmoke(e.group.position,big?1.8:0.9,1.0,false);
  shockwave(e.group.position,e.cfg.eye,e.cfg.radius*2.4);
  var glow=new THREE.Sprite(new THREE.SpriteMaterial({map:texGlowRed,transparent:true,opacity:0.95,depthWrite:false,blending:THREE.AdditiveBlending}));
  glow.position.copy(e.group.position);
  var gs=e.cfg.radius*4.4;glow.scale.set(gs,gs,1);scene.add(glow);
  fadingGlows.push({sprite:glow,life:0.42,max:0.42});
  shake=Math.min(shake+(e.type==="boss"?0.85:0.24),1);
  haptic(big?[35,30,55]:[18,30,28]); // kill confirm
  var deathPos=e.group.position.clone();
  if(e.type==="boss")banner("DREADNOUGHT DOWN","+ "+fmt(gained)+" points");
  if(e.type==="splitter"){
    addFeed("Splitter burst into minis!","#37ffa8");
    for(var si=0;si<2;si++){
      var mini=spawnEnemyAt("mini",deathPos.clone().add(
        new THREE.Vector3(si?1.6:-1.6,rand(-0.4,0.8),rand(-1,1))));
      mini.vel.set(si?5:-5,2.2,rand(-2,2));
    }
  }
  // power-up drops keep the fight flowing
  if(gameMode==="survival"&&Math.random()<(big?0.65:0.16)&&pickups.length<3)
    spawnPickup(deathPos);
  removeEnemy(e);
  updateHUD();
  checkWaveEnd();
}
var fadingGlows=[];
function hurtPlayer(dmg,fromPos,attacker){
  if(state!=="playing")return;
  if(localDead||countdownT>0)return;
  lastHurt=timeAlive;
  var lp2=localParticipant();
  if(lp2&&attacker){lp2.lastDamager=attacker;lp2.lastDamageAt=timeAlive;}
  if(shield>0){var absorbed=Math.min(shield,dmg);shield-=absorbed;dmg-=absorbed;if(shield<=0&&absorbed>0){sfx.shieldBreak();addFeed("Shield down — it recharges when you stop taking fire","#53e6ff");}else if(absorbed>0)sfx.shieldHit();}
  hp-=dmg;
  sfx.hurt();
  shake=Math.min(shake+0.55,1);
  var f=$("dmgFlash");f.style.opacity=1;
  setTimeout(function(){f.style.opacity=0;},130);
  if(fromPos){
    var bearing=Math.atan2(fromPos.x-playerPos.x,-(fromPos.z-playerPos.z));
    var rel=bearing-(-yaw);
    while(rel>Math.PI)rel-=TAU;while(rel<-Math.PI)rel+=TAU;
    var dd=$("dmgDir");
    dd.style.transform="rotate("+(rel*180/Math.PI)+"deg)";
    dd.style.opacity=1;
    clearTimeout(hurtPlayer._t);
    hurtPlayer._t=setTimeout(function(){dd.style.opacity=0;},650);
  }
  haptic([45,25,45]); // hit taken
  updateHUD();
  if(hp<=0){hp=0;if(gameMode==="match")localDeath(attacker);else gameOver(false);}
}
function checkWaveEnd(){
  if(state!=="playing"||gameMode!=="survival")return;
  if(toSpawn<=0&&bossSpawned&&enemies.length===0){
    if(wave===5&&!endless){gameOver(true);return;}
    wave++;
    sfx.waveClear();
    banner("WAVE CLEAR","Hull +30 · shield restored");
    hp=clamp(hp+30,0,100);shield=50;weaponAmmo=WEAPONS.map(function(w){return w.mag;});ammo=weaponAmmo[curWeapon];reloading=0;grenades=Math.min(5,grenades+1);
    var hf=$("healFlash");hf.style.opacity=1;setTimeout(function(){hf.style.opacity=0;},350);
    startWave();
  }
}
function startWave(){
  var cfg=waveConfig(wave);
  waveQuota=cfg.quota+(cfg.boss?1:0);
  waveKilled=0;
  toSpawn=cfg.quota;
  bossSpawned=!cfg.boss;
  spawnTimer=0.4;
  if(cfg.boss){banner("WAVE "+wave,"⚠ Dreadnought signature detected");sfx.boss();}
  else{banner("WAVE "+wave,wave===1?"Hostiles inbound — good hunting":cfg.quota+" hostiles inbound");sfx.wave();}
  updateHUD();
}

/* ================= CAMERA / AR / GYRO =================
   Camera path, end to end:
   - getUserMedia is initiated synchronously inside the tap handler.
   - Constraint fallbacks: rear 1280x720 -> rear any -> any camera.
     Permission denial is NOT retried (browsers would just re-deny).
   - We wait for real frames (videoWidth>0 + playing) before claiming AR
     is on, so there is never a silent black "AR" screen.
   - Track ended/muted, tab hide/show, and AR<->arena switches all update
     an on-screen status pill with a retry path. */
var camStream=null,camState="off",camStarting=null;
function setARMode(on){
  arMode=on;
  document.body.classList.toggle("ar-on",on);
  worldGroup.visible=!on;
  if(arRing)arRing.visible=on;
  scene.background=on?null:new THREE.Color(0x0a1834);
  scene.fog=on?null:new THREE.Fog(0x101f42,34,125);
  if(renderer)renderer.setClearColor(0x000000,on?0:1);
  $("cam").style.display=on?"block":"none";
  updateCamPill();
}
function camStatusText(){
  if(gameMode==="versus")return camState==="live"?"Camera on":"Enable camera";
  if(camState==="live")return "● CAMERA LIVE — tap for arena";
  if(camState==="requesting")return "◌ REQUESTING CAMERA…";
  if(camState==="denied")return "✕ CAMERA DENIED — tap to retry";
  if(camState==="unavailable")return "✕ NO CAMERA — tap to retry";
  if(camState==="ended")return "✕ CAMERA STOPPED — tap to retry";
  return "○ CAMERA OFF — tap for AR";
}
function updateCamPill(){
  var pill=$("camStatus");
  if(pill){
    pill.textContent=camStatusText();
    pill.classList.toggle("live",camState==="live"&&arMode);
    pill.classList.toggle("bad",camState==="denied"||camState==="unavailable"||camState==="ended");
  }
  updateCameraUI(camState==="live");
}
function waitForVideo(v,timeoutMs){
  return new Promise(function(resolve,reject){
    var done=false;
    function ok(){if(!done&&v.videoWidth>0){done=true;cleanup();resolve();}}
    function cleanup(){
      v.removeEventListener("loadedmetadata",ok);
      v.removeEventListener("playing",ok);
      v.removeEventListener("canplay",ok);
    }
    v.addEventListener("loadedmetadata",ok);
    v.addEventListener("playing",ok);
    v.addEventListener("canplay",ok);
    var playP=v.play();
    if(playP&&playP.then)playP.then(ok).catch(function(){});
    ok();
    setTimeout(function(){
      if(!done){done=true;cleanup();
        if(v.videoWidth>0)resolve();
        else reject(Object.assign(new Error("Camera produced no frames"),{name:"NoFramesError"}));}
    },timeoutMs||4500);
  });
}
function attachStream(stream){
  camStream=stream;
  var v=$("cam");
  v.muted=true;v.playsInline=true;v.setAttribute("playsinline","");
  v.setAttribute("webkit-playsinline","");
  v.srcObject=stream;
  stream.getTracks().forEach(function(track){
    track.onended=function(){
      if(camStream!==stream)return;
      camState="ended";camStream=null;
      updateCamPill();
      permStatus("Camera stream ended (another app may have taken it). Tap ENABLE CAMERA to retry, or keep playing in the arena.");
      if(inSetup())setReady(false);
      if(state==="playing")banner("CAMERA STOPPED","Tap the camera pill to retry — arena view restored");
      setARMode(false);
    };
    track.onmute=function(){updateCamPill();};
    track.onunmute=function(){updateCamPill();};
  });
  return waitForVideo(v).then(function(){
    camState="live";updateCamPill();
  });
}
function startCamera(){
  if(camStream&&camStream.active&&camStream.getVideoTracks().some(function(t){return t.readyState==="live";})){
    var v0=$("cam");
    if(v0.srcObject!==camStream)v0.srcObject=camStream;
    camState="live";updateCamPill();
    return waitForVideo(v0,2500).catch(function(){});
  }
  if(camStarting)return camStarting;
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){
    camState="unavailable";updateCamPill();
    return Promise.reject(Object.assign(new Error("Camera API unavailable"),{name:"NotFoundError"}));
  }
  camState="requesting";updateCamPill();
  var attempts=[
    {video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:720}},audio:false},
    {video:{facingMode:{ideal:"environment"}},audio:false},
    {video:true,audio:false}
  ];
  function tryNext(i){
    if(i>=attempts.length){
      camState="unavailable";updateCamPill();
      return Promise.reject(Object.assign(new Error("No usable camera"),{name:"NotFoundError"}));
    }
    return navigator.mediaDevices.getUserMedia(attempts[i]).then(attachStream).catch(function(err){
      var name=err&&err.name?err.name:"";
      if(name==="NotAllowedError"||name==="SecurityError"){
        camState="denied";updateCamPill();throw err;
      }
      if(name==="NotReadableError"||name==="AbortError"){
        // camera busy: one short retry with plain constraints
        if(i<attempts.length-1)return new Promise(function(res){
          setTimeout(function(){res(tryNext(i+1));},450);
        });
        camState="unavailable";updateCamPill();throw err;
      }
      return tryNext(i+1);
    });
  }
  camStarting=tryNext(0).then(function(){
    camStarting=null;
  },function(err){
    camStarting=null;
    if(camState==="requesting"){camState="unavailable";updateCamPill();}
    throw err;
  });
  return camStarting;
}
function stopCamera(){
  if(camStream){
    camStream.getTracks().forEach(function(t){t.onended=null;t.stop();});
    camStream=null;
  }
  var v=$("cam");if(v)v.srcObject=null;
  if(camState!=="denied")camState="off";
  updateCamPill();
}
function cameraErrorMessage(err){
  var name=err&&err.name?err.name:"";
  if(!window.isSecureContext)
    return "Camera needs a secure page (HTTPS or localhost). This copy isn't on a secure origin, so the browser blocks camera access — open the game over HTTPS, or play PLAY ARENA with no camera.";
  if(name==="NotAllowedError"||name==="SecurityError")
    return "Camera permission was denied. Tap ENABLE CAMERA again and choose Allow — or allow camera for this site in your browser's site settings, then retry. No camera? PLAY ARENA works without it.";
  if(name==="NotFoundError"||name==="OverconstrainedError")
    return "No usable camera was found on this device. PLAY ARENA and AI MATCH work fully without a camera.";
  if(name==="NotReadableError"||name==="AbortError")
    return "The camera is busy in another app. Close that app, then tap ENABLE CAMERA again — or play PLAY ARENA.";
  return "Camera couldn't start ("+(name||"unavailable")+"). Check that no other app is using it, then tap ENABLE CAMERA again — or play PLAY ARENA.";
}
function permStatus(msg){
  var a=$("permStatus"),b=$("rotateStatus");
  if(a)a.textContent=msg;
  if(b)b.textContent=msg;
}
function updateCameraUI(on){
  ["enableCameraBtn","rotateCameraBtn"].forEach(function(id){
    var el=$(id);if(!el)return;
    el.innerHTML=on?"<span>📷 CAMERA ON ✓<small>Rear camera live — tap PLAY IN AR</small></span>"
      :(camState==="denied"||camState==="unavailable"||camState==="ended"
        ?"<span>📷 RETRY CAMERA<small>Allow rear-camera access for AR</small></span>"
        :"<span>📷 ENABLE CAMERA<small>Allow rear-camera access for AR</small></span>");
  });
}
function enableCameraFlow(){
  audioInit();
  if(camState==="live"&&camStream){
    setARMode(true);
    permStatus("Camera is LIVE ✓ — you're seeing your room behind the menu. Tap PLAY IN AR or AR MARKER DUEL.");
    return;
  }
  permStatus("Requesting rear camera… tap Allow when your browser asks.");
  startCamera().then(function(){
    setARMode(true);
    permStatus("Camera LIVE ✓ — your room is behind this menu. Now tap PLAY IN AR or AR MARKER DUEL. Video never leaves your device.");
    sfx.ui();
  }).catch(function(err){
    setARMode(false);
    permStatus(cameraErrorMessage(err));
  });
}
function enableMotionFlow(){
  audioInit();
  permStatus("Requesting motion / orientation permission…");
  enableGyro().then(function(ok){
    permStatus(ok?"Motion aiming ON ✓ — move your phone to aim. Dragging still works to fine-tune."
                 :"Motion permission wasn't granted. Tap MOTION again and choose Allow — or aim by dragging. On iPhone, also check Settings → Safari → Motion & Orientation Access is on.");
    updateGyroUI();
    if(ok)sfx.ui();
  });
}
/* ---- gyro: smoothed quaternion aiming, every mode ----
   Raw deviceorientation events jitter and arrive at sensor rate, so the
   camera never copies them directly. Events write gyroTargetQuat; each
   rendered frame gyroDesiredQuat accumulates the (sensitivity-scaled)
   rotation delta and gyroQuat slerps toward it with a frame-rate
   independent low-pass: strong smoothing for tiny tremor, fast response
   for real turns, dead-zone under ~0.05 degrees. Permission is requested
   synchronously inside tap handlers (iOS requires a user gesture) at
   every entry point — PLAY, CREATE/JOIN ROOM, START MATCH, I'M READY,
   AR Versus — so multiplayer gets gyro too, not just solo AR. Once
   granted it is never re-requested, so network-triggered match starts
   (guest side) keep working. Denied/unavailable is always shown on the
   HUD pill + lobby chip, and drag aiming always remains available. */
var gyroOn=false,gyroAttached=false,gyroSeen=false,gyroLastAt=0;
var gyroGranted=false,gyroDenied=false,gyroWaitSince=0,gyroRequesting=null;
var gyroSens=1,gyroHasTarget=false,gyroSnap=true,gyroHintShown=false;
var gyroQuat=new THREE.Quaternion(),calibQuat=new THREE.Quaternion();
var gyroTargetQuat=new THREE.Quaternion(),gyroPrevTargetQuat=new THREE.Quaternion(),
    gyroDesiredQuat=new THREE.Quaternion();
var dragYawOff=0,dragPitchOff=0;
var _zee=new THREE.Vector3(0,0,1),_euler=new THREE.Euler(),_q0=new THREE.Quaternion(),
    _q1=new THREE.Quaternion(-Math.sqrt(0.5),0,0,Math.sqrt(0.5));
var _gDelta=new THREE.Quaternion(),_gErr=new THREE.Quaternion();
function gyroActive(){
  return gyroOn&&gyroSeen&&(performance.now()-gyroLastAt<2500);
}
function onOrientation(ev){
  if(ev.alpha===null||ev.alpha===undefined)return;
  var now=performance.now(),first=!gyroSeen;
  if(first||now-gyroLastAt>2500)gyroSnap=true;
  gyroSeen=true;gyroLastAt=now;
  var alpha=THREE.MathUtils.degToRad(ev.alpha||0);
  var beta=THREE.MathUtils.degToRad(ev.beta||0);
  var gamma=THREE.MathUtils.degToRad(ev.gamma||0);
  var so=(window.screen&&screen.orientation&&typeof screen.orientation.angle==="number")
    ?screen.orientation.angle:null;
  var orient=THREE.MathUtils.degToRad(so!==null?so:(window.orientation||0));
  _euler.set(beta,alpha,-gamma,"YXZ");
  gyroTargetQuat.setFromEuler(_euler);
  gyroTargetQuat.multiply(_q1);
  gyroTargetQuat.multiply(_q0.setFromAxisAngle(_zee,-orient));
  gyroHasTarget=true;
  if(first){
    gyroQuat.copy(gyroTargetQuat);
    gyroPrevTargetQuat.copy(gyroTargetQuat);
    gyroDesiredQuat.copy(gyroTargetQuat);
    gyroSnap=false;
    calibrateAim(true); // forward = where the phone points right now
    updateGyroUI();
  }
}
function quatAngle(q){return 2*Math.acos(Math.min(1,Math.abs(q.w)));}
function updateGyroSmooth(dt){
  if(!gyroHasTarget||dt<=0)return;
  if(gyroSnap){
    gyroQuat.copy(gyroTargetQuat);
    gyroPrevTargetQuat.copy(gyroTargetQuat);
    gyroDesiredQuat.copy(gyroTargetQuat);
    gyroSnap=false;return;
  }
  _gDelta.copy(gyroPrevTargetQuat).invert().multiply(gyroTargetQuat);
  gyroPrevTargetQuat.copy(gyroTargetQuat);
  if(gyroSens!==1){ // scale the rotation angle by sensitivity
    var w=Math.max(-1,Math.min(1,_gDelta.w));
    if(w<0){_gDelta.x*=-1;_gDelta.y*=-1;_gDelta.z*=-1;w=-w;}
    var ang=2*Math.acos(w);
    if(ang>1e-6){
      var sc=Math.sin(ang*gyroSens/2)/Math.sin(ang/2);
      _gDelta.x*=sc;_gDelta.y*=sc;_gDelta.z*=sc;
      _gDelta.w=Math.cos(ang*gyroSens/2);
    }
  }
  gyroDesiredQuat.multiply(_gDelta);
  _gErr.copy(gyroQuat).invert().multiply(gyroDesiredQuat);
  var err=quatAngle(_gErr);
  if(err<0.0009)return;              // tremor dead-zone (~0.05 deg)
  if(err>1.4){gyroQuat.copy(gyroDesiredQuat);return;} // re-acquire, no swing
  var tau=Math.max(0.016,Math.min(0.042,0.042-err*0.35));
  gyroQuat.slerp(gyroDesiredQuat,1-Math.exp(-dt/tau));
}
function attachGyro(){
  if(!gyroAttached){
    window.addEventListener("deviceorientation",onOrientation,true);
    gyroAttached=true;
  }
  gyroOn=true;gyroDenied=false;
  // Only stamp the wait start once: re-attaching on CREATE/JOIN/START
  // must not restart the clock and flip an enabled gyro back to a
  // "no sensor / disabled" label while the room is being created.
  if(!gyroSeen&&!gyroWaitSince)gyroWaitSince=performance.now();
  updateGyroUI();
}
/* Enabled (permission granted + listener attached) is a persistent
   state for the whole session: it survives lobby, room creation,
   joining and match start, on host and guest alike. Whether sensor
   events are flowing right now (gyroActive) is separate — a phone
   sitting still in the lobby, or a desktop with no sensor at all,
   is still "motion ON", just waiting for signal. */
function gyroEnabled(){return gyroGranted&&gyroOn;}
function enableGyro(){
  if(gyroGranted){attachGyro();return Promise.resolve(true);}
  if(gyroRequesting)return gyroRequesting;
  if(typeof DeviceOrientationEvent!=="undefined"&&typeof DeviceOrientationEvent.requestPermission==="function"){
    var req;
    try{req=DeviceOrientationEvent.requestPermission();}
    catch(e){gyroDenied=true;updateGyroUI();return Promise.resolve(false);}
    gyroRequesting=Promise.resolve(req).then(function(res){
      gyroRequesting=null;
      if(res==="granted"){gyroGranted=true;attachGyro();return true;}
      gyroDenied=true;updateGyroUI();return false;
    }).catch(function(){
      // rejected: denied, or called outside a user gesture (network start)
      gyroRequesting=null;gyroDenied=true;updateGyroUI();return false;
    });
    return gyroRequesting;
  }
  gyroGranted=true;attachGyro();return Promise.resolve(true);
}
function gyroStateText(){
  if(gyroActive())return "on";                 // enabled + sensor flowing
  if(gyroEnabled()){                            // enabled, signal pending/stale
    if(!gyroSeen&&gyroWaitSince&&performance.now()-gyroWaitSince>3500)return "nosensor";
    return "waiting";
  }
  if(gyroDenied&&!gyroGranted)return "denied";
  return "off";
}
function updateGyroUI(){
  var st=gyroStateText();
  var enabled=(st==="on"||st==="waiting"||st==="nosensor");
  var waitNote=st==="nosensor"?"Enabled — no sensor signal on this device yet · drag to aim"
    :st==="waiting"?"Enabled — waiting for sensor · drag to fine-tune"
    :"Move phone to aim · drag to fine-tune";
  var pill=$("gyroPill");
  if(pill){
    var pt=st==="on"?"🧭 MOTION ON ✓"
      :st==="waiting"?"🧭 MOTION ON ✓ — WAITING FOR SENSOR"
      :st==="nosensor"?"🧭 MOTION ON ✓ — NO SENSOR SIGNAL YET"
      :st==="denied"?"🧭 MOTION OFF — TAP TO ENABLE"
      :"🧭 TAP TO ENABLE MOTION";
    if(gameMode==="versus")pt=enabled?"Motion on":"Motion";if(pill.textContent!==pt)pill.textContent=pt;
    pill.classList.toggle("live",enabled);
    pill.classList.toggle("bad",st==="denied"||st==="off");
  }
  var mb=$("motionBtn");
  if(mb)mb.innerHTML=enabled
    ?"<span>🧭 MOTION ON ✓<small>"+waitNote+"</small></span>"
    :st==="denied"
    ?"<span>🧭 MOTION OFF<small>Permission denied — tap to retry, or drag to aim</small></span>"
    :"<span>🧭 MOTION<small>Allow gyro — move phone to aim</small></span>";
  var rb=$("rotateMotionBtn");
  if(rb)rb.innerHTML=enabled
    ?"<span>🧭 MOTION ON ✓<small>"+waitNote+"</small></span>"
    :st==="denied"
    ?"<span>🧭 MOTION OFF<small>Permission denied — tap to retry, or drag to aim</small></span>"
    :"<span>🧭 ENABLE MOTION AIMING<small>Allow gyro — move phone to aim</small></span>";
  var room=$("roomMotionBtn");
  if(room){
    room.textContent=enabled?"🧭 MOTION AIM: ON ✓ — move your phone to aim in the match"
      :st==="denied"?"🧭 MOTION AIM: OFF — TAP TO ENABLE (or drag to aim)"
      :"🧭 ENABLE MOTION AIMING — tap before the match starts";
    room.classList.toggle("on",enabled);
    room.classList.toggle("sel",!enabled);
  }
  var sub=$("gyroBtnSub");
  if(sub)sub.textContent=enabled?"ON ✓ — tap to re-centre aim"
    :st==="denied"?"OFF — tap to allow gyro, or drag to aim"
    :"Enable gyro + calibrate";
  var vs=$("versusMotionStatus");
  if(vs){
    vs.textContent=enabled?"🧭 Motion aim ON ✓ — move your phone to aim at your friend."
      :"🧭 Motion aim OFF — tap ENABLE CAMERA + MOTION above so you can aim by moving your phone (dragging also works).";
    vs.classList.toggle("on",enabled);
  }
  var vc=$("versusCamBtn");
  if(vc){
    var camOn=(typeof camState!=="undefined"&&camState==="live");
    vc.innerHTML="<span>"+(enabled&&camOn?"📷 CAMERA + 🧭 MOTION ON ✓"
      :enabled?"📷 ENABLE CAMERA · 🧭 MOTION ON ✓"
      :camOn?"🧭 ENABLE MOTION · 📷 CAMERA ON ✓"
      :"📷 ENABLE CAMERA + MOTION")+"</span>";
  }
}
function calibrateAim(silent){
  dragYawOff=0;dragPitchOff=0;
  if(gyroOn&&gyroSeen){
    if(gyroHasTarget){
      gyroQuat.copy(gyroTargetQuat);
      gyroPrevTargetQuat.copy(gyroTargetQuat);
      gyroDesiredQuat.copy(gyroTargetQuat);
      gyroSnap=false;
    }
    var fwd=new THREE.Vector3(0,0,-1).applyQuaternion(gyroQuat);
    var heading=Math.atan2(-fwd.x,-fwd.z);
    var yawOnly=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),heading);
    calibQuat.copy(yawOnly).invert();
    if(!silent)banner("AIM CALIBRATED","Forward locked to your heading");
  }else{
    yaw=0;pitch=0;
    if(!silent&&state==="playing")banner("AIM RESET","Facing forward");
  }
}

/* ================= FLOW ================= */
function resetGame(){
  clearEnemies();
  score=0;kills=0;shots=0;hits=0;wave=1;hp=100;shield=50;
  combo=0;comboTimer=0;bestCombo=0;ammo=AMMO_MAX;reloading=0;fireCd=0;
  yaw=0;pitch=0;shake=0;timeAlive=0;lastHurt=-99;firing=false;
  grenades=2;grenadeCd=0;rapidT=0;damageT=0;localDead=false;respawnT=0;streak=0;assists=0;deaths=0;
  curWeapon=selectedGun;weaponAmmo=WEAPONS.map(function(w){return w.mag;});ammo=weaponAmmo[curWeapon];
  reloading=0;reloadTotal=0;updateReloadRing(null);
  if(typeof gunModels!=="undefined"&&gunModels&&gunModels.length)showGunModel(curWeapon);
  document.querySelectorAll(".wepBtn").forEach(function(b){b.classList.toggle("sel",+b.dataset.wep===curWeapon);});
  syncGunCards();
  playerPos.set(0,1.6,0);
  clearParticipants();clearPickups();clearProjectiles();clearEnemyShots();
  seenTypes={};adsHeld=false;adsT=0;
  $("feed").innerHTML="";$("leaderboard").innerHTML="";
  aimNDC.x=0;aimNDC.y=0;positionCrosshair();
  updateHUD();
}
function beginPlay(){
  if(gameMode!=="versus"&&roomKind==="versus"&&mp.mode){
    const wasAR=arMode;
    if(mp.isHost)mpBroadcast({t:"arExit"});else mpSend({t:"leave"});
    mp.mode="";mp.conn=null;mp.conns={};resetAR();destroyPeer();setARMode(wasAR);
    document.body.classList.remove("duelling");
  }
  audioInit();
  if(!portraitOverride)goLandscape();
  if(!statsRecorded)statsRecordResult(false);
  resetGame();
  state="playing";
  statsMatchStart();
  renderer.domElement.style.visibility="visible";fpsEMA=60;qualityTimer=3;applyQuality();setupMode();
  $("startScreen").classList.add("hidden");
  $("endScreen").classList.add("hidden");
  $("pauseScreen").classList.add("hidden");
  gun.visible=true;
  $("hud").classList.add("on");
  $("cross").classList.add("on");
  closeAppSheet();updateAppTab();
  if(typeof closeSideMenu==="function")closeSideMenu(false);
  $("gunScreen").classList.add("hidden");
  if(gameMode==="survival")startWave();
  updateHUD();
  // gyro in every mode: forward = where the phone points at match start
  gyroHintShown=false;
  if(gyroSeen)calibrateAim(true);
  updateGyroUI();
  setTimeout(function(){
    if(gameMode!=="versus"&&state==="playing"&&!gyroEnabled()&&!gyroHintShown&&
       (navigator.maxTouchPoints>0||"ontouchstart" in window)){
      gyroHintShown=true;
      addFeed("🧭 Motion aim is OFF — tap the MOTION pill (top-left) to aim by moving your phone, or drag to aim","#ffe95e");
      updateGyroUI();
    }
  },1100);
}
function pauseGame(){
  if(state!=="playing")return;
  state="paused";firing=false;updateAppTab();
  if(gameMode==="versus")setText("pauseStats","The shared round continues while this menu is open.");else $("pauseStats").textContent="Wave "+wave+" · Score "+fmt(score)+" · "+kills+" kills · Best combo ×"+Math.min(Math.max(bestCombo,1),5);
  $("pauseScreen").classList.remove("hidden");
}
function resumeGame(){
  if(state!=="paused")return;
  state="playing";closeAppSheet();updateAppTab();
  $("pauseScreen").classList.add("hidden");
}
function gameOver(won){
  state="over";firing=false;
  statsRecordResult(won);
  if(won){sfx.victory();banner("SECTOR CLEARED","The Dreadnought is scrap");}
  else sfx.over();
  $("endKicker").textContent=won?"Victory — sector secured":"Signal lost";
  $("endTitle").innerHTML=won?"YOU <em>WIN</em>":"GAME <em>OVER</em>";
  $("endTag").textContent=won
    ?"Five waves cleared and the Dreadnought destroyed. The sky is yours — keep going in Endless if you dare."
    :"Your hull gave out on wave "+wave+". The swarm wins this round, pilot.";
  $("stScore").textContent=fmt(score);
  $("stKills").textContent=kills;
  $("stWave").textContent=wave;
  $("stAcc").textContent=(shots?Math.min(100,Math.round(hits/shots*100)):0)+"%";
  $("endlessBtn").style.display=(won&&gameMode==="survival")?"flex":"none";
  renderLeaderboard();
  setTimeout(function(){$("endScreen").classList.remove("hidden");},won?900:600);
  updateHUD();
}
function toTitle(){
  if(gameMode==="versus"||inSetup())leaveAR();
  if(state==="playing"||state==="paused")statsRecordResult(false);
  state="title";endless=false;firing=false;gameMode="survival";mp.started=false;
  if(typeof closeSideMenu==="function")closeSideMenu(false);
  $("gunScreen").classList.add("hidden");updateReloadRing(null);
  closeVersusSetup();stopMarker();
  stopMarker();
  clearEnemies();clearParticipants();clearPickups();clearProjectiles();clearEnemyShots();
  playerPos.set(0,1.6,0);
  if(renderer)renderer.domElement.style.visibility="hidden";
  $("endScreen").classList.add("hidden");
  $("pauseScreen").classList.add("hidden");
  $("startScreen").classList.remove("hidden");
  $("hud").classList.remove("on");
  $("cross").classList.remove("on");
  updateGyroUI(); // motion state persists back on the home page
  updateAppTab();
}
function spawnDemo(){
  clearEnemies();
  var demo=[["drone",-0.5,20],["stinger",0.35,23],["drone",0.9,26],["brute",-1.15,30]];
  demo.forEach(function(d){var e=spawnEnemy(d[0],d[1],d[2]);e.demo=true;});
}

/* ================= INPUT ================= */
function positionCrosshair(){
  var c=$("cross");
  c.style.left=((aimNDC.x*0.5+0.5)*window.innerWidth)+"px";
  c.style.top=((-aimNDC.y*0.5+0.5)*window.innerHeight)+"px";
}
function bindInput(){
  var gl=$("gl");
  var drag=null;
  gl.addEventListener("pointerdown",function(ev){
    audioInit();
    if(state!=="playing")return;
    drag={x:ev.clientX,y:ev.clientY,moved:false,type:ev.pointerType,id:ev.pointerId};
    if(ev.pointerType==="mouse"){
      aimNDC.x=(ev.clientX/window.innerWidth)*2-1;
      aimNDC.y=-(ev.clientY/window.innerHeight)*2+1;
      positionCrosshair();shoot();firing=true;
    }
  });
  window.addEventListener("pointermove",function(ev){
    if(ev.pointerType==="mouse"&&state==="playing"&&!gyroActive()){
      mouseAim=true;
      aimNDC.x=clamp((ev.clientX/window.innerWidth)*2-1,-0.92,0.92);
      aimNDC.y=clamp(-(ev.clientY/window.innerHeight)*2+1,-0.92,0.92);
      positionCrosshair();
    }
    if(drag&&ev.pointerId===drag.id&&ev.pointerType!=="mouse"){
      var dx=ev.clientX-drag.x,dy=ev.clientY-drag.y;
      if(Math.abs(dx)+Math.abs(dy)>4)drag.moved=true;
      if(gyroActive()){
        dragYawOff-=dx*0.0035*gyroSens;
        dragPitchOff=clamp(dragPitchOff-dy*0.0035*gyroSens,-0.9,0.9);
      }else{
        yaw-=dx*0.0042*gyroSens;
        pitch=clamp(pitch-dy*0.0042*gyroSens,-1.15,1.15);
      }
      drag.x=ev.clientX;drag.y=ev.clientY;
    }
  });
  window.addEventListener("pointerup",function(ev){
    if(drag&&ev.pointerId===drag.id){
      if(state==="playing"&&ev.pointerType!=="mouse"&&!drag.moved){
        aimNDC.x=0;aimNDC.y=0;positionCrosshair();shoot();
      }
      drag=null;
    }
    if(ev.pointerType==="mouse")firing=false;
  });
  window.addEventListener("pointercancel",function(){drag=null;firing=false;});

  var fireBtn=$("fireBtn");
  fireBtn.addEventListener("pointerdown",function(ev){
    ev.preventDefault();audioInit();
    aimNDC.x=0;aimNDC.y=0;positionCrosshair();
    firing=true;fireBtn.classList.add("firing");shoot();
  });
  ["pointerup","pointerleave","pointercancel"].forEach(function(t){
    fireBtn.addEventListener(t,function(){firing=false;fireBtn.classList.remove("firing");});
  });
  $("reloadBtn").addEventListener("click",function(){audioInit();startReload();});

  function holdTurn(id,dir){
    var el=$(id),iv=null;
    el.addEventListener("pointerdown",function(ev){ev.preventDefault();yawVel=dir*1.9;});
    ["pointerup","pointerleave","pointercancel"].forEach(function(t){
      el.addEventListener(t,function(){if(yawVel===dir*1.9)yawVel=0;});
    });
  }
  holdTurn("turnL",1);holdTurn("turnR",-1);

  window.addEventListener("keydown",function(ev){
    if(/INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)||inSetup())return;
    if(state==="title"&&ev.target.tagName==="BUTTON")return;
    keys[ev.code]=true;
    if(ev.code==="Space"){ev.preventDefault();if(ev.repeat)return;audioInit();
      if(state==="playing"){firing=true;shoot();}
      else if(state==="title"&&!noGL)$("playVirtual").click();
    }
    if(ev.code==="KeyR")startReload();
    if(ev.code==="Digit1")switchWeapon(0);
    if(ev.code==="Digit2")switchWeapon(1);
    if(ev.code==="Digit3")switchWeapon(2);
    if(ev.code==="KeyG"&&!ev.repeat){audioInit();if(canThrowGrenade()){grenadeAimHeld=true;updateTrajectory();}}
    if(ev.code==="Tab"&&state==="playing"){ev.preventDefault();toggleLeaderboard();}
    if(ev.code==="KeyP"||ev.code==="Escape"){
      if(typeof menuOpen!=="undefined"&&menuOpen)closeSideMenu(true);
      else if(!$("gunScreen").classList.contains("hidden"))closeGunPanel();
      else if(state==="playing")pauseGame();else if(state==="paused")resumeGame();
    }
    if(ev.code==="KeyF")toggleFullscreen();
    if(ev.code==="ShiftLeft"||ev.code==="ShiftRight"){adsHeld=true;$("aimBtn").classList.add("on");}
    if(ev.code==="KeyC")calibrateAim();
  });
  window.addEventListener("keyup",function(ev){
    if(ev.code==="KeyG"){if(grenadeAimHeld)throwGrenade();else hideTrajectory();}
    keys[ev.code]=false;
    if(ev.code==="Space")firing=false;
    if(ev.code==="ShiftLeft"||ev.code==="ShiftRight"){adsHeld=false;$("aimBtn").classList.remove("on");}
  });

  $("playVirtual").addEventListener("click",function(){
    audioInit();enableGyro(); // motion permission from this tap (solo too)
    stopCamera();setARMode(false);endless=false;gameMode="survival";mp.started=false;beginPlay();
  });
  $("playAR").addEventListener("click",function(){
    audioInit();endless=false;gameMode="survival";mp.started=false;
    var note=$("startNote");
    note.textContent="Requesting camera… point your phone at the room and allow access.";
    var camP=startCamera();   // initiated synchronously in this tap
    enableGyro();             // motion permission also from this tap
    camP.then(function(){
      setARMode(true);beginPlay();
      banner("AR ONLINE","Drones are in your room — move your phone to aim");
    }).catch(function(err){
      setARMode(false);
      note.textContent=cameraErrorMessage(err)+" Launched the arena instead — tap the camera pill in-game to retry AR.";
      permStatus(cameraErrorMessage(err));
      beginPlay();
      banner("ARENA MODE","Camera unavailable — tap camera pill to retry");
    });
  });
  $("pauseBtn").addEventListener("click",function(){
    if(typeof closeSideMenu==="function")closeSideMenu(false);
    if(typeof menuPausedGame!=="undefined")menuPausedGame=false;
    if(state==="playing")pauseGame();
    else if(state==="paused")$("pauseScreen").classList.remove("hidden");
  });
  $("resumeBtn").addEventListener("click",resumeGame);
  $("restartBtn").addEventListener("click",function(){if(gameMode==="versus"){rematch();return}if(gameMode==="survival")endless=false;beginPlay();});
  $("againBtn").addEventListener("click",function(){if(gameMode==="versus"){rematch();return}if(gameMode==="survival")endless=false;beginPlay();});
  $("endlessBtn").addEventListener("click",function(){
    endless=true;state="playing";
    $("endScreen").classList.add("hidden");
    hp=100;shield=50;weaponAmmo=WEAPONS.map(function(w){return w.mag;});ammo=weaponAmmo[curWeapon];wave=6;
    startWave();updateHUD();
  });
  $("quitBtn").addEventListener("click",toTitle);
  $("titleBtn").addEventListener("click",toTitle);
  $("calibBtn").addEventListener("click",function(){enableGyro().then(calibrateAim);});
  $("gyroBtn").addEventListener("click",function(){
    audioInit();
    enableGyro().then(function(ok){
      if(ok&&gyroSeen)calibrateAim();
      else if(ok)banner("MOTION AIM ON","Move your phone to look around");
      else banner("MOTION AIM OFF","Tap Allow for motion access — or drag to aim");
      updateGyroUI();
    });
  });
  function toggleCameraAR(){
    audioInit();
    if(arMode&&camState==="live"){
      stopCamera();setARMode(false);banner("ARENA MODE","Camera off");
    }else{
      var camP=startCamera();
      enableGyro();
      banner("REQUESTING CAMERA","Allow access when asked");
      camP.then(function(){
        setARMode(true);banner("AR ONLINE","Drones are in your room");
      }).catch(function(err){
        setARMode(false);
        banner("CAMERA UNAVAILABLE","Tap the camera pill to retry");
        permStatus(cameraErrorMessage(err));
      });
    }
  }
  $("camBtn").addEventListener("click",toggleCameraAR);
  $("camStatus").addEventListener("click",toggleCameraAR);
  $("gyroPill").addEventListener("click",function(){
    audioInit();
    enableGyro().then(function(ok){
      if(ok&&gyroSeen)calibrateAim();
      else if(ok)banner("MOTION AIM ON","Move your phone to look around");
      else banner("MOTION AIM OFF","Tap Allow for motion access — or drag to aim");
      updateGyroUI();
    });
  });
  $("soundBtn").addEventListener("click",function(){
    var nowMuted=toggleMute();
    $("soundBtn").style.opacity=nowMuted?0.45:1;
    banner(nowMuted?"SOUND OFF":"SOUND ON",nowMuted?"":"Check your volume — gunfire is loud");
  });
  $("fsBtn").addEventListener("click",toggleFullscreen);
  [["landscapeBtn",landscapeFlow],["rotateLandscapeBtn",landscapeFlow],
   ["enableCameraBtn",enableCameraFlow],["rotateCameraBtn",enableCameraFlow],
   ["motionBtn",enableMotionFlow],["rotateMotionBtn",enableMotionFlow]
  ].forEach(function(pair){var el=$(pair[0]);if(el)el.addEventListener("click",pair[1]);});
  // rotate-screen play buttons: start immediately, portrait override on
  $("rotatePlayArena").addEventListener("click",function(){
    audioInit();enableGyro();portraitOverride=true;updateOrientation();
    $("playVirtual").click();
  });
  $("rotatePlayAR").addEventListener("click",function(){
    audioInit();enableGyro();portraitOverride=true;updateOrientation();
    $("playAR").click();
  });
  $("pauseFsBtn").addEventListener("click",function(){
    toggleFullscreen();
    setTimeout(updateFsButtons,500);
  });
  // ADS: hold AIM button / Shift / right mouse
  var aimBtn=$("aimBtn");
  function setAds(on){
    adsHeld=on;aimBtn.classList.toggle("on",on);
    if(on)audioInit();
  }
  aimBtn.addEventListener("pointerdown",function(ev){
    ev.preventDefault();aimBtn.setPointerCapture(ev.pointerId);setAds(true);
  });
  ["pointerup","pointercancel","lostpointercapture"].forEach(function(t){
    aimBtn.addEventListener(t,function(){setAds(false);});
  });
  window.addEventListener("contextmenu",function(ev){
    if(state==="playing")ev.preventDefault();
  });
  window.addEventListener("mousedown",function(ev){
    if(ev.button===2&&state==="playing")setAds(true);
  });
  window.addEventListener("mouseup",function(ev){
    if(ev.button===2)setAds(false);
  });
  // audio unlock on ANY first interaction + UI click sounds
  ["pointerdown","keydown","touchstart"].forEach(function(t){
    window.addEventListener(t,function(){audioInit();},{capture:true,passive:true});
  });
  document.querySelectorAll(".ctl,.chip,.wepBtn").forEach(function(el){
    if(el.id==="fireBtn"||el.id==="aimBtn")return;
    el.addEventListener("click",function(){audioInit();sfx.ui();});
  });
  window.addEventListener("resize",updateOrientation);
  window.addEventListener("orientationchange",function(){gyroSnap=true;setTimeout(updateOrientation,60);});
  document.addEventListener("fullscreenchange",function(){setTimeout(updateOrientation,60);});
  document.addEventListener("visibilitychange",function(){
    if(document.hidden&&state==="playing")pauseGame();
    if(!document.hidden){
      audioInit();
      if(camStream&&camStream.active){
        var v=$("cam");
        if(v.paused){var pr=v.play();if(pr&&pr.catch)pr.catch(function(){});}
      }
      updateOrientation();
    }
  });
  document.addEventListener("fullscreenchange",function(){
    setTimeout(function(){updateOrientation();updateFsButtons();onResize();},60);
  });
  document.addEventListener("webkitfullscreenchange",function(){
    setTimeout(function(){updateOrientation();updateFsButtons();onResize();},60);
  });
}
/* ================= FULLSCREEN + LANDSCAPE =================
   Android/desktop: real requestFullscreen + orientation lock.
   iPhone Safari: no element-fullscreen API exists for web pages, so we
   detect standalone (home-screen) launch, use viewport-fit=cover + dvh
   layout, and show honest Add-to-Home-Screen steps. Every tap reports
   what actually happened on this device — never a silent no-op. */
var portraitOverride=false;
function isStandalone(){
  return (window.navigator&&navigator.standalone===true)||
    (window.matchMedia&&matchMedia("(display-mode: standalone)").matches)||
    (window.matchMedia&&matchMedia("(display-mode: fullscreen)").matches);
}
function isIOS(){
  return /iPhone|iPad|iPod/.test(navigator.userAgent)||
    (navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
}
function fullscreenElement(){
  return document.fullscreenElement||document.webkitFullscreenElement||null;
}
function requestFs(el){
  var fn=el.requestFullscreen||el.webkitRequestFullscreen||el.webkitRequestFullScreen;
  if(!fn)return null;
  try{
    var r=fn.call(el,{navigationUI:"hide"});
    if(r&&r.catch)return r.catch(function(){
      try{return fn.call(el);}catch(e){return null;}
    });
    return r||Promise.resolve();
  }catch(e){
    try{return fn.call(el)||Promise.resolve();}catch(e2){return null;}
  }
}
function lockLandscape(){
  try{
    if(screen.orientation&&screen.orientation.lock){
      var lk=screen.orientation.lock("landscape");
      if(lk&&lk.catch)lk.catch(function(){});
      return true;
    }
  }catch(e){}
  return false;
}
function goLandscape(){
  if(isStandalone()){lockLandscape();return Promise.resolve("standalone");}
  if(fullscreenElement()){lockLandscape();return Promise.resolve("already");}
  var req=requestFs(document.documentElement);
  if(!req)return Promise.resolve("unsupported");
  return Promise.resolve(req).then(function(){
    lockLandscape();
    return fullscreenElement()?"fullscreen":"requested";
  }).catch(function(){return "denied";});
}
function fsFeedback(result){
  if(isStandalone()){
    permStatus("Fullscreen ✓ — launched from your home screen, no browser bars. Rotate sideways for landscape.");
    banner("FULLSCREEN ✓","Home-screen launch — no browser bars");
    return;
  }
  if(result==="fullscreen"||result==="already"||fullscreenElement()){
    permStatus(isPortrait()
      ?"Fullscreen ON ✓ — now rotate your phone sideways for landscape."
      :"Fullscreen landscape ✓ — browser bars hidden. Enable camera + motion for AR, or jump into a mode.");
    banner("FULLSCREEN ✓",isPortrait()?"Rotate sideways for landscape":"Landscape locked");
    return;
  }
  if(isIOS()){
    permStatus("iPhone Safari can't fullscreen a web page — no website can. For TRUE fullscreen: tap Share ⤴ → Add to Home Screen → open Lightstrike from the icon. Until then, rotate sideways and Safari's bars shrink away while you play.");
    var help=$("fsHelp");if(help)help.style.display="block";
    banner("FULLSCREEN ON iPHONE","Share → Add to Home Screen → open the icon");
    return;
  }
  permStatus("Fullscreen was blocked by the browser. Tap ENTER FULLSCREEN LANDSCAPE again, or rotate sideways manually — the game still plays.");
  banner("ROTATE SIDEWAYS","Fullscreen blocked — landscape still works");
}
function landscapeFlow(){
  audioInit();sfx.ui();
  permStatus("Entering fullscreen landscape…");
  goLandscape().then(function(result){
    setTimeout(function(){fsFeedback(result);updateOrientation();},result==="unsupported"?60:420);
  });
}
function toggleFullscreen(){
  audioInit();
  if(fullscreenElement()){
    var exit=document.exitFullscreen||document.webkitExitFullscreen;
    if(exit)exit.call(document);
    banner("FULLSCREEN OFF","");
    return;
  }
  goLandscape().then(function(result){
    setTimeout(function(){fsFeedback(result);},420);
  });
}
function updateFsButtons(){
  var label=isStandalone()?"⛶ FULLSCREEN ✓<small>Home-screen launch — no browser bars</small>"
    :fullscreenElement()?"⛶ FULLSCREEN ON ✓<small>Tap the ⛶ button in-game to exit</small>"
    :isIOS()?"⛶ FULLSCREEN LANDSCAPE<small>iPhone: Share → Add to Home Screen for true fullscreen</small>"
    :"⛶ ENTER FULLSCREEN LANDSCAPE<small>Hides browser bars · locks sideways</small>";
  ["landscapeBtn","rotateLandscapeBtn"].forEach(function(id){
    var el=$(id);if(el)el.innerHTML="<span>"+label+"</span>";
  });
  var pb=$("pauseFsBtn");
  if(pb)pb.innerHTML="<span>"+(fullscreenElement()?"EXIT FULLSCREEN":"ENTER FULLSCREEN LANDSCAPE")+"</span>";
}
function isPortrait(){return window.innerHeight>window.innerWidth;}
function isBlockedPortrait(){return false;}
function updateOrientation(){
  portraitOverride=isPortrait();
  var blocked=isBlockedPortrait();
  document.body.classList.toggle("portrait-blocked",blocked);
  document.body.classList.toggle("portrait-play",isPortrait()&&portraitOverride);
  if(blocked)firing=false;
  onResize();
  positionCrosshair();
  updateFsButtons();
}

/* ================= RADAR ================= */
var radarCtx=null;
function drawRadar(){
  if(!radarCtx)radarCtx=$("radar").getContext("2d");
  var g=radarCtx,S=104,C=S/2;
  g.clearRect(0,0,S,S);
  g.strokeStyle="rgba(110,243,255,.35)";g.lineWidth=1;
  [C-2,C*0.66,C*0.34].forEach(function(r){g.beginPath();g.arc(C,C,r,0,TAU);g.stroke();});
  g.beginPath();g.moveTo(C,2);g.lineTo(C,S-2);g.moveTo(2,C);g.lineTo(S-2,C);
  g.strokeStyle="rgba(110,243,255,.16)";g.stroke();
  // sweep
  var sw=(performance.now()/1400)%TAU;
  var grad=g.createConicGradient?g.createConicGradient(sw,C,C):null;
  if(grad){grad.addColorStop(0,"rgba(110,243,255,.28)");grad.addColorStop(0.12,"rgba(110,243,255,0)");grad.addColorStop(1,"rgba(110,243,255,0)");
    g.fillStyle=grad;g.beginPath();g.arc(C,C,C-2,0,TAU);g.fill();}
  // player wedge
  g.fillStyle="#6ef3ff";
  g.beginPath();g.moveTo(C,C-7);g.lineTo(C-4.5,C+5);g.lineTo(C+4.5,C+5);g.closePath();g.fill();
  var camYaw=currentYaw();
  participants.forEach(function(pt){
    if(pt.isLocal||!pt.alive)return;
    var bearing2=Math.atan2(pt.pos.x-playerPos.x,-(pt.pos.z-playerPos.z));
    var rel2=bearing2-camYaw;
    var dist2=Math.hypot(pt.pos.x-playerPos.x,pt.pos.z-playerPos.z);
    var rr2=clamp(dist2/42,0.08,0.96)*(C-5);
    g.fillStyle=pt.team==="cyan"?"#37d5ff":"#ff2d7e";
    g.beginPath();g.arc(C+Math.sin(rel2)*rr2,C-Math.cos(rel2)*rr2,3.6,0,TAU);g.fill();
  });
  enemies.forEach(function(e){
    var p=e.group.position;
    var bearing=Math.atan2(p.x-playerPos.x,-(p.z-playerPos.z));
    var rel=bearing-camYaw;
    var dist=Math.hypot(p.x-playerPos.x,p.z-playerPos.z);
    var rr=clamp(dist/42,0.08,0.96)*(C-5);
    var x=C+Math.sin(rel)*rr,y=C-Math.cos(rel)*rr;
    g.fillStyle=e.type==="boss"?"#ff2d7e":(dist<12?"#ff2d55":"#ffb02e");
    g.beginPath();g.arc(x,y,e.type==="boss"?5:3.2,0,TAU);g.fill();
  });
}
function currentYaw(){
  if(gyroActive()){
    _v1.set(0,0,-1).applyQuaternion(camera.quaternion);
    return Math.atan2(_v1.x,-_v1.z);
  }
  return -yaw;
}

/* ================= MAIN LOOP ================= */
var rayLockTimer=0;
function enemyFireOrb(e,pp,dist){
  var from=e.group.position.clone();from.y+=0.05;
  var lead=clamp(dist/16,0,1.4)*0.35;
  var to=new THREE.Vector3(
    playerPos.x+rand(-1,1)*(e.type==="sniper"?0.35:0.85),
    rand(1.15,1.75),
    playerPos.z+rand(-1,1)*(e.type==="sniper"?0.35:0.85));
  var speed=e.type==="sniper"?30:e.type==="boss"?17:rand(13,16);
  var hex=e.type==="sniper"?0xff2d7e:e.type==="shielded"?0x53e6ff:0xff2d55;
  spawnEnemyShot(from,to,speed,e.cfg.dmg,hex,null);
  burst(from,hex,8,2.2,0);
}
function updateEnemies(dt,t){
  var pp=_v2.set(playerPos.x,1.6,playerPos.z);
  var camFwd=new THREE.Vector3(0,0,-1).applyQuaternion(camera.quaternion);
  for(var i=enemies.length-1;i>=0;i--){
    var e=enemies[i],g=e.group;
    g.lookAt(pp.x,g.position.y,pp.z);
    e.ring.rotation.z+=dt*(e.type==="stinger"||e.type==="mini"?3.4:1.7);
    var pulse=0.75+Math.sin(t*6+e.phase)*0.25;
    g.children.forEach(function(ch){
      if(ch.isSprite&&ch.material.map===texGlowRed)ch.material.opacity=0.55+pulse*0.4;
    });
    if(e.shieldBubble&&e.shieldBubble.visible){
      e.shieldBubble.rotation.y+=dt*0.8;
      e.shieldBubble.material.opacity=0.1+0.1*pulse;
      var ss=1+Math.sin(t*3.2+e.phase)*0.03;
      e.shieldBubble.scale.set(ss,ss,ss);
    }
    if(e.flash>0){
      e.flash=Math.max(0,e.flash-dt*7);
      e.mats.forEach(function(m){m.emissive.setRGB(0.05+e.flash*0.9,0.05+e.flash*0.25,0.08+e.flash*0.25);});
    }
    if(e.flinch>0){
      e.flinch=Math.max(0,e.flinch-dt*6);
      var fs=e.cfg.scale*(1+e.flinch*0.07);
      g.scale.set(fs,fs*(1-e.flinch*0.05),fs);
    }
    var frac=clamp(e.hp/e.maxHp,0,1);
    e.barBg.visible=e.barFg.visible=frac<1&&!e.demo;
    if(e.demo){
      g.position.y=e.baseY+Math.sin(t*1.1+e.phase)*0.55;
      continue;
    }
    if(state!=="playing"&&state!=="over")continue;
    var toPlayer=new THREE.Vector3().subVectors(pp,g.position);
    var dist=toPlayer.length();
    var dir=toPlayer.clone().normalize();
    var speedMul=(1+Math.min(wave-1,9)*0.06)*(e.phaseFlags.p2?1.35:1);
    var range=arMode?Math.min(e.cfg.range,6.5):e.cfg.range;
    e.dodgeCd-=dt;
    // dodge when the crosshair is tracking them
    if(e.dodgeCd<=0&&dist<38&&state==="playing"&&
       (e.type==="stinger"||e.type==="mini"||e.type==="sniper"||e.type==="drone")){
      var toE=g.position.clone().sub(camera.position).normalize();
      if(toE.dot(camFwd)>0.9965&&Math.random()<dt*2.4){
        e.dodgeCd=rand(1.1,2.2);
        var tangent0=new THREE.Vector3(-dir.z,rand(-0.25,0.55),dir.x)
          .multiplyScalar(e.strafeDir*rand(5,7.5));
        e.vel.add(tangent0);
        e.strafeDir*=-1;
      }
    }
    // knockback / dodge velocity decay
    if(e.vel.lengthSq()>0.001){
      g.position.addScaledVector(e.vel,dt);
      e.vel.multiplyScalar(Math.max(0,1-dt*3.4));
    }
    // ---- kamikaze: beep, flash, dive, explode ----
    if(e.type==="kamikaze"&&state==="playing"){
      e.beepT-=dt;
      var beepRate=clamp(dist/14,0.14,1.1);
      if(e.beepT<=0&&dist<26){e.beepT=beepRate;sfx.beep(panForPos(g.position));}
      e.beacon.material=(Math.sin(t*(dist<10?26:10)+e.phase)>0)?e.eyeMat:e.mats[1];
      if(e.mode==="approach"){
        g.position.addScaledVector(dir,e.cfg.speed*speedMul*dt);
        var weave=new THREE.Vector3(-dir.z,0,dir.x)
          .multiplyScalar(Math.sin(t*4.2+e.phase)*2.1*dt);
        g.position.add(weave);
        if(dist<10.5){e.mode="tele";e.modeT=0.55;sfx.diveWarn(panForPos(g.position));
          addFeed("Kamikaze diving — shoot it or move!","#ff2244");}
      }else if(e.mode==="tele"){
        e.modeT-=dt;
        g.position.addScaledVector(dir,-1.4*dt); // rears back
        if(Math.random()<dt*22)burst(g.position,0xff2244,2,1.6,0);
        if(e.modeT<=0){e.mode="dive";e.modeT=2.6;
          e.vel.copy(dir).multiplyScalar(15.5);}
      }else if(e.mode==="dive"){
        e.modeT-=dt;
        e.vel.lerp(dir.clone().multiplyScalar(16.5),Math.min(1,dt*1.6));
        if(Math.random()<dt*30)burst(g.position,0xffb02e,2,1.2,0);
        if(dist<2.3||e.modeT<=0){
          burst(g.position,0xff2d55,60,8.5,2);
          burst(g.position,0xffb02e,36,6,2);
          shockwave(g.position,0xff2244,3.2);
          puffSmoke(g.position,1.5,1.1,true);
          sfx.grenade();
          if(dist<4.2)hurtPlayer(Math.round(e.cfg.dmg*(1-dist/5.2)+4),g.position,null);
          e.dead=true;kills++;waveKilled++;combo=0;
          removeEnemy(e);updateHUD();checkWaveEnd();
          continue;
        }
      }
    }
    // ---- stinger dive attacks ----
    else if(e.type==="stinger"&&state==="playing"&&e.mode!=="approach"){
      e.modeT-=dt;
      if(e.mode==="tele"){
        g.position.addScaledVector(dir,-2.2*dt);
        if(Math.random()<dt*18)burst(g.position,0xffb02e,2,1.4,0);
        if(e.modeT<=0){e.mode="dive";e.modeT=1.15;
          e.vel.copy(dir).multiplyScalar(13);}
      }else if(e.mode==="dive"){
        e.vel.lerp(dir.clone().multiplyScalar(13.5),Math.min(1,dt*1.1));
        if(dist<2.6){
          hurtPlayer(9,g.position,null);
          e.mode="approach";e.attackCd=rand(1.8,2.6);
          e.vel.copy(dir).multiplyScalar(-8);
        }else if(e.modeT<=0){e.mode="approach";e.attackCd=rand(1.4,2.2);}
      }
    }
    // ---- standard movement: approach, then strafe/weave at range ----
    else{
      if(dist>range+1.2){
        g.position.addScaledVector(dir,e.cfg.speed*speedMul*dt);
      }else if(dist<range-2.6&&range>0){
        g.position.addScaledVector(dir,-e.cfg.speed*0.55*dt);
      }
      var tangent=new THREE.Vector3(-dir.z,0,dir.x).multiplyScalar(e.strafeDir);
      var weaveAmt=(e.type==="mini"?0.95:e.type==="sniper"?0.5:0.62);
      g.position.addScaledVector(tangent,
        e.cfg.speed*weaveAmt*(0.65+0.35*Math.sin(t*1.9+e.phase))*dt);
      if(Math.random()<dt*0.22)e.strafeDir*=-1;
      // stinger decides to dive
      if(e.type==="stinger"&&state==="playing"&&dist<15&&dist>4&&Math.random()<dt*0.16){
        e.mode="tele";e.modeT=0.5;
        sfx.diveWarn(panForPos(g.position));
      }
      // ---- attacks: telegraph, then a dodgeable orb ----
      if(state==="playing"&&dist<(arMode?26:46)){
        if(e.chargeT>0){
          e.chargeT-=dt;
          if(Math.random()<dt*26)burst(g.position,e.cfg.eye,2,1.1,0);
          if(e.type==="sniper")updateSniperLaser(e,pp);
          if(e.chargeT<=0){
            hideSniperLaser(e);
            enemyFireOrb(e,pp,dist);
            if(e.type==="brute"||e.type==="boss"){
              var burstN=e.type==="boss"?3:2;
              for(var bn=1;bn<burstN;bn++)
                (function(delay){setTimeout(function(){
                  if(!e.dead&&state==="playing")enemyFireOrb(e,pp,dist);
                },delay);})(bn*190);
            }
            e.attackCd=(e.type==="sniper"?rand(2.6,3.6):
                        e.type==="boss"?rand(1.7,2.4):
                        rand(2.3,3.5))*(e.phaseFlags.p3?0.75:1);
          }
        }else{
          e.attackCd-=dt;
          if(e.attackCd<=0){
            e.chargeT=e.type==="sniper"?1.15:0.42;
            if(e.type==="sniper"){sfx.diveWarn(panForPos(g.position));
              addFeed("Sniper locking on — break line or move!","#ff2d7e");}
            else sfx.enemyCharge(panForPos(g.position));
          }
        }
      }
    }
    // bob + weave + bank
    var targetY=e.baseY+Math.sin(t*e.wobble*1.7+e.phase)*(e.type==="stinger"||e.type==="mini"?0.9:0.5);
    if(e.type==="stinger"||e.type==="mini")targetY+=Math.sin(t*3.1+e.phase*2)*0.45;
    if(e.mode!=="dive")
      g.position.y+=(clamp(targetY,arMode?0.9:1.1,11)-g.position.y)*Math.min(1,dt*2.2);
    g.rotation.z=Math.sin(t*1.4+e.phase)*0.14+e.vel.x*0.012;
    // damaged: smoke and fire
    if(frac<0.45&&state==="playing"){
      e.smokeT-=dt;
      if(e.smokeT<=0){
        e.smokeT=frac<0.22?0.09:0.2;
        puffSmoke(g.position,0.55*e.cfg.scale,0.9,true);
        if(frac<0.22)burst(g.position,0xff7a2e,3,1.6,1.2);
      }
    }
    if(Math.random()<dt*2.2)burst(g.position,0xffb02e,1,0.8,-0.5);
  }
}
function updateSniperLaser(e,pp){
  if(!e.laser){
    var geo=new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3()]);
    e.laser=new THREE.Line(geo,new THREE.LineBasicMaterial({
      color:0xff2d7e,transparent:true,opacity:0.55}));
    scene.add(e.laser);
  }
  e.laser.visible=true;
  var pos=e.laser.geometry.attributes.position;
  pos.setXYZ(0,e.group.position.x,e.group.position.y+0.2,e.group.position.z);
  pos.setXYZ(1,pp.x,pp.y,pp.z);
  pos.needsUpdate=true;
}
function hideSniperLaser(e){if(e.laser)e.laser.visible=false;}
function updateSpawning(dt){
  if(state!=="playing"||gameMode!=="survival")return;
  var cfg=waveConfig(wave);
  spawnTimer-=dt;
  if(spawnTimer<=0&&enemies.length<cfg.concurrent){
    if(toSpawn>0){
      spawnEnemy(pickType(wave));
      toSpawn--;spawnTimer=cfg.interval*rand(0.7,1.25);
      updateHUD();
    }else if(!bossSpawned){
      bossSpawned=true;
      spawnEnemy("boss",rand(0,TAU),40);
      banner("⚠ DREADNOUGHT","Bring it down, pilot");
      sfx.boss();updateHUD();
    }
  }
}
function frame(now){
  requestAnimationFrame(frame);
  try{
    var dt=Math.min((now-clock.last)/1000,0.05);
    clock.last=now;
    var t=now/1000;
    if(state==="title"||state==="over")return;
    if(gameMode==="versus"&&mp.started){updateVersus(dt);if(state==="over")return}
    if(state==="paused")return;
    if(state==="playing"&&!isBlockedPortrait()){
      timeAlive+=dt;
      // turning keys / buttons / mouse edge
      var turn=yawVel;
      if(keys.ArrowLeft||keys.KeyQ)turn+=1.9;
      if(keys.ArrowRight||keys.KeyE)turn-=1.9;
      if(keys.ArrowUp)pitch=clamp(pitch+dt*1.4,-1.15,1.15);
      if(keys.ArrowDown)pitch=clamp(pitch-dt*1.4,-1.15,1.15);
      if(mouseAim&&!gyroActive()&&Math.abs(aimNDC.x)>0.86)turn+=(aimNDC.x>0?-1:1)*1.15;
      if(!gyroActive())yaw+=turn*dt;
      if(firing&&WEAPONS[curWeapon].auto)shoot();
      fireCd-=dt;
      if(hp<30&&!localDead){
        frame._heart=(frame._heart||0)-dt;
        if(frame._heart<=0){frame._heart=0.95;sfx.heartbeat();}
      }
      if(reloading>0){
        reloading-=dt;
        if(reloading<=0){
          reloading=0;
          ammo=WEAPONS[curWeapon].mag+(reloadEmpty?0:1); // tactical reload chambers a bonus round
          weaponAmmo[curWeapon]=ammo;reloadTotal=0;
          updateReloadRing(null);updateHUD();
        }else if(reloadTotal>0){
          updateReloadRing(1-reloading/reloadTotal);
        }
      }
      if(comboTimer>0){comboTimer-=dt;if(comboTimer<=0){combo=0;updateHUD();}}
      if(gameMode!=="versus"&&shield<50&&timeAlive-lastHurt>5){
        shield=Math.min(50,shield+dt*9);
        if(Math.floor(shield)!==Math.floor(shield-dt*9))updateHUD();
      }
      updateSpawning(dt);
      updateExpansion(dt,t);
      // crosshair lock-on tint
      rayLockTimer-=dt;
      if(gameMode!=="versus"&&rayLockTimer<=0){
        rayLockTimer=0.07;
        raycaster.setFromCamera(aimNDC,camera);raycaster.far=160;
        $("cross").classList.toggle("lock",raycaster.intersectObjects(hitMeshes,false).length>0);
      }
      frame._radar=(frame._radar||0)+1;
      if(gameMode!=="versus"&&frame._radar%2===0)drawRadar();
    }
    // camera orientation (gyro output is low-pass smoothed every frame)
    updateGyroSmooth(dt);
    recoilPitch=Math.max(0,recoilPitch-dt*0.55);
    if(gyroActive()&&(state==="playing"||state==="paused")){
      camera.quaternion.copy(calibQuat).multiply(gyroQuat);
      if(dragYawOff||dragPitchOff||recoilPitch){
        _euler.set(dragPitchOff+recoilPitch,dragYawOff,0,"YXZ");
        camera.quaternion.premultiply(_q0.setFromEuler(_euler));
      }
    }else if(state==="title"){
      camera.rotation.set(Math.sin(t*0.22)*0.05,Math.sin(t*0.16)*0.35,0);
    }else{
      camera.rotation.set(pitch+recoilPitch,yaw,0);
    }
    if(shake>0&&!reduced&&!calmMode){
      shake=Math.max(0,shake-dt*3.2);
      camera.position.set(playerPos.x+rand(-1,1)*shake*0.07,1.6+rand(-1,1)*shake*0.07,playerPos.z);
      camera.rotation.z+=rand(-1,1)*shake*0.02;
    }else{
      camera.position.set(playerPos.x,1.6+Math.sin(t*1.6)*0.012,playerPos.z);
    }
    if(noGL||gameMode==="versus"&&round.lite)return;
    if(gameMode==="versus"&&qualityMode==="auto"){
      if(now-round.born>2300&&fpsEMA<26)round.bad+=dt;
      else round.bad=Math.max(0,round.bad-dt);
      if(round.bad>1.5){
        round.lite=true;renderer.domElement.style.visibility="hidden";
        addFeed("Lite mode · smoother camera","#c2ff54");return;
      }
    }
    updateGun(dt,t);
    // world life
    if(worldGroup.visible){
      worldGroup.userData.ring.rotation.z+=dt*0.25;
      worldGroup.userData.ring.scale.setScalar(1+Math.sin(t*2.4)*0.02);
      worldGroup.userData.holo.forEach(function(h,i){
        h.rotation.x+=dt*(0.12+i*0.04);h.rotation.y+=dt*0.09;
        h.position.y+=Math.sin(t*0.7+i*2)*dt*0.35;
      });
    }
    var simDt=isBlockedPortrait()?0:dt; // blocked portrait = paused behind rotate overlay
    updateEnemies(simDt,t);
    updateParticipants(simDt,t);
    updateParticles(simDt);
    updateTracers(simDt);
    updateFxPools(simDt);
    updateEnemyShots(simDt);
    for(var gi=fadingGlows.length-1;gi>=0;gi--){
      var fg=fadingGlows[gi];fg.life-=simDt;
      fg.sprite.material.opacity=Math.max(0,fg.life/fg.max)*0.95;
      var sc=fg.sprite.scale.x*(1+dt*2.4);fg.sprite.scale.set(sc,sc,1);
      if(fg.life<=0){scene.remove(fg.sprite);fadingGlows.splice(gi,1);}
    }
    renderer.render(scene,camera);
    if(gunScene&&gun.visible){
      gunCamera.aspect=camera.aspect;
      gunCamera.fov=60-adsT*7; // COD-style viewmodel FOV: big gun, strong perspective
      gunCamera.updateProjectionMatrix();
      renderer.autoClear=false;
      renderer.clearDepth();
      renderer.render(gunScene,gunCamera);
      renderer.autoClear=true;
    }
  }catch(err){
    var b=$("errBox");b.style.display="block";b.textContent="Render hiccup: "+err.message;
  }
}


/* ================= EXPANSION: WEAPONS / MATCH / AI / MP / MARKER ================= */
var WEAPONS=[
  {name:"1911 HANDGUN",auto:false,rate:0.22, dmg:42,mag:12,reload:1.0, reloadEmpty:1.35,pellets:1,spread:0.004,color:0xffd27a,kick:0.22,climb:0.02, bloom:0.25,flash:0.5},
  {name:"AK-47 RIFLE", auto:true, rate:0.115,dmg:36,mag:30,reload:1.35,reloadEmpty:1.8, pellets:1,spread:0.007,color:0xff8a3c,kick:0.2, climb:0.016,bloom:0.2, flash:0.66},
  {name:"12G PUMP SHOTGUN",auto:false,rate:0.85,dmg:17,mag:6,reload:1.6,reloadEmpty:2.0,pellets:7,spread:0.05,color:0xff2d55,kick:0.45,climb:0.05,bloom:0.55,flash:0.82}
];
var curWeapon=1,weaponAmmo=[12,30,6],selectedGun=1;
var reloadTotal=0,reloadEmpty=false;
var participants=[],teamScores={cyan:0,magenta:0},roundWins={cyan:0,magenta:0};
var pickups=[],projectiles=[],zoneMesh=null,zoneTick=0,pickupTimer=10,roundResetT=0;
var aiSkill=0.34,lastCountSec=99,feedSeq=0;
var AI_NAMES=["Vex","Nova","Orion","Pixel","Juno","Koda","Rhea","Bolt","Mira","Sable"];
var SPAWNS=[[0,20],[17,12],[20,-8],[8,-19],[-9,-19],[-20,-7],[-17,12],[0,-22],[22,6],[-22,6],[12,18],[-12,18]];

function switchWeapon(i){
  if(i===curWeapon||state!=="playing")return;
  var cancelled=reloading>0;
  weaponAmmo[curWeapon]=ammo;curWeapon=i;selectedGun=i;ammo=weaponAmmo[i];
  reloading=0;reloadTotal=0;updateReloadRing(null);
  fireCd=Math.max(fireCd,0.3);
  document.querySelectorAll(".wepBtn").forEach(function(b){b.classList.toggle("sel",+b.dataset.wep===i);});
  syncGunCards();
  sfx.select(i);
  switchT=1;pendingGun=i;
  banner(WEAPONS[i].name,(cancelled?"Reload cancelled · ":"")+(i===0?"Semi-auto handgun — fast reload":i===1?"Full-auto 7.62 — rock the mag in":"Pump action — huge spread up close"));
  updateHUD();
}
function syncGunCards(){
  document.querySelectorAll(".gunCard").forEach(function(c){
    var on=+c.dataset.gun===selectedGun;
    c.classList.toggle("sel",on);
    var eq=c.querySelector(".gequip");if(eq)eq.textContent=on?"● EQUIPPED":"TAP TO EQUIP";
  });
  var lbl=$("selectedGunLabel");
  if(lbl)lbl.textContent=WEAPONS[selectedGun].name+" equipped";
  var sub=$("menuGunSub");
  if(sub)sub.textContent=WEAPONS[selectedGun].name+" equipped";
}
function selectGun(i){
  selectedGun=i;
  if(state==="playing"){
    if(i!==curWeapon)switchWeapon(i);else sfx.select(i);
  }else{
    curWeapon=i;ammo=weaponAmmo[i];
    if(typeof gunModels!=="undefined"&&gunModels&&gunModels.length)showGunModel(i);
    document.querySelectorAll(".wepBtn").forEach(function(b){b.classList.toggle("sel",+b.dataset.wep===i);});
    sfx.select(i);updateHUD();
  }
  syncGunCards();
}
function addFeed(text,color){
  var feed=$("feed");if(!feed)return;
  var el=document.createElement("div");el.className="feedItem";el.textContent=text;
  if(color)el.style.borderLeftColor=color;
  feed.appendChild(el);
  while(feed.children.length>5)feed.removeChild(feed.firstChild);
  setTimeout(function(){if(el.parentNode)el.parentNode.removeChild(el);},5200);
}
function nameSprite(name,colorHex){
  var c=document.createElement("canvas");c.width=320;c.height=72;
  var g=c.getContext("2d");
  g.font="900 38px 'Avenir Next','Segoe UI',sans-serif";g.textAlign="center";
  g.shadowColor="rgba(0,0,0,.9)";g.shadowBlur=8;
  g.fillStyle=colorHex;g.fillText(name,160,46);
  var sp=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(c),transparent:true,depthWrite:false}));
  sp.scale.set(2.6,0.59,1);return sp;
}
function buildAvatar(colorHex){
  var g=new THREE.Group();
  var col=new THREE.Color(colorHex);
  var armor=new THREE.MeshStandardMaterial({color:0x46536b,roughness:0.4,metalness:0.5,emissive:0x111826});
  var dark=new THREE.MeshStandardMaterial({color:0x2e394c,roughness:0.48,metalness:0.45,emissive:0x0d1320});
  var glow=new THREE.MeshBasicMaterial({color:col});
  var torso=new THREE.Mesh(new THREE.CylinderGeometry(0.34,0.26,0.78,8),armor);
  torso.position.y=1.28;g.add(torso);
  var chest=new THREE.Mesh(new THREE.BoxGeometry(0.34,0.2,0.08),glow);
  chest.position.set(0,1.38,0.3);g.add(chest);
  var pack=new THREE.Mesh(new THREE.BoxGeometry(0.4,0.55,0.2),dark);
  pack.position.set(0,1.32,-0.34);g.add(pack);
  var head=new THREE.Mesh(new THREE.SphereGeometry(0.27,20,14),armor);
  head.position.y=1.92;head.scale.set(0.92,1.05,0.98);g.add(head);
  var visor=new THREE.Mesh(new THREE.BoxGeometry(0.38,0.11,0.08),glow);
  visor.position.set(0,1.96,0.23);g.add(visor);
  var crest=new THREE.Mesh(new THREE.BoxGeometry(0.05,0.2,0.4),glow);
  crest.position.set(0,2.2,-0.02);g.add(crest);
  var legs=[],arms=[];
  [-1,1].forEach(function(side){
    var hip=new THREE.Group();hip.position.set(side*0.18,0.92,0);g.add(hip);
    var leg=new THREE.Mesh(new THREE.CylinderGeometry(0.13,0.1,0.86,10),dark);
    leg.position.y=-0.43;hip.add(leg);
    var boot=new THREE.Mesh(new THREE.BoxGeometry(0.2,0.12,0.34),armor);
    boot.position.set(0,-0.88,0.06);hip.add(boot);
    var knee=new THREE.Mesh(new THREE.SphereGeometry(0.13,10,8),glow);
    knee.position.set(0,-0.45,0.1);hip.add(knee);
    legs.push(hip);
    var shoulder=new THREE.Mesh(new THREE.SphereGeometry(0.21,14,10),armor);
    shoulder.position.set(side*0.48,1.58,0);g.add(shoulder);
    var arm=new THREE.Group();arm.position.set(side*0.48,1.56,0);g.add(arm);
    var upper=new THREE.Mesh(new THREE.CylinderGeometry(0.1,0.09,0.62,10),dark);
    upper.position.set(side*-0.06,-0.18,0.24);upper.rotation.x=-1.05;upper.rotation.z=side*0.35;arm.add(upper);
    arms.push(arm);
  });
  var gunMesh=new THREE.Mesh(new THREE.BoxGeometry(0.09,0.14,0.72),dark);
  gunMesh.position.set(0.14,1.34,0.52);g.add(gunMesh);
  var gunGlow=new THREE.Mesh(new THREE.BoxGeometry(0.1,0.04,0.4),glow);
  gunGlow.position.set(0.14,1.43,0.55);g.add(gunGlow);
  var ring=new THREE.Mesh(new THREE.TorusGeometry(0.62,0.035,8,40),glow);
  ring.rotation.x=Math.PI/2;ring.position.y=0.05;g.add(ring);
  var barBg=new THREE.Mesh(new THREE.PlaneGeometry(1.25,0.13),
    new THREE.MeshBasicMaterial({color:0x0a0f1c,transparent:true,opacity:0.72,depthWrite:false}));
  barBg.position.y=2.42;g.add(barBg);
  var barFg=new THREE.Mesh(new THREE.PlaneGeometry(1.19,0.085),
    new THREE.MeshBasicMaterial({color:col,depthWrite:false}));
  barFg.position.set(0,2.42,0.01);g.add(barFg);
  var hit=new THREE.Mesh(new THREE.SphereGeometry(0.92,10,8),new THREE.MeshBasicMaterial({visible:false}));
  hit.position.y=1.25;g.add(hit);
  return {group:g,hit:hit,legs:legs,arms:arms,mats:[armor,dark],barFg:barFg,barBg:barBg,ring:ring};
}
function makeParticipant(cfg,spawnIdx){
  var av=buildAvatar(cfg.color||"#37d5ff");
  var sp=SPAWNS[spawnIdx%SPAWNS.length];
  av.group.position.set(sp[0],0,sp[1]);
  var label=nameSprite(cfg.name+(cfg.isAI?" [AI]":""),cfg.color||"#37d5ff");
  label.position.y=2.78;av.group.add(label);
  scene.add(av.group);
  var p={id:cfg.id,name:cfg.name,team:cfg.team,color:cfg.color||"#37d5ff",
    isAI:!!cfg.isAI,remote:!!cfg.remote,isLocal:!!cfg.isLocal,
    avatar:av,group:av.group,hit:av.hit,hp:100,shield:50,alive:true,
    score:0,kills:0,deaths:0,assists:0,streak:0,respawnT:0,spawnIdx:spawnIdx,
    pos:av.group.position,targetPos:av.group.position.clone(),yaw:Math.atan2(-sp[0],-sp[1]),
    shootCd:rand(0.8,2),strafeDir:Math.random()<0.5?-1:1,phase:rand(0,TAU),
    flash:0,lastDamager:null,lastDamageAt:-99,walkPhase:0,moving:0,lastSeq:0,lastShotAt:0,grenadeReadyAt:0};
  av.hit.userData.participant=p;
  if(p.isLocal)av.group.visible=false;
  participants.push(p);
  return p;
}
function clearParticipants(){
  participants.forEach(function(p){scene.remove(p.group);});
  participants=[];
  if(zoneMesh)zoneMesh.visible=false;
}
function localParticipant(){return participants.filter(function(p){return p.isLocal;})[0]||null;}
function participantHitMeshes(){
  if(gameMode!=="match")return [];
  return participants.filter(function(p){
    return p.alive&&!p.isLocal&&(matchMode==="ffa"||p.team!==myTeam);
  }).map(function(p){return p.hit;});
}
function isEnemyOf(a,b){
  if(!a||!b||a===b)return false;
  if(matchMode==="ffa")return true;
  return a.team!==b.team;
}
function syncLocalRecord(){
  var lp=localParticipant();if(!lp)return;
  lp.hp=hp;lp.shield=shield;lp.score=score;lp.kills=kills;lp.deaths=deaths;lp.assists=assists;
  lp.alive=!localDead;lp.pos.set(playerPos.x,0,playerPos.z);
}
function buildZone(){
  if(zoneMesh)return;
  zoneMesh=new THREE.Group();
  var ring=new THREE.Mesh(new THREE.TorusGeometry(6.5,0.12,10,64),new THREE.MeshBasicMaterial({color:0xffe95e}));
  ring.rotation.x=Math.PI/2;ring.position.y=0.12;zoneMesh.add(ring);
  var disc=new THREE.Mesh(new THREE.CircleGeometry(6.5,48),
    new THREE.MeshBasicMaterial({color:0xffe95e,transparent:true,opacity:0.13,depthWrite:false}));
  disc.rotation.x=-Math.PI/2;disc.position.y=0.06;zoneMesh.add(disc);
  var beam=new THREE.Mesh(new THREE.CylinderGeometry(6.5,6.5,16,48,1,true),
    new THREE.MeshBasicMaterial({color:0xffe95e,transparent:true,opacity:0.05,side:THREE.DoubleSide,depthWrite:false}));
  beam.position.y=8;zoneMesh.add(beam);
  zoneMesh.visible=false;scene.add(zoneMesh);
}
function setupMode(){
  buildZone();
  $("connStatus").style.display=gameMode==="survival"?"none":"block";
  if(gameMode==="match")setupMatch();
  else if(gameMode==="versus")setupVersus();
  else if(gameMode==="marker")setupMarker();
  else{$("connStatus").textContent="";}
}
function setupMatch(){
  teamScores={cyan:0,magenta:0};roundWins={cyan:0,magenta:0};roundNum=1;roundResetT=0;
  matchTimeLeft=matchMode==="elim"?300:180;
  countdownT=3.2;lastCountSec=99;
  var roster;
  if(mp.started&&mp.roster.length){
    roster=mp.roster;
  }else{
    roster=[{id:"local",name:myName,team:myTeam,color:myColor,isLocal:true}];
    var aiCount=5;
    for(var i=0;i<aiCount;i++){
      var team;
      if(matchMode==="ffa")team=i%2?"magenta":"cyan";
      else{
        var cyanN=roster.filter(function(r){return r.team==="cyan";}).length;
        var magN=roster.filter(function(r){return r.team==="magenta";}).length;
        team=cyanN<=magN?"cyan":"magenta";
      }
      roster.push({id:"ai"+i,name:AI_NAMES[i%AI_NAMES.length],team:team,
        color:team==="cyan"?"#37d5ff":"#ff2d7e",isAI:true});
    }
  }
  roster.forEach(function(r,i){makeParticipant(r,i);});
  var lp=localParticipant();
  if(lp){var sp=SPAWNS[lp.spawnIdx%SPAWNS.length];playerPos.set(sp[0],1.6,sp[1]);
    yaw=Math.atan2(sp[0],sp[1]);pitch=0;}
  if(zoneMesh)zoneMesh.visible=(matchMode==="zone");
  $("connStatus").textContent=mp.started?(mp.isHost?"HOST · ":"CONNECTED · ")+participants.length+" PLAYERS":"AI MATCH · 6 COMBATANTS";
  banner(matchMode==="ffa"?"FREE-FOR-ALL":matchMode==="elim"?"ELIMINATION":matchMode==="zone"?"CAPTURE THE ZONE":"TEAM DEATHMATCH",
    mp.started?"Real players + AI fill":"You vs 5 AI opponents");
  updateHUD();
}
function shootParticipant(target,hitP,W){
  var crit=hitP&&hitP.y>1.62;
  var dmg=W.dmg*(crit?1.6:1)*(damageT>0?2:1);
  hits++;
  hitmarker(false);
  if(crit)popup(hitP,"CRIT","#ffe95e",17);
  if(mp.started&&!mp.isHost){
    mpSend({t:"hit",seq:++mp.seq,targetId:target.id,weapon:curWeapon,crit:!!crit});
    return;
  }
  applyDamage(target,dmg,localParticipant(),crit);
  if(mp.started&&mp.isHost)mpBroadcastSnapshot();
}
function applyDamage(target,dmg,attacker,crit){
  if(!target||!target.alive||state!=="playing"||countdownT>0)return;
  if(attacker&&!isEnemyOf(attacker,target))return;
  if(target.isLocal){
    hurtPlayer(dmg,attacker?attacker.pos:null,attacker);
    if(attacker){target.lastDamager=attacker;target.lastDamageAt=timeAlive;}
    return;
  }
  var absorbed=Math.min(target.shield,dmg);
  target.shield-=absorbed;dmg-=absorbed;
  if(absorbed>0&&attacker&&attacker.isLocal)sfx.shieldHit();
  target.hp-=dmg;target.flash=1;
  if(attacker){target.lastDamager=attacker;target.lastDamageAt=timeAlive;}
  burst(new THREE.Vector3(target.pos.x,1.35,target.pos.z),crit?0xffe95e:0xff7a59,crit?16:9,3.6,1);
  if(target.hp<=0)killParticipant(target,attacker);
  else updateParticipantBar(target);
}
function updateParticipantBar(p){
  var frac=clamp((p.hp+p.shield)/150,0,1);
  p.avatar.barFg.scale.x=Math.max(frac,0.001);
  p.avatar.barFg.position.x=-(1-frac)*0.595;
}
function killParticipant(target,attacker){
  target.hp=0;target.alive=false;target.deaths++;target.streak=0;
  target.group.visible=false;
  burst(new THREE.Vector3(target.pos.x,1.3,target.pos.z),0xff2d55,44,6.5,2);
  burst(new THREE.Vector3(target.pos.x,1.3,target.pos.z),0x9df2ff,20,4,1);
  var assistP=(target.lastDamager&&target.lastDamager!==attacker&&timeAlive-target.lastDamageAt<6)?target.lastDamager:null;
  if(assistP){assistP.assists++;assistP.score+=40;if(assistP.isLocal){assists++;score+=40;addFeed("Assist +40","#ffe95e");}}
  if(attacker){
    attacker.kills++;attacker.streak++;attacker.score+=100;
    if(matchMode!=="ffa"&&teamScores[attacker.team]!==undefined&&matchMode!=="zone")teamScores[attacker.team]++;
    if(attacker.isLocal){
      kills=attacker.kills;score=attacker.score;streak=attacker.streak;
      combo++;comboTimer=3;bestCombo=Math.max(bestCombo,combo);
      sfx.kill();hitmarker(true);
      popup(new THREE.Vector3(target.pos.x,2,target.pos.z),"+100","#ffe95e",22);
      if(streak===3||streak===5||streak===8){
        banner(streak+" KILL STREAK",streak>=5?"Unstoppable":"On fire");
        sfx.streak(streak);score+=streak*10;attacker.score=score;
      }
      aiSkill=clamp(aiSkill+0.012,0.2,0.52);
    }
  }
  var line=(attacker?attacker.name+(attacker.isAI?" [AI]":""):"The arena")+" ▸ "+target.name+(target.isAI?" [AI]":"");
  addFeed(line,target.team==="cyan"?"#37d5ff":"#ff2d7e");
  if(mp.started&&mp.isHost)mpBroadcast({t:"feed",text:line});
  if(matchMode==="elim"){checkEliminationEnd();}
  else target.respawnT=3;
  checkMatchScoreLimit();
  updateHUD();
}
function localDeath(attacker){
  deaths++;streak=0;combo=0;localDead=true;
  var lp=localParticipant();
  if(lp){lp.deaths=deaths;lp.alive=false;lp.streak=0;}
  gun.visible=false;
  sfx.over();shake=Math.min(shake+0.7,1);
  haptic([80,40,120]);
  var assistP=(lp&&lp.lastDamager&&lp.lastDamager!==attacker&&timeAlive-lp.lastDamageAt<6)?lp.lastDamager:null;
  if(assistP){assistP.assists++;assistP.score+=40;}
  if(attacker){
    attacker.kills++;attacker.streak++;attacker.score+=100;
    if(matchMode!=="ffa"&&matchMode!=="zone"&&teamScores[attacker.team]!==undefined)teamScores[attacker.team]++;
    addFeed(attacker.name+(attacker.isAI?" [AI]":"")+" ▸ "+myName,"#ff2d55");
    if(mp.started&&mp.isHost)mpBroadcast({t:"feed",text:attacker.name+" ▸ "+myName});
  }
  banner("ELIMINATED",attacker?"By "+attacker.name+(attacker.isAI?" [AI]":""):"");
  aiSkill=clamp(aiSkill-0.02,0.2,0.52);
  if(matchMode==="elim"){respawnT=999;checkEliminationEnd();}
  else respawnT=3;
  checkMatchScoreLimit();
  updateHUD();
}
function respawnParticipant(p){
  var sp=SPAWNS[p.spawnIdx%SPAWNS.length];
  p.hp=100;p.shield=50;p.alive=true;p.lastDamager=null;
  p.pos.set(sp[0],0,sp[1]);p.targetPos.copy(p.pos);
  p.group.visible=!p.isLocal;
  updateParticipantBar(p);
  burst(new THREE.Vector3(sp[0],1.3,sp[1]),0x53e6ff,22,3.5,1.5);
}
function respawnLocal(){
  localDead=false;hp=100;shield=50;
  weaponAmmo=WEAPONS.map(function(w){return w.mag;});ammo=weaponAmmo[curWeapon];reloading=0;
  grenades=Math.max(grenades,1);
  var lp=localParticipant();
  if(lp)respawnParticipant(lp);
  var sp=SPAWNS[(lp?lp.spawnIdx:0)%SPAWNS.length];
  playerPos.set(sp[0],1.6,sp[1]);
  yaw=Math.atan2(sp[0],sp[1]);pitch=0;
  gun.visible=true;
  banner("BACK IN","Go get them");
  updateHUD();
}
function checkEliminationEnd(){
  if(roundResetT>0||state!=="playing")return;
  var alive=participants.filter(function(p){return p.alive;});
  var winnerTeam=null,winner=null;
  if(matchMode==="ffa"){
    if(alive.length<=1){winner=alive[0]||null;winnerTeam=winner?winner.team:null;}
    else return;
  }else{
    var cyanAlive=alive.some(function(p){return p.team==="cyan";});
    var magAlive=alive.some(function(p){return p.team==="magenta";});
    if(cyanAlive&&magAlive)return;
    winnerTeam=cyanAlive?"cyan":(magAlive?"magenta":null);
  }
  if(winnerTeam&&roundWins[winnerTeam]!==undefined)roundWins[winnerTeam]++;
  teamScores.cyan=roundWins.cyan;teamScores.magenta=roundWins.magenta;
  banner(winnerTeam?(winnerTeam.toUpperCase()+" TAKES THE ROUND"):"ROUND DRAW",
    "Rounds  Cyan "+roundWins.cyan+" — "+roundWins.magenta+" Magenta");
  sfx.wave();
  if(roundWins.cyan>=3||roundWins.magenta>=3){endMatch();return;}
  roundResetT=3.5;
}
function resetRound(){
  roundNum++;roundResetT=0;countdownT=2.2;lastCountSec=99;
  participants.forEach(function(p){respawnParticipant(p);});
  hp=100;shield=50;localDead=false;gun.visible=true;
  var lp=localParticipant();
  var sp=SPAWNS[(lp?lp.spawnIdx:0)%SPAWNS.length];
  playerPos.set(sp[0],1.6,sp[1]);yaw=Math.atan2(sp[0],sp[1]);
  banner("ROUND "+roundNum,"First team to 3 rounds");
  updateHUD();
}
function checkMatchScoreLimit(){
  if(state!=="playing"||gameMode!=="match")return;
  if(matchMode==="tdm"&&(teamScores.cyan>=15||teamScores.magenta>=15))endMatch();
  else if(matchMode==="ffa"&&participants.some(function(p){return p.kills>=12;}))endMatch();
  else if(matchMode==="zone"&&(teamScores.cyan>=100||teamScores.magenta>=100))endMatch();
}
function endMatch(){
  if(state!=="playing")return;
  syncLocalRecord();
  var won=false,detail="";
  if(matchMode==="ffa"){
    var sorted=participants.slice().sort(function(a,b){return b.kills-a.kills||b.score-a.score;});
    won=sorted[0]&&sorted[0].isLocal;
    detail=won?"Top of the free-for-all. Champion.":"Winner: "+(sorted[0]?sorted[0].name+(sorted[0].isAI?" [AI]":""):"—")+" with "+(sorted[0]?sorted[0].kills:0)+" eliminations.";
  }else{
    var mine=teamScores[myTeam],theirs=teamScores[myTeam==="cyan"?"magenta":"cyan"];
    won=mine>theirs;
    detail="Final score — Cyan "+teamScores.cyan+" : "+teamScores.magenta+" Magenta."+(mine===theirs?" A dead heat.":"");
  }
  if(mp.started&&mp.isHost)mpBroadcast({t:"matchEnd"});
  gameOver(won);
  $("endKicker").textContent=won?"Victory":"Defeat";
  $("endTitle").innerHTML=won?"VICTORY":"DEFEAT";
  $("endTag").textContent=detail;
  $("stWave").textContent=deaths;
  var lbl=$("stWave").parentNode.querySelector("span");if(lbl)lbl.textContent="Deaths";
  if(won){sfx.wave();burst(new THREE.Vector3(playerPos.x,3,playerPos.z-6),0xffe95e,90,8,3);}
}
function renderLeaderboard(){
  var el=$("leaderboard");if(!el)return;
  if(gameMode!=="match"||!participants.length){el.innerHTML="";return;}
  syncLocalRecord();
  var sorted=participants.slice().sort(function(a,b){return b.score-a.score||b.kills-a.kills;});
  el.innerHTML="<div style='letter-spacing:.3em;font-size:11px;color:#8fd8f2'>FINAL RANKINGS</div>"+
    sorted.map(function(p,i){
      return "<div class='"+(p.isLocal?"me":"")+"'>"+(i+1)+". "+escapeHtml(p.name)+(p.isAI?" [AI]":"")+
        " — "+p.kills+" elim · "+p.deaths+" deaths · "+p.assists+" assists · "+fmt(p.score)+" pts</div>";
    }).join("");
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function toggleLeaderboard(){
  if(gameMode==="versus"&&round){
    round.players.slice().sort((a,b)=>b.k-a.k).forEach(p=>addFeed(p.name+" · "+paints[p.slot][0]+" · "+p.k+" K / "+p.d+" D",paints[p.slot][1]));return;
  }
  if(gameMode!=="match")return;
  syncLocalRecord();
  participants.slice().sort(function(a,b){return b.score-a.score;}).slice(0,6).forEach(function(p,i){
    addFeed((i+1)+". "+p.name+(p.isAI?" [AI]":"")+" · "+p.kills+" elim · "+fmt(p.score),"#ffe95e");
  });
}

/* ---------- AI opponents & participant animation ---------- */
function nearestEnemy(p){
  var best=null,bd=1e9;
  participants.forEach(function(q){
    if(!q.alive||!isEnemyOf(p,q))return;
    var qp=q.isLocal?playerPos:q.pos;
    var d=Math.hypot(qp.x-p.pos.x,qp.z-p.pos.z);
    if(d<bd){bd=d;best=q;}
  });
  return {target:best,dist:bd};
}
function updateParticipants(dt,t){
  var simulateAI=state==="playing"&&countdownT<=0&&!(mp.started&&!mp.isHost);
  participants.forEach(function(p){
    if(p.isLocal)return;
    if(!p.alive){
      if(state==="playing"&&matchMode!=="elim"&&simulateAI){
        p.respawnT-=dt;if(p.respawnT<=0)respawnParticipant(p);
      }
      return;
    }
    // interpolate remote / snapshot positions
    if(p.remote||(mp.started&&!mp.isHost)){
      p.pos.lerp(p.targetPos,Math.min(1,dt*9));
      p.moving=p.pos.distanceTo(p.targetPos)>0.15?1:0;
    }
    if(p.isAI&&simulateAI){
      var found=nearestEnemy(p),target=found.target;
      var goal=null,desired=13;
      if(matchMode==="zone"&&Math.random()<0.999){
        var inZone=Math.hypot(p.pos.x,p.pos.z)<4.5;
        if(!inZone){goal={x:0,z:0};desired=0;}
      }
      if(!goal&&target){
        var tp=target.isLocal?playerPos:target.pos;
        goal={x:tp.x,z:tp.z};
      }
      if(goal){
        var dx=goal.x-p.pos.x,dz=goal.z-p.pos.z,dist=Math.hypot(dx,dz)||0.001;
        var moveX=0,moveZ=0,speed=4.6+Math.min(wave,5)*0.15;
        if(dist>desired+1.5){moveX=dx/dist;moveZ=dz/dist;}
        else if(dist<desired-3&&desired>0){moveX=-dx/dist*0.7;moveZ=-dz/dist*0.7;}
        // strafe weave
        moveX+=(-dz/dist)*p.strafeDir*0.55;moveZ+=(dx/dist)*p.strafeDir*0.55;
        if(Math.random()<dt*0.35)p.strafeDir*=-1;
        var ml=Math.hypot(moveX,moveZ)||1;
        p.pos.x+=moveX/ml*speed*dt;p.pos.z+=moveZ/ml*speed*dt;
        var rr=Math.hypot(p.pos.x,p.pos.z);
        if(rr>35){p.pos.x*=35/rr;p.pos.z*=35/rr;}
        p.moving=1;
        p.yaw=Math.atan2(dx,dz);
      }
      // shooting
      p.shootCd-=dt;
      if(target&&found.dist<40&&p.shootCd<=0){
        p.shootCd=rand(0.75,1.55)/(0.7+aiSkill);
        var tp2=target.isLocal?playerPos:target.pos;
        var from=new THREE.Vector3(p.pos.x,1.42,p.pos.z);
        var hitChance=clamp(aiSkill*(1-found.dist/70)+(target.isLocal?0:0.12),0.05,0.62);
        var willHit=Math.random()<hitChance;
        var to=new THREE.Vector3(tp2.x+rand(-1,1)*(willHit?0.3:2.6),
          willHit?rand(1.15,1.7):rand(0.4,2.6),tp2.z+rand(-1,1)*(willHit?0.3:2.6));
        spawnEnemyShot(from,to,rand(15,19),Math.round(rand(7,12)),
          p.team==="cyan"?0x53e6ff:0xff2d7e,p);
        burst(from,p.team==="cyan"?0x53e6ff:0xff2d7e,6,1.8,0);
      }
    }
    // animation
    p.walkPhase+=dt*(p.moving?9:2);
    var swing=p.moving?Math.sin(p.walkPhase)*0.55:Math.sin(t*1.6+p.phase)*0.05;
    p.avatar.legs[0].rotation.x=swing;p.avatar.legs[1].rotation.x=-swing;
    p.group.position.y=p.moving?Math.abs(Math.sin(p.walkPhase))*0.07:Math.sin(t*2+p.phase)*0.03;
    p.group.rotation.y=p.yaw;
    p.avatar.ring.rotation.z+=dt*1.4;
    p.avatar.barBg.lookAt(camera.position.x,p.group.position.y+2.42,camera.position.z);
    p.avatar.barFg.lookAt(camera.position.x,p.group.position.y+2.42,camera.position.z);
    if(p.flash>0){
      p.flash=Math.max(0,p.flash-dt*7);
      p.avatar.mats.forEach(function(m){m.emissive.setRGB(p.flash*0.85,p.flash*0.22,p.flash*0.22);});
    }
    if(p.shield<50&&timeAlive-p.lastDamageAt>6)p.shield=Math.min(50,p.shield+dt*8);
    updateParticipantBar(p);
  });
  // radar dots for participants are drawn in drawRadar via enemies list; add here visually through feed only
}
/* ---------- pickups ---------- */
var PICKUP_TYPES=[
  {kind:"health",color:0x37ffa8,label:"+40 HULL"},
  {kind:"shield",color:0x53e6ff,label:"SHIELD FULL"},
  {kind:"rapid",color:0xffe95e,label:"RAPID FIRE 10s"},
  {kind:"damage",color:0xff2d7e,label:"DAMAGE ×2 10s"},
  {kind:"grenade",color:0xffb02e,label:"+2 GRENADES"}
];
function spawnPickup(atPos){
  var cfg=PICKUP_TYPES[Math.floor(Math.random()*PICKUP_TYPES.length)];
  var g=new THREE.Group();
  var core=new THREE.Mesh(new THREE.OctahedronGeometry(0.42),
    new THREE.MeshStandardMaterial({color:cfg.color,emissive:cfg.color,emissiveIntensity:0.85,roughness:0.25,metalness:0.4}));
  g.add(core);
  var ring=new THREE.Mesh(new THREE.TorusGeometry(0.72,0.045,8,36),new THREE.MeshBasicMaterial({color:cfg.color}));
  ring.rotation.x=Math.PI/2.4;g.add(ring);
  var glow=new THREE.Sprite(new THREE.SpriteMaterial({map:texSoft,color:cfg.color,transparent:true,opacity:0.75,depthWrite:false,blending:THREE.AdditiveBlending}));
  glow.scale.set(2.6,2.6,1);g.add(glow);
  if(atPos){
    g.position.set(clamp(atPos.x,-32,32),1.5,clamp(atPos.z,-32,32));
  }else{
    var ang=rand(0,TAU),rad=rand(6,24);
    g.position.set(clamp(playerPos.x+Math.sin(ang)*rad,-32,32),1.5,clamp(playerPos.z-Math.cos(ang)*rad,-32,32));
  }
  var hit=new THREE.Mesh(new THREE.SphereGeometry(1.05,10,8),new THREE.MeshBasicMaterial({visible:false}));
  g.add(hit);
  scene.add(g);
  var pk={cfg:cfg,group:g,core:core,ring:ring,hit:hit,life:26,phase:rand(0,TAU)};
  hit.userData.pickup=pk;pickups.push(pk);
}
function pickupHitMeshes(){return pickups.map(function(p){return p.hit;});}
function clearPickups(){pickups.forEach(function(p){scene.remove(p.group);});pickups=[];}
function collectPickup(pk){
  var i=pickups.indexOf(pk);if(i<0)return;
  pickups.splice(i,1);scene.remove(pk.group);
  sfx.pickup();hits++;
  burst(pk.group.position,pk.cfg.color,30,4.5,2);
  popup(pk.group.position,pk.cfg.label,"#7dffc9",19);
  if(pk.cfg.kind==="health")hp=clamp(hp+40,0,100);
  else if(pk.cfg.kind==="shield")shield=50;
  else if(pk.cfg.kind==="rapid")rapidT=10;
  else if(pk.cfg.kind==="damage")damageT=10;
  else if(pk.cfg.kind==="grenade")grenades=Math.min(5,grenades+2);
  var hf=$("healFlash");hf.style.opacity=1;setTimeout(function(){hf.style.opacity=0;},300);
  updateHUD();
}
function updatePickups(dt,t){
  pickupTimer-=dt;
  if(pickupTimer<=0&&state==="playing"&&gameMode!=="marker"){
    pickupTimer=rand(13,20);
    if(pickups.length<3)spawnPickup();
  }
  for(var i=pickups.length-1;i>=0;i--){
    var pk=pickups[i];pk.life-=dt;
    pk.core.rotation.y+=dt*2.6;pk.ring.rotation.z+=dt*1.8;
    pk.group.position.y=1.5+Math.sin(t*2.2+pk.phase)*0.28;
    if(Math.hypot(pk.group.position.x-playerPos.x,pk.group.position.z-playerPos.z)<2.1&&!localDead){
      collectPickup(pk);continue;
    }
    if(pk.life<=0){scene.remove(pk.group);pickups.splice(i,1);}
  }
}
/* ---------- grenades: real arc, bounce, roll, fuse ---------- */
var GRENADE={speed:16.5,gravity:13.5,fuse:2.2,radius:0.14,restitution:0.38};
var grenadeAimHeld=false,trajDots=null,trajRing=null,scorchMarks=[];
var playerVel=new THREE.Vector3(),_lastPlayerPos=null;
function clearProjectiles(){
  projectiles.forEach(function(p){scene.remove(p.mesh);});projectiles=[];
  scorchMarks.forEach(function(m){scene.remove(m.mesh);});scorchMarks=[];
  hideTrajectory();
}
function grenadeThrowState(){
  // Crosshair-centred direction with a fixed, predictable lob.
  raycaster.setFromCamera(aimNDC,camera);
  var dir=raycaster.ray.direction.clone();
  var right=new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
  var pos=new THREE.Vector3(playerPos.x,playerPos.y-0.08,playerPos.z)
    .addScaledVector(right,0.24).addScaledVector(dir,0.55);
  var lob=clamp(2.7-dir.y*2.6,0.5,3.4);
  var vel=dir.multiplyScalar(GRENADE.speed);
  vel.y+=lob;
  vel.addScaledVector(playerVel,0.55);        // inherit some run momentum
  return {pos:pos,vel:vel};
}
function grenadeMesh(){
  var grp=new THREE.Group();
  var bodyMat=new THREE.MeshStandardMaterial({map:polymerTexture(),color:0x5a6648,
    roughness:0.55,metalness:0.45,envMapIntensity:0.6});
  var body=new THREE.Mesh(new THREE.SphereGeometry(0.13,18,14),bodyMat);
  body.scale.set(1,1.18,1);grp.add(body);
  for(var i=0;i<3;i++){ // frag ribs
    var rib=new THREE.Mesh(new THREE.TorusGeometry(0.128,0.012,8,24),bodyMat);
    rib.rotation.x=Math.PI/2;rib.position.y=-0.06+i*0.06;
    rib.scale.setScalar(1-Math.abs(i-1)*0.1);grp.add(rib);
  }
  var fuse=new THREE.Mesh(new THREE.CylinderGeometry(0.035,0.045,0.07,12),
    new THREE.MeshStandardMaterial({color:0x8a929c,roughness:0.35,metalness:0.85,envMapIntensity:0.8}));
  fuse.position.y=0.17;grp.add(fuse);
  var lever=new THREE.Mesh(new THREE.BoxGeometry(0.025,0.16,0.05),
    new THREE.MeshStandardMaterial({color:0x6a727c,roughness:0.4,metalness:0.8}));
  lever.position.set(0.1,0.1,0);lever.rotation.z=0.5;grp.add(lever);
  var pin=new THREE.Mesh(new THREE.TorusGeometry(0.045,0.008,8,18),
    new THREE.MeshStandardMaterial({color:0xc8cfd8,roughness:0.3,metalness:0.9}));
  pin.position.set(-0.08,0.19,0);pin.rotation.y=0.7;grp.add(pin);
  var blink=new THREE.Mesh(new THREE.SphereGeometry(0.028,10,8),
    new THREE.MeshBasicMaterial({color:0xffb02e}));
  blink.position.y=0.215;grp.add(blink);
  var glow=new THREE.Sprite(new THREE.SpriteMaterial({map:texGlowAmber,transparent:true,opacity:0.55,depthWrite:false}));
  glow.scale.set(0.55,0.55,1);grp.add(glow);
  grp.userData={blink:blink,glow:glow};
  return grp;
}
function canThrowGrenade(){
  return state==="playing"&&grenades>0&&grenadeCd<=0&&!localDead&&countdownT<=0&&gameMode!=="versus";
}
function throwGrenade(){
  if(gameMode==="versus"){banner("NO GRENADES IN AR VERSUS","Shoot your friend's colour marker");return;}
  if(!canThrowGrenade())return;
  hideTrajectory();
  grenades--;grenadeCd=0.9;
  var st=grenadeThrowState();
  var mesh=grenadeMesh();
  mesh.position.copy(st.pos);
  scene.add(mesh);
  projectiles.push({mesh:mesh,vel:st.vel,fuse:GRENADE.fuse,mine:true,
    spin:new THREE.Vector3(rand(6,10),rand(-3,3),rand(4,8)),
    beeped:0,resting:false});
  metalClick(3200,0.3,0);                              // pin pull
  mechNoise(0.22,0.16,500,1800,0.03);                  // throw whoosh
  haptic(16);
  gunKick=Math.max(gunKick,0.55);
  updateHUD();
}
/* One physics step; shared by the live grenade and trajectory preview
   so the dots always match the real throw. Returns impact speed. */
function stepGrenade(pos,vel,h){
  var r=GRENADE.radius,impact=0;
  vel.y-=GRENADE.gravity*h;
  var drag=Math.exp(-0.1*h);vel.x*=drag;vel.z*=drag;   // minimal air drag
  pos.addScaledVector(vel,h);
  // ground (arena floor / AR room floor)
  if(pos.y<r){
    pos.y=r;
    if(vel.y<-1.3){                                    // bounce
      impact=-vel.y;
      vel.y=-vel.y*GRENADE.restitution;
      vel.x*=0.76;vel.z*=0.76;                         // ground friction
    }else{                                             // roll and settle
      vel.y=0;
      var sp=Math.hypot(vel.x,vel.z);
      if(sp>0){
        var ns=Math.max(0,sp-6.5*h);
        vel.x*=ns/sp;vel.z*=ns/sp;
      }
    }
  }
  // arena boundary wall
  var rr=Math.hypot(pos.x,pos.z),wall=44;
  if(rr>wall-r){
    var nx=pos.x/rr,nz=pos.z/rr;
    pos.x=nx*(wall-r);pos.z=nz*(wall-r);
    var vn=vel.x*nx+vel.z*nz;
    if(vn>0){impact=Math.max(impact,vn);
      vel.x-=(1+0.45)*vn*nx;vel.z-=(1+0.45)*vn*nz;
      vel.x*=0.88;vel.z*=0.88;}
  }
  // holo pillars (8 around the arena)
  if(!arMode)for(var k=0;k<8;k++){
    var a=(k/8)*TAU+0.39,px=Math.cos(a)*17,pz=Math.sin(a)*17;
    var dx=pos.x-px,dz=pos.z-pz,d2=dx*dx+dz*dz,minD=0.55+r;
    if(d2<minD*minD&&pos.y<9){
      var d=Math.sqrt(d2)||0.001;dx/=d;dz/=d;
      pos.x=px+dx*minD;pos.z=pz+dz*minD;
      var pv=vel.x*dx+vel.z*dz;
      if(pv<0){impact=Math.max(impact,-pv);
        vel.x-=(1+0.45)*pv*dx;vel.z-=(1+0.45)*pv*dz;
        vel.x*=0.88;vel.z*=0.88;}
    }
  }
  return impact;
}
function ensureTrajectory(){
  if(trajDots)return;
  trajDots=[];
  var geo=new THREE.SphereGeometry(0.07,10,8);
  for(var i=0;i<24;i++){
    var m=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color:0xffd27a,
      transparent:true,opacity:0.85,depthWrite:false}));
    m.visible=false;scene.add(m);trajDots.push(m);
  }
  trajRing=new THREE.Mesh(new THREE.TorusGeometry(0.55,0.045,8,32),
    new THREE.MeshBasicMaterial({color:0xffb02e,transparent:true,opacity:0.9,depthWrite:false}));
  trajRing.rotation.x=Math.PI/2;trajRing.visible=false;scene.add(trajRing);
}
function hideTrajectory(){
  grenadeAimHeld=false;
  if(trajDots)trajDots.forEach(function(m){m.visible=false;});
  if(trajRing)trajRing.visible=false;
}
function updateTrajectory(){
  if(!grenadeAimHeld||!canThrowGrenade()){if(trajDots)hideTrajectory();return;}
  ensureTrajectory();
  var st=grenadeThrowState(),pos=st.pos,vel=st.vel;
  var h=0.075,landed=null;
  for(var i=0;i<trajDots.length;i++){
    stepGrenade(pos,vel,h);
    var m=trajDots[i];
    m.position.copy(pos);m.visible=true;
    var sc=1-i*0.022;m.scale.setScalar(Math.max(sc,0.45));
    m.material.opacity=0.9-i*0.028;
    if(!landed&&pos.y<=GRENADE.radius+0.01)landed=pos.clone();
  }
  if(landed){trajRing.position.set(landed.x,0.06,landed.z);trajRing.visible=true;}
  else trajRing.visible=false;
}
function explodeGrenade(pos,attacker,applyLocally){
  sfx.grenade();
  burst(pos,0xffb02e,70,9,4);
  burst(pos,0xff2d55,44,6.5,2.5);
  burst(pos,0xffffff,24,5,2);
  burst(pos,0x8a929c,26,7,6);                          // debris
  var glow=new THREE.Sprite(new THREE.SpriteMaterial({map:texGlowAmber,transparent:true,opacity:0.98,depthWrite:false,blending:THREE.AdditiveBlending}));
  glow.position.copy(pos);glow.scale.set(7,7,1);scene.add(glow);
  shockwave(pos,0xffb02e,6.5);
  puffSmoke(pos,2.4,1.4,true);
  puffSmoke(pos,1.7,1.1,false);
  fadingGlows.push({sprite:glow,life:0.42,max:0.42});
  if(worldMuzzleLight){worldMuzzleLight.position.copy(pos);
    worldMuzzleLight.color.setHex(0xffa04e);worldMuzzleLight.intensity=70;}
  // scorch mark on the ground
  var scorch=new THREE.Mesh(new THREE.CircleGeometry(1.5,24),
    new THREE.MeshBasicMaterial({color:0x05070c,transparent:true,opacity:0.72,depthWrite:false}));
  scorch.rotation.x=-Math.PI/2;scorch.position.set(pos.x,0.045,pos.z);
  scene.add(scorch);scorchMarks.push({mesh:scorch,life:7});
  var distSelf=Math.hypot(pos.x-playerPos.x,pos.z-playerPos.z);
  shake=Math.min(shake+clamp(1.1-distSelf/16,0,0.85),1);
  haptic(distSelf<6?[55,30,75]:[28,20,36]); // explosion, scaled by distance
  if(!applyLocally)return;
  var R=7.5;
  enemies.slice().forEach(function(e){
    var d=e.group.position.distanceTo(pos);
    if(d<R+e.cfg.radius){
      var fall=Math.pow(clamp(1-d/(R+e.cfg.radius),0,1),1.6);
      var dir=e.group.position.clone().sub(pos).normalize();
      e.vel.addScaledVector(dir,4+13*fall);            // knockback
      e.vel.y+=3.5*fall;
      damageEnemy(e,e.group.position,200*fall+8,dir);
    }
  });
  participants.slice().forEach(function(p){
    if(!p.alive||p.isLocal)return;
    if(attacker&&!isEnemyOf(attacker,p))return;
    var d=Math.hypot(p.pos.x-pos.x,p.pos.z-pos.z);
    if(d<R)applyDamage(p,130*Math.pow(1-d/R,1.6)+10,attacker,false);
  });
  if(attacker&&attacker.isLocal&&distSelf<R){
    // blast push + self-damage only when genuinely close
    var push=1.9*(1-distSelf/R);
    if(distSelf>0.05){
      playerPos.x+=(playerPos.x-pos.x)/distSelf*push;
      playerPos.z+=(playerPos.z-pos.z)/distSelf*push;
    }
    if(distSelf<4.5)hurtPlayer(26*(1-distSelf/4.5),pos,null);
  }
}
function updateProjectiles(dt){
  // player velocity for throw inheritance
  if(_lastPlayerPos&&dt>0){
    playerVel.set((playerPos.x-_lastPlayerPos.x)/dt,0,
                  (playerPos.z-_lastPlayerPos.z)/dt);
    if(playerVel.length()>9)playerVel.setLength(9);
  }
  _lastPlayerPos=playerPos.clone();
  updateTrajectory();
  for(var i=scorchMarks.length-1;i>=0;i--){
    var sm=scorchMarks[i];sm.life-=dt;
    if(sm.life<2)sm.mesh.material.opacity=0.72*Math.max(sm.life,0)/2;
    if(sm.life<=0){scene.remove(sm.mesh);scorchMarks.splice(i,1);}
  }
  for(var j=projectiles.length-1;j>=0;j--){
    var pr=projectiles[j];
    pr.fuse-=dt;
    // fuse beeps + blink, faster near detonation
    var beepAt=[1.5,0.9,0.45];
    if(pr.beeped<beepAt.length&&pr.fuse<=beepAt[pr.beeped]){
      pr.beeped++;ping(2093,0.08);
    }
    var blinkRate=pr.fuse<0.5?26:pr.fuse<1.2?14:7;
    var on=Math.sin(performance.now()/1000*blinkRate)>0;
    pr.mesh.userData.blink.material.color.setHex(on?0xff4030:0x571a10);
    pr.mesh.userData.glow.material.opacity=on?0.75:0.18;
    // substepped physics: no tunnelling, no floor jitter
    var steps=Math.min(6,Math.max(1,Math.ceil(dt/0.008))),h=dt/steps;
    var impact=0;
    for(var stp=0;stp<steps;stp++)
      impact=Math.max(impact,stepGrenade(pr.mesh.position,pr.vel,h));
    if(impact>1.6){ // bounce clank, volume by impact
      var vol=clamp(impact/14,0.08,0.4);
      thump(150,70,0.08,vol);metalClick(1900,vol*0.8);
    }
    // tumble in flight, roll on the ground
    var groundSpeed=Math.hypot(pr.vel.x,pr.vel.z);
    if(pr.mesh.position.y<=GRENADE.radius+0.02&&Math.abs(pr.vel.y)<0.1&&groundSpeed>0.2){
      var axis=new THREE.Vector3(pr.vel.z,0,-pr.vel.x).normalize();
      pr.mesh.rotateOnWorldAxis(axis,groundSpeed/GRENADE.radius*dt);
    }else{
      pr.mesh.rotation.x+=pr.spin.x*dt;
      pr.mesh.rotation.y+=pr.spin.y*dt;
      pr.mesh.rotation.z+=pr.spin.z*dt;
    }
    if(pr.fuse<=0){
      var pos=pr.mesh.position.clone();
      scene.remove(pr.mesh);projectiles.splice(j,1);
      if(gameMode==="marker"){
        explodeGrenade(pos,null,false);
        if(markerConf>=0.5&&aimInMarker())markerHit(90);
      }else if(mp.started&&!mp.isHost){
        explodeGrenade(pos,null,false);
        mpSend({t:"grenade",seq:++mp.seq,x:pos.x,z:pos.z});
      }else{
        explodeGrenade(pos,localParticipant()||{isLocal:true,team:myTeam},true);
        if(mp.started&&mp.isHost)mpBroadcastSnapshot();
      }
    }
  }
}
/* ---------- movement / joystick ---------- */
var joyVec={x:0,y:0};
var stepT=0;
function updateMovement(dt){
  var movingNow=(Math.abs(joyVec.x)+Math.abs(joyVec.y)>0.25)||keys.KeyW||keys.KeyA||keys.KeyS||keys.KeyD;
  if(movingNow&&state==="playing"&&!localDead){
    stepT-=dt;
    if(stepT<=0){stepT=0.36;sfx.step(Math.abs(joyVec.y)>0.85);}
  }else stepT=0.1;
  if(localDead||countdownT>0||gameMode==="marker")return;
  var f=0,r=0;
  if(keys.KeyW)f+=1;if(keys.KeyS)f-=1;
  if(keys.KeyD)r+=1;if(keys.KeyA)r-=1;
  f+=-joyVec.y;r+=joyVec.x;
  var len=Math.hypot(f,r);if(len<0.08)return;
  f/=Math.max(len,1);r/=Math.max(len,1);
  var heading=currentYaw();
  var sin=Math.sin(heading),cos=Math.cos(heading);
  // forward vector for heading: (sin, -cos); right: (cos, sin)
  playerPos.x+=(sin*f+cos*r)*7.2*dt;
  playerPos.z+=(-cos*f+sin*r)*7.2*dt;
  var bound=gameMode==="match"?35:22;
  var rr=Math.hypot(playerPos.x,playerPos.z);
  if(rr>bound){playerPos.x*=bound/rr;playerPos.z*=bound/rr;}
}
/* ---------- zone & match timer ---------- */
function updateMatchLogic(dt){
  if(gameMode!=="match")return;
  if(countdownT>0){
    countdownT-=dt;
    var sec=Math.ceil(countdownT);
    if(sec!==lastCountSec&&sec>=1){lastCountSec=sec;banner(String(sec),"Get ready");sfx.count(false);}
    if(countdownT<=0){banner("GO!","");sfx.count(true);}
    return;
  }
  if(roundResetT>0){
    roundResetT-=dt;
    if(roundResetT<=0)resetRound();
    return;
  }
  matchTimeLeft-=dt;
  var secLeft=Math.ceil(matchTimeLeft);
  if(secLeft<=10&&secLeft>=1&&secLeft!==lastCountSec){lastCountSec=secLeft;sfx.count(false);}
  if(matchTimeLeft<=0){matchTimeLeft=0;endMatch();return;}
  if(localDead&&matchMode!=="elim"){
    respawnT-=dt;
    if(respawnT<=0&&!(mp.started&&!mp.isHost))respawnLocal();
    else if(respawnT<=0&&mp.started&&!mp.isHost)respawnLocal();
  }
  if(matchMode==="zone"&&(!mp.started||mp.isHost)){
    zoneTick-=dt;
    if(zoneTick<=0){
      zoneTick=1;
      var cyan=0,mag=0;
      participants.forEach(function(p){
        if(!p.alive)return;
        var px=p.isLocal?playerPos.x:p.pos.x,pz=p.isLocal?playerPos.z:p.pos.z;
        if(Math.hypot(px,pz)<6.5){if(p.team==="cyan")cyan++;else if(p.team==="magenta")mag++;}
      });
      if(cyan>mag)teamScores.cyan+=2;
      else if(mag>cyan)teamScores.magenta+=2;
      if(cyan||mag)updateHUD();
      checkMatchScoreLimit();
    }
    if(zoneMesh)zoneMesh.rotation.y+=dt*0.25;
  }
  if(Math.floor(timeAlive*4)!==Math.floor((timeAlive-dt)*4))updateHUD();
  syncLocalRecord();
}
/* ---------- graphics quality ---------- */
var qualityMode="auto",fpsEMA=60,qualityTimer=0,pixelScale=1;
function applyQuality(){
  var base=Math.min(window.devicePixelRatio||1,gameMode==="versus"?1.25:window.innerWidth<700?1.8:2);
  renderer.setPixelRatio(base*pixelScale);
  renderer.setSize(window.innerWidth,window.innerHeight);
}
function updateQuality(dt){
  if(dt>0)fpsEMA=fpsEMA*0.96+Math.min(120,1/Math.max(dt,0.001))*0.04;
  if(gameMode==="versus"&&round.lite)return;
  if(qualityMode!=="auto")return;
  qualityTimer-=dt;
  if(qualityTimer>0)return;
  qualityTimer=3;
  if(fpsEMA<42&&pixelScale>0.55){pixelScale=Math.max(0.55,pixelScale-0.2);applyQuality();}
  else if(fpsEMA>57&&pixelScale<1){pixelScale=Math.min(1,pixelScale+0.15);applyQuality();}
}
/* ---------- expansion tick ---------- */
function updateExpansion(dt,t){
  updateMovement(dt);
  updateMatchLogic(dt);
  updatePickups(dt,t);
  updateProjectiles(dt);
  updateQuality(dt);
  if(grenadeCd>0)grenadeCd-=dt;
  if(rapidT>0)rapidT-=dt;
  if(damageT>0)damageT-=dt;
  if(gameMode==="marker")updateMarker(dt);
  
  mpTick(dt);
}

/* ---------- AR marker duel (on-device colour-marker detection) ---------- */
var MARKER_PRESETS=[
  {name:"MAGENTA",rgb:[235,40,150]},
  {name:"CYAN",rgb:[30,200,235]},
  {name:"ORANGE",rgb:[245,130,25]},
  {name:"LIME",rgb:[140,235,40]}
];
var markerPreset=0,markerRGB=MARKER_PRESETS[0].rgb.slice();
var markerTargetHp=300,markerStatus="Find the marker",markerConf=0,markerBoxPx=null,markerScanT=0,markerRejectT=0;
var markerArea=0,markerLight=1;
var markerCanvas=null,markerCtx=null;
var poseModel=null,poseReady=false,poseBusy=false,poseLandmarks=null,poseAt=0,bodyBoxPx=null,poseFailed=false;
function loadPoseModel(){
  // Fully on-device marker detection: nothing is downloaded, no external model.
  poseFailed=true;poseReady=false;
}
function setupMarker(){
  loadPoseModel();
  markerTargetHp=300;matchTimeLeft=90;markerConf=0;markerBoxPx=null;
  markerStatus="Point camera at partner's "+MARKER_PRESETS[markerPreset].name+" marker";
  $("connStatus").textContent="AR MARKER · ON-DEVICE DETECTION";
  countdownT=0;
  banner("MARKER DUEL","Hits count only on the detected marker");
  updateHUD();
}
function stopMarker(){
  markerConf=0;markerBoxPx=null;
  var b=$("markerBox");if(b)b.style.display="none";
  var g=$("versusGuide");if(g)g.style.display="none";
}
function markerShoot(W){
  if(markerConf>=0.5&&aimInMarker()){
    markerHit(W.dmg*W.pellets*(damageT>0?2:1));
  }else{
    if(timeAlive-markerRejectT>1.2){
      markerRejectT=timeAlive;
      addFeed(markerConf<0.5?"Shot rejected — no confident marker":"Shot rejected — crosshair off marker","#ffb02e");
      metalClick(900,0.22);tone(300,195,0.11,"triangle",0.08);
    }
  }
}
function markerHit(dmg){
  hits++;markerTargetHp-=dmg;score+=Math.round(dmg);
  combo++;comboTimer=3;bestCombo=Math.max(bestCombo,combo);
  sfx.hit();hitmarker(markerTargetHp<=0);
  haptic(markerTargetHp<=0?[20,30,40]:16); // marker hit / kill confirm
  var aimPx={x:(aimNDC.x*0.5+0.5)*window.innerWidth,y:(-aimNDC.y*0.5+0.5)*window.innerHeight};
  var el=document.createElement("div");el.className="popup";el.textContent="HIT +"+Math.round(dmg);
  el.style.left=aimPx.x+"px";el.style.top=aimPx.y+"px";el.style.fontSize="19px";
  document.body.appendChild(el);setTimeout(function(){el.remove();},920);
  if(markerTargetHp<=0){
    markerTargetHp=0;score+=500;sfx.kill();
    gameOver(true);
    $("endKicker").textContent="Marker duel won";
    $("endTitle").innerHTML="TARGET <em>DOWN</em>";
    $("endTag").textContent="Clean, confident hits only — every rejected shot was the detector doing its job.";
    stopMarker();
  }
  updateHUD();
}
function aimInMarker(){
  if(!markerBoxPx)return false;
  var ax=(aimNDC.x*0.5+0.5)*window.innerWidth,ay=(-aimNDC.y*0.5+0.5)*window.innerHeight;
  if(bodyBoxPx){
    return ax>=bodyBoxPx.x&&ax<=bodyBoxPx.x+bodyBoxPx.w&&ay>=bodyBoxPx.y&&ay<=bodyBoxPx.y+bodyBoxPx.h;
  }
  var b=markerBoxPx;
  // body region: expand around the chest marker
  var x0=b.x-b.w*0.75,x1=b.x+b.w*1.75,y0=b.y-b.h*0.7,y1=b.y+b.h*2.6;
  return ax>=x0&&ax<=x1&&ay>=y0&&ay<=y1;
}
function updateMarker(dt){
  matchTimeLeft-=dt;
  if(matchTimeLeft<=0&&state==="playing"){
    matchTimeLeft=0;gameOver(false);
    $("endKicker").textContent="Time up";
    $("endTag").textContent="The marker target survived with "+Math.ceil(markerTargetHp)+" hull. Brighter marker, better light, steadier aim.";
    stopMarker();return;
  }
  markerScanT-=dt;
  if(markerScanT>0)return;
  markerScanT=0.12;
  if(poseReady&&poseModel&&!poseBusy){
    var v=$("cam");
    if(v&&v.readyState>=2){
      poseBusy=true;
      try{
        var pr=poseModel.send({image:v});
        if(pr&&pr.catch)pr.catch(function(){poseBusy=false;});
      }catch(e){poseBusy=false;}
    }
  }
  scanMarkerFrame();
  if(Math.floor(timeAlive*2)!==Math.floor((timeAlive-dt)*2))updateHUD();
}
function scanMarkerFrame(){
  var video=$("cam");
  if(!video||video.readyState<2||!video.videoWidth){markerConf=0;markerStatus="Camera warming up…";return;}
  if(!markerCanvas){
    markerCanvas=document.createElement("canvas");markerCanvas.width=128;markerCanvas.height=96;
    markerCtx=markerCanvas.getContext("2d",{willReadFrequently:true});
  }
  var W=128,H=96;
  markerCtx.drawImage(video,0,0,W,H);
  var data;
  try{data=markerCtx.getImageData(0,0,W,H).data;}catch(e){markerConf=0;return;}
  var tr=markerRGB[0],tg=markerRGB[1],tb=markerRGB[2];
  var tSum=tr+tg+tb||1,tnr=tr/tSum,tng=tg/tSum,tnb=tb/tSum;
  var count=0,minX=W,minY=H,maxX=-1,maxY=-1,sumX=0,sumY=0,lightSum=0;
  for(var y=0;y<H;y++){
    for(var x=0;x<W;x++){
      var i=(y*W+x)*4,r=data[i],g=data[i+1],b=data[i+2];
      if((x&3)===0&&(y&3)===0)lightSum+=(r+g+b)/3;
      var mx=Math.max(r,g,b),mn=Math.min(r,g,b);
      if(mx<70||mx-mn<45)continue; // need bright + saturated
      var sum=r+g+b||1;
      var dr=r/sum-tnr,dg=g/sum-tng,db=b/sum-tnb;
      if(dr*dr+dg*dg+db*db<0.012){
        count++;sumX+=x;sumY+=y;
        if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;
      }
    }
  }
  markerLight=clamp((lightSum/((W/4)*(H/4)))/160,0,1);
  markerArea=count/(W*H);
  var box=$("markerBox");
  if(count<36||maxX<0){
    markerConf=0;markerBoxPx=null;box.style.display="none";
    markerStatus="No confident marker — rejected";
    return;
  }
  var bw=maxX-minX+1,bh=maxY-minY+1;
  var density=count/(bw*bh);
  var areaFrac=count/(W*H);
  markerConf=clamp(Math.min(areaFrac/0.012,1)*0.6+clamp(density/0.55,0,1)*0.4,0,1);
  if(density<0.16)markerConf*=0.45; // scattered colour noise, not a marker
  // map frame coords to screen (video is object-fit: cover)
  var vw=video.videoWidth,vh=video.videoHeight,sw=window.innerWidth,sh=window.innerHeight;
  var scale=Math.max(sw/vw,sh/vh),dw=vw*scale,dh=vh*scale,ox=(sw-dw)/2,oy=(sh-dh)/2;
  markerBoxPx={x:ox+(minX/W)*dw,y:oy+(minY/H)*dh,w:(bw/W)*dw,h:(bh/H)*dh};
  // body-region gate: marker must sit on a detected person
  bodyBoxPx=null;
  if(poseLandmarks&&performance.now()-poseAt<900){
    var lx0=1,ly0=1,lx1=0,ly1=0,ln=0;
    poseLandmarks.forEach(function(lm){
      if(lm.visibility!==undefined&&lm.visibility<0.45)return;
      lx0=Math.min(lx0,lm.x);ly0=Math.min(ly0,lm.y);
      lx1=Math.max(lx1,lm.x);ly1=Math.max(ly1,lm.y);ln++;
    });
    if(ln>=8&&lx1>lx0&&ly1>ly0){
      bodyBoxPx={x:ox+lx0*dw,y:oy+ly0*dh,w:(lx1-lx0)*dw,h:(ly1-ly0)*dh};
      var mcx=markerBoxPx.x+markerBoxPx.w/2,mcy=markerBoxPx.y+markerBoxPx.h/2;
      var onBody=mcx>=bodyBoxPx.x-bodyBoxPx.w*0.15&&mcx<=bodyBoxPx.x+bodyBoxPx.w*1.15&&
                 mcy>=bodyBoxPx.y-bodyBoxPx.h*0.1&&mcy<=bodyBoxPx.y+bodyBoxPx.h*1.1;
      if(!onBody){
        markerConf*=0.3;
        markerStatus="Marker not on a detected participant — rejected";
      }
    }
  }
  if(markerConf>=0.5){
    box.style.display="block";
    box.style.left=markerBoxPx.x+"px";box.style.top=markerBoxPx.y+"px";
    box.style.width=markerBoxPx.w+"px";box.style.height=markerBoxPx.h+"px";
    {
      $("markerHp").style.display="none";
      $("markerLabel").textContent="PARTICIPANT MARKER "+Math.round(markerConf*100)+"%";
      markerStatus="Marker locked (on-device marker-region mode) · "+Math.round(markerConf*100)+"% confidence";
    }
  }else{
    box.style.display="none";
    markerStatus="Marker uncertain ("+Math.round(markerConf*100)+"%) — hits rejected";
  }
}
function calibrateMarkerColour(){
  if(gameMode==="versus"){banner("Calibration",calibrateLive());return}
  var video=$("cam");
  if(!video||video.readyState<2){banner("NO CAMERA","Start AR Marker Duel first");return;}
  if(!markerCanvas){
    markerCanvas=document.createElement("canvas");markerCanvas.width=128;markerCanvas.height=96;
    markerCtx=markerCanvas.getContext("2d",{willReadFrequently:true});
  }
  markerCtx.drawImage(video,0,0,128,96);
  var data=markerCtx.getImageData(44,33,40,30).data;
  var r=0,g=0,b=0,n=0;
  for(var i=0;i<data.length;i+=4){
    var mx=Math.max(data[i],data[i+1],data[i+2]),mn=Math.min(data[i],data[i+1],data[i+2]);
    if(mx-mn<35)continue;
    r+=data[i];g+=data[i+1];b+=data[i+2];n++;
  }
  if(n<40){banner("TOO DULL","Centre a bright marker and retry");return;}
  markerRGB=[Math.round(r/n),Math.round(g/n),Math.round(b/n)];
  banner("MARKER CALIBRATED","Sampled RGB "+markerRGB.join(", "));
  addFeed("Marker colour sampled on-device","#37ffa8");
}

// One pass per new camera frame. Each opponent wears a distinct marker.
// Find connected regions separately so two distant patches never form one hit box.
const paints=[
 ["Cyan","#26dcff"],["Rose","#ff2985"],["Lime","#84f521"],["Amber","#ff8d17"],
 ["Violet","#913dff"],["Green","#0cee81"],["Blue","#2648ff"],["Red","#fa2020"]
];
const SW=128, SH=96, N=SW*SH, mask=new Uint8Array(N), fifo=new Uint16Array(N);
const lut=new Uint8Array(32768), targets=Array(8), tracks=Array(8), tuned=[];
let lutKey="", locks=[], lastScan=-Infinity, lastVideo=-1, scanDue=0, scanCost=1, zoom=1;
let lastGuide=0, actualInterval=50, scanCount=0;
function chroma(r,g,b){const s=r+g+b||1;return [r/s,g/s,b/s]}
function palette(players){
  let key=0;
  targets.fill(null);
  for(const p of players){targets[p.slot]=p;key|=1<<p.slot}
  // Include friendly and own colours when resolving nearest hues.
  if(lutKey===key)return;
  lutKey=key;
  const rgb=paints.map((p,k)=>{
    const c=parseInt(p[1].slice(1),16);
    return tuned[k]||chroma(c>>16,(c>>8)&255,c&255);
  });
  for(let i=0;i<32768;i++){
    const r=(i>>10)*8+4,g=((i>>5)&31)*8+4,b=(i&31)*8+4;
    const mx=Math.max(r,g,b), delta=mx-Math.min(r,g,b);
    lut[i]=0;
    if(mx<52||delta<Math.max(28,mx*.36))continue;
    const s=r+g+b;
    let min=.018,best=-1;
    for(let j=0;j<8;j++){
      const c=rgb[j],d=(r/s-c[0])**2+(g/s-c[1])**2+(b/s-c[2])**2;
      if(d<min){min=d;best=j}
    }
    if(best>=0&&targets[best])lut[i]=best+1;
  }
}
function projectBox(v,x,y,w,h){
  const scale=Math.max(innerWidth/v.videoWidth,innerHeight/v.videoHeight)*zoom;
  const dw=v.videoWidth*scale,dh=v.videoHeight*scale;
  return {x:innerWidth/2+(x-.5)*dw,y:innerHeight/2+(y-.5)*dh,w:w*dw,h:h*dh};
}
function ensureScanner(){
  if(!markerCanvas){
    markerCanvas=document.createElement("canvas");markerCanvas.width=SW;markerCanvas.height=SH;
    markerCtx=markerCanvas.getContext("2d",{willReadFrequently:true});
  }
}
function scanColours(v,players){
  ensureScanner();palette(players);
  markerCtx.drawImage(v,0,0,SW,SH);
  const pixels=markerCtx.getImageData(0,0,SW,SH).data;
  let light=0;
  for(let n=0,i=0;n<N;n++,i+=4){
    if(!(n&15))light+=pixels[i+1];
    mask[n]=lut[((pixels[i]&248)<<7)|((pixels[i+1]&248)<<2)|(pixels[i+2]>>3)];
  }
  markerLight=light/(N/16*155);
  const best=Array(8),now=performance.now();
  for(let i=0;i<N;i++){
    const c=mask[i];if(!c)continue;
    let size=1,x0=SW,x1=0,y0=SH,y1=0;
    fifo[0]=i;mask[i]=0;
    for(let j=0;j<size;j++){
      const k=fifo[j],x=k&127,y=k>>7;
      if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
      if(x&&mask[k-1]===c){mask[k-1]=0;fifo[size++]=k-1}
      if(x<127&&mask[k+1]===c){mask[k+1]=0;fifo[size++]=k+1}
      if(mask[k-SW]===c){mask[k-SW]=0;fifo[size++]=k-SW}
      if(mask[k+SW]===c){mask[k+SW]=0;fifo[size++]=k+SW}
    }
    const w=x1-x0+1,h=y1-y0+1,fill=size/(w*h);
    if(size<32||size>N*.52||w<4||h<4||fill<.32||w>h*5||h>w*5)continue;
    const prev=tracks[c-1], b=projectBox(v,x0/SW,y0/SH,w/SW,h/SH);
    if(b.x+b.w<0||b.y+b.h<0||b.x>innerWidth||b.y>innerHeight)continue;
    const near=prev&&now-prev.at<190&&Math.abs(b.x-prev.b.x)<b.w&&Math.abs(b.y-prev.b.y)<b.h;
    const rank=Math.min(size,400)*fill*(near?1.55:1);
    if(best[c-1]&&best[c-1].rank>=rank)continue;
    const conf=Math.min(1,.25+Math.min(.42,size/230)+.36*fill+(near?.08:0));
    if(conf>=.5)best[c-1]={p:targets[c-1],b,rank,conf,area:size/N,at:now};
  }
  locks=best.filter(Boolean);for(const o of locks)tracks[o.p.slot]=o;
  lastScan=now;scanCount++;
}
function aimed(strict){
  const x=innerWidth*(aimNDC.x+1)/2,y=innerHeight*(1-aimNDC.y)/2;
  let pick=null,dist=Infinity;
  for(const o of locks){
    if(o.p.dead||o.p.offline)continue;
    const b=o.b,dx=Math.abs((x-b.x)/b.w-.5),dy=Math.abs((y-b.y)/b.h-.5);
    const core=dx<=.5&&dy<=.5;
    if(strict&&!core&&(o.pose||dx>1.25||dy>1.55))continue;
    const d=dx*dx+dy*dy+(core?0:4);
    if(d<dist){dist=d;pick=o;o.crit=core&&!o.pose}
  }
  return pick;
}
function clearLock(){
  locks=[];lastScan=-Infinity;markerConf=0;markerBoxPx=null;
  $("markerBox").style.display="none";$("cross").classList.remove("lock");
}
function drawLock(){
  const on=aimed(true),o=on||aimed(false);
  if(!o){clearLock();return}
  const b=o.b,p=o.p,box=$("markerBox");
  markerConf=o.conf;markerBoxPx=b;
  Object.assign(box.style,{display:"block",left:b.x+"px",top:b.y+"px",width:b.w+"px",height:b.h+"px",borderColor:on?"#b6ff36":paints[p.slot][1]});
  $("markerHp").style.display="block";
  $("markerHpFill").style.width=(p.hp+p.shield)/1.5+"%";
  const label=p.name+" · "+Math.ceil(p.hp)+" HP";
  if($("markerLabel").textContent!==label)$("markerLabel").textContent=label;
  $("cross").classList.toggle("lock",!!on);
}
function calibrateLive(){
  const v=$("cam");
  if(camState!=="live"||v.readyState<2)return "Enable the camera first.";
  ensureScanner();markerCtx.drawImage(v,0,0,SW,SH);
  const d=markerCtx.getImageData(57,41,14,14).data;
  let r=0,g=0,b=0,n=0;
  for(let i=0;i<d.length;i+=4){
    if(Math.max(d[i],d[i+1],d[i+2])-Math.min(d[i],d[i+1],d[i+2])<40)continue;
    r+=d[i];g+=d[i+1];b+=d[i+2];n++;
  }
  if(n<30)return "Centre a bright patch in the brackets and try again.";
  const slot=+$("calSlot").value,c=chroma(r,g,b);
  if($("calSlot").value===""||!Number.isInteger(slot)||!paints[slot])return "Choose a friend’s colour first.";
  let best=Infinity,nearest=-1;
  paints.forEach((p,k)=>{const a=parseInt(p[1].slice(1),16),ref=chroma(a>>16,(a>>8)&255,a&255);
    const delta=ref.reduce((sum,val,j)=>sum+(val-c[j])**2,0);
    if(delta<best){nearest=k;best=delta}
  });
  if(nearest!==slot||best>.055)return "Expected "+paints[slot][0]+". Check your selection and lighting.";
  tuned[slot]=c;lutKey="";return paints[slot][0]+" calibrated for this room.";
}
// Optional worker. Never queue more than one frame or fall back to main-thread inference.
let worker=null,modelOK=false,busy=false,watchdog=0,job=0,modelTime=0,slow=0;
function stopPose(reason){
  if(worker)worker.terminate();worker=null;modelOK=false;busy=false;clearTimeout(watchdog);job++;
  $("bodyMode").checked=false;$("modelStatus").textContent=reason||"Optional model download · 1v1 only";
  clearLock();
}
function startPose(){
  if(!window.Worker||!window.OffscreenCanvas||!window.createImageBitmap)return stopPose("Unsupported here. Use colour markers.");
  $("modelStatus").textContent="Loading on-device detection… Keep your colours handy.";
  const fail=()=>round&&round.body&&!round.ended?fallbackBody():stopPose("Body tracking unavailable. Use colour markers.");
  try{
    const w=worker=new Worker("pose-worker.js");
    watchdog=setTimeout(fail,30000);
    w.onerror=e=>{e.preventDefault();if(worker===w)fail()};
    w.onmessage=({data:m})=>{
      if(worker!==w)return;
      clearTimeout(watchdog);
      if(m.fail)return fail();
      if(m.ready){modelOK=true;$("modelStatus").textContent="Ready · keep only your friend in view.";return}
      busy=false;
      const now=performance.now();
      if(m.id!==job||gameMode!=="versus"||!round||!round.body)return;
      if(now-modelTime>215){clearLock();if(++slow>=5)fallbackBody();return}
      slow=0;
      const p=enemiesAR()[0];
      if(!p||!m.box){clearLock();return}
      const b=projectBox($("cam"),...m.box);
      locks=[{p,b,conf:1,area:.018,at:modelTime,pose:true}];lastScan=modelTime;drawLock();
    };
  }catch(e){fail()}
}
function poseFrame(v,now){
  if(busy||!modelOK||now-modelTime<95)return;
  busy=true;modelTime=now;
  const w=worker,id=++job;
  watchdog=setTimeout(fallbackBody,2500);
  createImageBitmap(v,{resizeWidth:320,resizeHeight:Math.round(320*v.videoHeight/v.videoWidth),resizeQuality:"low"}).then(frame=>{
    if(w!==worker||id!==job){frame.close();return}
    w.postMessage({frame,id},[frame]);
  }).catch(()=>{if(w===worker)fallbackBody()});
}
/* AR Versus. The host resolves the round and distributes state over existing
   reliable data channels. Colour samples and video stay local. */
var roomKind="versus";
const rules={auto:"Duel / Free-for-all",teams:"Squads",last:"Last standing",infection:"Infection"};
let round=null, selectedRule="auto", previewing=false, snapAt=0, nextPing=0, lag=0;
let resumeKey="",retries=0,waiting=false,linkTimer=0,finishTimer=0;
const reconnectKeys=new Map();
const me=()=>round&&round.players.find(p=>p.id===mp.myId);
function foes(p,q){return p.id!==q.id&&(!["teams","infection"].includes(round.rule)||p.side!==q.side)}
function enemiesAR(){const self=me();return round.players.filter(p=>foes(self,p)&&!p.dead&&!p.offline)}
function teamColourCss(t){return t==="cyan"?"#37d5ff":"#ff2d7e"}
function inSetup(){return !$("versusSetup").classList.contains("hidden")}
function slotOf(r){return Number.isInteger(r.slot)?r.slot:mp.roster.indexOf(r)}
function mySlot(){return slotOf(mp.roster.find(r=>r.id===mp.myId)||{slot:0})}
function setText(id,s){const el=$(id);if(el.textContent!==s)el.textContent=s}
function sendLobby(){
  mpBroadcast({t:"roster",roster:mp.roster,rule:selectedRule});
  refreshVersusSetup();renderRoster();
}
function resetAR(){
  clearTimeout(linkTimer);clearTimeout(finishTimer);retries=0;waiting=false;resumeKey="";
  round=null;mp.roster=[];reconnectKeys.clear();tuned.length=0;lutKey="";tracks.fill(null);
  stopPose();$("hostCodePanel").classList.remove("show");$("roomQR").replaceChildren();
  $("roster").replaceChildren();$("startMatchBtn").style.display="none";shortCode="";
}
function refreshVersusSetup(){
  if(!inSetup())return;
  const roster=mp.roster, mine=mySlot(), other=roster.filter(p=>p.id!==mp.myId);
  $("calSlot").parentNode.hidden=!other.length;
  const ready=roster.filter(p=>p.ready).length, host=mp.isHost;
  setText("vCode",shortCode||"Direct");
  setText("myColourName",paints[mine][0]);
  $("myColourSw").style.background=paints[mine][1];
  $("versusCardBtn").style.setProperty("--ink",paints[mine][1]);
  $("arRules").disabled=!host;$("arRules").value=selectedRule;
  const desc={auto:roster.length>2?"Every other colour is a rival. Most eliminations wins.":"Most eliminations wins in three minutes.",
    teams:"Alternate slots form two squads. Highest team total wins.",
    last:"One life. Survive until only one player remains.",
    infection:"The host starts infected. Tagged survivors switch sides. Survive three minutes."};
  setText("vRulesText",desc[selectedRule]);
  $("vRoster").replaceChildren();
  const prev=$("calSlot").value;
  $("calSlot").replaceChildren();
  roster.forEach((r,i)=>{
    const el=document.createElement("span"),s=slotOf(r);
    el.style.setProperty("--ink",paints[s][1]);
    el.textContent=(selectedRule==="teams"?(i%2?"B · ":"A · "):"")+(r.id===mp.myId?"You":r.name)+" / "+paints[s][0]+(r.ready?" ✓":"");
    $("vRoster").append(el);
    if(r.id!==mp.myId)$("calSlot").add(new Option(paints[s][0],s));
  });
  if([...$("calSlot").options].some(o=>o.value===prev))$("calSlot").value=prev;
  if(other.length!==1&&worker)stopPose();
  $("bodyChoice").hidden=other.length!==1;
  $("versusStartLabel").textContent=!roster.length?"Back to multiplayer":host?"Start round  →":roster.find(r=>r.id===mp.myId)?.ready?"Ready ✓":"I’m ready";
  setText("versusStatus",!other.length?"Create or join a room first.":camState!=="live"?"Enable your camera to get ready.":host?
    (ready+"/"+roster.length+" ready · "+(ready===roster.length?"Start when everyone is in position.":"Waiting for players…")):
    (ready+"/"+roster.length+" ready · The host starts the match."));
  if($("miniCam").srcObject!==camStream)$("miniCam").srcObject=camStream||null;
  if(camStream)$("miniCam").play().catch(()=>{});
}
function openVersusSetup(){
  readIdentity();$("versusSetup").classList.remove("hidden");
  if(!previewing){previewing=true;requestAnimationFrame(previewTick)}
  refreshVersusSetup();updateGyroUI();
}
function closeVersusSetup(){
  $("versusSetup").classList.add("hidden");$("miniCam").srcObject=null;
}
function previewTick(){
  if(!inSetup()){previewing=false;return}
  requestAnimationFrame(previewTick);
  const now=performance.now(),v=$("cam");
  if(now<scanDue||camState!=="live"||v.readyState<2)return;
  scanDue=now+140;
  const others=mp.roster.filter(p=>p.id!==mp.myId);
  scanColours(v,others);
  setText("previewLock",locks.length?locks.map(o=>paints[o.p.slot][0]).join(" + ")+" in view":markerLight<.2?"Add more light":"Centre a colour");
}
function showColourCard(){
  audioInit();const ink=paints[mySlot()];
  $("colourCard").style.background=ink[1];setText("colourCardTitle",ink[0]);
  $("colourCard").classList.add("show");
}
function setReady(ready){
  const r=mp.roster.find(p=>p.id===mp.myId);if(!r)return;
  r.ready=ready;r.body=!!(ready&&modelOK);
  if(mp.isHost)sendLobby();else mpSend({t:"ready",ready,body:r.body});
  refreshVersusSetup();
}
function hostStartVersus(){
  if(!mp.isHost||!inSetup())return;
  const n=mp.roster.length;
  if(n<2||n>8)return setText("versusStatus","AR rooms need 2–8 players.");
  if(selectedRule==="teams"&&![4,6].includes(n))return setText("versusStatus","Squads need four or six players. Use free-for-all with any group.");
  if(["last","infection"].includes(selectedRule)&&n<3)return setText("versusStatus","This mode needs at least three people.");
  if(camState!=="live")return setText("versusStatus","Enable your camera first.");
  setReady(true);
  if(mp.roster.some(p=>!p.ready))return setText("versusStatus","Waiting for everyone to tap I’m ready.");
  const body=n===2&&mp.roster.every(p=>p.body);
  if(n===2&&mp.roster.some(p=>p.body)&&!body)return setText("versusStatus","Both players must enable body tracking, or both use colours.");
  const players=mp.roster.map((r,i)=>({id:r.id,slot:r.slot,name:r.name,side:selectedRule==="infection"?+(i===0):i%2,
    hp:100,shield:50,k:0,d:0,seq:0,dead:false,back:0,regen:0,streak:0,last:-10000}));
  const key=Math.random().toString(36).slice(2);
  const message={t:"start",kind:"versus",mode:matchMode,roster:mp.roster,rule:selectedRule,body,players,key,left:183200};
  mpBroadcast(message);enterRound(message);
}
function enterRound(msg){
  round={players:msg.players,rule:msg.rule,body:msg.body&&modelOK,key:msg.key,end:performance.now()+msg.left,ended:false};
  gameMode="versus";endless=false;mp.started=true;
  closeVersusSetup();clearTimeout(finishTimer);
  if(!round.body&&worker)stopPose();
  if(camState==="live")setARMode(true);
  beginPlay();
}
function setupVersus(){
  document.body.classList.add("duelling");
  round.born=performance.now();round.bad=0;
  round.lite=noGL||$("lite").checked;
  if(round.lite)renderer.domElement.style.visibility="hidden";
  updateCamPill();
  $("restartBtn").hidden=true;$("restartBtn").style.display="none";
  $("againBtn").querySelector("span").textContent="Rematch";
  $("arShare").hidden=true;$("arShare").style.display="none";
  lastCountSec=99;lastVideo=-1;scanDue=0;slow=0;nextPing=0;lastGuide=0;
  snapAt=0;clearLock();tracks.fill(null);zoom=1;
  countdownT=3.2;matchTimeLeft=180;markerRejectT=-2;markerStatus="";
  palette(enemiesAR());
  setText("connStatus","LIVE");setText("versusGuide","");
  $("versusGuide").style.display="none";
  syncSelf();sfx.announce();updateHUD();
}
function syncSelf(){
  const p=me();if(!p)return;
  const revived=localDead&&!p.dead;
  hp=p.hp;shield=p.shield;kills=p.k;deaths=p.d;localDead=p.dead;
  gun.visible=!localDead;
  if(revived){
    weaponAmmo=WEAPONS.map(w=>w.mag);ammo=weaponAmmo[curWeapon];reloading=0;updateReloadRing(null);
    banner("Back in",round.rule==="infection"&&p.side?"You’re infected":"Find your rivals");
  }
}
function standings(){
  const p=me(),list=round.players;
  if(round.rule==="teams"){
    let a=0,b=0;for(const q of list){if(q.side===p.side)a+=q.k;else b+=q.k}
    return [a,b];
  }
  if(round.rule==="infection")return [p.side?1:0,list.filter(q=>!q.side).length];
  if(round.rule==="last")return [+!p.dead,list.filter(q=>!q.dead&&q.id!==p.id).length];
  return [p.k,Math.max(0,...list.filter(q=>q!==p).map(q=>q.k))];
}
function versusHud(){
  if(!round)return;
  const t=Math.max(0,Math.ceil(matchTimeLeft)),[a,b]=standings();
  const s=round.rule==="infection"?(a?"INFECTED":"CLEAN")+" · "+b+" LEFT":
    round.rule==="last"?(a+b)+" ALIVE":(round.rule==="teams"?"SQUAD":"YOU")+"  "+a+" – "+b;
  setText("matchTimer",Math.floor(t/60)+":"+String(t%60).padStart(2,"0")+"   "+s);
  setText("waveLabel","");setText("waveSub",localDead?(round.rule==="last"?"Spectating":"Respawn in "+Math.max(1,Math.ceil((me().back-(183200-(round.end-performance.now())))/1000))):"");
}
function snapshot(event,final=false){
  const m={t:"arSync",key:round.key,players:round.players,left:round.end-performance.now(),event,final};
  mpBroadcast(m);applySync(m);
}
function applySync(m){
  if(!round||m.key!==round.key||round.ended)return;
  if(!mp.isHost){
    round.players=m.players;
    const drift=performance.now()+m.left-Math.min(lag/2,150)-round.end;
    if(Math.abs(drift)>40)round.end+=drift;
    for(const item of locks)item.p=round.players.find(p=>p.id===item.p.id)||item.p;
  }
  syncSelf();
  const e=m.event;
  if(e){
    const a=round.players.find(p=>p.id===e.from),b=round.players.find(p=>p.id===e.to);
    if(a.id===mp.myId){
      hits++;score+=e.dmg;combo++;comboTimer=3;bestCombo=Math.max(bestCombo,combo);
      setText("arHit",(e.crit?"CRIT  ":"")+"−"+e.dmg);
      pulse("arHit",380);
      if(e.broke){tone(1400,220,.16,"triangle",.12);addFeed("Shield broken","#7dfbff")}
      if(b.dead){
        score+=100;sfx.kill();hitmarker(true);
        banner(a.streak>=3?a.streak+" in a row":"Elimination",b.name+" · "+a.k+" total");
      }
    }
    if(b.id===mp.myId){
      lastHurt=timeAlive;shake=.27;
      pulse("dmgFlash",145);sfx.hurt();haptic([35,35,25]);
      if(e.broke){sfx.shieldHit();tone(980,110,.2,"triangle",.15)}
      if(b.dead){firing=false;combo=0;banner("Eliminated",a.name+" · "+paints[a.slot][0])}
      else addFeed(a.name+" · −"+e.dmg,paints[a.slot][1]);
    }
    if(b.dead)addFeed(a.name+"  ›  "+b.name,"#fff");
  }
  updateHUD();
  if(m.final)versusEnd();
}
function pulse(id,duration){
  const elem=$(id);
  elem.style.opacity="1";clearTimeout(elem.fade);
  elem.fade=setTimeout(()=>elem.style.opacity="0",duration);
}
function damageFor(msg){
  const w=WEAPONS[msg.weapon];
  const pellets=w.pellets*(msg.weapon===2?msg.conf/100:1);
  return Math.round(w.dmg*pellets*(msg.crit?1.6:1)*msg.range/100);
}
function acceptShot(id,m){
  if(!round||round.ended||!mp.isHost||round.key!==m.key||!mp.started)return;
  const at=performance.now()+183200-round.end;
  const a=round.players.find(p=>p.id===id),b=round.players.find(p=>p.id===m.to);
  if(at<3200||at>=183200||!a||!b||a.offline||b.offline||a.dead||b.dead||!foes(a,b))return;
  if(!Number.isSafeInteger(m.seq)||m.seq<=a.seq||![0,1,2].includes(m.weapon)||
    !Number.isInteger(m.conf)||m.conf<50||m.conf>100||!Number.isInteger(m.range)||m.range<55||m.range>100)return;
  if(at-a.last<WEAPONS[m.weapon].rate*650)return;
  a.seq=m.seq;a.last=at;
  const dmg=damageFor(m),absorbed=Math.min(b.shield,dmg);
  b.shield-=absorbed;b.hp=Math.max(0,b.hp-(dmg-absorbed));b.regen=at+5000;
  if(!b.hp){
    b.dead=true;b.back=at+3000;b.streak=0;b.d++;a.k++;a.streak++;
    if(round.rule==="infection"&&a.side)b.side=1;
  }
  const end=round.rule==="last"&&round.players.filter(p=>!p.dead).length<=1||
    round.rule==="infection"&&round.players.every(p=>p.side);
  snapshot({from:id,to:b.id,dmg,crit:!!m.crit,broke:absorbed>0&&!b.shield},end);
}
function versusShoot(){
  if(!round||round.ended||waiting||!arMode||camState!=="live")return;
  const v=$("cam");
  if(!round.body&&v.readyState>=2&&lastVideo!==v.currentTime&&performance.now()-lastScan>55){
    lastVideo=v.currentTime;try{scanColours(v,enemiesAR());drawLock()}catch(e){clearLock()}
  }
  const o=aimed(true);
  if(!calmMode&&!reduced){
    const line=$("arTrace"),dx=innerWidth*(aimNDC.x-.32)/2,dy=-innerHeight*(aimNDC.y+.63)/2;
    line.style.width=Math.hypot(dx,dy)+"px";line.style.transform="rotate("+Math.atan2(dy,dx)+"rad)";pulse("arTrace",48);
  }
  if(!o||performance.now()-o.at>(o.pose?225:Math.max(105,actualInterval*1.6)))return;
  const msg={t:"arShot",key:round.key,seq:++mp.seq,to:o.p.id,weapon:curWeapon,crit:o.crit,
    range:Math.round(clamp(.55+o.area*22,.55,1)*100),conf:Math.round(o.conf*100)};
  if(!mp.isHost)mpSend(msg);
  sfx.hit();if(o.crit)sfx.crit();hitmarker(false);haptic(o.crit?30:15);
  if(mp.isHost)acceptShot(mp.myId,msg);
}
function fallbackBody(){
  if(!round||!round.body)return;
  round.body=false;stopPose();banner("Colour mode","Show your assigned marker");
  if(mp.isHost)mpBroadcast({t:"colours"});else mpSend({t:"colours"});
}
function versusEnd(){
  round.ended=true;mp.started=false;state="over";firing=false;stopMarker();clearLock();
  $("cam").style.transform="";$("versusGuide").style.display="none";$("arShare").hidden=false;$("arShare").style.display="";
  $("pauseScreen").classList.add("hidden");$("gunScreen").classList.add("hidden");closeSideMenu(false);
  const [a,b]=standings(),z=round.rule==="infection",last=round.rule==="last";
  const won=z?!!a===!b:last?a&&!b:a>b,draw=z?false:last?a&&b:a===b;
  statsRecordResult(!!won);if(won)sfx.victory();else if(draw)sfx.wave();else sfx.over();
  setText("endKicker","AR Versus  /  "+rules[round.rule]);
  setText("endTitle",won?"You win":draw?"Draw":"Round over");
  setText("endTag",round.players.slice().sort((p,q)=>q.k-p.k).map(p=>paints[p.slot][0]+" "+p.k).join("  •  "));
  setText("stScore",fmt(score));setText("stKills",kills);setText("stWave",deaths);
  $("stWave").parentNode.querySelector("span").textContent="Deaths";
  setText("stAcc",(shots?Math.round(100*hits/shots):0)+"%");
  $("endlessBtn").style.display="none";$("endScreen").classList.remove("hidden");
  mp.roster=mp.roster.filter(r=>!round.players.find(p=>p.id===r.id)?.offline);
  mp.roster.forEach(r=>{r.ready=false;r.body=false});
  vaEvent("ar_round_complete",{players:round.players.length,mode:round.rule});
}
function updateVersus(dt){
  if(!round||round.ended)return;
  const now=performance.now(),left=round.end-now,at=183200-left;
  const before=countdownT;countdownT=clamp((left-180000)/1000,0,3.2);
  matchTimeLeft=clamp(left/1000,0,180);
  if(countdownT>0&&Math.ceil(countdownT)!==lastCountSec){
    lastCountSec=Math.ceil(countdownT);
    if(lastCountSec<=3){banner(String(lastCountSec),round.body?"Keep one friend in view":"Your colour · "+paints[me().slot][0]);sfx.count(false)}
  }
  if(before>0&&countdownT===0){banner("Go!","");sfx.count(true)}
  if(mp.isHost){
    if(left<=0){snapshot(null,true);return}
    if(round.players.some(p=>p.offline&&at>0&&now-p.disconnectedAt>12000)&&
      (round.players.filter(p=>!p.offline).length<2||["last","infection","teams"].includes(round.rule))){
      snapshot(null,true);setText("endTag","A player disconnected. Invite everyone back for another round.");return
    }
    let changed=false;
    for(const p of round.players){
      if(!p.offline&&p.dead&&round.rule!=="last"&&at>=p.back){p.dead=false;p.hp=100;p.shield=50;changed=true}
      if(!p.dead&&p.shield<50&&at>p.regen){
        const steps=Math.floor((at-p.regen)/111);
        if(steps>0){p.shield=Math.min(50,p.shield+steps);p.regen+=steps*111;changed=true}
      }
    }
    if(changed||now>snapAt){snapAt=now+1800;snapshot(null)}
  }else if(now>nextPing){
    nextPing=now+2000;mpSend({t:"ping",at:now});
  }
  if(now>lastGuide){
    lastGuide=now+250;
    versusHud();
    const others=enemiesAR(),guide=$("versusGuide");
    const tip=waiting?"Connection lost · reconnecting":camState!=="live"?"Tap Camera to resume":
      localDead||countdownT||locks.length?"":!others.length?"Waiting for rivals":
      round.body?"Keep one friend in view":markerLight<.2?"Add more light":"Find "+others.map(p=>paints[p.slot][0]).join(" / ");
    guide.style.display=tip?"block":"none";setText("versusGuide",tip);
    setText("connStatus",waiting?"OFFLINE":(mp.isHost?"HOST":(lag||"–")+" ms")+"  ·  "+paints[me().slot][0]);
  }
  if(localDead||!arMode||camState!=="live"||document.hidden){clearLock();return}
  const v=$("cam");
  if(v.readyState<2||!v.videoWidth){clearLock();return}
  const z=adsHeld?1.32:1;
  if(zoom!==z){zoom=z;v.style.transform="scale("+z+")";clearLock();scanDue=0;lastVideo=-1}
  if(now-lastScan>(round.body?225:Math.max(105,actualInterval*1.6))&&locks.length)clearLock();
  if(now<scanDue||v.currentTime===lastVideo)return;
  lastVideo=v.currentTime;
  if(round.body){poseFrame(v,now);return}
  try{
    scanColours(v,enemiesAR());drawLock();
    scanCost=scanCost*.85+Math.min(40,performance.now()-now)*.15;
    actualInterval=scanCost>6||fpsEMA<29?95:scanCost>3||fpsEMA<45?60:38;
    scanDue=now+actualInterval-3;
  }catch(e){clearLock();scanDue=now+150}
}
function arHost(conn,m){
  const id=conn._playerId;
  if(m.t==="hello"&&roomKind==="versus"&&mp.isHost){
    if(id)return true;
    if(m.v!==2){conn.send({t:"arError",msg:"Refresh the game on both phones to play together."});return true}
    const prior=m.key&&mp.roster.find(p=>reconnectKeys.get(p.id)===m.key);
    if(mp.started&&!prior){conn.send({t:"arError",msg:"Round already in progress. Join after the round."});return true}
    if(mp.roster.length>=8&&!prior){conn.send({t:"arError",msg:"This AR room is full (8 players)."});return true}
    let r=prior;
    if(!r){
      const slot=paints.findIndex((_,k)=>!mp.roster.some(p=>p.slot===k));
      r={id:"p"+mp.nextGuest++,name:String(m.name||"Guest").slice(0,14),slot,team:slot%2?"magenta":"cyan",ready:false};
      mp.roster.push(r);reconnectKeys.set(r.id,Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"));
    }
    conn._playerId=r.id;mp.conns[r.id]=conn;
    conn.send({t:"arWelcome",id:r.id,key:reconnectKeys.get(r.id),roster:mp.roster,rule:selectedRule,resume:mp.started});
    if(mp.started){
      round.players.find(p=>p.id===r.id).offline=false;snapshot(null);
    }else{sendLobby();openVersusSetup()}
    return true;
  }
  if(roomKind!=="versus"||!id||mp.conns[id]!==conn)return false;
  if(m.t==="ready"&&!mp.started){
    const r=mp.roster.find(p=>p.id===id);
    if(r){r.ready=!!m.ready;r.body=!!m.body;sendLobby()}
  }else if(m.t==="arShot")acceptShot(id,m);
  else if(m.t==="colours"&&mp.started)fallbackBody();
  else if(m.t==="ping")conn.send({t:"pong",at:m.at});
  else if(m.t==="leave")dropAR(conn,true);
  return true;
}
function dropAR(conn,intentional){
  const id=conn._playerId;
  if(!id||mp.conns[id]!==conn)return;
  delete mp.conns[id];
  if(mp.started&&round){
    const p=round.players.find(r=>r.id===id);if(!p)return;
    p.offline=true;p.disconnectedAt=performance.now();addFeed(p.name+" left","#ffcf78");
    if(intentional){reconnectKeys.delete(id);p.dead=true;p.back=Infinity}
    snapshot(null,!!intentional&&round.players.filter(q=>!q.offline).length<2);
  }else{
    mp.roster=mp.roster.filter(p=>p.id!==id);reconnectKeys.delete(id);sendLobby();
  }
}
function arClient(m){
  if(m.t==="arError"){mpStatus(m.msg);if(waiting)loseRoom();return true}
  if(m.t==="arWelcome"){
    mp.myId=m.id;mp.roster=m.roster;resumeKey=m.key;selectedRule=m.rule;
    roomKind="versus";pickUI();renderRoster();waiting=false;retries=0;clearTimeout(linkTimer);
    if(!m.resume)openVersusSetup();return true;
  }
  if(roomKind!=="versus")return false;
  if(m.t==="arSync")applySync(m);
  else if(m.t==="arExit")loseRoom();
  else if(m.t==="colours")fallbackBody();
  else if(m.t==="roster"&&m.rule){mp.roster=m.roster;selectedRule=m.rule;renderRoster();refreshVersusSetup()}
  else if(m.t==="pong"){lag=Math.round(performance.now()-m.at)}
  else if(m.t==="start"&&m.kind==="versus"){
    if(!m.key||!m.players||camState!=="live"||!inSetup()||!mp.roster.find(r=>r.id===mp.myId)?.ready)return true;
    mp.roster=m.roster;enterRound(m);
  }else return false;
  return true;
}
function loseRoom(){
  if(gameMode==="versus"||inSetup())toTitle();else resetAR();
  mpStatus("Room closed. Create a room or join again.");
}
function linkLost(conn){
  if(conn!==mp.conn||!resumeKey||mp.isHost||roomKind!=="versus")return;
  if(!mp.started||!myPeer||!shortCode){loseRoom();return}
  waiting=true;firing=false;clearTimeout(linkTimer);
  linkTimer=setTimeout(function retry(){
    if(!waiting)return;
    if(++retries>3||!myPeer)return loseRoom();
    try{
      const c=peerConnAdapter(myPeer.connect("lightstrike-"+shortCode.toLowerCase(),{reliable:true}));mp.conn=c;
      c.dc.addEventListener("open",()=>{if(c===mp.conn)c.send({t:"hello",v:2,key:resumeKey})});
      c.dc.addEventListener("message",e=>{if(c===mp.conn)clientOnData(JSON.parse(e.data))});
      c.dc.addEventListener("close",()=>linkLost(c));
    }catch(e){}
    linkTimer=setTimeout(retry,3100);
  },550);
}
function leaveAR(){
  if(mp.isHost)mpBroadcast({t:"arExit"});else mpSend({t:"leave"});
  mp.started=false;mp.mode="";mp.conn=null;mp.conns={};
  resetAR();destroyPeer();stopCamera();setARMode(false);
  document.body.classList.remove("duelling");$("cam").style.transform="";
  $("againBtn").querySelector("span").textContent="Play again";$("restartBtn").style.display="";
  $("stWave").parentNode.querySelector("span").textContent="Wave";$("arShare").style.display="none";
}
function rematch(){
  if(!round||!round.ended)return;
  $("endScreen").classList.add("hidden");$("hud").classList.remove("on");$("cross").classList.remove("on");
  state="title";document.body.classList.remove("duelling");$("startScreen").classList.remove("hidden");openVersusSetup();
  if(!mp.isHost)setReady(camState==="live");
  vaEvent("ar_rematch",{});
}
function pickUI(){
  const local=roomKind==="versus";
  $("roomSec").classList.toggle("arena",!local);
  $("kindVersusBtn").classList.toggle("sel",local);$("kindArenaBtn").classList.toggle("sel",!local);
  $("aiFillBtn").hidden=local;$("playVersusBtn").hidden=!local;
  $("startMatchBtn").style.display=mp.isHost&&mp.mode==="host"?"flex":"none";
}
function showQR(code){
  const show=()=>{
    if(code!==shortCode)return;
    const qr=qrcode(0,"M");qr.addData(location.origin+location.pathname+"?room="+code);qr.make();
    $("roomQR").innerHTML=qr.createSvgTag(3,12);
  };
  if(window.qrcode)return show();
  const s=document.createElement("script");s.src="qr.js";s.onload=show;document.head.appendChild(s);
}
function bindVersusInput(){
  const click=(id,fn)=>$(id).addEventListener("click",fn);
  function choose(kind){
    if(roomKind!==kind&&mp.mode&&roomKind==="versus")leaveAR();
    if(kind!==roomKind&&mp.mode){destroyPeer();resetAR();mp.mode=""}
    roomKind=kind;audioInit();sfx.ui();pickUI();
    mpStatus(kind==="versus"?"One phone per player. Wear a bright patch in your assigned colour.":"Play remotely as avatars. Choose a mode in Match setup.");
  }
  click("kindVersusBtn",()=>choose("versus"));click("kindArenaBtn",()=>choose("arena"));
  click("playVersusBtn",()=>{choose("versus");openVersusSetup()});
  click("versusBackBtn",()=>{setReady(false);closeVersusSetup();stopCamera();setARMode(false);$("roomSec").scrollIntoView({block:"nearest"})});
  click("versusCamBtn",()=>{
    audioInit();const cp=startCamera();enableGyro();setText("versusStatus","Requesting camera…");
    cp.then(()=>{if(!inSetup())return;setARMode(true);if(mp.isHost)setReady(true);refreshVersusSetup()})
    .catch(e=>setText("versusStatus",cameraErrorMessage(e)));
  });
  click("versusCardBtn",showColourCard);click("colourCard",()=>{$("colourCard").classList.remove("show");if(state==="paused")$("pauseScreen").classList.remove("hidden")});
  click("menuCardBtn",()=>{closeSideMenu(false);showColourCard()});
  click("versusCalibBtn",()=>setText("versusStatus",calibrateLive()));
  $("bodyMode").onchange=e=>{setReady(false);if(e.target.checked)startPose();else stopPose()};
  $("arRules").onchange=e=>{if(mp.isHost){selectedRule=e.target.value;mp.roster.forEach(p=>p.ready=false);sendLobby()}};
  click("versusStartBtn",()=>{
    audioInit();enableGyro();
    if(!mp.roster.length){closeVersusSetup();$("roomSec").scrollIntoView({block:"nearest"});return}
    if(worker&&!modelOK)return setText("versusStatus","Wait for tracking to load or switch back to colours.");
    if(mp.isHost)hostStartVersus();
    else if(camState!=="live")setText("versusStatus","Enable your camera first.");
    else setReady(true);
  });
  click("arShare",async()=>{
    const text="I scored "+kills+" eliminations in Lightstrike AR. Play a round with me!";
    const url=location.origin+location.pathname;
    try{if(navigator.share)await navigator.share({title:"Lightstrike AR",text,url});
      else await navigator.clipboard.writeText(text+" "+url);
      setText("endTag",navigator.share?"Challenge shared":"Challenge copied");vaEvent("ar_challenge_shared",{});
    }catch(e){if(e.name!=="AbortError")setText("endTag",text+" "+url)}
  });
  if(noGL){$("lite").checked=true;$("lite").disabled=true}
  $("hand").onchange=e=>document.body.classList.toggle("southpaw",e.target.checked);
  $("fireSize").oninput=e=>document.body.style.setProperty("--fire",e.target.value+"px");
  $("reticle").onchange=e=>$("cross").dataset.look=e.target.value;
  let x=0;
  $("weaponBar").addEventListener("touchstart",e=>{x=e.touches[0].clientX},{passive:true});
  $("weaponBar").addEventListener("touchend",e=>{
    const dx=e.changedTouches[0].clientX-x;
    if(gameMode==="versus"&&Math.abs(dx)>32){e.preventDefault();switchWeapon((curWeapon+(dx>0?1:2))%3)}
  },{passive:false});
  pickUI();
}
/* ---------- multiplayer (direct WebRTC, manual code exchange, host-authoritative) ----------
   No broker, no server, no external storage: host and guest swap invite/reply
   codes through any chat app, then connect phone-to-phone. A public STUN
   server only helps the devices find a direct path; no game data is stored. */
var mp={conn:null,conns:{},pending:[],isHost:false,mode:"",code:"DIRECT",roster:[],seq:0,started:false,
  myId:"local",ping:0,pingAt:0,snapT:0,moveT:0,pingT:0,nextGuest:1};
function mpStatus(text){$("mpStatus").textContent=text;}
function renderRoster(){
  if(roomKind==="versus"){
    setText("roster",mp.roster.map(p=>p.name+" · "+paints[slotOf(p)][0]+(p.ready?" ✓":"")).join("   /   "));return;
  }
  var el=$("roster");
  if(!mp.roster.length){el.innerHTML="";return;}
  el.innerHTML="<b>LOBBY · "+mp.roster.length+" player"+(mp.roster.length===1?"":"s")+"</b><br>"+
    mp.roster.map(function(r){
      return "<span class='"+(r.team==="cyan"?"teamC":"teamM")+"'>●</span> "+escapeHtml(r.name)+
        (r.isAI?" [AI]":"")+" · Team "+r.team+(r.id===mp.myId?" (you)":"");
    }).join("<br>");
}
function readIdentity(){
  myName=($("playerName").value||"Pilot").trim().slice(0,14)||"Pilot";
  matchMode=$("matchModeSel").value;
}
/* Cross-platform rooms: iPhone Safari <-> Android Chrome.
   Data-channel only (no media tracks), plain {type,sdp} descriptions,
   full ICE gathering baked into one copy/paste code, public STUN only.
   Codes carry an LSAR1. prefix and decoding extracts the longest
   base64url token, so chat-app line breaks, quotes, labels or emoji
   around the code don't break joining on either platform. */
var RTC_CFG={iceServers:[
  {urls:"stun:stun.l.google.com:19302"},
  {urls:"stun:stun1.l.google.com:19302"},
  {urls:"stun:stun.cloudflare.com:3478"}
],bundlePolicy:"max-bundle",rtcpMuxPolicy:"require"};
var mpBusy=false;
function encodeSignal(obj){
  return "LSAR1."+btoa(unescape(encodeURIComponent(JSON.stringify(obj))))
    .replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function decodeSignal(text){
  var raw=String(text||"").replace(/[\s\u200b-\u200d\ufeff]+/g,"");
  var tokens=raw.match(/[A-Za-z0-9_-]{40,}/g);
  var b64=tokens?tokens.sort(function(a,b){return b.length-a.length;})[0]
                 :raw.trim().replace(/\s+/g,"");
  b64=b64.replace(/-/g,"+").replace(/_/g,"/");
  while(b64.length%4)b64+="=";
  var data=JSON.parse(decodeURIComponent(escape(atob(b64))));
  if(!data||!data.sdp||typeof data.sdp.sdp!=="string"||typeof data.sdp.type!=="string")
    throw new Error("bad signal");
  return data;
}
function plainSdp(desc){return {type:desc.type,sdp:desc.sdp};}
function wireConnState(pc,label){
  function report(){
    var st=pc.connectionState||pc.iceConnectionState;
    if(st==="failed"||st==="disconnected"){
      if(mp.started)$("connStatus").textContent="LINK LOST — FRESH CODES TO REJOIN";
      else mpStatus(label+" connection failed. Next steps: both phones on the same Wi-Fi, VPN off, then try the short room code again (or fresh long invite/reply codes — old long codes can't be reused). iPhone + Android mixed rooms work — this is a network path issue, not a platform issue. AI Match always works instantly.");
    }else if(st==="connected"&&!mp.started){
      mpStatus(label+" linked directly phone-to-phone ✓");
    }
  }
  pc.addEventListener("connectionstatechange",report);
  pc.addEventListener("iceconnectionstatechange",report);
}
function waitIce(pc){
  return new Promise(function(resolve){
    if(pc.iceGatheringState==="complete"){resolve();return;}
    var done=false;
    function finish(){if(!done){done=true;resolve();}}
    pc.addEventListener("icegatheringstatechange",function(){
      if(pc.iceGatheringState==="complete")finish();
    });
    pc.addEventListener("icecandidate",function(ev){
      if(!ev.candidate)finish();
    });
    setTimeout(finish,4500);
  });
}
function wrapConn(pc,dc){
  var conn={pc:pc,dc:dc,open:false,_playerId:null,
    send:function(obj){
      if(dc.readyState==="open"){try{dc.send(JSON.stringify(obj));}catch(e){}}
    }};
  dc.addEventListener("open",function(){conn.open=true;});
  dc.addEventListener("close",function(){conn.open=false;});
  return conn;
}
function setupHostLobby(){
  resetAR();
  mp.mode="host";mp.isHost=true;mp.myId="host";mp.started=false;
  mp.conns={};mp.pending=[];
  mp.roster=[{id:"host",slot:0,name:myName,team:myTeam,color:myColor,isLocal:true}];
  renderRoster();
  $("startMatchBtn").style.display="flex";
  updateGyroUI();
}
function setupGuestLobby(){
  resetAR();
  mp.mode="guest";mp.isHost=false;mp.started=false;
  mp.conns={};mp.pending=[];
  updateGyroUI();
}
function createRoom(){
  readIdentity();audioInit();enableGyro();
  setupHostLobby();mp.code="DIRECT";
  mpStatus("Long-code hosting: tap 1 · CREATE INVITE CODE, send that code to a friend, then paste their reply below and tap 3 · CONNECT PLAYER. Repeat for each guest (up to 7 guests in AR), then START MATCH. The short 6-char code above is easier when the broker is reachable.");
}
function joinRoom(){
  readIdentity();audioInit();enableGyro();
  setupGuestLobby();mp.code="DIRECT";
  mpStatus("Long-code joining: paste the host's invite code in the box below, tap 2 · CREATE REPLY CODE, and send the reply back. Stay on this page — you'll connect as soon as the host accepts.");
}
function makeOffer(){
  readIdentity();audioInit();
  if(mpBusy){mpStatus("Still creating the last code — give it a few seconds.");return;}
  if(mp.mode!=="host")createRoom();
  if(!window.RTCPeerConnection){mpStatus("WebRTC isn't available in this browser — try Safari on iPhone or Chrome on Android. AI Match still works instantly.");return;}
  mpBusy=true;
  mpStatus("Creating invite code… (gathering connection paths, a few seconds)");
  var pc=new RTCPeerConnection(RTC_CFG);
  wireConnState(pc,"Guest");
  var dc=pc.createDataChannel("game",{ordered:true});
  var conn=wrapConn(pc,dc);
  mp.pending.push(conn);
  hostWireConn(conn);
  pc.createOffer().then(function(offer){
    return pc.setLocalDescription(offer);
  }).then(function(){return waitIce(pc);}).then(function(){
    mpBusy=false;
    $("signalOut").value=encodeSignal({v:2,kind:"invite",sdp:plainSdp(pc.localDescription)});
    mpStatus("Invite code ready below — SHARE or COPY it to your friend (iPhone or Android, same code). When they send a reply code back, paste it in the top box and tap 3 · CONNECT PLAYER.");
  }).catch(function(){
    mpBusy=false;
    mpStatus("Couldn't create an invite code in this browser. Try Safari (iPhone) or Chrome (Android), or play AI Match — it always works instantly.");
  });
}
function hostWireConn(conn){
  conn.dc.addEventListener("open",function(){
    mpStatus("A player connected directly to your phone. Waiting for their callsign…");
  });
  conn.dc.addEventListener("message",function(ev){
    var msg;try{msg=JSON.parse(ev.data);}catch(e){return;}
    hostOnData(conn,msg);
  });
  conn.dc.addEventListener("close",function(){
    var id=conn._playerId;
    if(roomKind==="versus"){dropAR(conn,false);return}
    if(id&&mp.conns[id]===conn){delete mp.conns[id];
      mp.roster=mp.roster.filter(function(r){return r.id!==id;});
      var pl=participants.filter(function(q){return q.id===id;})[0];
      if(pl){pl.alive=false;pl.group.visible=false;addFeed(pl.name+" disconnected","#ffb02e");}
      renderRoster();mpBroadcast({t:"roster",roster:mp.roster});
      if(!mp.started)mpStatus("A player disconnected. They can rejoin with the same room code "+mp.code+" while you keep this page open — or create a fresh room.");
    }
  });
}
function acceptAnswer(){
  readIdentity();audioInit();
  var conn=mp.pending.filter(function(c){return !c.open&&c.pc.signalingState!=="stable";})[0]||mp.pending[mp.pending.length-1];
  if(!conn){mpStatus("Create an invite code first (step 1), then paste your friend's reply here.");return;}
  var data;
  try{data=decodeSignal($("signalIn").value);}catch(e){
    mpStatus("That reply code didn't parse — paste the WHOLE code your friend sent (line breaks are fine). If it still fails, create a fresh invite and exchange codes again.");return;
  }
  if(!data||data.kind!=="reply"||data.sdp.type!=="answer"){mpStatus("That looks like an invite code, not a reply. Ask your friend (any phone) to tap JOIN, paste your invite, and send back the reply code from step 2.");return;}
  mpStatus("Connecting directly to your friend's phone…");
  conn.pc.setRemoteDescription(data.sdp).then(function(){
    $("signalIn").value="";
    setTimeout(function(){
      if(!conn.open)mpStatus("Still connecting… same Wi-Fi works best; some mobile networks block direct connections. If it doesn't connect in ~15 seconds: both phones on the same Wi-Fi, VPN off, then exchange FRESH codes — or play AI Match.");
    },6000);
  }).catch(function(){
    mpStatus("That reply code was rejected — it may belong to an older invite. Create a fresh invite and exchange codes again.");
  });
}
function hostOnData(conn,msg){
  if(msg&&arHost(conn,msg))return;
  if(!msg||!msg.t)return;
  if(msg.t==="hello"){
    if(conn._playerId){conn.send({t:"welcome",yourId:conn._playerId,roster:mp.roster,mode:matchMode,code:mp.code,kind:roomKind});return;}
    if(mp.roster.length>=16){conn.send({t:"full"});return;}
    var id="p"+(mp.nextGuest++);
    conn._playerId=id;mp.conns[id]=conn;
    var guestTeam=msg.team==="magenta"?"magenta":"cyan";

    var entry={id:id,name:String(msg.name||"Guest").slice(0,14),
      team:guestTeam,color:teamColourCss(guestTeam),remote:true};
    mp.roster.push(entry);
    conn.send({t:"welcome",yourId:id,roster:mp.roster,mode:matchMode,code:mp.code,kind:roomKind,yourTeam:guestTeam});
    mpBroadcast({t:"roster",roster:mp.roster});
    renderRoster();
    mpStatus(entry.name+" joined. Start a virtual match when everyone is ready.");
    return;
  }
  var sender=participants.filter(function(p){return p.id===conn._playerId;})[0];
  if(msg.t==="ping"){conn.send({t:"pong",at:msg.at});return;}
  if(!mp.started||!sender)return;
  if(msg.t==="move"){
    var nx=clamp(+msg.x||0,-35,35),nz=clamp(+msg.z||0,-35,35);
    var step=Math.hypot(nx-sender.pos.x,nz-sender.pos.z);
    if(step<4){sender.pos.x=nx;sender.pos.z=nz;sender.targetPos.set(nx,0,nz);}
    sender.yaw=+msg.yaw||0;
    return;
  }
  // validated combat events: monotonic seq, rate limit, legal target
  if(typeof msg.seq!=="number"||msg.seq<=sender.lastSeq)return;
  sender.lastSeq=msg.seq;
  if(msg.t==="hit"){
    var now=performance.now();
    var W=WEAPONS[clamp(msg.weapon|0,0,2)];
    if(now-sender.lastShotAt<W.rate*700)return; // faster than weapon allows = reject
    sender.lastShotAt=now;
    var target=participants.filter(function(p){return p.id===msg.targetId;})[0];
    if(!target||!target.alive||!sender.alive||!isEnemyOf(sender,target))return;
    var tp=target.isLocal?playerPos:target.pos;
    if(Math.hypot(tp.x-sender.pos.x,tp.z-sender.pos.z)>60)return;
    applyDamage(target,W.dmg*(msg.crit?1.6:1),sender,!!msg.crit);
    mpBroadcastSnapshot();
  }else if(msg.t==="grenade"){
    var now2=performance.now();
    if(now2<sender.grenadeReadyAt)return;
    sender.grenadeReadyAt=now2+2500;
    var gx=clamp(+msg.x||0,-38,38),gz=clamp(+msg.z||0,-38,38);
    if(Math.hypot(gx-sender.pos.x,gz-sender.pos.z)>45)return;
    explodeGrenade(new THREE.Vector3(gx,0.5,gz),sender,true);
    mpBroadcastSnapshot();
  }
}
function makeAnswer(){
  readIdentity();audioInit();
  if(mpBusy){mpStatus("Still creating your reply code — give it a few seconds.");return;}
  if(mp.mode!=="guest")joinRoom();
  if(!window.RTCPeerConnection){mpStatus("WebRTC isn't available in this browser — try Safari on iPhone or Chrome on Android. AI Match still works instantly.");return;}
  var data;
  try{data=decodeSignal($("signalIn").value);}catch(e){
    mpStatus("That invite code didn't parse — paste the WHOLE code the host sent (line breaks are fine). Still stuck? Ask the host for a fresh invite code.");return;
  }
  if(!data||data.kind!=="invite"||data.sdp.type!=="offer"){mpStatus("That looks like a reply code, not an invite. Ask the host (any phone) for the invite code from step 1.");return;}
  mpBusy=true;
  if(mp.conn&&mp.conn.pc){try{mp.conn.pc.close();}catch(e){}mp.conn=null;}
  mpStatus("Creating your reply code… (gathering connection paths, a few seconds)");
  var pc=new RTCPeerConnection(RTC_CFG);
  wireConnState(pc,"Host");
  pc.addEventListener("datachannel",function(ev){
    var conn=wrapConn(pc,ev.channel);
    mp.conn=conn;
    ev.channel.addEventListener("open",function(){
      conn.open=true;
      conn.send({t:"hello",v:2,name:myName,team:myTeam,color:myColor});
      mpStatus("Connected directly to the host. Waiting for them to start the match…");
    });
    ev.channel.addEventListener("message",function(m){
      var msg;try{msg=JSON.parse(m.data);}catch(e){return;}
      clientOnData(msg);
    });
    ev.channel.addEventListener("close",function(){
      conn.open=false;
      mpStatus("Disconnected from the host. To rejoin: use the room code again if the host kept the room open, or ask for a fresh code — same steps on iPhone and Android. Or jump into AI Match.");
      if(mp.started)$("connStatus").textContent="DISCONNECTED";linkLost(conn);
    });
  });
  pc.setRemoteDescription(data.sdp).then(function(){
    return pc.createAnswer();
  }).then(function(answer){
    return pc.setLocalDescription(answer);
  }).then(function(){return waitIce(pc);}).then(function(){
    mpBusy=false;
    $("signalOut").value=encodeSignal({v:2,kind:"reply",sdp:plainSdp(pc.localDescription)});
    mpStatus("Reply code ready below — SHARE or COPY it back to the host. Stay on this page: you'll connect the moment they tap CONNECT PLAYER.");
  }).catch(function(){
    mpBusy=false;
    mpStatus("Couldn't process that invite code — ask the host for a FRESH invite (codes are single-use), check you're on the same Wi-Fi, or play AI Match.");
  });
}
function clientOnData(msg){
  if(msg&&arClient(msg))return;
  if(!msg||!msg.t)return;
  if(msg.t==="welcome"){
    if(msg.kind==="versus"){mpStatus("Host is using an older game. Refresh both phones.");return}
    mp.myId=msg.yourId;mp.roster=msg.roster;matchMode=msg.mode||matchMode;
    if(msg.yourTeam)myTeam=msg.yourTeam;
    if(msg.kind){
      roomKind=msg.kind;pickUI();
      $("kindVersusBtn").classList.toggle("sel",roomKind==="versus");
      $("kindArenaBtn").classList.toggle("sel",roomKind==="arena");
    }
    $("matchModeSel").value=matchMode;
    renderRoster();updateGyroUI();
    mpStatus("Connected. Waiting for the host to start the virtual match.");
  }else if(msg.t==="roster"){
    mp.roster=msg.roster;renderRoster();
  }else if(msg.t==="full"){
    mpStatus("That room is full (16 players).");
  }else if(msg.t==="start"){
    mp.roster=msg.roster;matchMode=msg.mode;mp.started=true;
    mp.roster.forEach(function(r){r.isLocal=(r.id===mp.myId);r.remote=!r.isLocal&&!r.isAI;});
    var me=mp.roster.filter(function(r){return r.isLocal;})[0];
    if(me)myTeam=me.team;
    if(msg.kind==="versus")return;
    enableGyro(); // granted at JOIN tap -> gyro live; else pill prompts
    gameMode="match";endless=false;setARMode(false);stopCamera();
    beginPlay();
  }else if(msg.t==="snap"){
    applySnapshot(msg);
  }else if(msg.t==="feed"){
    addFeed(msg.text,"#9fe3ff");
  }else if(msg.t==="pong"){
    mp.ping=Math.max(1,Math.round(performance.now()-msg.at));
  }else if(msg.t==="matchEnd"){
    if(state==="playing")endMatch();
  }
}
function hostStartMatch(){
  enableGyro(); // START MATCH tap: motion permission for Virtual Match
  if(!mp.isHost){
    mpStatus(mp.mode==="guest"
      ?"You're in the room ✓ — the host taps START MATCH. Motion aiming: "+(gyroEnabled()?"ON ✓":"tap ENABLE MOTION AIMING above so gyro is ready.")
      :"Create a room first (CREATE ROOM above), share the 6-char code, and once your friend joins tap START MATCH. Solo? Tap PLAY or AI MATCH.");
    return;
  }
  readIdentity();
  if(roomKind==="versus"){openVersusSetup();return;}
  var roster=mp.roster.slice();
  if(aiFill){
    var n=0;
    while(roster.length<6){
      var cyanN=roster.filter(function(r){return r.team==="cyan";}).length;
      var magN=roster.filter(function(r){return r.team==="magenta";}).length;
      var team=matchMode==="ffa"?(n%2?"magenta":"cyan"):(cyanN<=magN?"cyan":"magenta");
      roster.push({id:"ai"+n,name:AI_NAMES[n%AI_NAMES.length],team:team,
        color:team==="cyan"?"#37d5ff":"#ff2d7e",isAI:true});
      n++;
    }
  }
  mp.roster=roster;mp.started=true;
  var wire=roster.map(function(r){
    return {id:r.id,name:r.name,team:r.team,color:r.color,isAI:!!r.isAI};
  });
  mpBroadcast({t:"start",kind:"arena",roster:wire,mode:matchMode});
  roster.forEach(function(r){r.isLocal=(r.id===mp.myId);r.remote=!r.isLocal&&!r.isAI;});
  gameMode="match";endless=false;setARMode(false);stopCamera();
  beginPlay();
}
function mpBroadcast(msg){
  Object.keys(mp.conns).forEach(function(id){
    try{mp.conns[id].send(msg);}catch(e){}
  });
}
function mpSend(msg){
  if(mp.conn&&mp.conn.open){try{mp.conn.send(msg);}catch(e){}}
}
function mpBroadcastSnapshot(){
  if(!mp.isHost||!mp.started)return;
  syncLocalRecord();
  mpBroadcast({t:"snap",timer:matchTimeLeft,teams:teamScores,
    players:participants.map(function(p){
      return {id:p.id,x:p.isLocal?playerPos.x:p.pos.x,z:p.isLocal?playerPos.z:p.pos.z,
        yaw:p.isLocal?currentYaw():p.yaw,hp:Math.round(p.isLocal?hp:p.hp),
        shield:Math.round(p.isLocal?shield:p.shield),alive:p.isLocal?!localDead:p.alive,
        score:p.score,kills:p.kills,deaths:p.deaths};
    })});
}
function applySnapshot(msg){
  matchTimeLeft=msg.timer;teamScores=msg.teams||teamScores;
  (msg.players||[]).forEach(function(sp){
    var p=participants.filter(function(q){return q.id===sp.id;})[0];
    if(!p)return;
    p.score=sp.score;p.kills=sp.kills;p.deaths=sp.deaths;
    if(p.isLocal){
      if(sp.alive&&localDead){respawnLocal();}
      if(!localDead){hp=sp.hp;shield=sp.shield;
        if(hp<=0){hp=0;localDeath(null);}}
      score=sp.score;kills=sp.kills;
    }else{
      p.targetPos.set(sp.x,0,sp.z);p.yaw=sp.yaw;
      p.hp=sp.hp;p.shield=sp.shield;
      if(sp.alive&&!p.alive){p.alive=true;p.group.visible=true;p.pos.copy(p.targetPos);}
      if(!sp.alive&&p.alive){p.alive=false;p.group.visible=false;
        burst(new THREE.Vector3(p.pos.x,1.3,p.pos.z),0xff2d55,36,6,2);}
      updateParticipantBar(p);
    }
  });
  updateHUD();
}
function mpTick(dt){
  if(!mp.started||state!=="playing"||gameMode==="versus")return;
  if(mp.isHost){
    mp.snapT-=dt;
    if(mp.snapT<=0){mp.snapT=0.1;mpBroadcastSnapshot();}
    $("connStatus").textContent="HOST · ROOM "+mp.code+" · "+participants.length+" PLAYERS";
  }else{
    mp.moveT-=dt;
    if(mp.moveT<=0){mp.moveT=0.1;
      mpSend({t:"move",x:playerPos.x,z:playerPos.z,yaw:currentYaw()});}
    mp.pingT-=dt;
    if(mp.pingT<=0){mp.pingT=2;mpSend({t:"ping",at:performance.now()});}
    $("connStatus").textContent="ROOM "+mp.code+" · "+(mp.ping?mp.ping+" MS":"…");
  }
}

/* ---------- expansion input ---------- */
function bindExpansionInput(){
  document.querySelectorAll(".wepBtn").forEach(function(b){
    b.addEventListener("click",function(){audioInit();switchWeapon(+b.dataset.wep);});
  });
  var gBtn=$("grenadeBtn");
  gBtn.addEventListener("pointerdown",function(ev){
    ev.preventDefault();audioInit();
    if(canThrowGrenade()){grenadeAimHeld=true;updateTrajectory();}
  });
  ["pointerup","pointerleave","pointercancel"].forEach(function(t){
    gBtn.addEventListener(t,function(){
      if(grenadeAimHeld)throwGrenade();else hideTrajectory();
    });
  });
  // joystick
  var joy=$("joy"),knob=$("joyKnob"),joyId=null;
  function joyMove(ev){
    var r=joy.getBoundingClientRect();
    var dx=(ev.clientX-(r.left+r.width/2))/(r.width/2);
    var dy=(ev.clientY-(r.top+r.height/2))/(r.height/2);
    var len=Math.hypot(dx,dy);
    if(len>1){dx/=len;dy/=len;}
    joyVec.x=dx;joyVec.y=dy;
    knob.style.transform="translate("+(dx*32)+"px,"+(dy*32)+"px)";
  }
  joy.addEventListener("pointerdown",function(ev){
    ev.preventDefault();audioInit();joyId=ev.pointerId;
    joy.setPointerCapture(ev.pointerId);joyMove(ev);
  });
  joy.addEventListener("pointermove",function(ev){if(ev.pointerId===joyId)joyMove(ev);});
  ["pointerup","pointercancel"].forEach(function(t){
    joy.addEventListener(t,function(){
      joyId=null;joyVec.x=0;joyVec.y=0;knob.style.transform="";
    });
  });
  // identity / team / colour
  $("teamCyan").addEventListener("click",function(){
    myTeam="cyan";$("teamCyan").classList.add("sel");$("teamMagenta").classList.remove("sel");
  });
  $("teamMagenta").addEventListener("click",function(){
    myTeam="magenta";$("teamMagenta").classList.add("sel");$("teamCyan").classList.remove("sel");
  });
  document.querySelectorAll(".swatch").forEach(function(sw){
    sw.addEventListener("click",function(){
      myColor=sw.dataset.color;
      document.querySelectorAll(".swatch").forEach(function(s){s.classList.toggle("sel",s===sw);});
    });
  });
  $("aiFillBtn").addEventListener("click",function(){
    aiFill=!aiFill;
    $("aiFillBtn").textContent="AI FILL TO 6: "+(aiFill?"ON":"OFF");
    $("aiFillBtn").classList.toggle("sel",aiFill);
  });
  $("markerColorBtn").addEventListener("click",function(){
    markerPreset=(markerPreset+1)%MARKER_PRESETS.length;
    markerRGB=MARKER_PRESETS[markerPreset].rgb.slice();
    $("markerColorBtn").textContent="MARKER: "+MARKER_PRESETS[markerPreset].name;
  });
  $("helpBtn").addEventListener("click",function(){$("helpScreen").classList.remove("hidden");});
  $("helpClose").addEventListener("click",function(){
    $("helpScreen").classList.add("hidden");
    if(state==="paused")$("pauseScreen").classList.remove("hidden");
  });
  $("playAIMatch").addEventListener("click",function(){
    audioInit();readIdentity();
    mp.started=false;gameMode="match";endless=false;
    stopCamera();setARMode(false);enableGyro();
    beginPlay();
  });
  $("playMarker").addEventListener("click",function(){
    audioInit();readIdentity();
    mp.started=false;gameMode="marker";endless=false;
    $("startNote").textContent="Requesting camera for marker detection…";
    var camP=startCamera();
    enableGyro();
    camP.then(function(){
      setARMode(true);beginPlay();
    }).catch(function(err){
      gameMode="survival";setARMode(false);
      $("startNote").textContent=cameraErrorMessage(err)+" Marker Duel needs the camera — launching the arena instead.";
      permStatus(cameraErrorMessage(err));
      beginPlay();
    });
  });
  $("createRoomBtn").addEventListener("click",createRoom);
  $("joinRoomBtn").addEventListener("click",function(){joinRoom();});
  $("makeOfferBtn").addEventListener("click",makeOffer);
  $("makeAnswerBtn").addEventListener("click",makeAnswer);
  $("acceptAnswerBtn").addEventListener("click",acceptAnswer);
  $("startMatchBtn").addEventListener("click",hostStartMatch);
  $("copyCodeBtn").addEventListener("click",function(){
    var code=$("signalOut").value;
    if(!code){mpStatus("No code yet — create an invite code (host, step 1) or a reply code (friend, step 2) first.");return;}
    function done(){mpStatus("Code copied — send it to your friend in any chat app.");}
    if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(code).then(done).catch(function(){$("signalOut").select();mpStatus("Code selected — copy it manually and send it to your friend.");});
    }else{$("signalOut").select();mpStatus("Code selected — copy it manually and send it to your friend.");}
  });
  $("shareCodeBtn").addEventListener("click",function(){
    audioInit();
    var code=$("signalOut").value;
    if(!code){mpStatus("No code yet — create an invite code (host, step 1) or a reply code (friend, step 2) first.");return;}
    if(navigator.share){
      navigator.share({title:"Lightstrike AR room code",text:code}).then(function(){
        mpStatus("Code shared ✓ — your friend pastes it in the room box (iPhone or Android) and sends their reply back.");
      }).catch(function(err){
        if(err&&err.name!=="AbortError")mpStatus("Share didn't open — tap COPY MY CODE and paste it into your chat instead.");
      });
    }else{
      $("copyCodeBtn").click();
    }
  });
  // pause extras
  $("volSlider").addEventListener("input",function(ev){
    audioInit();setVolume((+ev.target.value)/100);
    var v2=$("volSlider2");if(v2)v2.value=ev.target.value;
  });
  $("calmBtn").addEventListener("click",function(){
    calmMode=!calmMode;
    $("calmBtn").textContent="REDUCED INTENSITY: "+(calmMode?"ON":"OFF");
    $("calmBtn").classList.toggle("sel",calmMode);
  });
  $("qualityBtn").addEventListener("click",function(){
    qualityMode=qualityMode==="auto"?"high":qualityMode==="high"?"low":"auto";
    pixelScale=qualityMode==="high"?1:qualityMode==="low"?0.55:pixelScale;
    applyQuality();
    $("qualityBtn").textContent="GRAPHICS: "+qualityMode.toUpperCase();
  });
  $("markerCalibBtn").addEventListener("click",calibrateMarkerColour);
}

/* ================= NATIVE-APP SIDE TAB =================
   iOS: edge tab -> bottom sheet -> navigator.share opens the iOS share
   sheet directly so Add to Home Screen is one scroll away. The page URL
   is only shared/copied when this page is top-level (the deployed site);
   inside an embedded shell the internal address is never exposed.
   Android: captures beforeinstallprompt for a real install button. */
var deferredInstall=null;
window.addEventListener("beforeinstallprompt",function(ev){
  ev.preventDefault();deferredInstall=ev;updateAppTab();
});
window.addEventListener("appinstalled",function(){
  deferredInstall=null;updateAppTab();
});
function isTopLevel(){try{return window.self===window.top;}catch(e){return false;}}
function updateAppTab(){
  var tab=$("appTab");if(!tab)return;
  var inGame=(typeof state!=="undefined"&&state==="playing");
  if(inGame){tab.classList.remove("show");return;}
  if(isStandalone()){
    tab.textContent="✓ FULLSCREEN APP";
    tab.classList.add("show","done");
    return;
  }
  tab.classList.remove("done");
  if(isIOS()){
    tab.textContent="📱 iPHONE APP · FULLSCREEN";
    tab.classList.add("show");
  }else if(deferredInstall){
    tab.textContent="📱 INSTALL APP · FULLSCREEN";
    tab.classList.add("show");
  }else{
    tab.classList.remove("show");
  }
}
function openAppSheet(){
  audioInit();sfx.ui();
  var status=$("appSheetStatus");
  if(isStandalone()){
    $("appSheetTag").textContent="You're already running the home-screen app — fullscreen, no browser bars. Nothing else to set up.";
    $("appSteps").style.display="none";
    $("appShareBtn").style.display="none";
    $("appCopyBtn").style.display="none";
    status.textContent="Fullscreen ✓";
  }else if(deferredInstall&&!isIOS()){
    $("appSheetTag").textContent="Install Lightstrike AR as an app: fullscreen, home-screen icon, no browser bars.";
    $("appSteps").style.display="none";
    $("appShareBtn").innerHTML="<span>📱 INSTALL APP</span>";
    status.textContent="";
  }else{
    $("appSteps").style.display="";
    $("appShareBtn").style.display="";
    $("appCopyBtn").style.display="";
    $("appShareBtn").innerHTML="<span>⤴ OPEN SHARE MENU</span>";
    status.textContent=isTopLevel()?""
      :"Tip: for Add to Home Screen, open this game in Safari first, then use Share ⤴ there.";
  }
  $("appSheet").classList.add("show");
}
function closeAppSheet(){$("appSheet").classList.remove("show");}
function bindAppTab(){
  $("appTab").addEventListener("click",openAppSheet);
  $("appCloseBtn").addEventListener("click",function(){
    sfx.ui();closeAppSheet();
    if(state==="paused")$("pauseScreen").classList.remove("hidden");
  });
  $("appSheet").addEventListener("click",function(ev){
    if(ev.target===$("appSheet"))closeAppSheet();
  });
  $("appShareBtn").addEventListener("click",function(){
    audioInit();
    var status=$("appSheetStatus");
    if(deferredInstall&&!isIOS()){
      deferredInstall.prompt();
      deferredInstall.userChoice.then(function(choice){
        status.textContent=choice&&choice.outcome==="accepted"
          ?"Installing ✓ — open Lightstrike AR from your home screen."
          :"Install dismissed — tap INSTALL APP any time to retry.";
        if(choice&&choice.outcome==="accepted")deferredInstall=null;
        updateAppTab();
      }).catch(function(){});
      return;
    }
    if(navigator.share){
      var payload={title:"Lightstrike AR",text:"Lightstrike AR — AR shooting game"};
      if(isTopLevel())payload.url=location.href;
      navigator.share(payload).then(function(){
        status.textContent="Now scroll in that menu and tap Add to Home Screen → Add.";
      }).catch(function(err){
        if(err&&err.name!=="AbortError")
          status.textContent="Share menu didn't open — use Safari's Share ⤴ button, then Add to Home Screen.";
      });
    }else{
      status.textContent="Use Safari's Share ⤴ button at the bottom of the screen, then scroll to Add to Home Screen → Add.";
    }
  });
  $("appCopyBtn").addEventListener("click",function(){
    audioInit();
    var status=$("appSheetStatus");
    if(!isTopLevel()){
      status.textContent="Open this game in Safari to copy its link, then Share ⤴ → Add to Home Screen.";
      return;
    }
    function done(){status.textContent="Link copied ✓ — paste it in Safari, then Share ⤴ → Add to Home Screen.";}
    if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(location.href).then(done).catch(function(){
        status.textContent="Copy was blocked — long-press the address bar in Safari to copy the link.";
      });
    }else{
      status.textContent="Long-press the address bar in Safari to copy the link.";
    }
  });
}


/* ================= SIDE MENU (☰) + GUN SELECT =================
   Non-essential controls live in the drawer so the play screen stays
   clean. Opening it pauses the game; Resume / ✕ / scrim tap returns. */
var menuOpen=false,menuPausedGame=false,gunFromMenu=false;
function syncMenuLabels(){
  var sl=$("menuSoundLabel");
  if(sl)sl.innerHTML=(muted?"SOUND: OFF":"SOUND: ON")+"<small>Gunfire, reloads, announcements</small>";
  var q=$("menuQualityLabel");
  if(q)q.innerHTML="GRAPHICS: "+qualityMode.toUpperCase()+"<small>Auto keeps 60 FPS</small>";
  var c=$("menuCalmLabel");
  if(c)c.innerHTML="REDUCED INTENSITY: "+(calmMode?"ON":"OFF")+"<small>Less shake &amp; flash</small>";
  var v=$("volSlider2");if(v)v.value=Math.round(userVolume*100);
  var gs=$("gyroSensSlider");if(gs)gs.value=Math.round(gyroSens*100);
  var gv=$("gyroSensVal");if(gv)gv.textContent=Math.round(gyroSens*100)+"%";
  updateGyroUI();
  var ms=$("menuStatsSub");
  if(ms)ms.textContent=stats.matches+" matches · "+stats.wins+" wins · "+
    (stats.shots?Math.min(100,Math.round(stats.hits/stats.shots*100)):0)+"% accuracy — on-device";
  syncGunCards();
}
function openSideMenu(){
  audioInit();sfx.ui();
  if(state==="playing"){pauseGame();menuPausedGame=true;$("pauseScreen").classList.add("hidden");}
  else menuPausedGame=false;
  menuOpen=true;syncMenuLabels();
  $("sideMenu").classList.add("open");$("menuScrim").classList.add("open");
}
function closeSideMenu(resume){
  if(!menuOpen)return;
  menuOpen=false;
  $("sideMenu").classList.remove("open");$("menuScrim").classList.remove("open");
  if(resume&&menuPausedGame&&state==="paused")resumeGame();
  menuPausedGame=false;
}
function openGunPanel(fromMenu){
  audioInit();sfx.ui();
  gunFromMenu=!!fromMenu;
  if(fromMenu){menuOpen=false;$("sideMenu").classList.remove("open");$("menuScrim").classList.remove("open");}
  $("gunHint").textContent=state==="paused"
    ?"Tap a gun to equip it instantly — switching cancels any reload. Then DONE to get back in."
    :"Pick before the match — switch any time in-game with the weapon chips or keys 1 · 2 · 3. Switching cancels a reload.";
  $("gunCloseLabel").textContent=state==="paused"?"DONE — BACK TO MENU":"DONE — BACK";
  syncGunCards();
  $("gunScreen").classList.remove("hidden");
}
function closeGunPanel(){
  $("gunScreen").classList.add("hidden");
  if(gunFromMenu&&state==="paused"){
    gunFromMenu=false;menuOpen=true;menuPausedGame=true;syncMenuLabels();
    $("sideMenu").classList.add("open");$("menuScrim").classList.add("open");
  }
}
function bindMenuInput(){
  $("menuBtn").addEventListener("click",openSideMenu);
  $("menuCloseBtn").addEventListener("click",function(){sfx.ui();closeSideMenu(true);});
  $("menuScrim").addEventListener("click",function(){closeSideMenu(true);});
  $("menuResumeBtn").addEventListener("click",function(){sfx.ui();closeSideMenu(true);});
  $("menuGunBtn").addEventListener("click",function(){openGunPanel(true);});
  $("gunSelectBtn").addEventListener("click",function(){openGunPanel(false);});
  $("pauseGunBtn").addEventListener("click",function(){
    $("pauseScreen").classList.add("hidden");openGunPanel(true);
  });
  $("gunCloseBtn").addEventListener("click",function(){sfx.ui();closeGunPanel();});
  document.querySelectorAll(".gunCard").forEach(function(c){
    c.addEventListener("click",function(){audioInit();selectGun(+c.dataset.gun);});
  });
  // drawer actions that should drop you straight back into the game
  ["camBtn","gyroBtn","soundBtn","fsBtn"].forEach(function(id){
    $(id).addEventListener("click",function(){
      setTimeout(function(){syncMenuLabels();closeSideMenu(true);},60);
    });
  });
  $("menuBoardBtn").addEventListener("click",function(){
    if(gameMode!=="match"&&gameMode!=="versus"){banner("LEADERBOARD","Rankings appear in match modes");return;}
    closeSideMenu(true);toggleLeaderboard();
  });
  $("menuQualityBtn").addEventListener("click",function(){$("qualityBtn").click();syncMenuLabels();});
  $("menuCalmBtn").addEventListener("click",function(){$("calmBtn").click();syncMenuLabels();});
  $("menuMarkerBtn").addEventListener("click",function(){
    closeSideMenu(false);menuPausedGame=false;
    if(state==="paused")$("pauseScreen").classList.remove("hidden");
    calibrateMarkerColour();
  });
  $("menuHelpBtn").addEventListener("click",function(){
    closeSideMenu(false);menuPausedGame=false;
    $("helpScreen").classList.remove("hidden");
  });
  $("menuAppBtn").addEventListener("click",function(){
    closeSideMenu(false);menuPausedGame=false;openAppSheet();
  });
  $("menuQuitBtn").addEventListener("click",function(){
    closeSideMenu(false);menuPausedGame=false;toTitle();
  });
  $("volSlider2").addEventListener("input",function(ev){
    audioInit();setVolume((+ev.target.value)/100);
    $("volSlider").value=ev.target.value;syncMenuLabels();
  });
  $("gyroSensSlider").addEventListener("input",function(ev){
    gyroSens=(+ev.target.value)/100;
    $("gyroSensVal").textContent=ev.target.value+"%";
  });
}

/* ================= SHORT ROOM CODES + MY STATS =================
   Short codes: a free PeerJS cloud broker is loaded lazily, only when
   a room is created/joined, purely to introduce the two phones. The
   host registers peer id "lightstrike-<code>"; guests connect to it.
   Gameplay then flows directly phone-to-phone over the same data
   channel protocol as the long-code flow, which stays as an explicit
   fallback when the broker is blocked. Solo play never loads it.
   Stats: on-device only (localStorage where available, memory
   otherwise). Optional Vercel Analytics custom events fire only if
   the deployment provides window.va; absence is silent. No camera,
   location or personal data is ever sent. */
var STATS_KEY="lightstrike-stats-v1";
var stats={sessions:0,matches:0,wins:0,kills:0,shots:0,hits:0,playSec:0,
  roomsCreated:0,roomsJoined:0,lastPlayed:0};
var statsRecorded=true,statsFromMenu=false,statsResetArm=false;
function statsLoad(){
  try{
    var raw=window.localStorage.getItem(STATS_KEY);
    if(raw){var d=JSON.parse(raw);
      Object.keys(stats).forEach(function(k){if(typeof d[k]==="number")stats[k]=d[k];});}
  }catch(e){}
}
function statsSave(){
  try{window.localStorage.setItem(STATS_KEY,JSON.stringify(stats));}catch(e){}
}
function vaEvent(name,data){
  try{if(typeof window.va==="function")window.va("event",{name:name,data:data||{}});}catch(e){}
  /* Mirror the same anonymous event to Google Analytics 4 via the
     dataLayer (container GTM-5P3KH5JP). Fire-and-forget: if Google
     is unreachable this only queues in memory and never blocks play. */
  try{
    window.dataLayer=window.dataLayer||[];
    var payload={event:name};var d=data||{};
    for(var k in d)if(Object.prototype.hasOwnProperty.call(d,k))payload[k]=d[k];
    window.dataLayer.push(payload);
  }catch(e){}
}
function statsMatchStart(){
  stats.matches++;stats.lastPlayed=Date.now();statsRecorded=false;statsSave();
  vaEvent("game_start",{mode:gameMode});
  vaEvent("match_start",{mode:gameMode,kind:roomKind});
  if(gameMode==="versus")vaEvent("ar_versus_start",{});
}
function statsRecordResult(won){
  if(statsRecorded)return;statsRecorded=true;
  if(won)stats.wins++;
  stats.kills+=kills;stats.shots+=shots;stats.hits+=hits;
  stats.playSec+=Math.round(timeAlive);
  stats.lastPlayed=Date.now();statsSave();
}
function fmtPlayTime(sec){
  sec=Math.max(0,Math.round(sec));
  if(sec<60)return sec+"s";
  var m=Math.floor(sec/60);
  if(m<60)return m+"m";
  return Math.floor(m/60)+"h "+(m%60)+"m";
}
function renderStats(){
  var el=$("statsGrid");if(!el)return;
  var live=(state==="playing"||state==="paused")&&!statsRecorded?timeAlive:0;
  var acc=stats.shots?Math.min(100,Math.round(stats.hits/stats.shots*100)):0;
  var rows=[
    ["Sessions",stats.sessions],
    ["Matches played",stats.matches],
    ["Wins",stats.wins],
    ["Kills / elims",stats.kills],
    ["Shots fired",stats.shots],
    ["Accuracy",acc+"%"],
    ["Play time",fmtPlayTime(stats.playSec+live)],
    ["Rooms created",stats.roomsCreated],
    ["Rooms joined",stats.roomsJoined],
    ["Last played",stats.lastPlayed?new Date(stats.lastPlayed).toLocaleDateString():"—"]
  ];
  el.innerHTML=rows.map(function(r){
    return "<div class='statCell'><b>"+r[1]+"</b><span>"+r[0]+"</span></div>";
  }).join("");
}
function openStats(fromMenu){
  audioInit();sfx.ui();
  statsFromMenu=!!fromMenu;
  if(fromMenu){menuOpen=false;$("sideMenu").classList.remove("open");$("menuScrim").classList.remove("open");}
  statsResetArm=false;$("statsResetLabel").textContent="RESET STATS";
  renderStats();
  $("statsScreen").classList.remove("hidden");
}
function closeStats(){
  $("statsScreen").classList.add("hidden");
  if(statsFromMenu&&state==="paused"){
    statsFromMenu=false;menuOpen=true;menuPausedGame=true;syncMenuLabels();
    $("sideMenu").classList.add("open");$("menuScrim").classList.add("open");
  }
}

/* ---------- short room codes (PeerJS broker, lazy) ---------- */
var CODE_ALPHABET="ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L look-alikes
var peerLibPromise=null,myPeer=null,shortCode="",brokerBusy=false;
function genRoomCode(){
  var c="";
  for(var i=0;i<6;i++)c+=CODE_ALPHABET[Math.floor(Math.random()*CODE_ALPHABET.length)];
  return c;
}
function extractRoomCode(text){
  var raw=String(text||"").toUpperCase();
  var link=raw.match(/[?&]ROOM=([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6})/);if(link)return link[1];
  var m=raw.match(/CODE[^A-Z0-9]*([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6})/);
  if(m)return m[1];
  var tokens=raw.match(/[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}/g);
  if(tokens){
    for(var i=0;i<tokens.length;i++)if(/[0-9]/.test(tokens[i]))return tokens[i];
    return tokens[0];
  }
  var cleaned=raw.replace(/[^ABCDEFGHJKMNPQRSTUVWXYZ23456789]/g,"");
  return cleaned.length===6?cleaned:"";
}
function loadPeerLib(){
  if(window.Peer)return Promise.resolve();
  if(peerLibPromise)return peerLibPromise;
  peerLibPromise=new Promise(function(resolve,reject){
    var urls=["peer-1.5.5.js",
      "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js",
      "https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js"
    ];
    var i=0;
    (function tryNext(){
      if(i>=urls.length){peerLibPromise=null;reject(new Error("broker lib blocked"));return;}
      var s=document.createElement("script");
      s.src=urls[i++];s.async=true;
      s.onload=function(){if(window.Peer)resolve();else tryNext();};
      s.onerror=function(){if(s.parentNode)s.parentNode.removeChild(s);tryNext();};
      document.head.appendChild(s);
    })();
  });
  return peerLibPromise;
}
function peerOpts(){return {debug:0,config:{iceServers:RTC_CFG.iceServers}};}
function destroyPeer(){
  if(myPeer){try{myPeer.destroy();}catch(e){}myPeer=null;}
}
function showLongCode(){var d=$("longCodeBox");if(d)d.open=true;}
function showHostCode(code){
  $("hostCodeBig").textContent=code;
  $("hostCodePanel").classList.add("show");
}
function brokerLoadFailed(){
  brokerBusy=false;showLongCode();
  mpStatus("Couldn't load the room service — this network may be blocking it. Use the long invite/reply code below instead (no broker needed), or play AI Match instantly.");
}
/* Adapt a PeerJS DataConnection to the conn shape the game already
   uses for manual WebRTC: conn.send(obj), conn.open, and
   conn.dc.addEventListener("open"|"message"|"close") with ev.data. */
function peerConnAdapter(pconn){
  var handlers={open:[],message:[],close:[]};
  var conn={pc:null,open:false,_playerId:null,peerConn:pconn,
    dc:{addEventListener:function(t,f){if(handlers[t])handlers[t].push(f);}},
    send:function(obj){if(pconn.open){try{pconn.send(obj);}catch(e){}}}};
  function emit(t,ev){handlers[t].slice().forEach(function(f){try{f(ev);}catch(e){}});}
  pconn.on("open",function(){conn.open=true;emit("open",{});});
  pconn.on("data",function(data){
    emit("message",{data:typeof data==="string"?data:JSON.stringify(data)});
  });
  pconn.on("close",function(){conn.open=false;emit("close",{});});
  pconn.on("error",function(){});
  if(pconn.open){conn.open=true;setTimeout(function(){emit("open",{});},0);}
  return conn;
}
function hostShortRoom(attempt){
  readIdentity();audioInit();
  if(brokerBusy&&!attempt){mpStatus("Still creating your room — give it a few seconds.");return;}
  setupHostLobby();
  brokerBusy=true;
  mpStatus("Creating your room… contacting the free room broker (a few seconds). Solo and AI play are unaffected.");
  loadPeerLib().then(function(){
    destroyPeer();
    shortCode=genRoomCode();mp.code=shortCode;
    var peer;
    try{peer=new Peer("lightstrike-"+shortCode.toLowerCase(),peerOpts());}
    catch(e){brokerLoadFailed();return;}
    myPeer=peer;
    var settled=false;
    var timer=setTimeout(function(){
      if(settled)return;settled=true;brokerBusy=false;showLongCode();
      mpStatus("The room broker didn't answer in time — it may be blocked on this network. Tap CREATE ROOM to retry, or use the long invite/reply code below (works with no broker). AI Match always works.");
    },15000);
    peer.on("open",function(){
      settled=true;clearTimeout(timer);brokerBusy=false;
      showHostCode(shortCode);showQR(shortCode);
      stats.roomsCreated++;stats.lastPlayed=Date.now();statsSave();
      vaEvent("room_created",{kind:roomKind});
      updateGyroUI();
      mpStatus("Room ready ✓ Your code is "+shortCode+" — share it with your friend (iPhone or Android). Motion aiming: "+(gyroEnabled()?"ON ✓":"OFF — tap ENABLE MOTION AIMING above")+". Waiting for them to join… "+
        (roomKind==="versus"?"AR Versus setup opens automatically when they connect."
                             :"then tap START MATCH (AI fills empty slots if enabled)."));
    });
    peer.on("connection",function(pconn){
      hostWireConn(peerConnAdapter(pconn));
    });
    peer.on("error",function(err){
      var type=err&&err.type||"network";
      if(type==="unavailable-id"&&(attempt||0)<5){
        clearTimeout(timer);brokerBusy=false;
        hostShortRoom((attempt||0)+1); // code collision: mint a fresh code
        return;
      }
      if(settled)return;settled=true;clearTimeout(timer);brokerBusy=false;showLongCode();
      mpStatus(type==="browser-incompatible"
        ?"This browser can't do direct multiplayer — try Safari on iPhone or Chrome on Android. AI Match works instantly."
        :"Couldn't reach the room broker ("+type+"). It may be blocked on this network — tap CREATE ROOM to retry, or use the long invite/reply code below (no broker needed).");
    });
    peer.on("disconnected",function(){try{peer.reconnect();}catch(e){}});
  }).catch(brokerLoadFailed);
}
function joinShortRoom(){
  readIdentity();audioInit();
  if(brokerBusy){mpStatus("Still connecting — give it a few seconds.");return;}
  var code=extractRoomCode($("shortCodeIn").value);
  if(!code){
    mpStatus("Enter the 6-character room code from your friend (letters + numbers, e.g. K7P2QX). Codes never contain 0, O, 1, I or L — check for look-alike letters.");
    $("shortCodeIn").focus();return;
  }
  $("shortCodeIn").value=code;
  setupGuestLobby();
  shortCode=code;mp.code=code;
  brokerBusy=true;
  mpStatus("Joining room "+code+"… contacting the room broker.");
  loadPeerLib().then(function(){
    destroyPeer();
    var peer;
    try{peer=new Peer(peerOpts());}
    catch(e){brokerLoadFailed();return;}
    myPeer=peer;
    var done=false;
    var timer=setTimeout(function(){
      if(done)return;done=true;brokerBusy=false;showLongCode();
      mpStatus("Couldn't reach room "+code+" in time. Check the code, make sure the host still has the room open on this page, and that both phones have internet. Or use the long invite/reply code below.");
    },20000);
    peer.on("open",function(){
      if(done)return;
      mpStatus("Broker reached ✓ Connecting to room "+code+"…");
      var pconn;
      try{pconn=peer.connect("lightstrike-"+code.toLowerCase(),{reliable:true});}
      catch(e){done=true;clearTimeout(timer);brokerBusy=false;showLongCode();
        mpStatus("Couldn't connect to room "+code+" — use the long invite/reply code below, or play AI Match.");return;}
      var conn=peerConnAdapter(pconn);
      mp.conn=conn;
      conn.dc.addEventListener("open",function(){
        done=true;clearTimeout(timer);brokerBusy=false;
        conn.send({t:"hello",v:2,name:myName,team:myTeam,color:myColor});
        stats.roomsJoined++;stats.lastPlayed=Date.now();statsSave();
        vaEvent("room_joined",{kind:roomKind});
        updateGyroUI();
        mpStatus("Connected to room "+code+" ✓ Motion aiming: "+(gyroEnabled()?"ON ✓":"OFF — tap ENABLE MOTION AIMING above")+". Waiting for the host…");
      });
      conn.dc.addEventListener("message",function(ev){
        var msg;try{msg=JSON.parse(ev.data);}catch(e){return;}
        clientOnData(msg);
      });
      conn.dc.addEventListener("close",function(){
        conn.open=false;
        mpStatus("Disconnected from room "+code+". Rejoin with the same code if the host still has it open, or ask for a fresh code. Or jump into AI Match.");
        if(mp.started)$("connStatus").textContent="DISCONNECTED";linkLost(conn);
      });
    });
    peer.on("error",function(err){
      if(done)return;
      var type=err&&err.type||"network";
      done=true;clearTimeout(timer);brokerBusy=false;
      if(type==="peer-unavailable"){
        mpStatus("No room found with code "+code+" — check the code with your friend and make sure they tapped CREATE ROOM and kept this page open. Codes are exact and never contain 0, O, 1, I or L.");
      }else{
        showLongCode();
        mpStatus(type==="browser-incompatible"
          ?"This browser can't do direct multiplayer — try Safari on iPhone or Chrome on Android. AI Match works instantly."
          :"Room broker error ("+type+"). It may be blocked on this network — use the long invite/reply code below (no broker needed), or play AI Match.");
      }
    });
    peer.on("disconnected",function(){try{peer.reconnect();}catch(e){}});
  }).catch(brokerLoadFailed);
}
function roomShareText(){
  var t="Join my Lightstrike AR game · "+shortCode+" · Open the link and tap Join. No install needed.";
  if(isTopLevel()){
    var base=location.href.split("#")[0].split("?")[0];
    t+="\n"+base+"?room="+shortCode;
  }
  return t;
}
function copyRoomText(text,doneMsg){
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(function(){mpStatus(doneMsg);})
      .catch(function(){mpStatus("Copy was blocked — long-press the code to copy it manually: "+shortCode);});
  }else{
    mpStatus("Copy this manually: "+text);
  }
}
function bindRoomStatsInput(){
  $("hostShortBtn").addEventListener("click",function(){enableGyro();hostShortRoom(0);});
  $("joinShortBtn").addEventListener("click",function(){enableGyro();joinShortRoom();});
  $("roomMotionBtn").addEventListener("click",function(){
    audioInit();
    enableGyro().then(function(ok){
      mpStatus(ok?"Motion aiming ON ✓ — you'll aim by moving your phone in the match. Dragging also works to fine-tune."
                 :"Motion permission wasn't granted — tap ENABLE MOTION AIMING again and choose Allow, or aim by dragging in the match.");
      updateGyroUI();
    });
  });
  $("shortCodeIn").addEventListener("input",function(ev){
    var el=ev.target,raw=el.value;
    if(raw.length>6){
      var c=extractRoomCode(raw);
      if(c){el.value=c;return;}
    }
    el.value=raw.toUpperCase().replace(/[^ABCDEFGHJKMNPQRSTUVWXYZ23456789]/g,"").slice(0,6);
  });
  $("shortCodeIn").addEventListener("keydown",function(ev){
    if(ev.key==="Enter"){enableGyro();joinShortRoom();}
  });
  $("copyShortBtn").addEventListener("click",function(){
    audioInit();
    if(!shortCode){mpStatus("Create a room first to get your 6-character code.");return;}
    copyRoomText(shortCode,"Code "+shortCode+" copied — send it to your friend in any chat app.");
  });
  $("shareShortBtn").addEventListener("click",function(){
    audioInit();
    if(!shortCode){mpStatus("Create a room first to get your 6-character code.");return;}
    var text=roomShareText();
    if(navigator.share){
      navigator.share({title:"Lightstrike AR room "+shortCode,text:text}).then(function(){
        mpStatus("Invite shared ✓ — your friend opens the game and joins with "+shortCode+".");
      }).catch(function(err){
        if(err&&err.name!=="AbortError")
          copyRoomText(text,"Share didn't open — invite text copied, paste it into your chat.");
      });
    }else{
      copyRoomText(text,"Invite copied — paste it into WhatsApp/chat for your friend.");
    }
  });
  $("menuStatsBtn").addEventListener("click",function(){openStats(true);});
  $("startStatsBtn").addEventListener("click",function(){openStats(false);});
  $("statsCloseBtn").addEventListener("click",function(){sfx.ui();closeStats();});
  $("statsResetBtn").addEventListener("click",function(){
    audioInit();sfx.ui();
    if(!statsResetArm){
      statsResetArm=true;
      $("statsResetLabel").textContent="TAP AGAIN TO CONFIRM RESET";
      setTimeout(function(){
        statsResetArm=false;$("statsResetLabel").textContent="RESET STATS";
      },3500);
      return;
    }
    statsResetArm=false;$("statsResetLabel").textContent="RESET STATS";
    Object.keys(stats).forEach(function(k){stats[k]=0;});
    stats.sessions=1;stats.lastPlayed=Date.now();statsSave();renderStats();
  });
}
function statsBoot(){
  statsLoad();
  stats.sessions++;stats.lastPlayed=Date.now();statsSave();
  renderStats();
  try{
    var rp=new URLSearchParams(location.search).get("room");
    if(rp){
      var c=extractRoomCode(rp);
      if(c){
        $("shortCodeIn").value=c;
        mpStatus("Room code "+c+" filled in from your friend's invite — tap JOIN ROOM to connect.");
        var rs=$("roomSec");
        if(rs)setTimeout(function(){rs.scrollIntoView({behavior:"smooth",block:"start"});},500);
      }
    }
  }catch(e){}
}

/* ================= BOOT ================= */
initGL();
playerPos=new THREE.Vector3(0,1.6,0);
onResize();
bindInput();
bindExpansionInput();
bindMenuInput();
bindVersusInput();
bindAppTab();
bindRoomStatsInput();
statsBoot();
syncGunCards();
updateOrientation();
updateFsButtons();
updateCamPill();
updateGyroUI();
setInterval(()=>{if(state==="title"&&!inSetup()&&gyroStateText()!==lastGyroState){lastGyroState=gyroStateText();updateGyroUI()}},1500);
var lastGyroState="";
updateAppTab();
if(isStandalone())
  permStatus("Fullscreen ✓ — launched from your home screen, no browser bars. Rotate sideways, enable camera + motion for AR, or jump straight in.");
renderer.domElement.style.visibility="hidden";
updateHUD();
positionCrosshair();
window.__LS={get state(){return state;},get enemies(){return enemies.length;},
  get ammo(){return ammo;},get arMode(){return arMode;},get camState(){return camState;},
  get score(){return score;},get hp(){return hp;},get portraitOverride(){return portraitOverride;},
  get gameMode(){return gameMode;},
  get performanceAR(){return {scans:scanCount,interval:actualInterval,cost:scanCost,ping:lag,light:noGL}},
  get gyro(){return {on:gyroOn,seen:gyroSeen,active:gyroActive(),enabled:gyroEnabled(),
    state:gyroStateText(),granted:gyroGranted,
    denied:gyroDenied,sens:gyroSens,
    q:[gyroQuat.x,gyroQuat.y,gyroQuat.z,gyroQuat.w],
    camQ:[camera.quaternion.x,camera.quaternion.y,camera.quaternion.z,camera.quaternion.w]};},
  enableGyro:enableGyro};
requestAnimationFrame(frame);
})();
