const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const game=fs.readFileSync(__dirname+"/game.js","utf8");
const html=fs.readFileSync(__dirname+"/index.html","utf8");
function part(start,end){
  const a=game.indexOf(start),b=game.indexOf(end,a+1);
  assert(a>=0&&b>a,start);
  return game.slice(a,b);
}
assert.equal(html.match(/Harsh Trivedi/g).length,1);
assert.match(html,/<footer>By Harsh Trivedi<\/footer>/);
assert.equal(html.match(/>HOME</g).length,3);
assert.doesNotMatch(html,/>[^<>]*\bTITLE\b/);

async function testCamera(){
  let calls=0,stops=0,granted="granted",setup=true;
  const cam={videoWidth:640,setAttribute(){}},miniCam={};
  const stream=()=>{
    const track={readyState:"live",stop(){this.readyState="ended";stops++}};
    return {getTracks:()=>[track],getVideoTracks:()=>[track],active:true};
  };
  const c={document:{hidden:false},navigator:{
    permissions:{query:async()=>({state:granted})},
    mediaDevices:{getUserMedia:async constraints=>{calls++;assert.equal(constraints.audio,false);return stream()}}
  },$:id=>({cam,miniCam})[id],setText(){},updateCamPill(){},setARMode(){},mp:{},
    refreshVersusSetup(){},cameraErrorMessage(e){throw e},inSetup:()=>setup};
  vm.runInNewContext(part("var camStream=","function setARMode(")+
    part("function releaseStream(","function cameraErrorMessage("),c);
  await c.restoreSetupCamera();await c.camStarting;
  assert(c.hasCamera());assert.equal(calls,1);
  await Promise.all([c.startCamera(),c.startCamera()]);
  assert.equal(calls,1);
  c.stopCamera();assert.equal(stops,1);assert.equal(cam.srcObject,null);
  granted="prompt";await c.restoreSetupCamera();assert.equal(calls,1);
  granted="denied";await c.restoreSetupCamera();assert.equal(c.camState,"denied");assert.equal(calls,1);
  c.navigator.mediaDevices.getUserMedia=async()=>{calls++;throw Object.assign(new Error("denied"),{name:"NotAllowedError"})};
  await assert.rejects(c.startCamera(),{name:"NotAllowedError"});assert.equal(calls,2);
  let finish;
  c.navigator.mediaDevices.getUserMedia=()=>{calls++;return new Promise(resolve=>{finish=resolve})};
  const pending=c.startCamera();assert.equal(c.startCamera(),pending);
  setup=false;c.stopCamera();finish(stream());
  await assert.rejects(pending,{cameraCancelled:true});
  assert.equal(stops,2);assert.equal(calls,3);assert.equal(c.camStream,null);
}
async function testFullscreen(){
  let calls=0;
  const d={documentElement:{requestFullscreen(){calls++;d.fullscreenElement=this;return Promise.resolve()}},
    exitFullscreen(){d.fullscreenElement=null;return Promise.resolve()}};
  const f={document:d,navigator:{userActivation:{isActive:true}},window:{},screen:{},updateOrientation(){},updateFsButtons(){}};
  vm.runInNewContext(part("var portraitOverride=","function updateFsButtons("),f);
  f.portraitOverride=true;f.tryPlayFullscreen();
  assert.equal(calls,1);assert(await f.fsPending);
  f.toggleFullscreen();assert.equal(d.fullscreenElement,null);
  d.documentElement.requestFullscreen=()=>{calls++;return Promise.reject(new Error("blocked"))};
  assert.equal(await f.requestGameFullscreen(),false);assert.equal(calls,2);
}
async function testAudio(){
  let resumed=0,paused=0,closed=0;
  const a={document:{hidden:false},state:"title",clearInterval,URL,makeSilentLoop(){},startMusicLoop(){}};
  vm.runInNewContext(part("var AC=", "function makeSilentLoop(")+part("function audioActive(","/* Haptic feedback"),a);
  a.silentEl={paused:true,play(){this.paused=false},pause(){this.paused=true}};
  a.AC={state:"suspended",async resume(){this.state="running";resumed++},
    async suspend(){this.state="suspended";paused++},async close(){closed++}};
  a.master={gain:{value:0}};
  a.audioInit();assert.equal(resumed,0);
  a.state="playing";a.audioInit();assert.equal(resumed,1);assert.equal(a.silentEl.paused,false);
  a.state="paused";a.stopAudio();a.audioInit();
  assert.equal(paused,1);assert.equal(resumed,1);assert.equal(a.master.gain.value,0);
  a.state="playing";a.document.hidden=true;a.audioInit();assert.equal(resumed,1);
  a.document.hidden=false;a.audioInit();assert.equal(resumed,2);
  const player=a.silentEl;
  a.state="title";a.stopAudio(true);a.audioInit();
  assert.equal(closed,1);assert.equal(player.paused,true);assert.equal(a.silentEl,null);
  assert.equal(a.AC,null);assert.equal(a.musicTimer,null);
}
Promise.all([testCamera(),testAudio(),testFullscreen()]).then(()=>console.log("Camera reuse, denial, cancellation, audio shutdown, fullscreen and HOME passed."));
