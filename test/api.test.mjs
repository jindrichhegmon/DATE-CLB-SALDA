// node --test test/  – API a datová vrstva s mockem databází (bez SQL Serveru)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../src/api.mjs';
import { validateTp } from '../src/salda.mjs';

function mockDbs() {
  let tp = [
    { id: 1, firma: 'CLB', popis: 'ALZA', frekvence: 'Měsíční', castka: 3575, datum: '2026-09-15', zmeneno: null },
    { id: 2, firma: 'DATEC', popis: 'Byt 104 prodej', frekvence: 'Jednorázově', castka: -5100000, datum: '2026-09-24', zmeneno: null },
  ];
  const calls = [];
  const helios = (name, data) => ({
    name,
    async query(sqlText, params) {
      calls.push({ name, sql: sqlText.replace(/\s+/g, ' ').trim(), params });
      if (/SELECT DB_NAME\(\)/.test(sqlText)) return [{ db: name, server: 'SRV', login: 'ro' }];
      if (/SELECT COUNT\(\*\)/.test(sqlText)) return [{ n: 10, otevrenych: data[params.skupina].length }];
      if (/h\.Stav <> 0/.test(sqlText)) { assert.equal(params.dni, 120); return data.nesparovane || []; }
      if (/FormaUhrady LIKE/.test(sqlText)) { assert.equal(params.dni, 365); return data.kartou || []; }
      if (/FROM dbo\.TabBankVypisR/.test(sqlText)) { assert.equal(params.dni, 120); return data.vypisy || []; }
      if (/FROM dbo\.TabPlatTuzRDetail/.test(sqlText)) { assert.equal(params.dni, 730); return data.prikazy || []; }
      if (/FROM dbo\.TabSaldo/.test(sqlText)) { assert.ok(params && params.skupina, 'skupina jako parametr'); return data[params.skupina] || []; }
      throw new Error('mock ' + name + ': neočekávaný dotaz ' + sqlText);
    },
    async exec() { throw new Error('do Heliosu se nezapisuje'); },
  });
  const clb1 = {
    name: 'clb1',
    async query(sqlText, params) {
      calls.push({ name: 'clb1', sql: sqlText.replace(/\s+/g, ' ').trim(), params });
      if (/SELECT DB_NAME\(\)/.test(sqlText)) return [{ db: 'CLB1', server: 'SRV', login: 'clb1_app' }];
      if (/SELECT COUNT\(\*\)/.test(sqlText)) return [{ n: tp.length }];
      if (/^\s*INSERT INTO dbo\.Salda_TrvalePrikazy/.test(sqlText)) { tp.push({ id: 7, firma: params.firma, popis: params.popis, frekvence: params.frekvence, castka: params.castka, datum: params.datum, zmeneno: null }); return [{ id: 7 }]; }
      if (/WHERE Id = @id/.test(sqlText)) return tp.filter(r => r.id === params.id);
      if (/FROM dbo\.Salda_TrvalePrikazy/.test(sqlText)) return tp;
      throw new Error('mock clb1: neočekávaný dotaz ' + sqlText);
    },
    async exec(sqlText, params) {
      calls.push({ name: 'clb1', sql: sqlText.replace(/\s+/g, ' ').trim(), params });
      if (/^\s*UPDATE/.test(sqlText)) { const r = tp.find(x => x.id === params.id && x.firma === params.firma); if (!r) return 0; Object.assign(r, { popis: params.popis, frekvence: params.frekvence, castka: params.castka, datum: params.datum }); return 1; }
      if (/^\s*DELETE/.test(sqlText)) { const n = tp.length; tp = tp.filter(x => !(x.id === params.id && x.firma === params.firma)); return n - tp.length; }
      throw new Error('mock clb1: neočekávaný exec ' + sqlText);
    },
  };
  return {
    calls,
    clb1,
    helios005: helios('Helios005', {
      '110': [{ nazev: 'Lékárna Baťov s.r.o.', saldo: -21703.52, splatnost: '2026-09-14', corg: 18, parovaci: '26009' }, { nazev: 'Malá', saldo: -129.95, splatnost: '2026-09-15', corg: 19, parovaci: '1' }, { nazev: 'Nestlé Česko s.r.o.', saldo: -2879, splatnost: '2026-12-11', corg: 345, parovaci: '0143731' }, { nazev: 'Jiná', saldo: -725.4, splatnost: '2026-12-11', corg: 400, parovaci: '5' }],
      '210': [{ nazev: 'Česká správa\nInstitut Zlín', saldo: 1114, splatnost: '2026-07-20', corg: 217, parovaci: null }],
      vypisy: [{ datum: '2026-12-07', vypis: 341, smer: 1, castka: 129.95, vs: '1', nazev: '' }],
      nesparovane: [{ datum: '2026-12-14', vypis: 348, smer: 1, castka: 2879, vs: '16698684', nazev: 'Nescafe Dolce Gusto' }, { datum: '2026-12-14', vypis: 348, smer: 1, castka: 725.4, vs: '16698684', nazev: 'KAUFLAND CZ 2000' }],
      kartou: [{ corg: 345, castka: 2879 }],
      prikazy: [{ corg: 18, vs: '0026009', castka: 21703.52, prikaz: 286, datum: '2026-12-14', realizovano: true, exportu: 1 }, { corg: 18, vs: '26009', castka: 21703.52, prikaz: 287, datum: '2026-12-21', realizovano: false, exportu: 0 }, { corg: 217, vs: '', castka: 1, prikaz: 1, datum: null, realizovano: false, exportu: 0 }],
    }),
    helios004: helios('Helios004', {
      '110': [],
      '210': [{ nazev: 'ViVi', saldo: -1158.84, splatnost: '2026-06-30', corg: 75, parovaci: '230260005' }],
    }),
  };
}
const call = (h, method, path, body) => h(new Request('https://salda.test' + path, {
  method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }));

test('health', async () => {
  const h = createHandler({ dbs: mockDbs() });
  const r = await call(h, 'GET', '/api/health');
  assert.equal(r.status, 200); assert.equal((await r.json()).ok, true);
});

test('prehled: saldokonto z Heliosu (110/210, i položky do 500 Kč), TP z CLB1', async () => {
  const dbs = mockDbs();
  const h = createHandler({ dbs });
  const r = await call(h, 'GET', '/api/prehled');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.faktury.centrum.length, 4, 'i položka pod 500 Kč');
  assert.deepEqual(j.faktury.centrum[2].nesparovano, { datum: '2026-12-14', vypis: 348, vs: '16698684', nazev: 'Nescafe Dolce Gusto' }, 'platba kartou na zpracovaném, nespárovaném výpisu');
  assert.equal(j.faktury.centrum[3].nesparovano, undefined, 'jen stejná částka nestačí');
  assert.equal(j.faktury.centrum[0].castka, -21703.52);
  assert.equal(j.faktury.centrum[0].corg, '18');
  assert.equal(j.faktury.centrum[0].parovaci, '26009');
  assert.equal(j.faktury.centrum[0].platba, undefined);
  assert.deepEqual(j.faktury.centrum[0].prikaz, { cislo: 287, datum: '2026-12-21', odeslano: false }, 'faktura na platebním příkazu (nejnovější)');
  assert.equal(j.faktury.centrum[1].prikaz, undefined);
  assert.equal(j.odberatele.centrum[0].prikaz, undefined, 'odběratelé příkazy nečtou');
  assert.deepEqual(j.faktury.centrum[1].platba, { datum: '2026-12-07', vypis: 341, vs: '1', nazev: null }, 'platba na nezpracovaném výpisu');
  assert.equal(j.odberatele.centrum[0].nazev, 'Česká správa — Institut Zlín');
  assert.equal(j.odberatele.datec[0].castka, -1158.84);
  assert.equal(j.tp.centrum.length, 1); assert.equal(j.tp.datec[0].firma, 'datec');
  const heliosCalls = dbs.calls.filter(c => /TabSaldo/.test(c.sql));
  assert.ok(heliosCalls.every(c => c.name !== 'clb1'), 'saldokonto jen z Heliosu');
  assert.deepEqual([...new Set(heliosCalls.map(c => c.params.skupina))].sort(), ['110', '210']);
  assert.ok(heliosCalls.every(c => /CisloOrg > 0/.test(c.sql) && /Saldo_Ucet <> 0/.test(c.sql) && !/500/.test(c.sql)));
  assert.ok(dbs.calls.filter(c => /Salda_TrvalePrikazy/.test(c.sql)).every(c => c.name === 'clb1'), 'TP jen z clb1');
});

test('prehled?cast=odberatele nečte faktury ani TP', async () => {
  const dbs = mockDbs();
  const h = createHandler({ dbs });
  const j = await (await call(h, 'GET', '/api/prehled?cast=odberatele')).json();
  assert.equal(j.faktury, undefined); assert.equal(j.tp, undefined); assert.ok(j.odberatele);
  assert.ok(!dbs.calls.some(c => c.params && c.params.skupina === '110'));
  assert.ok(!dbs.calls.some(c => /Salda_TrvalePrikazy/.test(c.sql)));
});

test('trvalé příkazy: vytvořit, upravit, smazat (parametrizovaně, firma se kontroluje)', async () => {
  const dbs = mockDbs();
  const h = createHandler({ dbs });
  let r = await call(h, 'POST', '/api/tp/centrum', { popis: 'Test', frekvence: 'Měsíční', castka: '1234.5', datum: '2026-10-01' });
  assert.equal(r.status, 201);
  let j = await r.json(); assert.equal(j.zaznam.id, 7); assert.equal(j.zaznam.castka, 1234.5); assert.equal(j.zaznam.firma, 'centrum');
  const ins = dbs.calls.find(c => /INSERT/.test(c.sql)); assert.ok(ins.sql.includes('@popis') && !ins.sql.includes('Test'));
  r = await call(h, 'PUT', '/api/tp/datec/7', { popis: 'X', frekvence: 'Roční', castka: 5, datum: '2026-10-02' });
  assert.equal(r.status, 404);
  r = await call(h, 'PUT', '/api/tp/centrum/7', { popis: 'X', frekvence: 'Roční', castka: -5, datum: '2026-10-02' });
  j = await r.json(); assert.equal(r.status, 200); assert.equal(j.zaznam.popis, 'X'); assert.equal(j.zaznam.castka, -5);
  r = await call(h, 'DELETE', '/api/tp/centrum/7'); assert.equal((await r.json()).smazano, true);
  r = await call(h, 'DELETE', '/api/tp/centrum/7'); assert.equal(r.status, 404);
  r = await call(h, 'POST', '/api/tp/centrum', { popis: '', frekvence: 'Měsíční', castka: 1, datum: '2026-10-01' });
  assert.equal(r.status, 400); assert.match((await r.json()).error, /popis/);
  r = await call(h, 'POST', '/api/tp/centrum', 'neni json'); assert.equal(r.status, 400);
  r = await call(h, 'GET', '/api/neco'); assert.equal(r.status, 404);
});

test('diag', async () => {
  const h = createHandler({ dbs: mockDbs() });
  const j = await (await call(h, 'GET', '/api/diag')).json();
  assert.equal(j.spojeni.clb1.db, 'CLB1'); assert.equal(j.spojeni.helios005.db, 'Helios005');
  assert.equal(j.tabulky['centrum.dodavatele'].otevrenych, 4); assert.equal(j.tabulky.trvalePrikazy.radku, 2);
});

test('validateTp', () => {
  assert.deepEqual(validateTp({ popis: ' A ', frekvence: 'Měsíční', castka: '10.005', datum: '2026-01-31' }), { popis: 'A', frekvence: 'Měsíční', castka: 10.01, datum: '2026-01-31' });
  assert.throws(() => validateTp({ popis: 'A', frekvence: 'Měsíční', castka: 0, datum: '2026-01-31' }), /částku/);
  assert.throws(() => validateTp({ popis: 'A', frekvence: 'Měsíční', castka: 1, datum: '31.1.2026' }), /RRRR/);
});

test('CORS není otevřený – cizí web data přes prohlížeč nepřečte (přístup jen přes DATEC Portál)', async () => {
  const handle = createHandler({ dbs: mockDbs() });
  const r = await handle(new Request('http://x/api/prehled?cast=odberatele'));
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});
