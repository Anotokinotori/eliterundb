import type { Records } from '../../store/records.ts';
import type { Notice } from '../../ui/notice-list.ts';

export const UNMADE: Notice = { tone: 'fail', key: 'receive', text: 'ファイルを作れませんでした。もう一度、押してください。' };

/** この端末のデータを、1つのファイルで渡す（OPS-DEC-0023。DK-0193）。 */
export async function saveFile(records: Pick<Records, 'file'>): Promise<void> {
  const file = await records.file();
  const at = new Date(file.exportedAt);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
  link.download = `eliterundb-${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000); // 押したすぐあとに取りやめると、受け取れないブラウザがある
}
