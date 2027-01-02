// ルートの、まれな操作（DK-0220）：名前を変える・複製・消す・直しかけを捨てる。題の右の「…」の中。
import { addressOf, type Route, type RouteVersion } from '@eliterundb/domain';
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import { useGo } from '../../navigation/link.tsx';
import { copyRoute, renameRoute } from '../../routes/route-keeper.ts';
import { Button } from '../../ui/button.tsx';
import { TextField } from '../../ui/field.tsx';
import { IconButton } from '../../ui/icon-button.tsx';
import { MoreIcon } from '../../ui/icons.tsx';
import { announce, clearFail, notify } from '../../ui/notice-list.ts';
import { Popover } from '../../ui/popover.tsx';
import styles from './routes.module.css';
import { isTaken, nameTrouble } from './says.ts';
import { useCalm, useStay } from './use-routes.ts';

const FAIL = 'route.more';
const fail = (text: string) => notify({ tone: 'fail', key: FAIL, text: `${text}ませんでした。もう一度、押してください。` });

type MoreProps = {
  /** まだルートになっていなければ null。 */
  route: Route | null;
  /** 写す中身（届いていない・写させないなら null）。 */
  version?: RouteVersion | null;
  /** 題の名前（切れていたら、ここで、全部読める）。 */
  named: RefObject<HTMLElement | null>;
  /** 消して、一覧へ戻る。 */
  onErase?: () => Promise<void>;
  /** 直しかけを捨てて、直す前の画面へ戻る。 */
  onDrop?: () => Promise<void>;
};
type Doing = 'copy' | 'erase' | 'drop';
export function More({ route, version = null, named, onErase, onDrop }: MoreProps) {
  const { records } = useDevice();
  const go = useGo();
  const isHere = useStay();
  const [open, setOpen] = useState(false);
  const [isCut, setCut] = useState(false);
  const [isNaming, setNaming] = useState(false);
  const [doing, setDoing] = useState<Doing | null>(null);
  const more = useId();
  const first = useRef<HTMLButtonElement>(null);
  const calm = useCalm(`${isNaming} ${version !== null} ${onDrop !== undefined}`); // 名前の欄と入れ替わる。中身が届くと、「複製する」が出て、「消す」が下がる
  const show = () => {
    const el = named.current;
    setCut(el !== null && el.scrollHeight > el.clientHeight + 8); // 切れると、1行分（24px から）違う。切れていなくても、少し違うことがある（Firefox で 2px）
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setNaming(false);
  };
  const act = async (what: Doing, work: () => Promise<void>, text: string) => {
    clearFail(FAIL);
    setDoing(what);
    await work().catch(() => fail(text));
    setDoing(null);
  };
  const copy = async (from: RouteVersion) => {
    if (!route) return;
    const made = await copyRoute(records, route, from);
    close();
    notify({ text: `「${made.name}」を作りました` });
    if (isHere()) go(addressOf('huntRoutes', { id: made.id }));
  };
  /** name が null なら、欄を開いたときのまま：何も書かない（開いているあいだに、ほかで替わった名前を、前に戻さない）。 */
  const rename = async (name: string | null) => {
    clearFail(FAIL);
    try {
      if (route && name !== null && (await renameRoute(records, route.id, name))) announce('名前を変えました');
      close();
    } catch {
      fail('変えられ');
    }
  };
  const quit = () => {
    flushSync(() => setNaming(false));
    first.current?.focus({ preventScroll: true });
  };
  return (
    <Popover
      trigger={<IconButton label="このルートの操作" icon={MoreIcon} />}
      title={isNaming ? 'ルートの名前' : 'このルートの操作'}
      hideTitle
      wide
      align="end"
      open={open}
      onOpenChange={(next) => (next ? show() : close())}
    >
      {/* 同じ所に重ねて、入れ替える。高さが変わらないので、「やめる」を続けて2度押しても、「消す」に当たらない（変わると、場所を合わせる部品も、WebKit で注意を出す）。 */}
      <div className={styles.stack} onClickCapture={calm}>
        {isNaming && route ? <Naming route={route} onDone={rename} onQuit={quit} /> : null}
        <div className={styles.menu} data-away={isNaming || undefined}>
          {isCut && route ? <p className={styles.whole}>{route.name}</p> : null}
          {route ? (
            <Button ref={first} tone="ghost" onClick={() => setNaming(true)}>
              名前を変える
            </Button>
          ) : null}
          {version ? (
            <Button tone="ghost" pending={doing === 'copy'} aria-disabled={doing !== null} onClick={() => doing === null && void act('copy', () => copy(version), '複製でき')}>
              複製する
            </Button>
          ) : null}
          {onErase ? (
            <>
              <Button tone="ghost" aria-describedby={more} pending={doing === 'erase'} aria-disabled={doing !== null} onClick={() => doing === null && void act('erase', onErase, '消せ')}>
                消す
              </Button>
              <p id={more}>直しかけも、一緒に見えなくなります。走った記録は残ります。30日のあいだは、アカウントの「戻す」からも戻せます。</p>
            </>
          ) : null}
          {onDrop ? (
            <>
              <Button tone="ghost" aria-describedby={more} pending={doing === 'drop'} aria-disabled={doing !== null} onClick={() => doing === null && void act('drop', onDrop, '捨てられ')}>
                直しかけを捨てる
              </Button>
              <p id={more}>{route ? 'いまのルートは、そのまま残ります。' : 'ここまで置いた地点が、無くなります。'}すぐあとなら、知らせから戻せます。</p>
            </>
          ) : null}
        </div>
      </div>
    </Popover>
  );
}

function Naming({ route, onDone, onQuit }: { route: Route; onDone: (name: string | null) => Promise<void>; onQuit: () => void }) {
  const { records } = useDevice();
  const [before] = useState(route.name);
  const [typed, setTyped] = useState(before);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const routes = useLive(
    useCallback(() => records.list('route'), [records]),
    NO_ROUTES,
  );
  useEffect(() => field.current?.select(), []);
  const name = typed.trim();
  const done = async () => {
    const wrong = nameTrouble(name);
    setTrouble(wrong);
    if (wrong !== null) {
      field.current?.focus();
      return;
    }
    setPending(true);
    await onDone(name === before ? null : name);
    setPending(false);
  };
  return (
    <div className={styles.naming}>
      <TextField
        ref={field}
        label="ルートの名前"
        value={typed}
        onChange={(next) => {
          setTyped(next);
          setTrouble(null);
        }}
        onEnter={() => pending || void done()}
        {...(trouble !== null && { error: trouble })}
        {...(isTaken(routes ?? NO_ROUTES, route.id, name) && { hint: '同じ名前のルートが、ほかにもあります' })}
      />
      <div>
        <Button tone="ghost" size="s" onClick={onQuit}>
          やめる
        </Button>
        <Button size="s" pending={pending} onClick={() => void done()}>
          変える
        </Button>
      </div>
    </div>
  );
}
const NO_ROUTES: Route[] = [];
