import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinDecisionIds, projectRecords } from './public-records.mjs';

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
test('the headings decide which decisions exist, and the register only orders them',()=>{
  const register=['GTM-DEC-0001','DEV-DEC-0050@r2','DEV-DEC-0052','KM-DEC-0001'];
  const same=joinDecisionIds(register,['KM-DEC-0001','DEV-DEC-0052','DEV-DEC-0050@r2','GTM-DEC-0001']);
  assert.deepEqual(same,{ids:register,missing:[],extra:[]});
  // The register is generated, so a decision that its generator failed to read must still be tracked.
  const dropped=joinDecisionIds(register,[...register,'DEV-DEC-0051@r10']);
  assert.deepEqual(dropped.ids,['GTM-DEC-0001','DEV-DEC-0050@r2','DEV-DEC-0051@r10','DEV-DEC-0052','KM-DEC-0001']);
  assert.deepEqual(dropped.missing,['DEV-DEC-0051@r10']);
  // The last of its area, and the first of an area that the register does not know.
  assert.deepEqual(joinDecisionIds(register,[...register,'DEV-DEC-0099','UI-DEC-0001']).ids,['GTM-DEC-0001','DEV-DEC-0050@r2','DEV-DEC-0052','DEV-DEC-0099','KM-DEC-0001','UI-DEC-0001']);
  // A row whose heading is gone or has a newer version is not a current decision.
  const stale=joinDecisionIds(['DEV-DEC-0051@r9','DEV-DEC-0052'],['DEV-DEC-0051@r10','DEV-DEC-0052']);
  assert.deepEqual(stale,{ids:['DEV-DEC-0051@r10','DEV-DEC-0052'],missing:['DEV-DEC-0051@r10'],extra:['DEV-DEC-0051@r9']});
});
