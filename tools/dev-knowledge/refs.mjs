// Dev_knowledge の文から、決め事（DK）の区切りと、Knowledge の決定の番号を読む。
// Dev_knowledge の整合の確かめと、決定の追跡の両方が、同じ読み方をするために分けてある。

const KNOWLEDGE_REF =
  /([A-Z][A-Z0-9]*-DEC-)(\d{4}(?:@r\d+)?)((?:(?: ?の\d{1,2}(?!\d)(?:[・〜]\d{1,2}(?!\d))*)?[・〜]\d{4}(?:@r\d+)?)*)/g;

/**
 * 文の中の Knowledge の決定の番号を返す。
 * 省いた書き方（「・0015」「〜0055」）も、項目の番号をはさんだ書き方（「0051@r2 の5・0055」）も開く。範囲は両端だけ。
 */
export function knowledgeRefs(text) {
  const ids = [];
  for (const m of text.matchAll(KNOWLEDGE_REF)) {
    ids.push(m[1] + m[2]);
    for (const t of m[3].matchAll(/[・〜](\d{4}(?:@r\d+)?)/g)) ids.push(m[1] + t[1]);
  }
  return ids;
}

export const DK_HEADING = /^### (DK-\d{4})(@r\d+)? (.+)$/;

/**
 * 文書を、決め事（DK）の節と、その外に分ける。
 * 返すもの：[{ dk: 'DK-0001' | null, rev, title, line, text }]（dk が null のものは、決め事の外の文）
 */
export function sections(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let cur = { dk: null, rev: '', title: '', line: 1, lines: [] };
  const push = () => {
    if (cur.lines.length) out.push({ dk: cur.dk, rev: cur.rev, title: cur.title, line: cur.line, text: cur.lines.join('\n') });
  };
  lines.forEach((line, i) => {
    const h = line.match(DK_HEADING);
    if (h) {
      push();
      cur = { dk: h[1], rev: h[2] ?? '', title: h[3].trim(), line: i + 1, lines: [line] };
    } else if (/^#{1,3} /.test(line)) {
      push();
      cur = { dk: null, rev: '', title: '', line: i + 1, lines: [line] };
    } else cur.lines.push(line);
  });
  push();
  return out;
}

/** 「DK-0002〜DK-0018」のような範囲も開いて、文の中の決め事の番号を返す（版は外す）。 */
export function dkRefs(text) {
  const ids = new Set();
  for (const m of text.matchAll(/DK-(\d{4})(?:@r\d+)?(?:〜DK-(\d{4})(?:@r\d+)?)?/g)) {
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let n = a; n <= b && n - a < 1000; n++) ids.add(`DK-${String(n).padStart(4, '0')}`);
  }
  return ids;
}
