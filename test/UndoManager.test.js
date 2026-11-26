import test from 'node:test';
import assert from 'node:assert/strict';
import { UndoManager } from '../static/js/game/UndoManager.js';
const historyFor=(...sides)=>({canUndo:side=>sides.includes(side)});
test('PVP sides both support unlimited repeated undo without cooldowns',()=>{
 const m=new UndoManager(),h=historyFor('red','blue');
 assert.equal(m.canUndo('red',{history:h}),true);m.consumeUndo('red');
 assert.equal(m.canUndo('red',{history:h}),true);assert.equal(m.canUndo('blue',{history:h}),true);
 for(let i=0;i<20;i++){assert.equal(m.canUndo('red',{history:h}),true);m.consumeUndo('red');}
 assert.equal(m.getState('red').remaining,Infinity);
 assert.equal(m.getState('red').uses,21);
});
test('both sides remain undoable regardless of the original match mode',()=>{
 const m=new UndoManager({mode:'pve',playerSide:'blue'}),h=historyFor('red','blue');
 assert.equal(m.canUndo('red',{history:h}),true);assert.equal(m.canUndo('blue',{history:h}),true);
});
test('blocks undo during animation, pause, setup, and empty history',()=>{
 const m=new UndoManager(),h=historyFor('red');
 for(const s of [{isAnimating:true},{isPaused:true},{gamePhase:'selectBlue'}])assert.equal(m.canUndo('red',{history:h,...s}),false);
 assert.equal(m.canUndo('red',{history:h,isAIThinking:true}),true);
 assert.equal(m.canUndo('blue',{history:h}),false);
});
test('a completed action does not restrict subsequent undo',()=>{
 const m=new UndoManager(),h=historyFor('red');
 m.consumeUndo('red');m.onActionCompleted('red');
 assert.equal(m.canUndo('red',{history:h}),true);
});
test('undo metadata round-trips and accepts legacy limited saves',()=>{
 const m=new UndoManager({mode:'pve',playerSide:'blue'});m.consumeUndo('blue');
 assert.deepEqual(UndoManager.fromJSON(m.toJSON()).getState('blue'),m.getState('blue'));
 const legacy=UndoManager.fromJSON({schemaVersion:1,mode:'pvp',playerSide:'red',maxUses:3,
   players:{red:{uses:3,coolingDown:true},blue:{uses:0,coolingDown:false}}});
 assert.equal(legacy.canUndo('red',{history:historyFor('red')}),true);
 assert.equal(legacy.getState('red').coolingDown,false);
});
