import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headingsIn, joinDecisionIds, projectRecords } from './public-records.mjs';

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
  assert.deepEqual(same,{ids:register,missing:[],extra:[],lost:[]});
  // The register is generated, so a decision that its generator failed to read must still be tracked.
  const dropped=joinDecisionIds(register,[...register,'DEV-DEC-0051@r10']);
  assert.deepEqual(dropped.ids,['GTM-DEC-0001','DEV-DEC-0050@r2','DEV-DEC-0051@r10','DEV-DEC-0052','KM-DEC-0001']);
  assert.deepEqual(dropped.missing,['DEV-DEC-0051@r10']);
  // The last of its area, and the first of an area that the register does not know.
  assert.deepEqual(joinDecisionIds(register,[...register,'DEV-DEC-0099','UI-DEC-0001']).ids,['GTM-DEC-0001','DEV-DEC-0050@r2','DEV-DEC-0052','DEV-DEC-0099','KM-DEC-0001','UI-DEC-0001']);
  // A row whose heading is gone or has a newer version is not a current decision.
  const stale=joinDecisionIds(['DEV-DEC-0051@r9','DEV-DEC-0052'],['DEV-DEC-0051@r10','DEV-DEC-0052']);
  assert.deepEqual(stale,{ids:['DEV-DEC-0051@r10','DEV-DEC-0052'],missing:['DEV-DEC-0051@r10'],extra:['DEV-DEC-0051@r9'],lost:[]});
  // A row without a heading of any version may be a heading that the reader failed to read.
  assert.deepEqual(joinDecisionIds(['DEV-DEC-0051@r9','DEV-DEC-0052'],['DEV-DEC-0052']).lost,['DEV-DEC-0051@r9']);
});
test('decisions are read only from the headings of topic documents, and an odd heading is reported',()=>{
  const heading=(id,state='決定')=>`**${id}（${state}・2000-01-01・a）b**`;
  assert.deepEqual(headingsIn([
    ['product/a.md',[heading('REC-DEC-0001'),'c',heading('REC-DEC-0002@r12'),heading('REC-DEC-0003','提案'),'- REC-DEC-0004（2000-01-01〜01-02）：d','- REC-DEC-0005（決定済み）'].join('\r\n')],
    ['product/examples/a.md',heading('REC-DEC-0006')],
    ['governance/log.md',heading('REC-DEC-0007')],
    ['decision-register.md',heading('REC-DEC-0008')],
    ['governance/decisions.md',heading('KM-DEC-0001')],
  ]),{headings:['REC-DEC-0001','REC-DEC-0002@r12','KM-DEC-0001'],odd:[]});
  for (const line of ['**REC-DEC-0009 （決定・a）b**','- **REC-DEC-0009（決定・a）b**','**REC-DEC-0009(決定・a)b**','### REC-DEC-0009（決定・a）b','**REC-DEC-0009（決定（@r1）・a）b**','  **REC-DEC-0009（決定）b**','**REC-DEC-0009**（決定・a）b','1. **REC-DEC-0009（決定・a）b**','**REC-DEC-0009（決定、a）b**','+ __REC-DEC-0009__ (決定, a) b'])
    assert.deepEqual(headingsIn([['product/a.md',line]]),{headings:[],odd:['REC-DEC-0009']},line);
  assert.deepEqual(headingsIn([['product/a.md','**REC-DEC-0009 @r2（決定・a）b**']]).odd,['REC-DEC-0009@r2']);
  // A sentence about a decision that has its own heading is not a broken heading, whichever comes first.
  const prose='- REC-DEC-0001（決定）b', old='- REC-DEC-0001@r2（決定）b';
  for (const id of ['REC-DEC-0001','REC-DEC-0001@r3'])
    assert.deepEqual(headingsIn([['a.md',prose],['b.md',heading(id)],['c.md',prose]]),{headings:[id],odd:[]},id);
  // The heading of another version does not vouch for a version that has none.
  assert.deepEqual(headingsIn([['a.md',old],['b.md',heading('REC-DEC-0001@r3')]]).odd,['REC-DEC-0001@r2']);
  assert.deepEqual(headingsIn([['a.md',old],['b.md',heading('REC-DEC-0001@r2')]]).odd,[]);
});
