// 保存する前に、本人に聞くこと（DK-0224）：名前・ほかで替わっていた・消されていた。
import { type Route, ROUTE_LIMITS, type RouteId, type RouteStop, type RouteVersion } from '@eliterundb/domain';
import { useCallback, useRef, useState } from 'react';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import { whenWord } from '../../frame/band-words.ts';
import { Button } from '../../ui/button.tsx';
import { TextField } from '../../ui/field.tsx';
import { Modal } from '../../ui/modal.tsx';
import { sizeWord } from './edit-says.ts';
import styles from './routes.module.css';
import { isTaken, nameTrouble } from './says.ts';

/** `name`：はじめの名前を聞く（`isCopy`：別のルートとして残す）。`moved`：今のルートが、直しはじめたときから替わっている。`gone`：ルートが消されている。 */
export type Ask = { readonly kind: 'name'; readonly isCopy: boolean } | { readonly kind: 'moved'; readonly route: Route; readonly current: RouteVersion | null } | { readonly kind: 'gone' };

type SaveAskProps = {
  ask: Ask | null;
  /** いまの画面の中身。 */
  stops: readonly RouteStop[];
  /** 別のルートにするときの、はじめの名前。 */
  name: string;
  isBusy: boolean;
  onClose: () => void;
  /** 名前を決めた（空のままなら undefined）。 */
  onName: (name: string | undefined) => void;
  /** 別のルートとして残す（つぎに、名前を聞く）。 */
  onCopy: () => void;
  /** 今のルートを、この画面の中身に替える。 */
  onOver: (route: Route) => void;
};
export function SaveAsk({ ask, ...rest }: SaveAskProps) {
  // 閉じていくあいだも、中身を残す。
  const [kept, setKept] = useState(ask);
  if (ask !== null && ask !== kept) setKept(ask);
  if (kept === null) return null;
  if (kept.kind === 'name') return <NameAsk key="name" open={ask !== null} isCopy={kept.isCopy} {...rest} />;
  return <MovedAsk key="moved" open={ask !== null} ask={kept} {...rest} />;
}

function NameAsk({ open, isCopy, name, isBusy, onClose, onName }: Omit<SaveAskProps, 'ask'> & { open: boolean; isCopy: boolean }) {
  const { records } = useDevice();
  const [typed, setTyped] = useState(isCopy ? name : '');
  const [trouble, setTrouble] = useState<string | null>(null);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const routes = useLive(
    useCallback(() => records.list('route'), [records]),
    NO_ROUTES,
  );
  const called = typed.trim();
  const done = () => {
    const wrong = called === '' ? null : nameTrouble(called);
    setTrouble(wrong);
    if (wrong === null) onName(called || undefined);
    else field.current?.focus();
  };
  const hint = isTaken(routes ?? NO_ROUTES, '' as RouteId, called) ? '同じ名前のルートが、ほかにもあります' : '空のままなら、「ルート 1」のような、番号の名前になります';
  return (
    <Modal
      open={open}
      onClose={onClose}
      behind="stay"
      title={isCopy ? '別のルートとして残す' : 'ルートを保存'}
      foot={
        <>
          <Button tone="ghost" onClick={onClose}>
            やめる
          </Button>
          <Button tone="main" pending={isBusy} onClick={done}>
            保存
          </Button>
        </>
      }
    >
      <TextField
        ref={field}
        label="ルートの名前"
        value={typed}
        maxLength={ROUTE_LIMITS.nameLength * 2}
        onChange={(next) => {
          setTyped(next);
          setTrouble(null);
        }}
        onEnter={() => isBusy || done()}
        hint={hint}
        {...(trouble !== null && { error: trouble })}
      />
    </Modal>
  );
}
const NO_ROUTES: Route[] = [];

function MovedAsk({ open, ask, stops, isBusy, onClose, onCopy, onOver }: Omit<SaveAskProps, 'ask'> & { open: boolean; ask: Exclude<Ask, { kind: 'name' }> }) {
  const [doing, setDoing] = useState(false);
  const isGone = ask.kind === 'gone';
  const now = isGone ? null : ask.current;
  return (
    <Modal
      open={open}
      onClose={onClose}
      behind="stay"
      title={isGone ? 'このルートは、消されています' : 'ほかの所で、先に変わっています'}
      foot={
        <>
          <Button tone="ghost" onClick={onClose}>
            {isGone ? 'やめる' : '続けて直す'}
          </Button>
          <Button tone={now === null ? 'main' : 'line'} onClick={() => isBusy || onCopy()}>
            別のルートとして残す
          </Button>
          {now === null || isGone ? null : (
            <Button
              tone="main"
              pending={isBusy && doing}
              onClick={() => {
                setDoing(true);
                onOver(ask.route);
              }}
            >
              この内容に替える
            </Button>
          )}
        </>
      }
    >
      {isGone ? (
        <p>ほかの端末か、ほかのタブで、消されました。ここまでの内容は、別のルートとして残せます。</p>
      ) : now === null ? (
        <p>いまのルートの内容が、まだこの端末に届いていません。届いてから保存するか、別のルートとして残せます。</p>
      ) : (
        <dl className={styles.both}>
          <dt>いまのルート</dt>
          <dd>
            {sizeWord(now.stops)}
            <small>{whenWord(now.createdAt)}</small>
          </dd>
          <dt>この画面</dt>
          <dd>{sizeWord(stops)}</dd>
        </dl>
      )}
    </Modal>
  );
}
