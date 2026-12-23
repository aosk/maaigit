import type { CardMeeting } from '../../shared/types';
import { dayTime } from '../format';
import { stripBidi } from '../links';
import { useSettings } from '../settings';
import { Calendar } from './Icons';

/** The time a reply's card also puts in the calendar: one tap sends and books, or the box is cleared to only send. */
export function CardMeetingLine({ meeting, add, onAdd, done }: { meeting: CardMeeting; add: boolean; onAdd: (add: boolean) => void; done: boolean }) {
  const { t, settings } = useSettings();
  const when = `${dayTime(meeting.start, settings.lang)} · ${t.minutesShort(meeting.minutes)}`;
  const what = (
    <span style={{ minWidth: 0 }}>
      <strong style={{ display: 'block' }}>{when}</strong>
      <bdi className="sub wrap-anywhere">{stripBidi(meeting.title)}</bdi>
    </span>
  );
  if (done) {
    if (!meeting.added) return null;
    return (
      <>
        <div className="row" style={{ gap: 8 }}><Calendar size={18} />{what}</div>
        <div className="status-tag approved" role="status">✓ {meeting.google === 'added' ? t.googleAdded : t.addedToCalendar}</div>
        {meeting.google === 'failed' && <div className="banner" role="status">{t.googleFailed(meeting.googleError ?? '')}</div>}
      </>
    );
  }
  return (
    <div className="card soft">
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={add} onChange={(e) => onAdd(e.target.checked)} />
        <span style={{ minWidth: 0 }}><span className="sub" style={{ display: 'block' }}>{t.addToCalendarToo}</span>{what}</span>
      </label>
      {add && meeting.clash && <div className="error" role="alert">{t.meetingClash(stripBidi(meeting.clash))}</div>}
      {add && meeting.prayer && <div className="sub" role="note">{t.meetingPrayer}</div>}
    </div>
  );
}
