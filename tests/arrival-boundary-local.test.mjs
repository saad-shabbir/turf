import test from 'node:test';
import assert from 'node:assert/strict';
import {native} from './native-harness.mjs';
let fixesRunning=false,order=[],accuracy='full';
globalThis.__turfMocks['expo-notifications']={setNotificationHandler:()=>{},getPermissionsAsync:async()=>({granted:false}),scheduleNotificationAsync:async()=>{order.push('notify');}};
Object.assign(globalThis.__turfMocks['expo-location'],{
 Accuracy:{Balanced:3},
 startLocationUpdatesAsync:async()=>{order.push('fixes');fixesRunning=true;},hasStartedLocationUpdatesAsync:async()=>fixesRunning,stopLocationUpdatesAsync:async()=>{fixesRunning=false;},
 getForegroundPermissionsAsync:async()=>({status:'granted',ios:{scope:'always',accuracy}}),
});
globalThis.__turfMocks['react-native'].AppState={currentState:'background'};
const local=await import('../src/db/local.ts');
const tracking=await import('../src/classstreak/tracking.ts');
const place={id:'studio',name:'Studio',activity_key:'reformer',enabled:true,lat:0,lng:0,radius_m:100};
const owner='boundary-owner';
let n=0;const ev=(kind,extra={})=>({event_id:`00000000-0000-4000-8000-${String(++n).padStart(12,'0')}`,place_id:place.id,kind,source:'geofence',observed_at:new Date().toISOString(),...extra});
async function setup(state={}){
 await local.bindOwner(owner);native.session={user:{id:owner},expires_at:Date.now()/1000+3600};native.networkFails=true;fixesRunning=false;order=[];accuracy='full';
 const db=await local.database();await db.execAsync('CREATE TABLE IF NOT EXISTS cs_outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,event_id TEXT UNIQUE NOT NULL,owner TEXT NOT NULL,token TEXT,payload TEXT NOT NULL);DELETE FROM cs_outbox;');
 await local.write('cs:button_workout',null);await local.write('cs:fixes',[]);
 await local.write('cs:tracking',{owner,token:'token',paused:false,places:[place],candidate:null,simulated:null,outside:[],epoch:1,...state});
}

test('an EXIT that arrives during a button or photo timer still lets the next arrival open a visit',async()=>{
 await setup();
 await local.write('cs:button_workout',{owner,candidate:{visit_id:'button',place_id:place.id,activity_key:'reformer',workout_label:'Reformer',entered_at:new Date().toISOString(),source:'manual',lat:0,lng:0,radius_m:0}});
 await tracking.receiveEvent(ev('EXIT'));
 assert.deepEqual((await tracking.trackingState()).outside,[place.id]);
 assert.equal((await tracking.trackingState()).candidate,null);
 await local.write('cs:button_workout',null);
 await tracking.receiveEvent(ev('ENTER'));
 assert.equal((await tracking.trackingState()).candidate?.place_id,place.id);
});

test('an ENTER during a button timer still opens nothing',async()=>{
 await setup({outside:[place.id]});
 await local.write('cs:button_workout',{owner,candidate:{visit_id:'button',place_id:'',activity_key:'reformer',workout_label:'Reformer',entered_at:new Date().toISOString(),source:'manual',lat:0,lng:0,radius_m:0}});
 await tracking.receiveEvent(ev('ENTER'));
 assert.equal((await tracking.trackingState()).candidate,null);
 assert.deepEqual((await tracking.trackingState()).outside,[place.id]);
});

test('stopping an arrival timer after iOS already sent EXIT keeps the place outside for the next visit',async()=>{
 await setup({outside:[place.id]});
 await tracking.receiveEvent(ev('ENTER'));
 const visit=(await tracking.trackingState()).candidate.visit_id;
 await tracking.receiveEvent(ev('EXIT')); // boundary exit kept open until departure is confirmed
 assert.ok((await tracking.trackingState()).boundary_exit_at);
 await tracking.controlWorkout('STOP',visit);
 assert.deepEqual((await tracking.trackingState()).outside,[place.id]);
 await tracking.receiveEvent(ev('ENTER'));
 assert.ok((await tracking.trackingState()).candidate,'the next arrival opens a visit');
});

test('stopping an arrival timer while still inside waits for the real EXIT',async()=>{
 await setup({outside:[place.id]});
 await tracking.receiveEvent(ev('ENTER'));
 await tracking.controlWorkout('STOP',(await tracking.trackingState()).candidate.visit_id);
 assert.deepEqual((await tracking.trackingState()).outside,[]);
 await tracking.receiveEvent(ev('EXIT'));
 assert.deepEqual((await tracking.trackingState()).outside,[place.id]);
});

test('backup location updates start before the arrival alert and its network work',async()=>{
 await setup({outside:[place.id]});
 native.networkFails=false;native.rpcHandler=async name=>{order.push('rpc:'+name);return name==='cs_ingest'?{accepted:[],created:[]}:{};};
 try{await tracking.receiveEvent(ev('ENTER'));}finally{native.rpcHandler=null;native.networkFails=true;}
 assert.ok(order.includes('rpc:cs_workout'),'the arrival is reported to friends');
 assert.equal(order[0],'fixes');
});

test('Home warns when Precise Location is off',async()=>{
 await setup();accuracy='reduced';
 const snapshot={profile:{tz:'UTC'}};
 assert.match(await tracking.trackingNotice(snapshot),/Precise Location is off/);
 accuracy='full';
 assert.doesNotMatch(await tracking.trackingNotice(snapshot),/Precise Location/);
});
