const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=fs.readFileSync(__dirname+'/game.js','utf8');
function part(a,b){return src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)+a.length))}
let time=100,frame;
const v={videoWidth:1280,videoHeight:720};
const ctx={performance:{now:()=>time},innerWidth:390,innerHeight:844,
 aimNDC:{x:0,y:0},$:()=>v,clamp:(v,a,b)=>Math.max(a,Math.min(b,v)),
 markerLight:1,markerCanvas:{},markerCtx:{drawImage(){},getImageData(){return {data:frame}}},
 document:{},console};
vm.runInNewContext(part('const paints=','function clearLock(){'),ctx);
const opponent={id:'friend',slot:0};
function image(hole=false,rgb=[38,220,255],x0=54,y0=38,w=20,h=20){
 const d=new Uint8ClampedArray(128*96*4);
 for(let y=y0;y<y0+h;y++)for(let x=x0;x<x0+w;x++){
  if(hole&&Math.abs(x-64)<4&&Math.abs(y-48)<4)continue;
  const i=(y*128+x)*4;d[i]=rgb[0];d[i+1]=rgb[1];d[i+2]=rgb[2];d[i+3]=255;
 }
 return d;
}
frame=image();ctx.scanColours(v,[opponent]);assert.equal(ctx.aimed(true),null,'One frame cannot confirm a target');
time+=50;ctx.scanColours(v,[opponent]);assert.equal(ctx.aimed(true).p.id,'friend');
frame=image(true);time+=50;ctx.scanColours(v,[opponent]);assert.equal(ctx.aimed(true),null,'Background inside a marker box cannot count');
frame=image(false,[255,41,133]);time+=50;ctx.scanColours(v,[opponent]);assert.equal(ctx.aimed(true),null,'Another colour cannot hit this player');
frame=image(false,[38,220,255],5,5,20,20);time+=50;ctx.scanColours(v,[opponent]);assert.equal(ctx.aimed(true),null,'Offscreen patch cannot hit a centre aim');
frame=image();time+=250;ctx.scanColours(v,[opponent]);assert.equal(ctx.aimed(true),null);
time+=50;ctx.scanColours(v,[opponent]);assert(ctx.aimed(true));
time+=300;assert.equal(ctx.aimed(true),null,'Stale camera lock cannot count');
for(const [width,height] of [[844,390],[390,844],[360,800]]){
 ctx.innerWidth=width;ctx.innerHeight=height;time+=250;
 frame=image();ctx.scanColours(v,[opponent]);time+=50;ctx.scanColours(v,[opponent]);assert(ctx.aimed(true),'Camera crop aligns with crosshair '+width+'x'+height);
}
let closes=0,pauses=0;
const a={document:{hidden:false},state:'playing',clearInterval,
 keys:{},joyVec:{x:1,y:1},clearLock(){},
 pauseGame(){pauses++;a.state='paused'},performance:{now:()=>100}};
vm.runInNewContext(part('var AC=','function audioInit(){')+
 part('function backgroundGame(){','var portraitOverride='),a);
a.AC={currentTime:0,close:async()=>{closes++}};
a.master={gain:{value:1,cancelScheduledValues(){}},disconnect(){}};
a.backgroundGame();assert.equal(closes,1);assert.equal(a.audioBlocked,true);assert.equal(a.state,'paused');
assert.equal(a.audioActive(),false);assert.equal(a.joyVec.x,0);
a.document.hidden=false;assert.equal(a.audioActive(),false,'Focus or visible status cannot restart playback');
assert.equal(a.AC,null);assert.equal(pauses,1);
assert.doesNotMatch(src,/createElement\("audio"\)|makeSilentLoop/);
for(const ios of [true,false]){
 const nodes={};
 const setup={navigator:{},isIOS:()=>ios,isStandalone:()=>false,state:'title',
   $:id=>nodes[id]||(nodes[id]={}),deferredInstall:null};
 vm.runInNewContext(part('function openAppSheet(){','function closeAppSheet()')
   .replace('  $("appSheet").classList.add("show");',''),setup);
 setup.openAppSheet();
 assert.match(nodes.appSteps.innerHTML,ios?/Safari.*Share/s:/Chrome.*⋮/s);
 assert.match(nodes.appSteps.innerHTML,/Add to Home/);
}
console.log('Phone crop, confirmed marker pixels, background rejection, colour identity, stale locks and minimize audio shutdown passed.');
