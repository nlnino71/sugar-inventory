import {test} from 'node:test';
import assert from 'node:assert/strict';
import {atwRows, sailingDatesForAtw} from '../atw-registry.js';

test('atwRows captures sailing dates from withdrawals matched by Ref ATW number', () => {
  const state = {
    issues: [
      {id:'i1', atw:' atw-1 ', qty:25, sail:'2026-10-18'},
      {id:'i2', atw:'ATW-1', qty:10, sail:'2026-10-15'},
      {id:'i3', atw:'ATW-1', qty:5, sail:'2026-10-18'},
      {id:'i4', atw:'ATW-1', qty:5, sail:''},
      {id:'i5', atw:'ATW-2', qty:12, sail:''},
      {id:'i6', atw:'ATW-OTHER', qty:8, sail:'2026-10-20'}
    ],
    atws: [
      {id:'a1', atw:'ATW-1', mill:'Mill A', qty:100, withdrawalQty:45, dr:'DR-1', ship:''},
      {id:'a2', atw:'ATW-2', mill:'Mill B', qty:50, withdrawalQty:12, dr:'DR-2', ship:'2026-10-16'}
    ]
  };
  const rows = atwRows(state);
  const atw1 = rows.find(row => row.id === 'a1');
  const atw2 = rows.find(row => row.id === 'a2');

  assert.deepEqual(atw1.sailingDates, ['2026-10-15', '2026-10-18']);
  assert.equal(atw1.sailingDate, '2026-10-18');
  assert.deepEqual(atw2.sailingDates, []);
  assert.equal(atw2.sailingDate, '');
});

test('sailingDatesForAtw matches Ref ATW number case-insensitively and handles empty input', () => {
  const issues = [
    {id:'i1', atw:' atw-9 ', sail:'2026-11-02'},
    {id:'i2', atw:'ATW-9', sail:'2026-11-01'},
    {id:'i3', atw:'ATW-9', sail:'2026-11-02'}
  ];
  assert.deepEqual(sailingDatesForAtw(issues, 'ATW-9'), ['2026-11-01', '2026-11-02']);
  assert.deepEqual(sailingDatesForAtw(issues, 'ATW-404'), []);
  assert.deepEqual(sailingDatesForAtw(issues, ''), []);
  assert.deepEqual(sailingDatesForAtw(null, 'ATW-9'), []);
});
