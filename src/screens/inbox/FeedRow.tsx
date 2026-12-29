import type { FeedItem } from '../../../shared/types';
import { isUnread } from '../../inboxSeen';
import { time } from '../../format';
import { useSettings } from '../../settings';
import { Chat, Mail, Trash } from '../../components/Icons';
import { stripBidi } from '../../links';
import { initials, senderPhone } from './feed';
import { Phone } from './Phone';

/** One email or conversation in the list: who, when, what about, the start of it, and where it came from. */
export function FeedRow({ item, selected, clash, onOpen, onDelete }: { item: FeedItem; selected: boolean; clash: boolean; onOpen: () => void; onDelete?: () => void }) {
  const { t, settings } = useSettings();
  const email = item.channel === 'email';
  const unread = isUnread(item);
  const phone = senderPhone(item);
  return (
    <div className="inbox-row-wrap">
    <button type="button" className={`inbox-row${unread ? ' unread' : ''}`} onClick={onOpen} aria-current={selected || undefined}>
      <span className="avatar" aria-hidden="true">{initials(item.from)}</span>
      <span className="inbox-row-main">
        <span className="inbox-row-top">
          <span className="inbox-from"><bdi>{stripBidi(item.from)}</bdi></span>
          {/* One tag only: two would leave no room for the name on a phone. */}
          {item.card ? <span className="tag reply">{t.meetingWaitingTag}</span> : item.needsReply !== 'no' && <span className={`tag${item.needsReply === 'maybe' ? ' maybe' : ' reply'}`}>{item.needsReply === 'maybe' ? t.maybeReplyTag : t.needsReplyTag}</span>}
          <span className="inbox-time">{time(item.at, settings.lang)}</span>
        </span>
        {phone && <span className="inbox-phone"><Phone phone={phone} />{clash && <> · <span className="tag maybe">{t.sameNameTag}</span></>}</span>}
        {item.subject && <span className="inbox-subject" dir="auto"><bdi>{stripBidi(item.subject)}</bdi></span>}
        <span className="inbox-preview" dir="auto">{item.text}</span>
        <span className="inbox-source">
          {email ? <Mail size={16} /> : <Chat size={16} />}
          {email ? t.tagEmail : t.tagWhatsApp}{item.message?.group ? ` · ${t.tagGroup}` : ''}{item.source === 'bot' ? ` · ${t.viaDevice}` : ''}
          {unread && <span className="dot" role="img" aria-label={t.filters.unread} />}
        </span>
      </span>
    </button>
    {onDelete && (
      <button type="button" className="icon-btn row-delete" aria-label={t.deleteEmail(stripBidi(item.from))} title={t.delete} onClick={onDelete}>
        <Trash size={18} />
      </button>
    )}
    </div>
  );
}
