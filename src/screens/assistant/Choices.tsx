import type { ChatChoice } from '../../../shared/types';
import { useSettings } from '../../settings';

/** Names to pick from, as buttons: tapping one sends it as the user's own answer. */
export function Choices({ list, onPick }: { list: ChatChoice[]; onPick: (name: string) => void }) {
  const { t } = useSettings();
  return (
    <div className="chips" role="group" aria-label={t.pickName}>
      <p className="sub" style={{ fontSize: '0.9em' }}>{t.pickName}</p>
      {list.map((c) => (
        <button key={c.label} type="button" className="chip" onClick={() => onPick(c.label)}><bdi>{c.label}</bdi></button>
      ))}
    </div>
  );
}
