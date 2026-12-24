/*
  Course search (24 December 2026), used by Explore courses and the public search page.

  What a student types is tried in this order:
    1. A university's short name on its own: "UNILAG", "OAU", "FUT Minna".
    2. The words exactly as typed, in the course title or the university's name.
    3. Every word on its own, in the title, the university (its short names too) or its state.
       So "medicine ibadan", "law unilag" and "nursing ogun" all work.
  Step 3 is only reached when step 2 finds nothing, so a search that worked before gives the
  same courses as before.

  Short names come from two places: the university's own web address (unilag.edu.ng gives
  "unilag"), and the list below for the ones an address does not give.
*/

type School = { name: string; region?: string | null; websiteUrl?: string | null };
type Row = { title: string; university: School };

const NICKNAMES: [RegExp, string[]][] = [
  [/^obafemi awolowo university/, ['oau', 'ife', 'oau ife']],
  [/^university of lagos$/, ['unilag', 'akoka']],
  [/^university of ibadan$/, ['ui']],
  [/^ahmadu bello university/, ['abu', 'abu zaria']],
  [/^university of nigeria nsukka/, ['unn']],
  [/^nnamdi azikiwe university/, ['unizik', 'nau']],
  [/^bayero university/, ['buk']],
  [/^university of benin$/, ['uniben']],
  [/^university of ilorin$/, ['unilorin']],
  [/^university of port harcourt/, ['uniport']],
  [/^university of calabar$/, ['unical']],
  [/^university of uyo$/, ['uniuyo']],
  [/^university of jos$/, ['unijos']],
  [/^university of maiduguri$/, ['unimaid']],
  [/^university of abuja/, ['uniabuja', 'yakubu gowon university']],
  [/^usmanu danfodiyo university/, ['udus', 'udusok']],
  [/^national open university/, ['noun']],
  [/^abubakar tafawa balewa university/, ['atbu']],
  [/^modibbo adama university/, ['mau', 'mautech', 'futy']],
  [/^joseph sarwuan tarka university/, ['jostum', 'uam', 'fuam']],
  [/^michael okpara university/, ['mouau']],
  [/^alex ekwueme federal university/, ['funai', 'aefunai', 'ae funai']],
  [/^federal university of agriculture abeokuta/, ['funaab', 'unaab']],
  [/^federal university of petroleum resources/, ['fupre']],
  [/^federal university of technology akure/, ['futa', 'fut akure', 'fut']],
  [/^federal university of technology minna/, ['futminna', 'fut minna', 'futmin', 'fut']],
  [/^federal university of technology owerri/, ['futo', 'fut owerri', 'fut']],
  [/^federal university of technology babura/, ['futb', 'fut babura', 'fut']],
  [/^federal university of technology ikot abasi/, ['futia', 'fut ikot abasi', 'fut']],
  [/^federal university oye ekiti/, ['fuoye']],
  [/^federal university dutsin ma/, ['fudma']],
  [/^federal university dutse/, ['fud']],
  [/^federal university lafia/, ['fulafia']],
  [/^federal university lokoja/, ['fulokoja', 'ful']],
  [/^federal university otuoke/, ['fuotuoke', 'fuo']],
  [/^federal university birnin kebbi/, ['fubk']],
  [/^air force institute of technology/, ['afit']],
  [/^nigerian maritime university/, ['nmu']],
  [/^nigerian army university/, ['naub']],
  [/^federal university of health sciences otukpo/, ['fuhso']],
  [/^tai solarin federal university/, ['tasued', 'tasfued']],
  [/^adeyemi federal university/, ['aceondo', 'afued']],
  [/^lagos state university ojo/, ['lasu']],
  [/^lagos state university of science/, ['lasustech', 'laspotech']],
  [/^lagos state university of education/, ['lasued']],
  [/^ladoke akintola university/, ['lautech']],
  [/^olabisi onabanjo university/, ['oou']],
  [/^adekunle ajasin university/, ['aaua']],
  [/^ambrose alli university/, ['aau', 'aau ekpoma']],
  [/^ekiti state university/, ['eksu', 'unad']],
  [/^osun state university/, ['uniosun']],
  [/^delta state university abraka/, ['delsu']],
  [/^delta state university of science/, ['dsust']],
  [/^dennis osadebay university/, ['dou']],
  [/^university of delta/, ['unidel']],
  [/^chukwuemeka odumegwu ojukwu university/, ['coou', 'ansu']],
  [/^enugu state university of science/, ['esut']],
  [/^ebonyi state university abakaliki/, ['ebsu']],
  [/^imo state university/, ['imsu']],
  [/^abia state university/, ['absu']],
  [/^kingsley ozumba mbadiwe university/, ['komu']],
  [/^rivers state university/, ['rsu', 'rsust', 'ust']],
  [/^ignatius ajuru university/, ['iaue', 'iauoe']],
  [/^niger delta university/, ['ndu']],
  [/^university of africa/, ['uat']],
  [/^akwa ibom state university/, ['aksu']],
  [/^university of cross river state/, ['unicross', 'crutech']],
  [/^benue state university makurdi/, ['bsu', 'bsum', 'moaum']],
  [/^nasarawa state university/, ['nsuk']],
  [/^plateau state university/, ['plasu']],
  [/^prince abubakar audu university/, ['paau', 'ksu', 'kogi state university anyigba']],
  [/^kogi state university kabba/, ['ksuk']],
  [/^kwara state university ilorin/, ['kwasu']],
  [/^ibrahim badamasi babangida university/, ['ibbu', 'ibbul']],
  [/^kaduna state university/, ['kasu']],
  [/^yusuf maitama sule university/, ['yumsuk', 'northwest university kano']],
  [/^aliko dangote university/, ['adustech', 'kust']],
  [/^umaru musa yar ?adua university/, ['umyu', 'umyuk']],
  [/^sule lamido university/, ['slu', 'sluk']],
  [/^gombe state university gombe/, ['gsu']],
  [/^bauchi state university/, ['basug', 'sazu']],
  [/^adamawa state university/, ['adsu']],
  [/^taraba state university/, ['tsu']],
  [/^yobe state university/, ['ysu']],
  [/^sokoto state university/, ['ssu']],
  [/^olusegun agagu university/, ['oaustech', 'osustech']],
  [/^bamidele olumilua university/, ['bouesti']],
  [/^university of medical sciences ondo/, ['unimed']],
  [/^first technical university/, ['tech u', 'techu']],
  [/^edo state university/, ['edsu', 'edouniversity']],
  [/^emmanuel alayande university/, ['eaued']],
  [/^afe babalola university/, ['abuad']],
  [/^redeemer ?s university/, ['run']],
  [/^american university of nigeria/, ['aun']],
  [/^igbinedion university/, ['iuo']],
  [/^landmark university/, ['lmu']],
  [/^covenant university/, ['cu', 'cu ota']],
  [/^maryam abacha american university/, ['maaun']],
  [/^joseph ayo babalola university/, ['jabu']],
  [/^pan atlantic university/, ['pau']],
];

/** Words that say nothing about which course or university is meant. */
const SKIP = new Set(['in', 'at', 'of', 'the', 'and', 'for', 'to', 'a', 'university', 'uni']);

/** "Redeemer's University, Ede" -> "redeemers university ede" */
export const plain = (text: unknown) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/['’`.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function fromAddress(url?: string | null): string | null {
  const host = String(url || '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '');
  const m = host.match(/^([a-z0-9-]+)\.edu\.ng$/); // jamb.gov.ng pages and other sites give no short name
  return m ? m[1].replace(/-/g, '') : null;
}

type Known = { name: string; text: string; short: string[] };
const schools = new WeakMap<object, Known>();
function known(u: School): Known {
  const had = schools.get(u);
  if (had) return had;
  const name = plain(u.name);
  const short = new Set(NICKNAMES.filter(([r]) => r.test(name)).flatMap(([, n]) => n));
  const site = fromAddress(u.websiteUrl);
  if (site) short.add(site);
  const k = { name, text: `${name} ${plain(u.region)}`, short: [...short] };
  schools.set(u, k);
  return k;
}

const titles = new WeakMap<object, string>();
function titleOf(row: Row): string {
  let t = titles.get(row);
  if (t === undefined) titles.set(row, (t = plain(row.title)));
  return t;
}

const word = (text: string, w: string) => ` ${text} `.includes(` ${w} `);

/** `states`: the public search page also finds a state's name in step 2, as it always did. */
export function searchCourses<T extends Row>(rows: T[], typed: string, opts: { states?: boolean } = {}): T[] {
  const q = plain(typed);
  if (!q) return typed.trim() ? [] : rows;

  // 1. A short name on its own. A course or university with that very word in it stays too.
  const isShort = (u: School, s: string) => known(u).short.includes(s);
  if (rows.some((r) => isShort(r.university, q))) {
    return rows.filter((r) => isShort(r.university, q) || word(titleOf(r), q) || word(known(r.university).name, q));
  }

  // 2. As typed.
  const raw = typed.toLowerCase().trim();
  const asTyped = rows.filter(
    (r) => titleOf(r).includes(q) || known(r.university).name.includes(q) || r.title.toLowerCase().includes(raw) || r.university.name.toLowerCase().includes(raw) || (!!opts.states && plain(r.university.region).includes(q))
  );
  if (asTyped.length) return asTyped;

  // 3. Word by word. Two words can be one short name: "law fut minna".
  // A university's whole name in the text means that university, not every one in its town.
  let rest = q;
  let named = '';
  for (const r of rows) {
    const n = known(r.university).name;
    if (n.length > named.length && n.includes(' ') && word(q, n)) named = n;
  }
  if (named) {
    rest = ` ${q} `.replace(` ${named} `, ' ').trim();
    rows = rows.filter((r) => known(r.university).name === named);
  }
  const words = rest.split(' ').filter(Boolean);
  const parts: { text: string; short: boolean }[] = [];
  for (let i = 0; i < words.length; i++) {
    const two = i + 1 < words.length ? `${words[i]} ${words[i + 1]}` : '';
    if (two && rows.some((r) => isShort(r.university, two))) {
      parts.push({ text: two, short: true });
      i++;
    } else if (!SKIP.has(words[i])) {
      parts.push({ text: words[i], short: rows.some((r) => isShort(r.university, words[i])) });
    }
  }
  if (!parts.length) return named ? rows : [];
  return rows.filter((r) => {
    const title = titleOf(r);
    const s = known(r.university);
    return parts.every((p) =>
      p.short
        ? s.short.includes(p.text) || word(title, p.text) || word(s.text, p.text)
        : title.includes(p.text) || s.text.includes(p.text) || (p.text.length >= 4 && s.short.some((n) => n.startsWith(p.text)))
    );
  });
}
