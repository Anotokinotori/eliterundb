// 管理の確かめの窓（MOD-DEC-0007。DK-0204）。頭が、枠の窓の置き場所に渡す：どの管理の画面でも、緊急停止や、その確かめを開いていても、いちばん上の物の中に出る。
import { useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Modal } from '../../ui/modal.tsx';
import styles from './admin.module.css';
import { missWord, useCaller, usePass } from './desk.ts';
import { type CheckWhy, pass } from './pass.ts';

const WHY: Record<Extract<CheckWhy, string>, string> = {
  undone: 'パスキーの確かめが、終わりませんでした。もう一度、押してください。',
  wrong: '確かめが、通りませんでした。もう一度、押してください。',
  place: 'この住所では、このパスキーを使えません。いま急いで止めるときは、この窓を閉じて、「緊急停止」を開いてください。ほかの止め方が書いてあります。',
  browser: 'このブラウザでは、パスキーを使えません。いま急いで止めるときは、この窓を閉じて、「緊急停止」を開いてください。ほかの止め方が書いてあります。',
};

export function Check() {
  const { at, acted, put } = usePass();
  const caller = useCaller();
  const [trying, setTrying] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const press = async () => {
    setWhy(null);
    setTrying(true);
    const got = await pass.check(caller);
    setTrying(false);
    setWhy(got === null ? null : typeof got === 'string' ? WHY[got] : (missWord(got) ?? WHY.wrong));
  };
  return (
    <Modal
      open={at === 'needed' && !put}
      onClose={() => {
        setWhy(null);
        pass.put(true);
      }}
      title="管理者の確かめ"
      behind="stay"
      foot={
        <Button tone="main" pending={trying} onClick={() => void press()}>
          パスキーで確かめる
        </Button>
      }
    >
      <p>{acted ? '確かめが切れていました。いま押した操作は、まだしていません。確かめたあとに、もう一度、押してください。' : '管理の画面を使うには、パスキーで確かめます。'}</p>
      <p role="alert" className={styles.why}>
        {why}
      </p>
    </Modal>
  );
}

/** 確かめの窓を閉じたあとの、1行と、また開く口。 */
export function Unchecked() {
  return (
    <p className={styles.miss}>
      <span>パスキーの確かめが、まだです。</span>
      <Button size="s" onClick={() => pass.put(false)}>
        確かめる
      </Button>
    </p>
  );
}
