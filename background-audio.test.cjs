const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const src=fs.readFileSync(__dirname+"/game.js","utf8");
function part(a,b){const i=src.indexOf(a),j=src.indexOf(b,i+a.length);assert(i>=0&&j>i);return src.slice(i,j)}
const lifecycle=part("function bindGameLifecycle(){","var portraitOverride=");
{
 for(const event of ["visibilitychange","blur","pagehide","freeze"]){
  let closed=0,stopped=0,disconnected=0;
  const doc=new EventTarget(),win=new EventTarget();
  doc.hidden=false;
  const c={document:doc,window:win,state:"playing",navigator:{userActivation:{isActive:false}},
   clearInterval,setTimeout(){},keys:{KeyW:true},joyVec:{x:1,y:1},clearLock(){},
   pauseGame(){c.state="paused";c.stopAudio()},hasCamera:()=>false,updateOrientation(){},
   camStream:null,camStarting:null,
   backgroundAudioCreated:0,audioInit(){if(c.audioActive())c.backgroundAudioCreated++}};
  vm.runInNewContext(part("var AC=","function audioInit(){")+lifecycle,c);
  c.AC={currentTime:5,suspend:async()=>{},close:async()=>{closed++}};
  c.master={gain:{cancelScheduledValues(){throw new Error("already closed")},value:1},
   disconnect(){disconnected++}};
  const source={addEventListener(){},stop(){stopped++},disconnect(){disconnected++}};
  c.trackAudioSource(source);
  c.bindGameLifecycle();
  if(event==="visibilitychange")doc.hidden=true;
  (event==="blur"||event==="pagehide"?win:doc).dispatchEvent(new Event(event));
  assert.equal(closed,1,event+" closes context");
  assert.equal(stopped,1);assert.equal(c.AC,null);assert.equal(c.audioSources.size,0);
  assert.equal(c.state,"paused");assert.equal(c.audioBlocked,true);assert.equal(c.joyVec.x,0);
  doc.hidden=false;doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("pageshow"));win.dispatchEvent(new Event("focus"));
  assert.equal(c.audioBlocked,true);assert.equal(c.backgroundAudioCreated,0);
  // A delayed room start cannot enable audio without a fresh gesture.
  c.state="playing";c.activateGameAudio();assert.equal(c.audioBlocked,true);
  assert.equal(c.backgroundAudioCreated,0);
  c.navigator.userActivation.isActive=true;c.activateGameAudio();assert.equal(c.audioBlocked,false);
 }
}
console.log("Visibility, blur, pagehide and freeze simulations passed, including source cleanup errors and no automatic restart. Physical phone behavior is unverified.");
