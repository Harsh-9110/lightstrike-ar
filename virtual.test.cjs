const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const game=fs.readFileSync(__dirname+"/game.js","utf8");
const html=fs.readFileSync(__dirname+"/index.html","utf8");
const slice=(start,end)=>{
  const i=game.indexOf(start),j=game.indexOf(end,i+1);
  assert(i>=0&&j>i,start);
  return game.slice(i,j);
};
const host={id:"host",team:"cyan",alive:true,isLocal:true};
const guest={id:"guest",team:"cyan",alive:true,pos:{x:0,z:7},targetPos:{set(){}},lastSeq:0,lastShotAt:0};
const sim={
  mp:{started:true,isHost:true},gameMode:"match",countdownT:0,arHost:()=>false,
  playerPos:{x:0,z:3},participants:[host,guest],performance:{now:()=>9000},
  clamp:(x,a,b)=>Math.max(a,Math.min(b,x)),mpBroadcastSnapshot(){},
  applyDamage(target,dmg){assert.equal(target,host);sim.damage+=dmg},damage:0
};
vm.runInNewContext(
  slice("const SPAWNS=","function botWaypoint")+
  slice("var WEAPONS=","var curWeapon=")+
  slice("function participantHitMeshes()","function syncLocalRecord()")+
  slice("function hostOnData(","function makeAnswer(")+
  slice("function rankPlayers(","function checkMatchScoreLimit(")+
  "this.spawns=SPAWNS;this.cover=walls;",sim);
assert.doesNotMatch(html,/playAIMatch|playMarker|matchModeSel|teamCyan|teamMagenta|markerCalibBtn/);
assert.equal(sim.cover.length,24);
assert.equal(new Set(sim.spawns.map(p=>p.join(","))).size,16);
for(const [x,z] of sim.spawns)assert(!sim.blocked({x,z},{x,z},.7));
for(const p of [host,guest,{id:"bot",isAI:true,team:"cyan"}]){
  assert(!sim.isEnemyOf(p,p));
  for(const q of [host,guest])if(q!==p)assert(sim.isEnemyOf(p,q));
}
const a={x:0,z:7},b={x:0,z:3};
assert(sim.blocked(a,b));assert(sim.blocked(b,a));assert(!sim.blocked(a,b,0,5,5));
assert.equal(sim.participantHitMeshes().length,0);
sim.moveInArena(a,.3,-4);
assert.equal(a.z,7);assert.equal(a.x,.3);
const ball={x:0,y:1,z:5.75},vel={x:0,y:0,z:-6};
assert(sim.bounceCover(ball,vel,.14)>0);assert(vel.z>0);
const conn={_playerId:"guest",send(msg){assert.equal(msg.t,"correct")}};
sim.hostOnData(conn,{t:"move",x:0,z:3.2});
assert.equal(guest.pos.z,7);
const shot={t:"hit",targetId:"host",weapon:1,seq:1};
sim.hostOnData(conn,shot);assert.equal(sim.damage,0);
guest.pos.z=2;guest.lastShotAt=0;
assert.equal(sim.participantHitMeshes().length,1);
sim.hostOnData(conn,{...shot,seq:2});assert(sim.damage>0);
const before=sim.damage;
sim.hostOnData(conn,{...shot,seq:2});assert.equal(sim.damage,before);
assert(sim.rankPlayers({kills:5,score:500},{kills:4,score:600})<0);
console.log("Virtual lobby, 16 spawns, enemy targeting, cover, grenade bounce, movement, host validation and rankings passed.");
