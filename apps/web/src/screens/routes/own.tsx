import { useHere } from '../../navigation/here.ts';
import { List } from './list.tsx';
import { View } from './view.tsx';

/** 自分のルート：番号が無ければ一覧、あれば、その1つ（DK-0217）。 */
export function OwnRoutes() {
  const { id } = useHere();
  return id === null ? <List /> : <View key={id} own={id} />;
}
