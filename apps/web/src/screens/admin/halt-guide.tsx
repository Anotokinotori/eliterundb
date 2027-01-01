// ボタンで止められないときの、止め方（DK-0065・DK-0206）：確かめが通らない端末・ボタンが断られた・答えが来ない。
import styles from './admin.module.css';
import { GROUPS, haltWith, nameOf } from './stop-words.ts';

const ALL = ['site', ...GROUPS.flatMap(({ names }) => names)];
/** サイト全体が止まったときの、`/api/health` の答え（`site` の字そのものは、止まっていなくても、出る）。 */
const SITE = <><code>site</code> が <code>true</code> </>;

/** name：止めたい物。無ければ、どれにも使える書き方。held：いま、設定で止めている物。 */
export function HaltGuide({ name, held }: { name?: string; held: readonly string[] }) {
  return (
    <div className={styles.guide}>
      <ol>
        <li>Cloudflare の画面で、Workers &amp; Pages → www → Settings → Variables and Secrets を開く。</li>
        <li>
          種類を Secret、名前を <code>HALT</code> にして、値に{name === undefined ? '、下の名前' : <> <code>{haltWith(held, name)}</code> </>}を入れ、Deploy を押す。
          {held.length === 0 ? 'HALT がもうあれば、入っていた名前も、空白で区切って並べる。' : null}
        </li>
        <li>
          このサイトの <code>/api/health</code> を開いて、<code>halt</code> の中を見る。
          {name === undefined ? <>サイト全体は {SITE}なら、ほかは <code>features</code> にその名前があれば</> : name === 'site' ? <>{SITE}なら</> : <><code>features</code> に <code>{name}</code> があれば</>}
          、止まっている。<code>readable</code> が <code>false</code> なら、値の書きまちがいで、全部が止まっている。
        </li>
      </ol>
      {name === undefined ? (
        <dl className={styles.values}>
          {ALL.map((one) => (
            <div key={one}>
              <dt>{nameOf(one)}</dt>
              <dd>
                <code>{haltWith(held, one)}</code>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      <p>ここで止めた物は、ボタンでは戻せません。戻すときは、HALT から、その名前を消します。</p>
    </div>
  );
}
