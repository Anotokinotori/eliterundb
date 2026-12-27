import type { SyncKindName } from '@eliterundb/sync';

/** 端末に残す物の、種類の呼び名（管理の画面の言葉と、同じ）。 */
export const KIND_NAMES: Readonly<Record<SyncKindName, string>> = {
  firstTimes: 'はじめての印',
  publishChoices: '公開する項目の選び',
  routeVersion: 'ルートの版',
  route: 'ルート',
  routeDraft: 'ルートの下書き',
  run: '実走の記録',
  referenceSegment: '参考の区間',
  enteredArtifact: '手で入れた聖遺物',
  ownedCharacter: '持っているキャラ',
  characterEquipment: 'キャラの装備',
  artifactScan: '聖遺物の読み取り',
  wishPool: '祈願の履歴',
};
