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
