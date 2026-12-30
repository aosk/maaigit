import { describe, expect, it } from 'vitest';
import type { Proposal } from '../../../shared/types';
import { AttachError } from '../../attach';
import { strings } from '../../i18n';
import { addContact, attachProblem, bubbleShown, dropPending, markUploaded, offered, offeredNames, outgoing, proposalsById, replySaved, sendReady, userTurn, type Pending } from './chat';

const t = strings.en;
const photo: Pending = { key: 1, name: 'receipt.jpg', kind: 'image', preview: 'blob:one', status: 'ready', id: 'up-1' };
const scan: Pending = { key: 2, name: 'letter.pdf', kind: 'pdf', status: 'uploading' };

describe('what is sent and what the bubble shows', () => {
  it('sends the typed words without the spaces around them', () => {
    expect(outgoing('  book a room  ', false, 'default')).toEqual({ message: 'book a room', shown: 'book a room' });
  });

  it('keeps the typed words when files go with them', () => {
    expect(outgoing(' what is this? ', true, 'default')).toEqual({ message: 'what is this?', shown: 'what is this?' });
  });

  it('sends files alone with the usual request, under a bubble with no words', () => {
    expect(outgoing('   ', true, 'default')).toEqual({ message: 'default', shown: '' });
  });

  it('has nothing to send when nothing is typed and no file is ready', () => {
    expect(outgoing(' \n ', false, 'default')).toEqual({ message: '', shown: '' });
  });
});

describe("the user's bubble", () => {
  it('names the files, and keeps nothing else about them', () => {
    expect(userTurn('look', [photo, { ...scan, status: 'ready', id: 'up-2' }])).toEqual({
      role: 'user',
      text: 'look',
      attachments: [{ name: 'receipt.jpg', kind: 'image' }, { name: 'letter.pdf', kind: 'pdf' }],
    });
  });

  it('has no attachments at all without files', () => {
    const turn = userTurn('hello', []);
    expect(turn).toEqual({ role: 'user', text: 'hello', attachments: undefined });
    expect('attachments' in turn).toBe(true);
  });
});

describe('the approval cards of a chat', () => {
  it('are found by id, the later one winning a repeated id', () => {
    const first: Proposal = { id: 'a', kind: 'reminder', status: 'pending', title: 'one', when: 'soon', repeat: 'once' };
    const second: Proposal = { ...first, id: 'b', title: 'two' };
    const again: Proposal = { ...first, title: 'three' };
    expect(proposalsById([first, second])).toEqual({ a: first, b: second });
    expect(proposalsById([first, again]).a).toBe(again);
    expect(proposalsById([])).toEqual({});
  });
});

describe('a reply after a dropped connection', () => {
  it('counts as made once the server holds the message and its answer', () => {
    expect(replySaved(6, 4)).toBe(true);
    expect(replySaved(7, 4)).toBe(true);
  });

  it('does not count when only the message, or nothing, was saved', () => {
    expect(replySaved(5, 4)).toBe(false);
    expect(replySaved(4, 4)).toBe(false);
    expect(replySaved(0, 0)).toBe(false);
  });
});

describe('files waiting to be sent', () => {
  it('marks the one that reached the server, and leaves the others as they were', () => {
    const after = markUploaded([photo, scan], 2, 'up-2');
    expect(after).toEqual([photo, { key: 2, name: 'letter.pdf', kind: 'pdf', status: 'ready', id: 'up-2' }]);
    expect(after[0]).toBe(photo);
  });

  it('changes nothing for a file that is no longer there', () => {
    expect(markUploaded([photo], 9, 'up-9')).toEqual([photo]);
  });

  it('drops one by its key', () => {
    expect(dropPending([photo, scan], 1)).toEqual([scan]);
    expect(dropPending([photo, scan], 9)).toEqual([photo, scan]);
  });
});

describe('why a file could not be attached', () => {
  it('says it is too large', () => {
    expect(attachProblem(new AttachError('too-big'), t)).toBe(t.attachTooBig);
  });

  it('says the kind is not supported', () => {
    expect(attachProblem(new AttachError('unsupported'), t)).toBe(t.attachNotSupported);
  });

  it("passes on any other failure's own words", () => {
    expect(attachProblem(new Error('no canvas'), t)).toBe(t.attachFailed('no canvas'));
  });
});

describe('a picked contact', () => {
  it('goes after what is typed, one space apart', () => {
    expect(addContact('call', 'Sample Person (+15550100)')).toBe('call Sample Person (+15550100)');
  });

  it('starts an empty box with no space before it', () => {
    expect(addContact('', 'Sample Person')).toBe('Sample Person');
  });

  it('keeps the spaces already typed as they are', () => {
    expect(addContact('call ', 'Sample Person')).toBe('call  Sample Person');
    expect(addContact('  ', 'Sample Person')).toBe('  Sample Person');
  });
});

describe('which bubbles are shown', () => {
  it("always shows the user's own words", () => {
    expect(bubbleShown('user', { captions: false, speakReplies: true })).toBe(true);
  });

  it('hides a reply only when it is read aloud with captions off', () => {
    expect(bubbleShown('assistant', { captions: false, speakReplies: true })).toBe(false);
    expect(bubbleShown('assistant', { captions: true, speakReplies: true })).toBe(true);
    expect(bubbleShown('assistant', { captions: false, speakReplies: false })).toBe(true);
    expect(bubbleShown('assistant', { captions: true, speakReplies: false })).toBe(true);
  });
});

describe('what an empty chat offers', () => {
  const examples = ['plan my day'];

  it('shows the usual examples until the ideas have loaded', () => {
    expect(offered(null, 'en', examples)).toBe(examples);
  });

  it('shows the ideas loaded for this language', () => {
    expect(offered({ lang: 'en', list: ['any urgent email?'] }, 'en', examples)).toEqual(['any urgent email?']);
  });

  it('goes back to the examples when the ideas are in the other language', () => {
    expect(offered({ lang: 'ar', list: ['any urgent email?'] }, 'en', examples)).toBe(examples);
  });
});

describe('the send button', () => {
  it('shows once something is typed', () => {
    expect(sendReady('hi', [], false)).toBe(true);
    expect(sendReady('   ', [], false)).toBe(false);
  });

  it('shows for a file the server has, not for one still uploading', () => {
    expect(sendReady('', [photo], false)).toBe(true);
    expect(sendReady('', [scan], false)).toBe(false);
  });

  it('never shows while listening', () => {
    expect(sendReady('hi', [photo], true)).toBe(false);
  });
});

describe('the names offered with a reply', () => {
  const choices = [{ label: 'Khalid Almithal' }, { label: 'Khalid Alnamoothaj' }];

  it('are shown only while that reply is the last thing said', () => {
    expect(offeredNames([{ role: 'user', text: 'ذكّر خالد' }, { role: 'assistant', text: 'أي خالد؟', choices }])).toEqual(choices);
    expect(offeredNames([{ role: 'assistant', text: 'أي خالد؟', choices }, { role: 'user', text: 'Khalid Almithal' }])).toEqual([]);
    expect(offeredNames([{ role: 'assistant', text: 'تم.' }])).toEqual([]);
    expect(offeredNames([])).toEqual([]);
  });
});
