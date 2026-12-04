import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {companyName} from '../companies.js';
import {ATW_COLUMNS, atwRows, atwMillTotals, atwValues} from '../atw-registry.js';
import XLSX from 'xlsx-js-style';
const src=readFileSync(new URL('../app.js',import.meta.url),'utf8');
function workbook(company='oil'){
 const S={unit:'metric tonnes (t)',receipts:[{id:'r',sro:'S1',type:'Raw Sugar',qty:1234.123456,date:'2026-10-01',mill:'Mill',crop:'2026-2027'}],issues:[{id:'i',sro:'S1',type:'Raw Sugar',qty:0.123456,date:'2026-10-02',seq:1,client:'Client',atw:'__proto__',batch:'B1',van:'ABC 1234'},{id:'i2',sro:'S1',type:'Raw Sugar',qty:30,date:'2026-10-03',seq:2,client:'Client',atw:'ATW-2',dr:'DR-200',shipd:'2026-10-14',sail:'2026-10-15',batch:'B2'}],atws:[{id:'a',atw:'ATW-1',mill:'ATW Mill',qty:100,wd:0,dr:'',ship:''},{id:'a2',atw:'ATW-2',mill:'ATW Mill',qty:100,wd:5,dr:'',ship:''}],clients:['Client'],seq:2};
 const ctx=vm.createContext({window:{XLSX},readOnly:false,ATW_COLUMNS,atwRows,atwMillTotals,atwValues,S,CO:company,companyName,today:()=> '2026-10-21',fd:x=>x,nf:x=>String(x),threshold:()=>20});
 vm.runInContext(src.slice(src.indexOf('function compute()'),src.indexOf('const knownClients='))+src.slice(src.indexOf('const serial='),src.indexOf('let exportingXlsx='))+';result=xlsxBook();',ctx);
 return ctx.result;
}
test('client workbook formatting preserves exact quantities, dates, branding and grouped data',()=>{
 const wb=workbook();assert.deepEqual(wb.SheetNames,['Dashboard','SRO Registry','ATW Registry','Not Shipped','Withdrawal','SRO Balance','Client Summary']);
 assert.equal(wb.Sheets.Dashboard.A1.v,'WILMAR EDIBLE OIL PHILIPPINES INC. Sugar Inventory Monitoring');
 for(const sheet of Object.values(wb.Sheets))assert.match(sheet.A2.v,/WILMAR EDIBLE OIL PHILIPPINES INC/);
 assert.equal(wb.Sheets['SRO Registry'].B5.v,'No. of SROs');assert.equal(wb.Sheets['SRO Registry'].C5.v,'SRO Quantity');
 const cells=Object.entries(wb.Sheets['SRO Registry']).filter(([k])=>!k.startsWith('!')).map(([,c])=>c);
 const qty=cells.find(c=>c.v===1234.123456);assert.equal(qty.z,'#,##0.00');assert.equal(qty.s.alignment.horizontal,'right');
 const date=cells.find(c=>c.z==='dd-mmm-yyyy'&&c.t==='n');assert.ok(date);assert.equal(date.s.alignment.horizontal,'center');
 assert.ok(Object.values(wb.Sheets.Withdrawal).some(c=>c?.v==='__proto__'));
 assert.ok(Object.values(wb.Sheets.Withdrawal).some(c=>c?.v==='Van # / Truck Plate #'));
 assert.ok(Object.values(wb.Sheets.Withdrawal).some(c=>c?.v==='ABC 1234'));
 assert.ok(Object.values(wb.Sheets.Withdrawal).some(c=>c?.v==='DR #'));
 assert.ok(Object.values(wb.Sheets.Withdrawal).some(c=>c?.v==='Shipping Date'));
 assert.ok(Object.values(wb.Sheets.Withdrawal).some(c=>c?.v==='DR-200'));
 assert.equal(wb.Sheets['ATW Registry'].G5.v,'Sailing Date');
 assert.equal(wb.Sheets['ATW Registry'].I5.v,'Status');
 assert.ok(Object.values(wb.Sheets['ATW Registry']).some(c=>c?.v==='ATW-1'));
 assert.ok(Object.values(wb.Sheets['Not Shipped']).some(c=>c?.v==='ATW-1'));
 assert.ok(!Object.values(wb.Sheets['Not Shipped']).some(c=>c?.v==='ATW-2'));
 const atwJson=XLSX.utils.sheet_to_json(wb.Sheets['ATW Registry'],{range:4});
 const shippedAtw=atwJson.find(r=>r['ATW No.']==='ATW-2');
 assert.equal(shippedAtw['DR #'],'DR-200');
 assert.equal(shippedAtw['Withdrawal Quantity'],35);
 assert.equal(shippedAtw.Balance,65);
 assert.ok(typeof shippedAtw['Shipping Date']==='number');
 assert.ok(typeof shippedAtw['Sailing Date']==='number');
 assert.equal(shippedAtw.Status,'Shipped - balance left');
 const reread=XLSX.read(XLSX.write(wb,{type:'buffer',bookType:'xlsx'}),{type:'buffer',cellNF:true});
 assert.ok(Object.values(reread.Sheets['SRO Registry']).some(c=>c?.v===1234.123456));
});

test('Excel headers use the exported company blue or teal accent',()=>{
 for(const [company,color] of [['sugar','0B6FA4'],['oil','0E7C7B']]){
  const wb=workbook(company);
  assert.equal(wb.Sheets.Dashboard.A1.s.fill.fgColor.rgb,color);
 }
});
