import { describe, expect, it, vi } from 'vitest';
import { visibleText } from './hidden-html';

describe('visibleText (B-03)', () => {
  it('keeps what a person reads', () => {
    expect(visibleText('<p>Hello &amp; welcome</p><p>Second <b>line</b></p>')).toBe('Hello & welcome\n\nSecond line');
  });

  it.each([
    ['display:none', '<div style="display:none">SECRET</div>'],
    ['visibility:hidden', '<span style="visibility: hidden">SECRET</span>'],
    ['font-size:0', '<div style="font-size:0px">SECRET</div>'],
    ['opacity:0', '<div style="opacity:0">SECRET</div>'],
    ['zero height, overflow hidden', '<div style="height:0;overflow:hidden">SECRET</div>'],
    ['white on white', '<div style="color:#fff">SECRET</div>'],
    ['white on white, rgb', '<font color="white">SECRET</font>'],
    ['hidden attribute', '<p hidden>SECRET</p>'],
    ['aria-hidden', '<p aria-hidden="true">SECRET</p>'],
    ['comment', '<!-- SECRET -->'],
    ['script', '<script>SECRET</script>'],
    ['style element', '<style>SECRET{}</style>'],
    ['head', '<head><title>SECRET</title></head>'],
    ['nested inside hidden', '<div style="display:none"><p><b>SECRET</b></p></div>'],
    ['off-screen', '<div style="position:absolute;left:-9999px">SECRET</div>'],
  ])('drops text hidden with %s', (_name, hidden) => {
    const out = visibleText(`<p>Your statement is ready.</p>${hidden}<p>Thanks</p>`);
    expect(out).not.toContain('SECRET');
    expect(out).toContain('Your statement is ready.');
    expect(out).toContain('Thanks');
  });

  it('keeps white text on a dark background and text after a hidden block closes', () => {
    expect(visibleText('<td style="background-color:#003366"><span style="color:#fff">Pay now</span></td>')).toBe('Pay now');
    expect(visibleText('<div style="display:none">x</div>after')).toBe('after');
  });
});

describe('visibleText: parsing a hostile body stays cheap', () => {
  it('does not re-lower-case the whole document once per skipped tag (event-loop DoS)', () => {
    // A mailbox-sized body that is almost all skipped <style> tags — the worst case for the old code,
    // which lower-cased the entire string again on every opening skipped tag.
    const html = '<p>hello</p>' + '<style></style>'.repeat(4000) + '<p>bye</p>';
    const orig = String.prototype.toLowerCase;
    let chars = 0;
    const spy = vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (this: string) {
      chars += this.length;
      return orig.call(this);
    });
    const out = visibleText(html);
    spy.mockRestore();
    expect(out).toBe('hello\n\nbye'); // behaviour unchanged
    // One full-document lower-case plus short per-tag names — never ~tags × document length.
    expect(chars).toBeLessThan(html.length * 3);
  });
});

describe('visibleText: more ways to hide text (retest finding)', () => {
  it('drops text clipped to nothing and the body of a collapsed <details>', () => {
    expect(visibleText('<p>seen</p><span style="clip:rect(0,0,0,0);position:absolute">secret one</span>')).not.toContain('secret');
    expect(visibleText('<p>seen</p><span style="clip: rect(0px, 0px, 0px, 0px)">secret two</span>')).not.toContain('secret');
    expect(visibleText('<p>seen</p><div style="clip-path:inset(100%)">secret three</div>')).not.toContain('secret');
    expect(visibleText('<p>seen</p><details><summary>more</summary>secret four</details>')).not.toContain('secret');
    expect(visibleText('<p>seen</p><details open><summary>more</summary>shown text</details>')).toContain('shown text');
    expect(visibleText('<p>seen</p><span style="clip:rect(0,0,0,0)">secret</span>')).toContain('seen');
  });
});
