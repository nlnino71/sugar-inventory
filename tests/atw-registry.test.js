import {test} from 'node:test';
import assert from 'node:assert/strict';
import {atwRows, sailingDatesForAtw, withdrawalSummaryForAtw} from '../atw-registry.js';

test('atwRows captures Shipping Date, DR #, and Withdrawal Quantity from withdrawals matched by Ref ATW number', () => {
  const state = {
    issues: [
      {id:'i1', atw:' atw-1 ', qty:25, waybill:'WB-102', sail:'2026-10-18'},
      {id:'i2', atw:'ATW-1', qty:10.5, waybill:'WB-101', sail:'2026-10-15'},
      {id:'i3', atw:'ATW-1', qty:5, waybill:'WB-102', sail:'2026-10-18'},
      {id:'i4', atw:'ATW-1', qty:4.5, waybill:'', sail:''},
      {id:'i5', atw:'ATW-2', qty:12, waybill:'', sail:''},
      {id:'i6', atw:'ATW-OTHER', qty:8, waybill:'WB-999', sail:'2026-10-20'}
    ],
    atws: [
      {id:'a1', atw:'ATW-1', mill:'Mill A', qty:100, withdrawalQty:999, dr:'OLD-DR', ship:'2026-01-01'},
      {id:'a2', atw:'ATW-2', mill:'Mill B', qty:50},
      {id:'a3', atw:'ATW-3', mill:'Mill C', qty:40}
    ]
  };
  const rows = atwRows(state);
  const atw1 = rows.find(row => row.id === 'a1');
  const atw2 = rows.find(row => row.id === 'a2');
  const atw3 = rows.find(row => row.id === 'a3');

  assert.equal(atw1.withdrawn, 45);
  assert.equal(atw1.balance, 55);
  assert.equal(atw1.dr, 'WB-101, WB-102');
  assert.equal(atw1.ship, '2026-10-18');
  assert.equal(atw1.shipped, true);
  assert.equal(atw1.status, 'Shipped, balance left');
  assert.deepEqual(atw1.sailingDates, ['2026-10-15', '2026-10-18']);
  assert.equal(atw1.sailingDate, '2026-10-18');

  assert.equal(atw2.withdrawn, 12);
  assert.equal(atw2.balance, 38);
  assert.equal(atw2.dr, '');
  assert.equal(atw2.ship, '');
  assert.equal(atw2.shipped, false);
  assert.equal(atw2.status, 'Not shipped');

  assert.equal(atw3.withdrawn, 0);
  assert.equal(atw3.balance, 40);
  assert.equal(atw3.dr, '');
  assert.equal(atw3.ship, '');
  assert.equal(atw3.shipped, false);
  assert.equal(atw3.status, 'Not shipped');
});

test('withdrawalSummaryForAtw and sailingDatesForAtw match Ref ATW number case-insensitively and handle empty input', () => {
  const issues = [
    {id:'i1', atw:' atw-9 ', qty:12.5, waybill:'WB-9B', sail:'2026-11-02'},
    {id:'i2', atw:'ATW-9', qty:7.5, waybill:'WB-9A', sail:'2026-11-01'},
    {id:'i3', atw:'ATW-9', qty:0, waybill:'WB-9B', sail:'2026-11-02'}
  ];
  assert.deepEqual(withdrawalSummaryForAtw(issues, 'ATW-9'), {
    withdrawn: 20,
    waybills: ['WB-9A', 'WB-9B'],
    dr: 'WB-9A, WB-9B',
    sailingDates: ['2026-11-01', '2026-11-02'],
    sailingDate: '2026-11-02',
    ship: '2026-11-02'
  });
  assert.deepEqual(sailingDatesForAtw(issues, 'ATW-9'), ['2026-11-01', '2026-11-02']);
  assert.deepEqual(sailingDatesForAtw(issues, 'ATW-404'), []);
  assert.deepEqual(sailingDatesForAtw(issues, ''), []);
  assert.deepEqual(sailingDatesForAtw(null, 'ATW-9'), []);
});
