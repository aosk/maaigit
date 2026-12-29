import { useSettings } from '../../settings';
import { hintText, micClass } from './mic';

/** The line above the message box: what the microphone is doing, and while it listens how loud the person is. */
export function Hint({ live, micOpen, writing, voiceNote, level }: { live: boolean; micOpen: boolean; writing: boolean; voiceNote: string; level: number }) {
  const { t } = useSettings();
  return (
    <div className={`composer-hint${micClass(live, micOpen)}`} aria-live="polite">
      {live && micOpen && <span className="rec-dot" aria-hidden="true" />}
      {hintText({ live, micOpen, writing, voiceNote }, t)}
      {live && micOpen && <span className="rec-level" aria-hidden="true"><i style={{ transform: `scaleX(${Math.max(0.04, level)})` }} /></span>}
    </div>
  );
}
