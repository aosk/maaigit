// Gives the platform's page the assistant it finds inside Claude, answered here by MAAI's server instead.
(function () {
  if (window.claude) return;
  const sample = async (input, options = {}) => {
    const messages = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
    const res = await fetch('ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages }), signal: options.signal });
    const data = await res.json().catch(() => ({}));
    // The page shows an error's "text" as it is.
    if (!res.ok) throw Object.assign(new Error('ask failed'), { text: data.error });
    if (options.onText) options.onText({ text: data.text, delta: data.text });
    return { text: data.text, truncated: false };
  };
  window.claude = { use: (name) => Promise.resolve(name === 'sample' ? sample : null) };
})();

// Marks the platform as a trial: in its top bar, or in the corner when a later version has no such bar.
window.addEventListener('load', () => {
  const tag = document.createElement('span');
  tag.id = 'trialTag';
  tag.textContent = 'تجريبية';
  tag.style.cssText = 'flex:none;padding:2px 10px;border:1px solid #fedf89;border-radius:99px;background:#fffaeb;color:#93370d;font-size:12px;font-weight:600;line-height:18px;white-space:nowrap';
  const bar = document.querySelector('.mh');
  if (bar) return void bar.insertBefore(tag, bar.querySelector(':scope > .gs'));
  tag.style.cssText += ';position:fixed;top:8px;left:8px;z-index:999;pointer-events:none';
  document.body.append(tag);
});
