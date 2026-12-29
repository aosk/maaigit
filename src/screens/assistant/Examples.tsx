import { useSettings } from '../../settings';

/** What an empty chat offers: one tap sends it. */
export function Examples({ list, onPick }: { list: string[]; onPick: (text: string) => void }) {
  const { t } = useSettings();
  return (
    <div className="chips">
      <p className="sub" style={{ fontSize: '0.9em' }}>{t.chatEmpty}</p>
      {list.map((ex) => (
        <button key={ex} className="chip" onClick={() => onPick(ex)}>{ex}</button>
      ))}
    </div>
  );
}
