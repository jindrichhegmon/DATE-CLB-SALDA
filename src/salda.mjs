/**
 * Datová vrstva aplikace Salda.
 * Všechny funkce dostávají sadu spojení `dbs` = { clb1, helios005, helios004 } (každé { query, exec }),
 * aby šly testovat bez databáze.
 *
 *   Saldokonto (jen čtení) – přímo z Heliosu:
 *     Helios005 = Centrum, Helios004 = Datec: dbo.TabSaldo (jeden řádek na fakturu a saldokontní skupinu)
 *     + dbo.TabCisOrg (název organizace). Skupina 110 = dodavatelé tuzemsko, 210 = odběratelé tuzemsko.
 *     Neuhrazená položka = Saldo_Ucet <> 0 (Saldo_Ucet = MD − Dal, u dodavatelů záporné). Bez prahu částky.
 *     Řádky bez organizace (CisloOrg <= 0, souhrnné/počáteční zůstatky) se vynechávají.
 *   Nezpracované bankovní výpisy (jen čtení) – dbo.TabBankVypisH (Stav = 0) + dbo.TabBankVypisR stejného Heliosu:
 *     platba už je na výpisu, ale účetní výpis ještě nezpracovala, takže v TabSaldo faktura pořád svítí jako neuhrazená.
 *     Položka salda se označí `platba` (datum, číslo výpisu), když na nezpracovaném výpisu je pohyb správným směrem
 *     (výdaj u dodavatelů, příjem u odběratelů) se stejnou částkou a se stejným VS (= párovací znak) nebo stejnou protistranou.
 *   Zpracované, ale nespárované řádky výpisů (jen čtení) – výpis má Stav <> 0, řádek nemá úhradu (TabBankVypisRUhrady) ani účet:
 *     účetní výpis zpracovala, ale platbu k faktuře nepřiřadila, takže faktura v saldu dál svítí. Položka se označí
 *     `nesparovano` jen při vysoké pravděpodobnosti: stejná částka a (stejný VS = párovací znak, stejná protistrana, nebo
 *     u dodavatelů nezaplacená přijatá faktura téže organizace se stejnou částkou a formou úhrady Kartou).
 *   Příkazy k úhradě (jen čtení, jen dodavatelé) – dbo.TabPlatTuz (hlavička) + TabPlatTuzR (řádek, VS) + TabPlatTuzRDetail
 *     (vazba na přijatou fakturu TabDokladyZbozi, IDDokZbo): faktura je v agendě Přijaté faktury zařazená do platebního
 *     příkazu, ale v saldokontu je otevřená, dokud účetní nezpracuje bankovní výpis. Položka salda se označí `prikaz`
 *     (číslo a datum příkazu, zda je odeslaný do banky), když se shoduje organizace a VS řádku příkazu = párovací znak.
 *   Trvalé příkazy a pravidelné příjmy – CLB1: dbo.Salda_TrvalePrikazy (sql/001_trvale_prikazy.sql)
 */

export const FIRMY = {
  centrum: { kod: 'CLB',   nazev: 'Centrum', helios: 'helios005' },
  datec:   { kod: 'DATEC', nazev: 'Datec',   helios: 'helios004' },
};
export const SKUPINY = { dodavatele: '110', odberatele: '210' };
export const FREKVENCE = ['Měsíční', 'Čtvrtletní', 'Pololetní', 'Roční', 'Týdenní', '14 dní', 'Jednorázově'];
const TP = 'dbo.Salda_TrvalePrikazy';

const SALDO_SQL = `
  SELECT LTRIM(RTRIM(ISNULL(o.Nazev, N''))) AS nazev,
         s.Saldo_Ucet AS saldo,
         CONVERT(char(10), s.DatumSplatno, 23) AS splatnost,
         s.CisloOrg AS corg,
         s.ParovaciZnak AS parovaci
  FROM dbo.TabSaldo s
  LEFT JOIN dbo.TabCisOrg o ON o.CisloOrg = s.CisloOrg
  WHERE s.CisloSalSk = @skupina AND s.Saldo_Ucet <> 0 AND s.CisloOrg > 0
  ORDER BY s.DatumSplatno, o.Nazev`;

/** Pohyby na bankovních výpisech, které účetní ještě nezpracovala (hlavička výpisu Stav = 0), za posledních @dni dní.
 *  KodUctovani 1 = výdaj, 2 = příjem. */
export const NEZPRACOVANE_SQL = `
  SELECT CONVERT(char(10), r.DatumSplatnosti, 23) AS datum, h.CisloVypisu AS vypis, r.KodUctovani AS smer, r.Castka AS castka,
         LTRIM(RTRIM(ISNULL(r.NazevOrg, N''))) AS nazev, LTRIM(RTRIM(ISNULL(r.VariabilniSymbol, ''))) AS vs
  FROM dbo.TabBankVypisR r JOIN dbo.TabBankVypisH h ON h.ID = r.IDHlava
  WHERE h.Stav = 0 AND r.DatumSplatnosti >= DATEADD(day, -@dni, CAST(GETDATE() AS date))
  ORDER BY r.DatumSplatnosti, h.CisloVypisu`;
const NEZPRACOVANE_DNI = 120;

/** Řádky už zpracovaných výpisů (Stav <> 0) za posledních @dni dní, které nemají úhradu (párování) ani účetní účet. */
export const NESPAROVANE_SQL = `
  SELECT CONVERT(char(10), r.DatumSplatnosti, 23) AS datum, h.CisloVypisu AS vypis, r.KodUctovani AS smer, r.Castka AS castka,
         LTRIM(RTRIM(ISNULL(r.NazevOrg, N''))) AS nazev, LTRIM(RTRIM(ISNULL(r.VariabilniSymbol, ''))) AS vs
  FROM dbo.TabBankVypisR r JOIN dbo.TabBankVypisH h ON h.ID = r.IDHlava
  WHERE h.Stav <> 0 AND r.UcetniUcet IS NULL AND r.DatumSplatnosti >= DATEADD(day, -@dni, CAST(GETDATE() AS date))
    AND NOT EXISTS (SELECT 1 FROM dbo.TabBankVypisRUhrady u WHERE u.IDRadek = r.ID)
  ORDER BY r.DatumSplatnosti, h.CisloVypisu`;

/** Nezaplacené přijaté faktury placené kartou (organizace + částka) – kartou se platí bez VS, banka uvádí obchodní název. */
export const KARTOU_SQL = `
  SELECT d.CisloOrg AS corg, d.SumaKcPoZao AS castka
  FROM dbo.TabDokladyZbozi d
  WHERE d.DruhPohybuZbo = 18 AND d.FormaUhrady LIKE N'Kart%' AND ISNULL(d.SumaUhrad, 0) = 0
    AND d.DatPorizeni >= DATEADD(day, -@dni, CAST(GETDATE() AS date))`;

/** Faktury přijaté zařazené do tuzemského platebního příkazu za posledních @dni dní (organizace z faktury, VS z řádku příkazu). */
export const PRIKAZY_SQL = `
  SELECT COALESCE(z.CisloOrg, d.CisloOrg) AS corg, LTRIM(RTRIM(ISNULL(r.VariabilniSymbol, ''))) AS vs, d.Castka AS castka,
         h.ID AS prikaz, CONVERT(char(10), h.DatumSplatnosti, 23) AS datum, h.Realizovano AS realizovano, h.PocetExportu AS exportu
  FROM dbo.TabPlatTuzRDetail d
  JOIN dbo.TabPlatTuzR r ON r.ID = d.IDRadekPP
  JOIN dbo.TabPlatTuz h ON h.ID = d.IDHlavaPP
  LEFT JOIN dbo.TabDokladyZbozi z ON z.ID = d.IDDokZbo
  WHERE h.DatumVystaveni >= DATEADD(day, -@dni, CAST(GETDATE() AS date))
  ORDER BY h.ID`;
const PRIKAZY_DNI = 730;
const SMER = { '110': 1, '210': 2 };

const tpSql = `
  SELECT Id AS id, Firma AS firma, Popis AS popis, Frekvence AS frekvence, Castka AS castka,
         CONVERT(char(10), DatumPlatby, 23) AS datum, Zmeneno AS zmeneno
  FROM ${TP}`;

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const oneLine = (s) => String(s || '').replace(/\s*[\r\n]+\s*/g, ' — ').trim();
const saldoRow = (r) => ({ nazev: oneLine(r.nazev) || '(bez názvu)', castka: num(r.saldo), splatnost: r.splatnost || null, corg: r.corg == null ? null : String(r.corg), parovaci: r.parovaci ? String(r.parovaci).trim() : null });
const tpRow = (r) => ({ id: Number(r.id), firma: r.firma === 'DATEC' ? 'datec' : 'centrum', popis: r.popis, frekvence: r.frekvence, castka: num(r.castka), datum: r.datum, zmeneno: r.zmeneno || null });

export function firmaKey(v) {
  const k = String(v || '').toLowerCase();
  if (!FIRMY[k]) throw Object.assign(new Error('Neznámá firma – použijte centrum nebo datec.'), { status: 400 });
  return k;
}

/** Párovací znak / VS bez úvodních nul a mezer */
const vsKey = (v) => String(v ?? '').replace(/\s+/g, '').replace(/^0+/, '');
/** Název protistrany pro porovnání: bez diakritiky, titulů, právních forem a interpunkce */
const PRAVNI = /\b(ING|MGR|MUDR|JUDR|PHDR|RNDR|BC|DIS|SRO|SPOL|S R O|AS|A S|ZS|Z S|VOS|OPS|SE|ZP|ZPR)\b/g;
const slova = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
  .replace(/[^A-Z0-9]+/g, ' ').replace(PRAVNI, ' ').trim().split(/\s+/).filter(Boolean);
export const nazevKey = (s) => slova(s).join('');
/** Stejná protistrana: jeden název začíná druhým (banka názvy zkracuje), nebo stejná slova v jiném pořadí (PŘÍJMENÍ JMÉNO) */
const stejnyNazev = (a, b) => {
  const x = nazevKey(a), y = nazevKey(b);
  if (x.length < 5 || y.length < 5) return false;
  if (x.startsWith(y) || y.startsWith(x)) return true;
  const sa = slova(a).sort().join(' '), sb = slova(b).sort().join(' ');
  return sa.includes(' ') && sa === sb;
};
const centy = (v) => Math.round(Math.abs(Number(v) || 0) * 100);

/**
 * Označí položky salda, ke kterým je platba na nezpracovaném výpisu. Každý pohyb z výpisu se použije jen jednou;
 * přednost má shoda VS, pak shoda protistrany. Vrací nové pole (položky se shodou mají `platba`).
 */
export function oznacPlatby(polozky, pohyby, skupina, { pole = 'platba', kartou = null } = {}) {
  const smer = SMER[skupina];
  const karty = kartou ? new Set(kartou.map(k => String(k.corg) + '|' + centy(k.castka))) : null;
  const volne = pohyby.filter(p => Number(p.smer) === smer).map(p => ({ ...p, c: centy(p.castka), v: vsKey(p.vs) }));
  const out = polozky.map(r => ({ ...r }));
  const prirad = (shoda) => {
    for (const r of out) {
      if (r.platba || r.nesparovano || !r.castka || (smer === 1 ? r.castka > 0 : r.castka < 0)) continue; // přeplatky a dobropisy ne
      const c = centy(r.castka);
      const i = volne.findIndex(p => p.c === c && shoda(r, p));
      if (i < 0) continue;
      const p = volne.splice(i, 1)[0];
      r[pole] = { datum: p.datum || null, vypis: p.vypis == null ? null : Number(p.vypis), vs: p.vs || null, nazev: p.nazev || null };
    }
  };
  prirad((r, p) => !!p.v && p.v === vsKey(r.parovaci));
  prirad((r, p) => stejnyNazev(r.nazev, p.nazev));
  if (karty) prirad((r) => karty.has(String(r.corg) + '|' + centy(r.castka)));
  return out;
}

/**
 * Označí závazky (záporné saldo), které jsou zařazené do platebního příkazu: shoda organizace a VS řádku příkazu
 * s párovacím znakem. Při víc příkazech na stejnou fakturu platí nejnovější. Vrací nové pole (položky se shodou mají `prikaz`).
 */
export function oznacPrikazy(polozky, prikazy) {
  const mapa = new Map();
  for (const p of prikazy) {
    const v = vsKey(p.vs); if (!v || p.corg == null) continue;
    const k = String(p.corg) + '|' + v, old = mapa.get(k);
    if (!old || Number(p.prikaz) > Number(old.prikaz)) mapa.set(k, p);
  }
  return polozky.map(r => {
    const p = r.castka < 0 && r.corg != null ? mapa.get(r.corg + '|' + vsKey(r.parovaci)) : null;
    return p ? { ...r, prikaz: { cislo: Number(p.prikaz), datum: p.datum || null, odeslano: !!(p.realizovano || Number(p.exportu) > 0) } } : { ...r };
  });
}

async function saldo(dbs, skupina) {
  const out = {};
  for (const [key, f] of Object.entries(FIRMY)) {
    const polozky = (await dbs[f.helios].query(SALDO_SQL, { skupina })).map(saldoRow);
    let pohyby = [];
    try { pohyby = await dbs[f.helios].query(NEZPRACOVANE_SQL, { dni: NEZPRACOVANE_DNI }); }
    catch (e) { console.error('[salda] nezpracované výpisy', f.helios, e.originalError?.message || e.message); }
    let nesparovane = [], kartou = [];
    try { nesparovane = await dbs[f.helios].query(NESPAROVANE_SQL, { dni: NEZPRACOVANE_DNI }); }
    catch (e) { console.error('[salda] nespárované řádky výpisů', f.helios, e.originalError?.message || e.message); }
    if (skupina === SKUPINY.dodavatele) {
      try { kartou = await dbs[f.helios].query(KARTOU_SQL, { dni: 365 }); }
      catch (e) { console.error('[salda] faktury kartou', f.helios, e.originalError?.message || e.message); }
    }
    let prikazy = [];
    if (skupina === SKUPINY.dodavatele) {
      try { prikazy = await dbs[f.helios].query(PRIKAZY_SQL, { dni: PRIKAZY_DNI }); }
      catch (e) { console.error('[salda] příkazy k úhradě', f.helios, e.originalError?.message || e.message); }
    }
    const oznacene = oznacPlatby(oznacPlatby(polozky, pohyby, skupina), nesparovane, skupina, { pole: 'nesparovano', kartou });
    out[key] = oznacPrikazy(oznacene, prikazy);
  }
  return out;
}

/** Diagnostika: kam jsme připojeni a kolik řádků zdroje mají (pro ladění nasazení) */
export async function diagnostika(dbs) {
  const out = { spojeni: {} };
  for (const name of ['clb1', 'helios005', 'helios004']) {
    try {
      const i = (await dbs[name].query('SELECT DB_NAME() AS db, @@SERVERNAME AS server, SUSER_SNAME() AS login'))[0] || {};
      out.spojeni[name] = { ok: true, ...i };
    } catch (e) { out.spojeni[name] = { ok: false, chyba: e.originalError?.message || e.message }; }
  }
  out.tabulky = {};
  for (const [key, f] of Object.entries(FIRMY)) {
    for (const [what, sk] of Object.entries(SKUPINY)) {
      try {
        const r = (await dbs[f.helios].query('SELECT COUNT(*) AS n, SUM(CASE WHEN Saldo_Ucet <> 0 AND CisloOrg > 0 THEN 1 ELSE 0 END) AS otevrenych FROM dbo.TabSaldo WHERE CisloSalSk = @skupina', { skupina: sk }))[0] || {};
        out.tabulky[`${key}.${what}`] = { zdroj: `${f.helios}.TabSaldo skupina ${sk}`, radku: Number(r.n || 0), otevrenych: Number(r.otevrenych || 0) };
      } catch (e) { out.tabulky[`${key}.${what}`] = { zdroj: `${f.helios}.TabSaldo skupina ${sk}`, chyba: e.originalError?.message || e.message }; }
    }
  }
  try { const tp = (await dbs.clb1.query(`SELECT COUNT(*) AS n FROM ${TP}`))[0] || {}; out.tabulky.trvalePrikazy = { zdroj: 'clb1.' + TP, radku: Number(tp.n || 0) }; }
  catch (e) { out.tabulky.trvalePrikazy = { zdroj: 'clb1.' + TP, chyba: e.originalError?.message || e.message }; }
  return out;
}

/** Neuhrazené faktury dodavatelů obou firem (období filtruje frontend) */
export const faktury = (dbs) => saldo(dbs, SKUPINY.dodavatele);
/** Pohledávky za odběrateli obou firem */
export const odberatele = (dbs) => saldo(dbs, SKUPINY.odberatele);

/** Trvalé příkazy obou firem */
export async function trvalePrikazy(dbs) {
  const out = { centrum: [], datec: [] };
  for (const r of await dbs.clb1.query(`${tpSql} ORDER BY Firma, Popis, DatumPlatby`)) { const row = tpRow(r); out[row.firma].push(row); }
  return out;
}

export function validateTp(input) {
  const popis = String(input.popis ?? '').trim();
  const frekvence = String(input.frekvence ?? '').trim();
  const castka = Number(input.castka);
  const datum = String(input.datum ?? '').trim();
  const bad = (m) => Object.assign(new Error(m), { status: 400 });
  if (!popis) throw bad('Vyplňte popis.');
  if (popis.length > 300) throw bad('Popis je příliš dlouhý (max. 300 znaků).');
  if (!frekvence || frekvence.length > 40) throw bad('Vyplňte frekvenci.');
  if (!Number.isFinite(castka) || castka === 0) throw bad('Zadejte nenulovou částku (kladná = výdaj, záporná = příjem).');
  if (Math.abs(castka) > 1e12) throw bad('Částka je mimo rozsah.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datum) || Number.isNaN(Date.parse(datum))) throw bad('Datum platby musí být ve tvaru RRRR-MM-DD.');
  return { popis, frekvence, castka: Math.round(castka * 100) / 100, datum };
}

export async function tpCreate(dbs, firma, input) {
  const kod = FIRMY[firmaKey(firma)].kod;
  const v = validateTp(input);
  const rows = await dbs.clb1.query(
    `INSERT INTO ${TP} (Firma, Popis, Frekvence, Castka, DatumPlatby) OUTPUT INSERTED.Id AS id VALUES (@firma, @popis, @frekvence, @castka, @datum)`,
    { firma: kod, ...v });
  const id = Number(rows[0]?.id);
  const saved = await dbs.clb1.query(`${tpSql} WHERE Id = @id`, { id });
  return saved[0] ? tpRow(saved[0]) : { id, firma: firmaKey(firma), ...v };
}

export async function tpUpdate(dbs, firma, id, input) {
  const kod = FIRMY[firmaKey(firma)].kod;
  const v = validateTp(input);
  const n = await dbs.clb1.exec(
    `UPDATE ${TP} SET Popis = @popis, Frekvence = @frekvence, Castka = @castka, DatumPlatby = @datum, Zmeneno = SYSDATETIME() WHERE Id = @id AND Firma = @firma`,
    { id: Number(id), firma: kod, ...v });
  if (!n) throw Object.assign(new Error(`Trvalý příkaz #${id} nebyl nalezen.`), { status: 404 });
  const saved = await dbs.clb1.query(`${tpSql} WHERE Id = @id`, { id: Number(id) });
  return saved[0] ? tpRow(saved[0]) : { id: Number(id), firma: firmaKey(firma), ...v };
}

export async function tpDelete(dbs, firma, id) {
  const kod = FIRMY[firmaKey(firma)].kod;
  const n = await dbs.clb1.exec(`DELETE FROM ${TP} WHERE Id = @id AND Firma = @firma`, { id: Number(id), firma: kod });
  if (!n) throw Object.assign(new Error(`Trvalý příkaz #${id} nebyl nalezen.`), { status: 404 });
  return { id: Number(id), smazano: true };
}
