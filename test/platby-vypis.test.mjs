// Označení položek salda, ke kterým je platba na nezpracovaném bankovním výpisu (src/salda.mjs: oznacPlatby)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oznacPlatby, nazevKey } from '../src/salda.mjs';

const pol = (nazev, castka, parovaci) => ({ nazev, castka, splatnost: '2026-12-10', corg: '1', parovaci });
const poh = (smer, castka, vs, nazev = '', vypis = 341) => ({ datum: '2026-12-07', vypis, smer, castka, vs, nazev });

test('dodavatel: shoda částky a VS = párovací znak', () => {
  const out = oznacPlatby([pol('Damapharm s.r.o.', -39256, '2601487'), pol('Damapharm s.r.o.', -2011, '2601488'), pol('Nestlé Česko s.r.o.', -2879, '0143731')],
    [poh(1, 2011, '2601488', 'DAMAPHARM S.R.O.'), poh(1, 39256, '2601487', 'DAMAPHARM S.R.O.')], '110');
  assert.deepEqual(out[0].platba, { datum: '2026-12-07', vypis: 341, vs: '2601487', nazev: 'DAMAPHARM S.R.O.' });
  assert.equal(out[1].platba.vs, '2601488');
  assert.equal(out[2].platba, undefined, 'bez platby zůstává neuhrazená');
});

test('VS s úvodními nulami a shoda podle názvu protistrany', () => {
  const out = oznacPlatby([pol('Nestlé Česko s.r.o.', -2879, '0143731'), pol('Ing. Jindřich Hegmon', -50400, 'X1')],
    [poh(1, 2879, '143731'), poh(1, 50400, '', 'JINDŘICH HEGMON')], '110');
  assert.ok(out[0].platba && out[1].platba);
  const o2 = oznacPlatby([pol('Mgr. Lenka Popovská', 3500, null), pol('Lenka Nováková', 3500, null)], [poh(2, 3500, '', 'POPOVSKA LENKA')], '210');
  assert.deepEqual(o2.map(r => !!r.platba), [true, false], 'příjmení a jméno v jiném pořadí');
});

test('jiná částka, jiný směr, přeplatek ani cizí VS se neoznačí; pohyb se použije jen jednou', () => {
  const out = oznacPlatby([pol('A firma', -100, '1'), pol('B firma', -200, '2'), pol('C firma', 300, '3'), pol('D', -400, '4'), pol('E', -400, '4')],
    [poh(1, 101, '1'), poh(2, 200, '2'), poh(1, 300, '3'), poh(1, 400, '4')], '110');
  assert.deepEqual(out.map(r => !!r.platba), [false, false, false, true, false]);
});

test('odběratel: příjem se stejným VS, ne jiný plátce se stejnou částkou', () => {
  const out = oznacPlatby([pol('Vojtěch Beneš', 950, '200260503'), pol('Jana Drmolová', 950, '200260515'), pol('Antonín Sedlář', -1490, '200260194')],
    [poh(2, 950, '200260515', 'Drmolová Kateřina', 338), poh(2, 950, '200260514', 'Molová Marie', 338), poh(2, 1490, '200260509')], '210');
  assert.deepEqual(out.map(r => !!r.platba), [false, true, false]);
  assert.equal(out[1].platba.vypis, 338);
});

test('nazevKey bez titulů, právních forem a diakritiky', () => {
  assert.equal(nazevKey('Kvasar, spol. s r.o.'), nazevKey('KVASAR, SPOL. S R. O.'));
  assert.equal(nazevKey('Ing. Jindřich Hegmon'), 'JINDRICHHEGMON');
});
