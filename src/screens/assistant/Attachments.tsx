import { useSettings } from '../../settings';
import { FileText } from '../../components/Icons';
import type { Pending } from './chat';

/** The photos and documents chosen for the next message, each with a way to take it out again. */
export function Attachments({ pending, onRemove }: { pending: Pending[]; onRemove: (key: number) => void }) {
  const { t } = useSettings();
  return (
    <ul className="attachments" aria-label={t.attach}>
      {pending.map((p) => (
        <li key={p.key} className={`file-chip${p.status === 'uploading' ? ' wait' : ''}`}>
          {p.preview ? <img src={p.preview} alt="" /> : <FileText size={16} />}
          <span className="file-name">{p.status === 'uploading' ? t.attachPreparing : p.name}</span>
          <button type="button" className="file-x" aria-label={t.attachRemove(p.name)} onClick={() => onRemove(p.key)}>×</button>
        </li>
      ))}
    </ul>
  );
}
