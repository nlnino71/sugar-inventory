import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ATW_COLUMNS, atwRows, sailingDatesForAtw, withdrawalSummaryForAtw} from '../atw-registry.js';

test('atwRows captures DR #, Shipping Date, Sailing Date, and manual + linked Withdrawal Quantity', () => {
  const state = {
    issues: [
      {id:'i1', atw:' atw-1 ', date:'2026-10-14', seq:1, qty:25, dr:'DR-OLD', shipd:'2026-10-14', sail:'2026-10-18'},
      {id:'i2', atw:'ATW-1', date:'2026-10-15', seq:2, qty:10.5, dr:'DR-NEW', shipd:'2026-10-16', sail:'2026-10-15'},
      {id:'i3', atw:'ATW-1', date:'2026-10-15', seq:3, qty:4.5, dr:'', shipd:'', sail:'2026-10-18'},
      {id:'i4', atw:'ATW-2', date:'2026-10-16', seq:4, qty:12, dr:'', shipd:'', sail:''},
      {id:'i5', atw:'ATW-OTHER', date:'2026-10-20', seq:5, qty:8, dr:'DR-999', shipd:'2026-10-20', sail:'2026-10-20'}
    ],
    atws: [
      {id:'a1', atw:'ATW-1', mill:'Mill A', qty:100, wd:5, dr:'DR-FALLBACK', ship:'2026-10-01'},
      {id:'a2', atw:'ATW-2', mill:'Mill B', qty:50, wd:0, dr:'DR-FB-2', ship:''},
      {id:'a3', atw:'ATW-LEGACY', mill:'Mill C', qty:400, withdrawalQty:400, dr:'DR-L', ship:'2026-10-23'}
    ]
  };
  assert.equal(ATW_COLUMNS.length, 9);
  const rows = atwRows(state);
  const atw1 = rows.find(row => row.id === 'a1');
  const atw2 = rows.find(row => row.id === 'a2');
  const legacy = rows.find(row => row.id === 'a3');

  assert.equal(atw1.manual, 5);
  assert.equal(atw1.linked, 40);
  assert.equal(atw1.withdrawn, 45);
  assert.equal(atw1.balance, 55);
  assert.equal(atw1.dr, 'DR-NEW');
  assert.equal(atw1.fallbackDr, 'DR-FALLBACK');
  assert.equal(atw1.drFromW, true);
  assert.equal(atw1.ship, '2026-10-16');
  assert.equal(atw1.fallbackShip, '2026-10-01');
  assert.equal(atw1.shipFromW, true);
  assert.equal(atw1.shipped, true);
  assert.equal(atw1.status, 'Shipped, balance left');
  assert.deepEqual(atw1.sailingDates, ['2026-10-15', '2026-10-18']);
  assert.equal(atw1.sail, '2026-10-18');

  assert.equal(atw2.manual, 0);
  assert.equal(atw2.linked, 12);
  assert.equal(atw2.withdrawn, 12);
  assert.equal(atw2.balance, 38);
  assert.equal(atw2.dr, 'DR-FB-2');
  assert.equal(atw2.drFromW, false);
  assert.equal(atw2.ship, '');
  assert.equal(atw2.shipped, false);
  assert.equal(atw2.status, 'Not shipped');

  // Legacy unmatched ATW retains stored withdrawalQty as manual fallback
  assert.equal(legacy.manual, 400);
  assert.equal(legacy.linked, 0);
  assert.equal(legacy.withdrawn, 400);
  assert.equal(legacy.balance, 0);
  assert.equal(legacy.shipped, true);
  assert.equal(legacy.status, 'Shipped');
});

test('withdrawalSummaryForAtw and sailingDatesForAtw match Ref ATW number case-insensitively and handle empty input', () => {
  const issues = [
    {id:'i1', atw:' atw-9 ', date:'2026-11-01', seq:1, qty:12.5, dr:'DR-9A', shipd:'2026-11-01', sail:'2026-11-02'},
    {id:'i2', atw:'ATW-9', date:'2026-11-02', seq:2, qty:7.5, dr:'DR-9B', shipd:'2026-11-03', sail:'2026-11-01'}
  ];
  assert.deepEqual(withdrawalSummaryForAtw(issues, 'ATW-9'), {
    linked: 20,
    dr: 'DR-9B',
    shipd: '2026-11-03',
    sailingDates: ['2026-11-01', '2026-11-02'],
    sailingDate: '2026-11-02',
    sail: '2026-11-02'
  });
  assert.deepEqual(sailingDatesForAtw(issues, 'ATW-9'), ['2026-11-01', '2026-11-02']);
  assert.deepEqual(sailingDatesForAtw(issues, 'ATW-404'), []);
  assert.deepEqual(sailingDatesForAtw(issues, ''), []);
  assert.deepEqual(sailingDatesForAtw(null, 'ATW-9'), []);
});
