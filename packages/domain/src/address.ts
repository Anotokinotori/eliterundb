// 画面の住所の、値の種類と、読み書きの仕組み（DK-0137）。どんな画面があるかは、pages.ts の表。
//
// 住所を作る所と読む所は、画面にもサーバーにもある。書き方が2つに分かれないように、どちらも、ここだけを使う。
// 部品を読み込まない（部品を入れていない所で動く試験も、このファイルを、じかに読む）。

/** 値の種類。読めたら、正しい書き方（英小文字・数字・`-`・`.`・`,` だけ）を返し、形が違えば null。自由な文を読む種類は、置かない。 */
export type Kind = (raw: string) => string | null;

/** 決まった言葉のどれか。 */
export const oneOf =
  (...words: string[]): Kind =>
  (raw) =>
    words.includes(raw) ? raw : null;

/** 1から始まる数（区間・手順の段）。 */
export const count: Kind = (raw) => (/^[1-9]\d{0,3}$/.test(raw) ? raw : null);

/** 日付（2026-12-24）。暦に無い日は、読まない。 */
export const day: Kind = (raw) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const at = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(raw) ? raw : null;
};

/** 公開する記録と走者の番号（id.ts の、12文字の番号と同じ字。合っているかは、試験が見る）。 */
export const publicId: Kind = (raw) => (/^[0-9abcdefghjkmnpqrstvwxyz]{12}$/.test(raw) ? raw : null);

/** 公開するルートの番号（UUID の v4。id.ts と同じ形）。番号は端末が作り、頭の同じ物を作れるので、縮めずに、全部を書く。 */
export const routeId: Kind = (raw) => (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(raw) ? raw : null);

/** 自分のデータの番号（UUID の v4）。書くのは、線を除いた頭の12文字だけ。全部を書いた形も読む。 */
export const ownId: Kind = (raw) => (/^[0-9a-f]{12}$/.test(raw) ? raw : (routeId(raw)?.replaceAll('-', '').slice(0, 12) ?? null));

/** 読み物の項目の名前（英小文字の言葉）。あるかどうかは、画面が決める。 */
export const item: Kind = (raw) => (/^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(raw) ? raw : null);

/** ゲームの物：`読む字-番号`。決めるのは、最初の数字から後ろの、表の鍵だけ（読む字は、違っていても、無くてもよい。形の違う読む字は、落とす）。 */
export const thing: Kind = (raw) => {
  const key = thingKey(raw);
  if (!/^\d+(?:-\d+)?$/.test(key)) return null;
  return /^(?:[a-z]+-)*$/.test(raw.slice(0, -key.length)) ? raw : key;
};
/** ゲームの物の値から、表の鍵を取り出す。 */
export const thingKey = (value: string) => value.slice(Math.max(value.search(/\d/), 0));
/** ゲームの物の値を作る。name は、表にある英語の名前（まだ表に載せていない物では、渡さない）。 */
export function thingOf(key: string, name = '') {
  const read = name
    .normalize('NFD')
    .toLowerCase()
    .replace(/['\u2019]|\p{M}/gu, '')
    .replace(/[^a-z]+/g, '-')
    .replace(/^-|-$/g, '');
  return read ? `${read}-${key}` : key;
}

/** `,` で並べる値。1つでも読めなければ、全部を読まない（黙って減らさない）。 */
export const many =
  (kind: Kind, most: number): Kind =>
  (raw) => {
    const values = raw.split(',').map((one) => kind(one));
    return values.length <= most && values.every((one) => one !== null) ? values.join(',') : null;
  };

/** 重ねて開いた入れ物の1つ。 */
export type Sheet = {
  readonly name: string;
  readonly id: string | null;
  /** 中の切り替え。ふだんの面なら null。 */
  readonly step: string | null;
};
/** 開きたい入れ物。 */
export type SheetTo = { readonly name: string; readonly id?: string | null; readonly step?: string | null };
/** 入れ物の、指す物の種類。 */
const IN_SHEET = { public: publicId, route: routeId, own: ownId, thing } satisfies Record<string, Kind>;
export type SheetForm = {
  /** 指す物の種類。省くと、指す物の無い入れ物。 */
  readonly of?: keyof typeof IN_SHEET;
  /** 中の切り替えの言葉。ふだんの面は、書かない（住所にも出ない）。 */
  readonly steps?: readonly string[];
};
/** 画面で重ねるのは、2つまで。 */
const MOST_SHEETS = 2;

/** 道の `$名前` に入る値の種類。 */
const IN_PATH = { public: publicId, route: routeId, own: ownId, item } satisfies Record<string, Kind>;

export type Row = {
  /** 道。`$public`・`$route`・`$own`・`$item` は番号（1つまで）。終わりの `?` は、無くてもよい番号。 */
  readonly path: `/${string}`;
  /** `?` の名前と、値の種類。書く順でもある。 */
  readonly query?: Readonly<Record<string, Kind>>;
};
export type Table = Readonly<Record<string, Row>>;

export type Address<Page extends string = string> = {
  /** 表のどの画面か。表に無い道なら null。 */
  readonly page: Page | null;
  readonly id: string | null;
  /** 読めた `?` だけ。 */
  readonly query: Readonly<Record<string, string>>;
  /** 重ねて開いた入れ物（下から上。2つまで）。 */
  readonly sheets: readonly Sheet[];
  /** 正しい書き方。読めなかった `?` は、そのまま、うしろに残す。 */
  readonly href: string;
  /** この版の知らない物（道・`?` の名前・決めた形でない値）がある。サイトの新しい版が出したものかもしれない。 */
  readonly strange: boolean;
};

type NeedsId<Path extends string> = Path extends `${string}$${string}?` ? { id?: string | null } : Path extends `${string}$${string}` ? { id: string } : { id?: null };
export type Parts<R extends Row> = NeedsId<R['path']> & { sheets?: readonly SheetTo[] } & (R extends { query: infer Query } ? { query?: { readonly [Name in keyof Query]?: string | null } } : { query?: undefined });

/** 住所の中に、そのまま書くと、別の意味になる字（`\` は `/` と同じに読まれ、改行とタブは、読み飛ばされる）。 */
// oxlint-disable-next-line no-control-regex -- その字を、見つけるための式。
const RISKY = /[\\\u0000-\u0020\u007f]/g;
const calm = (raw: string) => raw.replace(RISKY, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

/** `%` の書き方を戻す。壊れていれば null。 */
function decoded(raw: string) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** 住所を、道・`?`・`#` に分ける。`?` と `#` は、頭の記号ごと。 */
export function cut(href: string) {
  const hashAt = href.indexOf('#');
  const hash = hashAt < 0 ? '' : href.slice(hashAt);
  const rest = hashAt < 0 ? href : href.slice(0, hashAt);
  const searchAt = rest.indexOf('?');
  return { path: searchAt < 0 ? rest : rest.slice(0, searchAt), search: searchAt < 0 ? '' : rest.slice(searchAt), hash };
}

/**
 * 表から、読む関数と書く関数を作る。
 * aliases：前に配った道 → 今の道。untouched：1字も変えない道の頭（相手の付けた `?` を持つ、手続きの道）。
 * sheets：重ねて開く入れ物の表。over：その入れ物（null は、知らない名前）を、その画面の上に出せるか。
 */
export function addresses<const T extends Table>(
  table: T,
  {
    aliases = {},
    untouched = [],
    sheets: forms = {},
    over = () => true,
  }: {
    aliases?: Readonly<Record<string, string>>;
    untouched?: readonly string[];
    sheets?: Readonly<Record<string, SheetForm>>;
    over?: (page: keyof T & string, sheet: string | null) => boolean;
  } = {},
) {
  type Page = keyof T & string;
  const rows = Object.entries(table).map(([page, row]) => {
    const segments = row.path.slice(1).split('/');
    const last = segments.at(-1) ?? '';
    const optional = last.startsWith('$') && last.endsWith('?');
    if (optional) segments[segments.length - 1] = last.slice(0, -1);
    const at = segments.findIndex((s) => s.startsWith('$'));
    const kind = at < 0 ? null : (IN_PATH[(segments[at] ?? '').slice(1) as keyof typeof IN_PATH] ?? null);
    if (at >= 0 && !kind) throw new Error(`住所の表：番号の種類が、違います（${row.path}）`);
    return { page: page as Page, query: Object.entries(row.query ?? {}), segments: row.path === '/' ? [] : segments, at, kind, optional };
  });

  /** 道から、画面と番号を引く。 */
  function find(path: string): { row: (typeof rows)[number]; id: string | null } | null {
    const words = path.split('/').filter(Boolean);
    for (const row of rows) {
      const short = row.optional && words.length === row.segments.length - 1;
      if (words.length !== row.segments.length && !short) continue;
      let id: string | null = null;
      const fits = words.every((word, i) => {
        if (i !== row.at) return word === row.segments[i];
        id = row.kind?.(word) ?? null;
        return id !== null;
      });
      if (fits) return { row, id };
    }
    return null;
  }

  /** 入れ物の1つを読む。知らない名前・形の違う番号なら null。知らない段は、読まない。 */
  function sheetOf(raw: string): Sheet | null {
    const [name = '', ...parts] = raw.split('.');
    const form = Object.hasOwn(forms, name) ? forms[name] : undefined;
    if (!form) return null;
    const id = form.of ? IN_SHEET[form.of](parts.shift() ?? '') : null;
    if (form.of && id === null) return null;
    const [step = ''] = parts;
    return { name, id, step: form.steps?.includes(step) ? step : null };
  }
  const sheetText = ({ name, id, step }: SheetTo) => [name, id, step].filter((part) => part !== null && part !== undefined).join('.');
  /** `,` で並んだ入れ物を読む。3つ以上なら、いちばん下と、いちばん上。1つでも読めなければ null（黙って減らさない）。 */
  function sheetsOf(raw: string): Sheet[] | null {
    const all = raw.split(',');
    const read = (all.length > MOST_SHEETS ? [all[0], all.at(-1)] : all).map((one) => sheetOf(one ?? ''));
    return read.every((one) => one !== null) ? read : null;
  }

  function write(row: (typeof rows)[number], id: string | null, query: Readonly<Record<string, string>>, sheets: readonly SheetTo[], rest: readonly string[], hash: string) {
    const segments = row.segments.map((s, i) => (i === row.at ? id : s)).filter((s) => s !== null);
    const pairs = [...row.query.flatMap(([name]) => (query[name] === undefined ? [] : [`${name}=${query[name]}`])), ...rest, ...(sheets.length ? [`${SHEET}=${sheets.map(sheetText).join(',')}`] : [])];
    return `/${segments.join('/')}${pairs.length ? `?${pairs.join('&')}` : ''}${hash}`;
  }

  function read(href: string): Address<Page> & { rest: readonly string[]; hash: string; row: (typeof rows)[number] | null } {
    const parts = cut(href);
    const hash = calm(parts.hash);
    const words = parts.path.split('/').filter(Boolean);
    const plain = `/${words.join('/')}`;
    const none = { page: null, id: null, query: {}, sheets: [], rest: [], hash, row: null };
    if (untouched.some((head) => plain.startsWith(head))) return { ...none, href: `${calm(plain)}${calm(parts.search)}${hash}`, strange: false };

    const path = decoded(plain)?.toLowerCase();
    const found = path === undefined ? null : find(aliases[path] ?? path);
    if (!found) return { ...none, href: `${calm(plain)}${calm(parts.search)}${hash}`, strange: true };

    const query: Record<string, string> = {};
    const rest: string[] = [];
    let sheets: Sheet[] | null = null;
    const { row, id } = found;
    const kinds = new Map(row.query);
    for (const pair of parts.search.slice(1).split('&')) {
      if (pair === '') continue;
      const eq = pair.indexOf('=');
      const name = decoded(eq < 0 ? pair : pair.slice(0, eq)) ?? '';
      if (name === SHEET) {
        if (sheets !== null || !over(row.page, null)) continue; // 出せない画面では、外す
        sheets = sheetsOf(decoded(pair.slice(eq + 1)) ?? '');
        if (sheets === null) rest.push(calm(pair));
        else sheets = sheets.filter((sheet) => over(row.page, sheet.name));
        continue;
      }
      const kind = kinds.get(name);
      if (kind && query[name] !== undefined) continue; // 1つの名前は、1度だけ
      const value = kind?.(decoded(pair.slice(eq + 1)) ?? '') ?? null;
      if (value === null) rest.push(calm(pair));
      else query[name] = value;
    }
    sheets ??= [];
    return { page: row.page, id, query, sheets, rest, hash, row, href: write(row, id, query, sheets, rest, hash), strange: rest.length > 0 };
  }

  return {
    /** 住所を読む。渡すのは、道から後ろ（`location.pathname + search + hash`）。どんな字が来ても、投げない。 */
    readAddress: (href: string): Address<Page> => {
      const { page, id, query, sheets, href: right, strange } = read(href);
      return { page, id, query, sheets, href: right, strange };
    },

    /** 住所を作る。番号や値の形が違えば、投げる（呼ぶ側の書き間違い）。 */
    addressOf: <P extends Page>(page: P, ...[parts]: Record<string, never> extends Parts<T[P]> ? [Parts<T[P]>?] : [Parts<T[P]>]): string => {
      const row = rows.find((one) => one.page === page);
      if (!row) throw new Error(`住所の表に、ありません（${page}）`);
      const given = parts?.id ?? null;
      const id = given === null ? null : (row.kind?.(given) ?? null);
      if (given === null ? row.at >= 0 && !row.optional : id === null) throw new Error(`住所を作れません（${page} の番号）`);
      return write(row, id, checked(row, parts?.query ?? {}), checkedSheets(row, parts?.sheets ?? []), [], '');
    },

    /** いまの住所の、`?` の一部だけを替える（null は、外す）。この版の知らない `?` は、残す。 */
    changeQuery: (href: string, changes: Readonly<Record<string, string | null>>): string => {
      const now = read(href);
      if (!now.row) return now.href;
      const query = { ...now.query, ...checked(now.row, changes) };
      for (const [name, value] of Object.entries(changes)) if (value === null) delete query[name];
      return write(now.row, now.id, query, now.sheets, now.rest.filter((pair) => !Object.hasOwn(changes, cutName(pair))), now.hash);
    },

    /** いまの住所の、重ねて開いた入れ物だけを替える（下から上。空なら、外す）。 */
    changeSheets: (href: string, sheets: readonly SheetTo[]): string => {
      const now = read(href);
      if (!now.row) return now.href;
      return write(now.row, now.id, now.query, checkedSheets(now.row, sheets), now.rest.filter((pair) => cutName(pair) !== SHEET), now.hash);
    },
  };

  function checkedSheets(row: (typeof rows)[number], given: readonly SheetTo[]) {
    return given.map((one) => {
      const sheet = sheetOf(sheetText(one));
      if (!sheet || sheet.step !== (one.step ?? null) || !over(row.page, sheet.name) || given.length > MOST_SHEETS) throw new Error(`住所を作れません（${row.page} の上の、入れ物 ${one.name}）`);
      return sheet;
    });
  }

  function checked(row: (typeof rows)[number], given: Readonly<Record<string, string | null | undefined>>) {
    const query: Record<string, string> = {};
    for (const [name, raw] of Object.entries(given)) {
      if (raw === null || raw === undefined) continue;
      const value = row.query.find(([one]) => one === name)?.[1](raw) ?? null;
      if (value === null) throw new Error(`住所を作れません（${row.page} の ${name}）`);
      query[name] = value;
    }
    return query;
  }
}

/** 重ねて開いた入れ物を書く、`?` の名前。いつも、最後に書く。 */
const SHEET = 'sheet';
const cutName = (pair: string) => decoded(pair.split('=')[0] ?? '') ?? '';
