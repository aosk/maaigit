import type { ChatTurn, Proposal } from '../../../shared/types';
import { useSettings } from '../../settings';
import { FileText } from '../../components/Icons';
import { ProposalCard } from '../../components/ProposalCard';
import { bubbleShown } from './chat';

/** One message of the chat: its bubble (with the names of its files), then the approval cards it came with. */
export function Turn({ turn, proposals, gmail, onProposal }: { turn: ChatTurn; proposals: Record<string, Proposal>; gmail: boolean; onProposal: (p: Proposal) => void }) {
  const { settings } = useSettings();
  return (
    <div style={{ display: 'contents' }}>
      {bubbleShown(turn.role, settings.toggles) && (
        <div className={`bubble ${turn.role}`}>
          {turn.attachments?.map((a, k) => (
            <span key={k} className="file-chip"><FileText size={16} />{a.name}</span>
          ))}
          {turn.text}
        </div>
      )}
      {turn.proposalIds?.map((pid) =>
        proposals[pid] ? (
          <ProposalCard key={pid} proposal={proposals[pid]} gmail={gmail} onChange={onProposal} />
        ) : null,
      )}
    </div>
  );
}
