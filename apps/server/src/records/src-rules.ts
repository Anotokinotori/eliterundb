// speedrun.com の1つの走りを、ここの記録の形に直す（DK-0163。DATA-DEC-0020・REC-DEC-0002）。読みに行くのは src-read.ts、載せるのは src-place.ts。
//
// - 区分・変数・値は、もとの場所の番号で見る（名前では、見ない）。どの区分にも、付いているはずの変数がある（`CATEGORIES`）：足りない・
//   知らない変数がある・知らない値なら、その1つの走りだけを、`rule` で「載せられない」にする。
// - 直せない走りは、訳（`Unfit`）を付けて返す。ほかの走りには、影響しない。
// - 走者の名前は、もとの場所の字のまま。見えない字・向きを変える字と、長さだけを見る。
// - 使うのは、ここに書いた欄だけ（走りへの一言・審査した人・走者の国などは、読まない）。
// - 走った日は、確かめられた時刻の1日後より先なら、打ち間違い（走ってから、確かめられる）：分からない、とする。
// - 番号は、もとの番号から作る（同じ走りは、いつも同じ記録の番号・同じ人は、いつも同じ走者の番号）。大文字と小文字だけ違うゲストは、別の人。
import { categoryOf, DAY_MS, type EpochMs, labelSchema, type PickupRule, type RecordContent, recordContentSchema, type RecordId, type RecordSource, recordSourceSchema, runDateOf, type RunnerId, shortIdFrom, srcRunIdSchema, type ToolRule, youtubeIdOf } from '@eliterundb/domain';
import { z } from 'zod';

/** もとの場所での、このゲームの順位表の番号。 */
export const SRC_GAME = 'kdkqg32d';
/** 走者の名前の長さの上限（今ある、いちばん長いものは 18 字）。 */
export const SRC_NAME_MAX = 32;

/** 値1つから分かること。`label` は、古い決まりの呼び名（載せない決まりなら、null）。 */
type Told = {
  readonly pickup?: PickupRule;
  readonly leyline?: boolean;
  readonly food?: boolean;
  readonly tools?: ToolRule;
  readonly blessing?: boolean;
  readonly mavuika?: boolean;
  readonly version?: string;
  readonly label?: string | null;
};
type Values = Readonly<Record<string, Told>>;
type Category = Told & { readonly wl8?: boolean; readonly enkanomiya?: boolean; readonly anything?: boolean; readonly low?: boolean; readonly variables: Readonly<Record<string, Values>> };

const valuesOf = (ids: readonly string[], told: readonly Told[]): Values => Object.fromEntries(ids.map((id, i) => [id, told[i] ?? {}]));
const pickups = (npui: string, pua: string, pui: string): Values => ({ [npui]: { pickup: 'npui' }, [pua]: { pickup: 'pua' }, [pui]: { pickup: 'pui' } });
const leylines = (off: string, on: string): Values => ({ [off]: { leyline: false }, [on]: { leyline: true } });
const foods = (off: string, on: string): Values => ({ [off]: { food: false }, [on]: { food: true } });
const tools = (restricted: string, unrestricted: string): Values => ({ [restricted]: { tools: 'restricted' }, [unrestricted]: { tools: 'unrestricted' } });
const VERSIONS = ['5.0 - 5.8', 'Luna I - III', 'Luna IV - VII', 'Luna VIII', '7.0 - 7.1', '7.2+'].map((version) => ({ version }));
const versions = (...ids: readonly string[]): Values => valuesOf(ids, VERSIONS);

/** どの区分にもある変数：マーヴィカの有無・幻想シアターの加護・もとの場所での確かめの印（使わない）。 */
const EVERYWHERE: Readonly<Record<string, Values>> = {
  ylpk2jk8: { qzn7dk4q: { mavuika: true }, lr3wmn0l: { mavuika: false } },
  ylqx1mm8: { q75rdyd1: { blessing: true }, qkem0pkq: { blessing: false } },
  gnx6xvjn: { '1gn2dk8l': {}, qznxeo8q: {} },
};

/** 区分の番号 → ここの決まりと、付いているはずの変数。 */
const CATEGORIES: Readonly<Record<string, Category>> = {
  // WL9：NPuI・PuA・PuI。
  zd316jy2: { pickup: 'npui', variables: { gnx6xrjn: leylines('qvveo26q', 'le2mzykl'), ylqx1km8: versions('13957kx1', 'qyzoez41', '12vd84kq', 'lr39opwl', '12vkx3dq', 'qkewx34q') } },
  '9kvem8jd': { pickup: 'pua', variables: { '2lge7g68': leylines('1928yo8q', '12vxmy4q'), onvywpwn: versions('qoxw985q', 'ln8m680l', '1pypg6k1', '1dk5xzgl', '1pyzd8v1', 'q7536or1') } },
  rkl1q5qd: { pickup: 'pui', variables: { wl3jk3w8: leylines('1pydom81', 'qkem0ykq'), ylpk2rj8: versions('139epor1', '10vjevwl', 'qkejx6yq', 'q8kpw66q', 'qke3m7dq', '1gn036ol') } },
  // WL9：低凸。
  w207wqvk: {
    low: true,
    variables: {
      jlzpz5xn: pickups('1928ye8q', '12vxmj4q', '1pydok81'),
      '0nwy9w58': versions('qvvw9krq', 'qj7ny7eq', 'q75j6zy1', 'qyz9gpd1', 'ln89jwnl', 'qzn2mwkq'),
      '68k19dql': leylines('qznxez8q', 'lr3y4oml'),
      '5lyvopjl': foods('14o7grvq', '1928y08q'),
    },
  },
  // WL9：なんでもあり。
  wdm3w5xk: { anything: true, variables: { '9l7yd19l': pickups('qkem0wkq', 'q75rd3d1', '1gn2d08l'), '2lgkq968': versions('q5vep97l', 'lmo6joj1', 'qznpmymq', 'qj79k0oq', '1gn62y6l', 'q7536od1'), ylpy4mjl: tools('13957nx1', 'qvveo56q') } },
  // WL9：淵下宮。
  xd1ygezd: { enkanomiya: true, variables: { '38dgroe8': pickups('1pywzve1', 'qkek329q', 'q75eo0n1'), p85wo958: versions('12vekrvq', '1w4ow4oq', 'lr3pr62l', 'q65p60ol', 'qznwxk2q', '1gn0368l') } },
  // WL8：ふつう・低凸・なんでもあり。
  ndx6m31d: { wl8: true, variables: { dlook3rl: pickups('q5vgzw2l', 'lx5eo241', '14o7gmvq'), wlegoxrn: leylines('q75rdmd1', '1gn2dz8l'), '789ep45l': versions('le2g56ml', 'q65rk53l', '1gn83oml', '10vpkzpl', 'q75orkp1', 'lr3krdwl') } },
  vdolo51d: {
    wl8: true,
    low: true,
    variables: {
      yn20e10l: pickups('qznxe28q', 'lr3y4kml', '1dk3g85l'),
      rn1y34dn: leylines('qyzjog21', 'ln8zmjjl'),
      wl3v2ww8: versions('lx5w9v31', 'qoxowxpq', 'q75j6kv1', 'lmop0k01', 'lr3dynol', 'qzn2mw8q'),
      onv5m2wl: foods('1w45oxvq', 'qoxro6xq'),
    },
  },
  wkpxo502: { wl8: true, anything: true, variables: { '6nj1wqpn': pickups('q8kd8v3q', 'qyzjo221', 'ln8zmvjl'), wle3qpr8: versions('14oep5eq', '1397e9d1', '1gn83ynl', '1w49xp6q', '1dkn3rpl', 'lr3krdml'), '0nwmqk58': tools('le2mz7kl', 'q5vgzj2l') } },
  // もう申請できない区分（`kind: legacy`）。
  zd39818d: {
    variables: {
      '68kw26q8': Object.fromEntries(
        Object.entries({
          '12vep6dq': 'WL8 100EE PuI Cost8',
          '1pyw23v1': 'WL8 100EE PuI Cost16',
          qkek5gdq: 'WL8 400EE PuI Cost8',
          q75epvp1: 'WL8 400EE PuI Cost16',
          '1gnr5w6l': 'WL8 400EE PuI Cost36',
          qzn79r2q: 'WL8 Enkanomiya PuI Cost8',
          lr3w9eol: 'WL8 Enkanomiya PuI Cost16',
          '1dk75jpl': 'WL8 Enkanomiya PuI Cost36',
          ln8694ol: 'WL8 100EE PuI Cost8 (Unrestricted)',
          qyze9v61: 'WL8 100EE NPuI Cost8 (Unrestricted)',
          lr3w93ol: 'WL8 400EE PuI Cost8 (Unrestricted)',
          q8k7pxyq: 'WL8 Enkanomiya PuI Cost8 (Unrestricted)',
          qj7y977q: 'WL8 Enkanomiya PuI Cost16 (Unrestricted)',
          '10vepvol': 'WL8 Enkanomiya NPuI Cost8 (Unrestricted)',
          q65kp5vl: 'WL8 Enkanomiya NPuI Cost36 (Unrestricted)',
          lmojpo81: null, // Co-op
          le2g52ml: 'WL8 100EE PuI Cost10 (Early Rules)',
          q5vepv7l: 'WL8 100EE PuI Cost16 (Early Rules)',
          lx5w9531: 'WL8 100EE PuI Cost24 (Early Rules)',
          '14oepoeq': 'WL8 100EE PuI Cost36 (Early Rules)',
          '192gk2yq': 'WL8 100EE NPuI Cost10 (Early Rules)',
          '12vepvdq': 'WL8 100EE NPuI Cost16 (Early Rules)',
          '1pyw2yv1': 'WL8 100EE NPuI Cost36 (Early Rules)',
          qkek5edq: 'WL8 200EE PuI Cost10 (Early Rules)',
          q75ep5p1: 'WL8 200EE PuI Cost24 (Early Rules)',
          '1gnr5n6l': 'WL8 200EE PuI Cost36 (Early Rules)',
          qzn79n2q: 'WL8 200EE NPuI Cost16 (Early Rules)',
          q75ep5y1: 'WL8 400EE PuI Cost16 (Early Rules)',
          '1gnr5nml': 'WL8 400EE PuI Cost24 (Early Rules)',
          qzn79nmq: 'WL8 400EE PuI Cost36 (Early Rules)',
          lr3w932l: 'WL8 400EE NPuI Cost10 (Early Rules)',
          '1dk756jl': 'WL8 400EE NPuI Cost16 (Early Rules)',
          q8k7p4kq: 'WL8 600EE PuI Cost10 (Early Rules)',
          qyze9771: 'WL8 600EE PuI Cost36 (Early Rules)',
          ln869edl: 'WL8 600EE NPuI Cost10 (Early Rules)',
          '10vep65l': 'WL8 600EE NPuI Cost16 (Early Rules)',
          qj7y92gq: 'WL8 600EE NPuI Cost36 (Early Rules)',
          q65kpv7l: 'WL8 Enkanomiya PuI Cost24 (Early Rules)',
          lmojp241: 'WL8 Enkanomiya PuI Cost36 (Early Rules)',
          '1w4w975q': 'WL8 Enkanomiya NPuI Cost10 (Early Rules)',
          qoxw9j2q: 'WL8 Enkanomiya NPuI Cost16 (Early Rules)',
          '139epx31': 'WL8 Enkanomiya NPuI Cost24 (Early Rules)',
          qvvw9xwq: null, // Co-op
          le2g5nzl: null, // Co-op
        }).map(([id, label]) => [id, { label }]),
      ),
    },
  },
};

/**
 * 載せられない訳。
 * - `category`：知らない区分・エリアごとの順位表の走り。`rule`：変数が足りない・知らない変数か値（`about` は、その番号）。
 * - `coop`：2人以上で走る、古い決まり。`players`：走者が1人でないか、だれか分からない。`name`：走者の名前が、出せる字でないか、長すぎる。
 * - `date`・`time`・`video`：走った日・タイム・動画が、無いか、読めない。`shape`：そのほかの、形の違い。
 */
export type Unfit = { readonly why: 'category' | 'rule' | 'coop' | 'players' | 'name' | 'date' | 'time' | 'video' | 'shape'; readonly about: string | null };
/** 載せられる形に直した、1つの走り。`runner`・`name` は、走者の番号と名前。`guest`：もとの場所に、登録していない人。 */
export type Readable = { readonly record: RecordId; readonly runner: RunnerId; readonly name: string; readonly guest: boolean; readonly content: RecordContent; readonly source: RecordSource };
/** もとの場所の、確かめられた走り。`id` は、もとの場所の番号。`at` は、確かめられた時刻。`read` は、直したものか、直せない訳。 */
export type SrcRun = { readonly id: string; readonly at: number; readonly read: Readable | Unfit };
export const isReadable = (read: Readable | Unfit): read is Readable => !('why' in read);

/** どの走りにも、必ずあるはずの所。違えば、答えの全体を、使わない。 */
const HEAD = z.object({ id: srcRunIdSchema, game: z.literal(SRC_GAME), status: z.object({ status: z.literal('verified'), 'verify-date': z.iso.datetime() }) });
const BODY = z.object({
  category: z.string(),
  level: z.string().nullable(),
  values: z.record(z.string(), z.string()),
  players: z.object({ data: z.array(z.unknown()) }),
  date: z.string().nullable(),
  times: z.object({ realtime_t: z.number(), realtime_noloads_t: z.number() }),
  videos: z.object({ links: z.array(z.object({ uri: z.string() })).default([]) }).nullable(),
});
const PLAYER = z.discriminatedUnion('rel', [
  z.object({ rel: z.literal('user'), id: z.string().regex(/^[0-9a-z]{1,16}$/), names: z.object({ international: z.string() }) }).transform(({ id, names }) => ({ key: `src:user:${id}`, name: names.international, guest: false })),
  z.object({ rel: z.literal('guest'), name: z.string() }).transform(({ name }) => ({ key: `src:guest:${name}`, name, guest: true })),
]);
const NAME = labelSchema(SRC_NAME_MAX);

const unfit = (why: Unfit['why'], about: string | null = null): Unfit => ({ why, about });

/** 変数の値から分かることを、1つに集める。 */
function toldBy(category: Category, values: Readonly<Record<string, string>>): Told | Unfit {
  const variables = { ...EVERYWHERE, ...category.variables };
  let told: Told = category;
  for (const id of new Set([...Object.keys(variables), ...Object.keys(values)])) {
    const [known, value] = [Object.hasOwn(variables, id) ? variables[id] : undefined, Object.hasOwn(values, id) ? values[id] : undefined];
    const says = known !== undefined && value !== undefined && Object.hasOwn(known, value) ? known[value] : undefined;
    if (says === undefined) return unfit('rule', `${id}=${value ?? ''}`.slice(0, 40));
    told = { ...told, ...says };
  }
  return told;
}

function rulesOf(category: Category, told: Told): RecordContent['rules'] | Unfit {
  if (told.label !== undefined) return told.label === null ? unfit('coop') : { kind: 'legacy', label: told.label };
  if (told.pickup === undefined) return unfit('category');
  const { wl8 = false, enkanomiya = false, anything = false } = category;
  const made = categoryOf('solo', told.pickup, { wl8, enkanomiya, anything, leyline: told.leyline ?? false, food: told.food ?? false });
  return made.has ? { kind: 'current', category: made.value, tools: told.tools ?? null, blessing: told.blessing ?? null } : unfit('category');
}

const milliseconds = (seconds: number): number => Math.round(seconds * 1000);

/** 番号を、もとの番号から作る（要約〔SHA-256〕の、はじめの所）。 */
const idFrom = async <Id extends RecordId | RunnerId>(key: string): Promise<Id> => shortIdFrom<Id>(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))));

async function readRun(id: string, at: number, raw: unknown): Promise<Readable | Unfit> {
  const body = BODY.safeParse(raw);
  if (!body.success) return unfit('shape');
  const { category: which, level, values, players, date, times, videos } = body.data;
  const category = Object.hasOwn(CATEGORIES, which) ? CATEGORIES[which] : undefined;
  if (category === undefined || level !== null) return unfit('category', (level ?? which).slice(0, 40));
  const told = toldBy(category, values);
  if ('why' in told) return told;
  const rules = rulesOf(category, told);
  if ('why' in rules) return rules;
  const player = PLAYER.safeParse(players.data[0]);
  if (players.data.length !== 1 || !player.success) return unfit('players');
  const { key, name, guest } = player.data;
  if (!NAME.safeParse(name).success) return unfit('name');
  const [link] = videos?.links ?? [];
  if (link === undefined) return unfit('video');
  const youtube = youtubeIdOf(link.uri);
  const content = recordContentSchema.safeParse({
    rules,
    gameVersion: told.version ?? null,
    date,
    timing: { kind: 'total', totalMs: milliseconds(times.realtime_t) },
    measuredBy: null,
    // 値の無い走りは、0 で来る。
    loadExcludedMs: times.realtime_noloads_t === 0 ? null : milliseconds(times.realtime_noloads_t),
    video: youtube === null ? { kind: 'link', url: link.uri } : { kind: 'youtube', id: youtube, startMs: null },
    team: null,
    route: null,
    tsurumi: null,
    description: null,
  } satisfies Record<keyof RecordContent, unknown>);
  if (!content.success) return unfit(WHERE[String(content.error.issues[0]?.path[0])] ?? 'shape');
  const early = content.data.date === null || content.data.date <= runDateOf((at + DAY_MS) as EpochMs);
  const source = recordSourceSchema.parse({ site: 'src', id, low: category.low === true, mavuika: told.mavuika === true });
  const [record, runner] = await Promise.all([idFrom<RecordId>(`src:run:${id}`), idFrom<RunnerId>(key)]);
  return { record, runner, name, guest, content: early ? content.data : { ...content.data, date: null }, source };
}
/** 記録の中身の欄 → 訳。 */
const WHERE: Readonly<Record<string, Unfit['why']>> = { date: 'date', timing: 'time', loadExcludedMs: 'time', video: 'video' };

/** もとの場所の答えの1つを、読む。確かめられた、このゲームの走りの形でなければ、null。 */
export async function srcRunOf(raw: unknown): Promise<SrcRun | null> {
  const head = HEAD.safeParse(raw);
  if (!head.success) return null;
  const { id, status } = head.data;
  const at = Date.parse(status['verify-date']);
  return { id, at, read: await readRun(id, at, raw) };
}
