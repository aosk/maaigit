import { useSettings } from '../../settings';
import { Mic, Send, Stop } from '../../components/Icons';
import { micClass } from './mic';

/** The round button at the end of the message box: send when there is something to send, the microphone otherwise. */
export function SendOrMic({ send, live, micOpen, busy, writing, onMic }: { send: boolean; live: boolean; micOpen: boolean; busy: boolean; writing: boolean; onMic: () => void }) {
  const { t } = useSettings();
  return send ? (
    <button type="submit" className="mic" aria-label={t.send} disabled={busy}><Send size={22} /></button>
  ) : (
    <button
      type="button"
      className={`mic${micClass(live, micOpen)}`}
      aria-label={live ? t.stopListening : t.startListening}
      aria-pressed={live}
      onClick={onMic}
      disabled={busy || writing}
    >
      {live ? <Stop size={24} /> : <Mic size={26} />}
    </button>
  );
}
