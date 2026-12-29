import { useBackCloses } from '../back';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatTurn, Lang, Proposal, StatusInfo } from '../../shared/types';
import { api } from '../api';
import { useSettings } from '../settings';
import { canListen, listen, speak, speechQuiet, speechStream, stopSpeaking, unlockSpeech, type ListenProblem } from '../speech';
import { FileText, Mic, Paperclip, Person, Plus, Send, Stop } from '../components/Icons';
import { prepare } from '../attach';
import { takeArrival } from '../nav';
import { Logo } from '../components/Logo';
import { ProposalCard } from '../components/ProposalCard';
import { quietSound } from '../chime';
import { canRecord, record } from '../recorder';
import { ContactPicker } from '../components/ContactPicker';
import { WorkingBubble } from '../components/WorkingBubble';
import { addEvent, emptyProgress, type Progress } from '../progress';
import { addContact, attachProblem, bubbleShown, dropPending, markUploaded, offered, outgoing, proposalsById, replySaved, sendReady, userTurn, type Pending } from './assistant/chat';
import { computerAway, heardTrace, hearWhy, hintText, listenTrace, micClass, problemNote, silenceMs, unheardTrace } from './assistant/mic';

let pendingKey = 0;

export function Assistant() {
  const { t, settings, update } = useSettings();
  const lang = settings.lang;
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [proposals, setProposals] = useState<Record<string, Proposal>>({});
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<StatusInfo | null>(null);
  // Known once the status has loaded (or failed to).
  const [statusKnown, setStatusKnown] = useState(false);
  // Opened from the "talk" shortcut: start listening once the status and the chat are loaded, with that render's toggleMic.
  const listenWanted = useRef(false);
  const [chatLoaded, setChatLoaded] = useState(false);
  const stopRef = useRef<() => void>();
  const inputRef = useRef<HTMLInputElement>(null);
  const [voiceNote, setVoiceNote] = useState('');
  const [progress, setProgress] = useState<Progress>(emptyProgress);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  // What to offer in an empty chat: the user's own repeated orders and what today calls for (the usual examples until it loads).
  const [ideas, setIdeas] = useState<{ lang: Lang; list: string[] } | null>(null);
  const [picking, setPicking] = useState(false);
  useBackCloses(picking, () => setPicking(false));
  // The phone has really opened the microphone (it can take seconds after the tap): only then is it time to speak.
  const [micOpen, setMicOpen] = useState(false);
  /** How loud the person is right now (0 to 1), shown while recording so they see they are heard. */
  const [level, setLevel] = useState(0);
  /** The recording is being written out. */
  const [writing, setWriting] = useState(false);
  /** Writing out failed because the computer is away: the phone's own recogniser is used until the screen is opened again. */
  const [hearOff, setHearOff] = useState(false);
  // What the long-lived callbacks (dictation, a streamed reply, an upload) must see now, not as it was when they started.
  const alive = useRef(true);
  const busyRef = useRef(false);
  const pendingRef = useRef<Pending[]>([]);
  const turnsRef = useRef<ChatTurn[]>([]);
  const abortRef = useRef<AbortController>();
  const previews = useRef(new Set<string>());
  busyRef.current = busy;
  pendingRef.current = pending;
  turnsRef.current = turns;

  useEffect(() => {
    alive.current = true;
    api.status().then(setStatus).catch(() => {}).finally(() => setStatusKnown(true));
    api
      .chat()
      .then((c) => {
        setTurns(c.turns);
        setProposals(proposalsById(c.proposals));
        const arrival = takeArrival();
        // The history just loaded counts as already there when the arrival prompt is sent (the render has not run yet).
        turnsRef.current = c.turns;
        if (arrival.prompt) void send(arrival.prompt);
        else if (arrival.listen) listenWanted.current = true;
        setChatLoaded(true);
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      alive.current = false;
      abortRef.current?.abort();
      stopRef.current?.();
      stopSpeaking();
      for (const url of previews.current) URL.revokeObjectURL(url);
      previews.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!statusKnown || !chatLoaded || !listenWanted.current) return;
    listenWanted.current = false;
    toggleMic();
    // toggleMic is this render's, which already knows the status.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusKnown, chatLoaded]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: settings.toggles.reduceMotion ? 'auto' : 'smooth', block: 'end' });
  }, [turns, busy, settings.toggles.reduceMotion]);

  async function attach(list: FileList | null) {
    if (!list) return;
    setError('');
    for (const file of Array.from(list)) {
      const key = ++pendingKey;
      try {
        const ready = await prepare(file);
        if (!alive.current) return;
        const preview = ready.kind === 'image' ? URL.createObjectURL(ready.blob) : undefined;
        if (preview) previews.current.add(preview);
        setPending((ps) => [...ps, { key, name: ready.name, kind: ready.kind, preview, status: 'uploading' }]);
        try {
          const info = await api.upload(ready.blob, ready.name);
          if (alive.current) setPending((ps) => markUploaded(ps, key, info.id));
        } catch (e) {
          if (preview) forgetPreview(preview);
          if (!alive.current) return;
          setPending((ps) => dropPending(ps, key));
          setError(t.attachFailed((e as Error).message));
        }
      } catch (e) {
        const err = e as Error;
        if (!alive.current) return;
        setError(attachProblem(err, t));
      }
    }
    if (fileRef.current) fileRef.current.value = '';
  }

  function forgetPreview(url: string) {
    URL.revokeObjectURL(url);
    previews.current.delete(url);
  }

  function removePending(key: number) {
    const gone = pendingRef.current.find((p) => p.key === key);
    if (gone?.preview) forgetPreview(gone.preview);
    setPending((ps) => dropPending(ps, key));
  }

  // The microphone is the phone's own dictation: it listens for the app's language (the ع / EN button at the top changes it).
  const dictLang: Lang = lang;

  async function send(text: string, voice?: Lang, spoken = false) {
    if (busyRef.current || !alive.current) return;
    const waiting = pendingRef.current;
    if (waiting.some((p) => p.status === 'uploading')) return setError(t.attachWaiting);
    const files = waiting.filter((p) => p.id);
    const { message, shown } = outgoing(text, files.length > 0, t.attachDefaultPrompt);
    if (!message) return;
    busyRef.current = true;
    setInput('');
    setError('');
    setBusy(true);
    const base = turnsRef.current.length;
    setTurns((ts) => [...ts, userTurn(shown, files)]);
    setPending([]);
    setProgress(emptyProgress());
    const abort = new AbortController();
    abortRef.current = abort;
    try {
      // Read aloud as it is written: the first sentence plays while the rest is still coming.
      const voiceOut = settings.toggles.speakReplies ? speechStream(lang, settings.toggles.slow) : null;
      const res = await api.send(
        message,
        lang,
        (e) => {
          if (!alive.current) return;
          if (e.type === 'text' && voiceOut?.current) voiceOut.push(e.text);
          setProgress((p) => addEvent(p, e));
        },
        files.map((f) => f.id!),
        abort.signal,
        voice,
        spoken,
      );
      for (const f of files) if (f.preview) forgetPreview(f.preview);
      if (!alive.current) return;
      setProposals((ps) => ({ ...ps, ...proposalsById(res.proposals) }));
      setTurns((ts) => [...ts, { role: 'assistant', text: res.reply, proposalIds: res.proposals.map((p) => p.id) }]);
      if (voiceOut?.spoke) voiceOut.end();
      else if (voiceOut?.current) speak(res.reply, lang, settings.toggles.slow);
    } catch (e) {
      if (!alive.current) return;
      // The connection may have dropped after MAAI finished: ask the server before telling the user it failed.
      const saved = await api.chat().catch(() => null);
      if (!alive.current) return;
      if (saved && replySaved(saved.turns.length, base)) {
        setTurns(saved.turns);
        setProposals(proposalsById(saved.proposals));
        for (const f of files) if (f.preview) forgetPreview(f.preview);
      } else {
        setTurns((ts) => ts.slice(0, -1));
        setInput(text.trim());
        setPending(files);
        setError((e as Error).message || t.errorGeneric);
      }
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  /** What the person said, once it is words: sent at once, or left in the box to check first. */
  function heardWords(words: string) {
    if (!words.trim()) return typeInstead('no-speech');
    if (settings.toggles.reviewVoice) {
      setInput(words);
      inputRef.current?.focus();
    } else void send(words, dictLang, true);
  }

  /**
   * The app records the sound itself and MAAI writes it out (on the user's computer, through the device bot). Used
   * whenever that is there: the phone's own recogniser goes deaf on a second use on the iPhone.
   */
  function recordAndHear() {
    stopSpeaking(); // nothing is read aloud into the recording
    setLive(true);
    setMicOpen(false);
    setLevel(0);
    stopRef.current = record(
      (lvl) => alive.current && setLevel(lvl),
      (out) => {
        if (!alive.current) return; // the screen was left while recording: nothing is sent
        setLive(false);
        setMicOpen(false);
        if ('problem' in out) {
          void api.micTrace(out.trace).catch(() => {});
          return typeInstead(out.problem);
        }
        setWriting(true);
        const sent = Date.now();
        api.hear(out.audio, dictLang).then(
          (words) => {
            void api.micTrace(heardTrace(out.trace, Date.now() - sent)).catch(() => {});
            if (alive.current) heardWords(words);
          },
          (e: Error) => {
            const why = hearWhy(e.message);
            void api.micTrace(unheardTrace(out.trace, Date.now() - sent, why)).catch(() => {});
            // The computer is away: the next tap uses the phone's own recogniser instead.
            if (computerAway(why)) setHearOff(true);
            if (!alive.current) return;
            setVoiceNote(t.hearFailed(why));
            inputRef.current?.focus();
          },
        ).finally(() => alive.current && setWriting(false));
      },
      { silenceMs: silenceMs(settings.toggles.longListen), onOpen: () => alive.current && setMicOpen(true) },
    );
  }

  function toggleMic() {
    if (live) {
      stopRef.current?.();
      return;
    }
    setVoiceNote('');
    if (canRecord && status?.voiceIn && !hearOff) return recordAndHear();
    if (!canListen) {
      stopSpeaking();
      return typeInstead('unsupported');
    }
    // Shown as listening at once (the red button), then the microphone opens once the phone's speaker is free.
    setLive(true);
    setMicOpen(false);
    let heard = '';
    let cancelled = false;
    stopRef.current = () => {
      cancelled = true;
      setLive(false);
    };
    // The microphone opens once nothing is being read aloud and the phone's speaker is free (see speechQuiet).
    let soundWas = 'none';
    // The sound output is let go of first (an open one can leave the microphone with silence on the iPhone).
    void quietSound().then((was) => {
      soundWas = was;
      return speechQuiet();
    }).then(() => {
      if (cancelled || !alive.current) return;
      stopRef.current = listen(
        dictLang,
        (text) => {
          heard = text;
          setInput(text);
        },
        (problem, why, trace) => {
          if (!alive.current) return; // the screen was left while listening: nothing is sent
          setLive(false);
          setMicOpen(false);
          // What the phone reported about this listen (times and yes/no, never words), heard or not, for fixing it.
          if (trace) void api.micTrace(listenTrace(trace, settings.toggles.speakReplies, soundWas)).catch(() => {});
          if (heard) heardWords(heard);
          else if (problem) typeInstead(problem, why);
        },
        { silenceMs: silenceMs(settings.toggles.longListen), onOpen: () => alive.current && setMicOpen(true) },
      );
    });
  }

  /** When the browser can't listen, open the keyboard: its own microphone key works everywhere. */
  function typeInstead(problem: ListenProblem, why?: string) {
    setVoiceNote(problemNote(problem, why, t));
    inputRef.current?.focus();
  }

  const empty = chatLoaded && turns.length === 0;
  useEffect(() => {
    if (!empty) return;
    let current = true;
    api.chatSuggestions(lang).then((r) => { if (current && r.suggestions.length) setIdeas({ lang, list: r.suggestions }); }).catch(() => {});
    return () => { current = false; };
  }, [empty, lang]);

  async function newChat() {
    try {
      await api.resetChat();
      setTurns([]);
      setProposals({});
      setError('');
    } catch (e) {
      setError((e as Error).message || t.errorGeneric);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void unlockSpeech();
    void send(input);
  }

  return (
    <div className="chat-screen">
      <h1 className="sr-only">{t.assistant}</h1>
      <div className="chat-head">
        <button className="btn ghost" onClick={newChat} disabled={busy}><Plus size={18} />{t.newChat}</button>
        <div className="row" style={{ fontWeight: 600, color: 'var(--tint-text)', gap: 6 }}><Logo size={22} /><span style={{ color: 'var(--text)' }}>{t.appName}</span></div>
        <button className="icon-btn" aria-label={`${lang === 'ar' ? 'EN' : 'ع'} — ${t.switchLanguage}`} onClick={() => update({ lang: lang === 'ar' ? 'en' : 'ar' })}>
          {lang === 'ar' ? 'EN' : 'ع'}
        </button>
      </div>

      <div className="chat-log" aria-live="polite">
        {status && !status.aiConfigured && <div className="banner">{t.demoBanner}</div>}

        {turns.length === 0 && (
          <div className="chips">
            <p className="sub" style={{ fontSize: '0.9em' }}>{t.chatEmpty}</p>
            {offered(ideas, lang, t.examples).map((ex) => (
              <button key={ex} className="chip" onClick={() => { void unlockSpeech(); void send(ex); }}>{ex}</button>
            ))}
          </div>
        )}

        {turns.map((turn, i) => (
          <div key={i} style={{ display: 'contents' }}>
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
                <ProposalCard key={pid} proposal={proposals[pid]} gmail={Boolean(status?.mail?.configured)} onChange={(p) => setProposals((ps) => ({ ...ps, [p.id]: p }))} />
              ) : null,
            )}
          </div>
        ))}

        {busy && <WorkingBubble progress={progress} />}
        {error && <div className="error" role="alert">{error}</div>}
        <div ref={endRef} className="chat-end" />
      </div>

      <form className="composer" onSubmit={onSubmit}>
        <div className={`composer-hint${micClass(live, micOpen)}`} aria-live="polite">
          {live && micOpen && <span className="rec-dot" aria-hidden="true" />}
          {hintText({ live, micOpen, writing, voiceNote }, t)}
          {live && micOpen && <span className="rec-level" aria-hidden="true"><i style={{ transform: `scaleX(${Math.max(0.04, level)})` }} /></span>}
        </div>
        {pending.length > 0 && (
          <ul className="attachments" aria-label={t.attach}>
            {pending.map((p) => (
              <li key={p.key} className={`file-chip${p.status === 'uploading' ? ' wait' : ''}`}>
                {p.preview ? <img src={p.preview} alt="" /> : <FileText size={16} />}
                <span className="file-name">{p.status === 'uploading' ? t.attachPreparing : p.name}</span>
                <button type="button" className="file-x" aria-label={t.attachRemove(p.name)} onClick={() => removePending(p.key)}>×</button>
              </li>
            ))}
          </ul>
        )}
        {picking && (
          <ContactPicker
            onClose={() => setPicking(false)}
            onPick={(text) => {
              // Dropped into the message as the user's own words: the assistant then knows exactly who is meant.
              setInput((before) => addContact(before, text));
              setPicking(false);
              inputRef.current?.focus();
            }}
          />
        )}
        <div className="composer-row">
          <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => void attach(e.target.files)} />
          <button type="button" className="attach" aria-label={t.attach} onClick={() => fileRef.current?.click()} disabled={busy}><Paperclip size={22} /></button>
          <button type="button" className="attach" aria-label={t.cp.open} aria-expanded={picking} onClick={() => setPicking((v) => !v)} disabled={busy}><Person size={22} /></button>
          <label htmlFor="chat-input" className="sr-only">{t.typeMessage}</label>
          <input
            id="chat-input"
            ref={inputRef}
            enterKeyHint="send"
            value={input}
            placeholder={t.typeMessage}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy}
            autoComplete="off"
          />
          {sendReady(input, pending, live) ? (
            <button type="submit" className="mic" aria-label={t.send} disabled={busy}><Send size={22} /></button>
          ) : (
            <button
              type="button"
              className={`mic${micClass(live, micOpen)}`}
              aria-label={live ? t.stopListening : t.startListening}
              aria-pressed={live}
              onClick={toggleMic}
              disabled={busy || writing}
            >
              {live ? <Stop size={24} /> : <Mic size={26} />}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
