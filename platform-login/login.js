// The sign-in page of the justice platform: a mobile number, then the code that arrives on WhatsApp.
(function () {
  const $ = (id) => document.getElementById(id);
  const error = $('error');
  let phone = '';
  let timer;

  // ٠١٢ and ۰۱۲ from an Arabic or Persian keyboard.
  const digits = (text) => text.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15));

  async function post(path, body) {
    let res;
    try {
      res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new Error('تعذر الاتصال. تأكد من الإنترنت وحاول مرة أخرى.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'حدث خطأ. حاول مرة أخرى.'), { wait: data.wait });
    return data;
  }

  /** Counts down to when another code may be asked for. */
  function countdown(seconds) {
    clearInterval(timer);
    const until = Date.now() + seconds * 1000;
    const again = $('again');
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      again.disabled = left > 0;
      again.textContent = left > 0 ? `إعادة الإرسال بعد ${left} ثانية` : 'إعادة الإرسال';
      if (left <= 0) clearInterval(timer);
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  async function during(button, work) {
    error.textContent = '';
    button.disabled = true;
    try {
      await work();
    } catch (e) {
      error.textContent = e.message;
      if (e.wait && button.id === 'again') return countdown(e.wait);
    }
    if (button.id !== 'again') button.disabled = false;
  }

  async function send() {
    const answer = await post('auth/start', { phone });
    $('sent').textContent = answer.message;
    $('phoneForm').hidden = true;
    $('codeForm').hidden = false;
    $('code').value = '';
    $('code').focus();
    countdown(answer.wait);
  }

  $('phoneForm').addEventListener('submit', (e) => {
    e.preventDefault();
    phone = digits($('phone').value);
    void during($('send'), send);
  });
  $('again').addEventListener('click', () => {
    void during($('again'), async () => {
      try {
        await send();
      } catch (e) {
        if (!e.wait) countdown(5);
        throw e;
      }
    });
  });
  $('codeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    void during($('enter'), async () => {
      await post('auth/verify', { phone, code: digits($('code').value).replace(/\D/g, '') });
      location.reload();
    });
  });
  $('change').addEventListener('click', () => {
    error.textContent = '';
    $('codeForm').hidden = true;
    $('phoneForm').hidden = false;
    $('phone').focus();
  });

  // Coming from a link on another site, the browser holds the cookie back on that first request: signed in already, so open the platform.
  fetch('auth/me').then((r) => r.json()).then((me) => me.signedIn && location.reload()).catch(() => {});
})();
