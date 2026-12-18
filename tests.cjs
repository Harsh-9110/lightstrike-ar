const fs=require("node:fs"), vm=require("node:vm"), assert=require("node:assert/strict");
const game=fs.readFileSync(__dirname+"/game.js","utf8");
const functions=["foes","damageFor","acceptShot","standings","me"];
const shared={assert, console,performance:{now:()=>10000},mp:{isHost:true,started:true,myId:"host"},snapshot:(event,final)=>{shared.result={event,final}}};
const combat=game.slice(game.indexOf("var WEAPONS="),game.indexOf("var curWeapon="))+
  game.slice(game.indexOf("const me=()"),game.indexOf("function enemiesAR()"))+
  game.slice(game.indexOf("function standings()"),game.indexOf("function versusHud()"))+
  game.slice(game.indexOf("function damageFor("),game.indexOf("function versusShoot("));
vm.runInNewContext(combat,shared);
const make=(id,side)=>({id,side,shield:50,hp:100,seq:0,last:0,streak:0,k:0,d:0});
function init(rule,n=8){
 shared.round={rule,key:"test",end:183200,players:Array.from({length:n},(_,i)=>make(i?"p"+i:"host",i%2))};
 shared.result=null;
 return shared.round.players;
}
function shot(to,seq,extra={}){
 shared.acceptShot("host",{key:"test",weapon:1,range:100,crit:true,conf:100,to,seq,...extra})
}
let r=init("auto");
shot("p7",1);
assert.equal(r[7].hp,92);
assert.equal(r[7].shield,0);
assert.equal(r[1].hp,100);
assert.equal(shared.result.event.dmg,58);
shot("p2",1);
assert.equal(r[2].hp,100);
shot("p7",2);
assert.equal(r[7].hp,92);
assert.equal(shared.damageFor({weapon:2,range:55,conf:50,crit:false}),33);
r=init("teams",6);
shot("p2",1);assert.equal(shared.result,null);
shot("host",2);assert.equal(shared.result,null);
shot("p1",3,{key:"old"});assert.equal(shared.result,null);
shot("p1",4,{range:300});assert.equal(shared.result,null);
shot("p1",5,{conf:48});assert.equal(shared.result,null);
shot("p1",6,{weapon:2});assert.equal(r[1].dead,true);
assert.deepEqual(Array.from(shared.standings()),[1,0]);
r=init("last",3);r[1].dead=true;
shot("p2",1,{weapon:2});assert.equal(shared.result.final,true);
r=init("infection",3);r[0].side=1;
shot("p2",1,{weapon:2});assert.equal(r[2].side,1);assert.equal(shared.result.final,true);
console.log("Damage, rate limits, stale hits, targeting, squads, last standing and infection passed.");
