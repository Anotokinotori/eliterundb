// 管理の画面の中で、ゲームの物の名前と絵を出すための包み。端末の側（app/device.tsx）は、入室の前の管理者には無いので、表と絵の引き方を、ここで用意する。
import { catalogEntrySchema, catalogOf, catalogVersionOf, neighborOriginOf, pictureFileOf, picturePath } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { ask, REPLY_WAIT } from '../../api/ask.ts';
import { useClient, useStatus } from '../../app/context.tsx';
import { type Game, GameProvider } from '../../game/context.tsx';

const BASE = catalogOf(CATALOG_BASE);
const ORIGIN = typeof location === 'undefined' ? null : neighborOriginOf(location.hostname, 'pictures');
const NOTHING: Game['src'] = () => '';

/** 絵は、配っていると聞いていて、手元の表がサーバーの表と同じだと分かったときだけ。どちらかが分からないあいだは、名前の字が出る（枠の大きさは同じ）。 */
export function WithGame({ children }: { children: ReactNode }) {
  const client = useClient();
  const stopped = useStatus().features.includes('pictures');
  const [now, setNow] = useState({ catalog: BASE, sure: false });
  useEffect(() => {
    let over = false;
    void (async () => {
      if (stopped) return setNow((was) => ({ ...was, sure: false }));
      const [table, pictures] = await Promise.all([ask((init) => client.api.catalog.$get(undefined, { init }), REPLY_WAIT), ask((init) => client.api.pictures.$get(undefined, { init }), REPLY_WAIT)]);
      if (over || table.type !== 'ok') return;
      const { version, entries } = table.body;
      const same = (await catalogVersionOf(CATALOG_BASE, entries).catch(() => null)) === version;
      if (over) return;
      const catalog = entries.length === 0 ? BASE : catalogOf(CATALOG_BASE, entries.flatMap((entry) => catalogEntrySchema.safeParse(entry).data ?? []));
      setNow({ catalog, sure: same && pictures.type === 'ok' && pictures.body.on });
    })();
    return () => void (over = true);
  }, [client, stopped]);
  const src = useMemo((): Game['src'] => {
    if (!now.sure || stopped || ORIGIN === null) return NOTHING;
    return (of, form, slot) => {
      const entry = of.kind === 'character' ? now.catalog.character(of.key) : of.kind === 'weapon' ? now.catalog.weapon(of.key) : now.catalog.artifactSet(of.key);
      const file = entry === null ? null : pictureFileOf(entry.icon, form, slot);
      return file === null ? '' : ORIGIN + picturePath(file);
    };
  }, [now, stopped]);
  return (
    <GameProvider catalog={now.catalog} src={src}>
      {children}
    </GameProvider>
  );
}
