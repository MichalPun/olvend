import fs from 'node:fs'; import vm from 'node:vm'; import assert from 'node:assert/strict';
const html=fs.readFileSync('issued-invoices.html','utf8');
for(const file of ['issued-invoices.html','settings.html']) for(const m of fs.readFileSync(file,'utf8').matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) new Function(m[1].replace(/^\s*import .*$/gm,''));
function fn(name){const start=html.indexOf(`    function ${name}(`); const next=html.indexOf('\n    function ',start+1); return html.slice(start,next);}
const field={hidden:false};const date={required:true,disabled:false,value:'2026-12-08',closest:()=>field};
const c={documentType:{value:'advance_invoice'},taxableSupplyDate:date,issuedDate:{value:'2026-12-08'},salesSeriesSettingsCache:{invoice:{prefix:'FV',nextNumber:125,padding:4}},DEFAULT_SALES_SERIES:{invoice:{prefix:'OVF',nextNumber:1,padding:4},advance_invoice:{prefix:'OVZ',nextNumber:1,padding:4}}}; vm.createContext(c);
vm.runInContext(fn('syncTaxableSupplyDate'),c); c.syncTaxableSupplyDate();assert.equal(date.value,'');assert.equal(date.required,false);assert.equal(field.hidden,true);
c.documentType.value='invoice'; c.syncTaxableSupplyDate();assert.equal(date.value,'2026-12-08');assert.equal(date.required,true);assert.equal(date.disabled,false);
vm.runInContext(fn('loadSalesSeries'),c);assert.equal(c.loadSalesSeries().advance_invoice.prefix,'OVZ');assert.equal(c.loadSalesSeries().invoice.prefix,'FV');
assert.match(html,/taxableSupplyDate: documentType.value === 'advance_invoice' \? null/);
assert.match(html,/row.document_type === 'advance_invoice' \? '' : `DUZP:/);
console.log('PASS: JS syntax, old saved series merged, advance dates disabled and cleared, ordinary dates restored, persisted null, PDF omits DUZP');
