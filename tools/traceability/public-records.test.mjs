import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectRecords } from './public-records.mjs';

function data() {
  return {
    commit:'a'.repeat(40),
    ids:['DEV-DEC-0001'],
    dkIds:['DK-0001'],
    units:{units:[{id:'BS01',ui:null,name:'do not publish',scope:'private'}],wide:[{id:'ALL',label:'private'}],roles:[{id:'実装',label:'private'}]},
    allocation:{decisions:{'DEV-DEC-0001':{units:['BS01'],role:'実装',layers:['private']}}},
    contacts:{contacts:[{id:'L-001',from:['BS01'],to:['BS01'],kind:'private'}]},
  };
}
test('public projection never includes descriptive fields',()=>{
  const output=projectRecords(data());
  assert.equal(JSON.stringify(output).includes('private'),false);
  assert.equal(JSON.stringify(output).includes('do not publish'),false);
  assert.deepEqual(output.units.units,[{id:'BS01',ui:null}]);
  assert.deepEqual(output.allocation.decisions['DEV-DEC-0001'],{units:['BS01'],role:'実装'});
});
test('blocks arbitrary contents in permitted fields',()=>{
  for (const mutate of [
    d=>d.ids.push('private prose'),
    d=>d.dkIds.push('private prose'),
    d=>d.units.units[0].id='private prose',
    d=>d.units.units[0].ui='private prose',
    d=>d.units.roles[0].id='private prose',
    d=>d.allocation.decisions['DEV-DEC-0001'].units.push('private prose'),
    d=>d.contacts.contacts[0].to.push('private prose'),
    d=>d.commit='private prose',
  ]) {
    const d=data();mutate(d);assert.throws(()=>projectRecords(d));
  }
});
