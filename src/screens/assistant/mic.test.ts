import { describe, expect, it } from 'vitest';
import { strings } from '../../i18n';
import { computerAway, heardTrace, hearWhy, hintText, listenTrace, micClass, problemNote, silenceMs, unheardTrace } from './mic';

const t = strings.en;

describe('how long a pause ends the listening', () => {
  it('is two and a half seconds, or five for someone who asked for more time', () => {
    expect(silenceMs(false)).toBe(2500);
    expect(silenceMs(true)).toBe(5000);
  });
});

describe("the server's reason for not writing out a recording", () => {
  it('keeps a plain reason as it is', () => {
    expect(hearWhy('bot-away')).toBe('bot-away');
  });

  it('keeps only letters and dashes, so nothing else reaches the trace', () => {
    expect(hearWhy('HTTP 502: Bad Gateway!')).toBe('HTTPBadGateway');
  });

  it('is cut to twenty letters', () => {
    expect(hearWhy('the-recording-could-not-be-written-out')).toBe('the-recording-could-');
  });

  it('is "error" when the failure had no words', () => {
    expect(hearWhy('')).toBe('error');
  });

  it('is empty when the words had no letters at all', () => {
    expect(hearWhy('502')).toBe('');
  });
});

describe('the computer being away', () => {
  it('is told from the three reasons that mean it cannot answer', () => {
    expect(computerAway('bot-away')).toBe(true);
    expect(computerAway('not-ready')).toBe(true);
    expect(computerAway('timeout')).toBe(true);
  });

  it('is not assumed for any other reason', () => {
    expect(computerAway('empty')).toBe(false);
    expect(computerAway('restarting')).toBe(false);
    expect(computerAway('')).toBe(false);
  });
});

describe('the lines sent for fixing the microphone', () => {
  it('say a recording was written out, and how long that took', () => {
    expect(heardTrace('open=120 len=3400', 870)).toBe('ok=1 open=120 len=3400 stt=870');
  });

  it('say a recording was not written out, and why', () => {
    expect(unheardTrace('open=120 len=3400', 15000, 'timeout')).toBe('ok=0 open=120 len=3400 stt=15000 why=timeout');
  });

  it('say whether replies are read aloud and what the sound output was doing', () => {
    expect(listenTrace('start=40 end=2600', true, 'running')).toBe('start=40 end=2600 read=1 out=running');
    expect(listenTrace('start=40 end=2600', false, 'none')).toBe('start=40 end=2600 read=0 out=none');
  });
});

describe('the note when the voice did not work', () => {
  it('names the microphone being refused', () => {
    expect(problemNote('denied', undefined, t)).toBe(t.micDenied);
  });

  it('names a browser that cannot listen', () => {
    expect(problemNote('unsupported', undefined, t)).toBe(t.voiceUnsupported);
  });

  it('says nothing was heard, with the browser\'s own reason in brackets when there is one', () => {
    expect(problemNote('no-speech', undefined, t)).toBe(t.noSpeech);
    expect(problemNote('no-speech', 'aborted', t)).toBe(`${t.noSpeech} (aborted)`);
  });

  it('leaves the reason out for the other problems', () => {
    expect(problemNote('denied', 'not-allowed', t)).toBe(t.micDenied);
    expect(problemNote('unsupported', 'no-api', t)).toBe(t.voiceUnsupported);
  });
});

describe('the look of the hint and the microphone button', () => {
  it('is plain when not listening, whatever the microphone last was', () => {
    expect(micClass(false, false)).toBe('');
    expect(micClass(false, true)).toBe('');
  });

  it('waits until the microphone is really open, then turns red', () => {
    expect(micClass(true, false)).toBe(' opening');
    expect(micClass(true, true)).toBe(' live');
  });
});

describe('the line above the message box', () => {
  const idle = { live: false, micOpen: false, writing: false, voiceNote: '' };

  it('says how to start when nothing is going on', () => {
    expect(hintText(idle, t)).toBe(t.tapToSpeak);
  });

  it('shows the last note about the voice', () => {
    expect(hintText({ ...idle, voiceNote: 'try again' }, t)).toBe('try again');
  });

  it('says the recording is being written out, before any older note', () => {
    expect(hintText({ ...idle, writing: true, voiceNote: 'try again' }, t)).toBe(t.micWriting);
  });

  it('says the microphone is opening, then that it is listening, before anything else', () => {
    expect(hintText({ live: true, micOpen: false, writing: true, voiceNote: 'try again' }, t)).toBe(t.micOpening);
    expect(hintText({ live: true, micOpen: true, writing: true, voiceNote: 'try again' }, t)).toBe(t.listening);
  });
});
