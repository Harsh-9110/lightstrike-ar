const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const src=fs.readFileSync(__dirname+'/game.js','utf8');
const body=src.slice(src.indexOf('async function installFromTap(){'),src.indexOf('function openAppSheet(){'));
async function run(){
 let prompts=0,sheets=0,updates=0;
 const c={isStandalone:()=>false,state:'title',navigator:{},openAppSheet(){sheets++},
 updateAppTab(){updates++},deferredInstall:{async prompt(){prompts++},userChoice:Promise.resolve({outcome:'accepted'})}};
 vm.runInNewContext(body,c);
 await c.installFromTap();
 assert.equal(prompts,1);assert.equal(c.deferredInstall,null);assert.equal(sheets,0);
 await c.installFromTap();assert.equal(sheets,1,'Consumed install prompts fall back to instructions');
 c.navigator.install=async()=>{prompts++};
 await c.installFromTap();assert.equal(prompts,2);assert.equal(sheets,1);
 c.navigator.install=async()=>{throw Object.assign(new Error('dismissed'),{name:'AbortError'})};
 await c.installFromTap();assert.equal(sheets,1,'Dismissal is respected');
 console.log('Direct Android install prompt, supported install API, dismissal and manual fallback passed.');
}
run();
