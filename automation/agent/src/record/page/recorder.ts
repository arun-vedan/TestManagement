// The in-page half of the recorder (RC-02, RC-03). Injected into every page
// and frame with addInitScript, so it must be self-contained: no imports, no
// references to anything outside this function. It reports what the tester
// does through window.__srckubeRecord(event), by value, keeps the touched
// element in window.__srckubeEls for the agent to verify locators against,
// and draws the toolbar in an open shadow root.
//
// A typed password never leaves the page: a sensitive fill carries no value.

/* eslint-disable @typescript-eslint/no-explicit-any */
export function installRecorder(): void {
  const w = window as any;
  if (w.__srckubeRecorderInstalled) return;
  w.__srckubeRecorderInstalled = true;

  const inFrame = window.top !== window.self;
  // Touched elements wait here for the agent, which fetches them by number to
  // verify locators. The event itself goes by value, so a page that navigates
  // away straight after the action never loses it.
  const registry: Record<number, Element> = (w.__srckubeEls = {});
  // Element numbers restart in every document: the agent looks an element up
  // only in the document (and frame) that sent the event.
  const docId = (w.__srckubeDoc = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  let seq = 0;
  const send = (el: Element | null, event: Record<string, unknown>) => {
    if (el) {
      seq += 1;
      registry[seq] = el;
      delete registry[seq - 100];
      event.ref = seq;
      event.doc = docId;
      event.url = location.href;
      event.unique = uniqueness(el, event.desc as Record<string, string | undefined>);
    }
    if (typeof w.__srckubeRecord === 'function') w.__srckubeRecord(event).catch(() => undefined);
  };

  // ---- describing an element -------------------------------------------
  const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
  // The text a person reads, as Playwright counts it: text nodes of visible
  // descendants, without CSS text-transform (which innerText would apply).
  function visibleText(el: Element): string {
    let out = '';
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === 3) out += node.textContent;
      else if (node.nodeType === 1) {
        const child = node as Element;
        if (child.getAttribute('aria-hidden') === 'true' || ['SCRIPT', 'STYLE', 'TEMPLATE'].includes(child.tagName)) continue;
        const style = getComputedStyle(child);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        out += ` ${visibleText(child)} `;
      }
    }
    return norm(out);
  }
  const cap = (s: string) => (s.length > 80 ? s.slice(0, 80) : s);
  const TEXT_TYPES = ['text', 'email', 'search', 'tel', 'url', 'number', 'password', ''];

  const isTextField = (el: Element) =>
    el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TEXT_TYPES.includes(((el as HTMLInputElement).getAttribute('type') || '').toLowerCase()));

  // Once a password field, always a secret: a show-password toggle turns the
  // field into type=text, and what is typed after that is still the password.
  const everSensitive = new WeakSet<Element>();
  const isSensitive = (el: Element) => {
    const input = el as HTMLInputElement;
    const ac = (input.getAttribute('autocomplete') || '').toLowerCase();
    if ((el.tagName === 'INPUT' && input.type === 'password') || ac === 'current-password' || ac === 'new-password') everSensitive.add(el);
    return everSensitive.has(el);
  };

  function implicitRole(el: Element): string | undefined {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.split(' ')[0];
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'button') return 'button';
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'input') {
      if (['submit', 'button', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (['text', 'email', 'tel', 'url', ''].includes(type)) return 'textbox';
      if (type === 'search') return 'searchbox';
      if (type === 'number') return 'spinbutton';
      return undefined; // password has no ARIA role
    }
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return (el as HTMLSelectElement).multiple || (el as HTMLSelectElement).size > 1 ? 'listbox' : 'combobox';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'img' && el.getAttribute('alt')) return 'img';
    return undefined;
  }

  function labelText(el: Element): string | undefined {
    const field = el as HTMLInputElement;
    if (field.labels && field.labels.length > 0) {
      const own = norm(field.labels[0].textContent);
      if (own) return cap(own);
    }
    const aria = norm(el.getAttribute('aria-label'));
    return aria ? cap(aria) : undefined;
  }

  function accessibleName(el: Element): string | undefined {
    const ids = el.getAttribute('aria-labelledby');
    if (ids) {
      const text = norm(ids.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' '));
      if (text) return cap(text);
    }
    const aria = norm(el.getAttribute('aria-label'));
    if (aria) return cap(aria);
    const tag = el.tagName.toLowerCase();
    if (['input', 'select', 'textarea'].includes(tag)) {
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (tag === 'input' && ['submit', 'button', 'reset'].includes(type)) return cap(norm((el as HTMLInputElement).value)) || undefined;
      const label = labelText(el);
      if (label) return label;
      const title = norm(el.getAttribute('title'));
      if (title) return cap(title);
      const ph = norm(el.getAttribute('placeholder'));
      return ph ? cap(ph) : undefined;
    }
    if (tag === 'img') return cap(norm(el.getAttribute('alt'))) || undefined;
    const text = visibleText(el);
    if (text) return cap(text);
    const title = norm(el.getAttribute('title'));
    return title ? cap(title) : undefined;
  }

  const stableId = (id: string) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(id) && !/\d{3,}/.test(id);

  function cssPath(el: Element): string {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node !== el && node.id && stableId(node.id)) {
        parts.unshift(`#${node.id}`);
        break;
      }
      const tag = node.tagName.toLowerCase();
      const parent: Element | null = node.parentElement;
      if (!parent) {
        parts.unshift(tag);
        break;
      }
      const same = Array.from(parent.children).filter((c) => c.tagName === node!.tagName);
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
      if (tag === 'body') break;
      node = parent;
    }
    return parts.join(' > ');
  }

  function xpath(el: Element): string {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node.nodeType === 1) {
      const tag = node.tagName.toLowerCase();
      const parent: Element | null = node.parentElement;
      if (!parent) {
        parts.unshift(tag);
        break;
      }
      const same = Array.from(parent.children).filter((c) => c.tagName === node!.tagName);
      parts.unshift(`${tag}[${same.indexOf(node) + 1}]`);
      node = parent;
    }
    return `/${parts.join('/')}`;
  }

  function describe(el: Element): Record<string, unknown> {
    const tag = el.tagName.toLowerCase();
    const isField = ['input', 'select', 'textarea'].includes(tag);
    const text = isField ? '' : visibleText(el);
    return {
      tag,
      type: el.getAttribute('type') || undefined,
      role: implicitRole(el),
      name: accessibleName(el),
      testId: el.getAttribute('data-testid') || undefined,
      label: isField ? labelText(el) : undefined,
      text: text && text.length < 50 ? text : undefined,
      id: el.id || undefined,
      placeholder: el.getAttribute('placeholder') || undefined,
      cssPath: cssPath(el),
      xpath: xpath(el)
    };
  }

  // Which locator kinds pick out exactly this element on the page as it is
  // now. Used only when the page has gone before the agent could check with
  // Playwright itself (a click that submits a form, say).
  function uniqueness(el: Element, d: Record<string, string | undefined>): Record<string, boolean> {
    const all = Array.from(document.querySelectorAll('*')).filter((x) => !(host && host.contains(x)));
    const only = (list: Element[]) => list.length === 1 && list[0] === el;
    const byCss = (sel: string) => {
      try {
        return only(Array.from(document.querySelectorAll(sel)));
      } catch {
        return false;
      }
    };
    const byXpath = (path: string) => {
      const r = document.evaluate(path, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      return r.snapshotLength === 1 && r.snapshotItem(0) === el;
    };
    const ownText = (x: Element) => visibleText(x);
    return {
      role: !!(d.role && d.name) && only(all.filter((x) => implicitRole(x) === d.role).filter((x) => accessibleName(x) === d.name)),
      testId: !!d.testId && byCss(`[data-testid="${CSS_ESCAPE(d.testId)}"]`),
      label: !!d.label && only(all.filter((x) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(x.tagName) && labelText(x) === d.label)),
      text: !!d.text && only(all.filter((x) => (x.textContent || '').includes(d.text as string)).filter((x) => ownText(x) === d.text && !Array.from(x.children).some((c) => ownText(c) === d.text))),
      id: !!d.id && byCss(`#${CSS_ESCAPE(d.id)}`),
      cssPath: byCss(d.cssPath || ''),
      xpath: byXpath(d.xpath || '')
    };
  }
  const CSS_ESCAPE = (v: string) => ((window as any).CSS && (window as any).CSS.escape ? (window as any).CSS.escape(v) : v.replace(/["\\]/g, '\\$&'));

  // ---- toolbar ----------------------------------------------------------
  let host: HTMLElement | null = null;
  let root: ShadowRoot | null = null;
  let mode: 'record' | 'pick' | 'assert' | 'data' = 'record';
  let picked: Element | null = null;
  let state = { testCaseId: '', steps: 0, paused: false, note: '' };
  const fromToolbar = (e: Event) => host !== null && e.composedPath().includes(host);

  const CSS = `
    :host { all: initial; position: fixed; top: 8px; right: 8px; z-index: 2147483647; }
    .bar { font: 13px/1.3 system-ui, sans-serif; background: #1d2330; color: #fff; border-radius: 8px;
           padding: 8px 10px; box-shadow: 0 4px 16px rgba(0,0,0,.3); max-width: 340px; }
    .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
    button { font: inherit; border: 0; border-radius: 5px; padding: 4px 8px; cursor: pointer; background: #3b4458; color: #fff; }
    button.stop { background: #c0392b; }
    input { font: inherit; padding: 3px 5px; border-radius: 4px; border: 1px solid #667; min-width: 0; flex: 1; }
    .dot { color: #ff5c5c; } .paused .dot { color: #aaa; } .note { color: #f5c26b; font-size: 12px; }
    .hl { position: fixed; pointer-events: none; outline: 2px solid #ff5c5c; background: rgba(255,92,92,.12); display: none; }`;

  function render() {
    if (!root) return;
    const label = state.paused ? 'Paused' : `Recording ${state.testCaseId} · ${state.steps} steps`;
    let body = `<div class="bar ${state.paused ? 'paused' : ''}"><div><span class="dot">●</span> <span data-field="status">${label}</span></div>`;
    if (mode === 'record') {
      body += `<div class="row"><button data-action="assert">Assert</button><button data-action="pause">${state.paused ? 'Resume' : 'Pause'}</button>
        <button data-action="data">Data</button><button data-action="secret">Secret</button><button class="stop" data-action="stop">Stop</button></div>`;
    } else if (mode === 'pick') {
      body += `<div class="row">Click the element to check <button data-action="cancel">Cancel</button></div>`;
    } else if (mode === 'assert') {
      body += `<div class="row"><button data-action="visible">Is visible</button></div>
        <div class="row"><input data-field="contains"><button data-action="contains">Contains</button><button data-action="cancel">Cancel</button></div>`;
    } else {
      body += `<div class="row"><input data-field="column" placeholder="column name"><button data-action="ok">OK</button><button data-action="cancel">Cancel</button></div>`;
    }
    if (state.note) body += `<div class="note">${state.note.replace(/[<&]/g, '')}</div>`;
    body += `</div><div class="hl"></div>`;
    root.innerHTML = `<style>${CSS}</style>${body}`;
    if (mode === 'assert' && picked) {
      const input = root.querySelector('[data-field=contains]') as HTMLInputElement;
      input.value = norm((picked as HTMLElement).innerText || picked.textContent).slice(0, 200);
    }
  }

  function onToolbarClick(e: Event) {
    const target = (e.target as Element).closest('[data-action]');
    if (!target) return;
    const action = target.getAttribute('data-action');
    const field = (name: string) => (root!.querySelector(`[data-field=${name}]`) as HTMLInputElement | null)?.value ?? '';
    flush();
    switch (action) {
      case 'assert':
        mode = 'pick';
        break;
      case 'cancel':
        mode = 'record';
        picked = null;
        break;
      case 'visible':
        send(picked, { kind: 'assert', desc: describe(picked!), visible: true });
        mode = 'record';
        picked = null;
        break;
      case 'contains':
        send(picked, { kind: 'assert', desc: describe(picked!), contains: field('contains') });
        mode = 'record';
        picked = null;
        break;
      case 'pause':
        send(null, { kind: state.paused ? 'resume' : 'pause' });
        break;
      case 'data':
        mode = 'data';
        break;
      case 'ok':
        send(null, { kind: 'data', column: field('column') });
        mode = 'record';
        break;
      case 'secret':
        send(null, { kind: 'secret' });
        break;
      case 'stop':
        send(null, { kind: 'stop' });
        break;
    }
    render();
  }

  function mountToolbar() {
    if (inFrame || host || !document.body) return;
    host = document.createElement('div');
    host.id = 'srckube-recorder';
    root = host.attachShadow({ mode: 'open' });
    root.addEventListener('click', onToolbarClick);
    document.documentElement.appendChild(host);
    render();
  }

  w.__srckubeToolbar = (next: typeof state) => {
    state = { ...state, ...next };
    mountToolbar();
    if (mode === 'record' || mode === 'pick') render();
    else {
      const status = root?.querySelector('[data-field=status]');
      if (status) status.textContent = state.paused ? 'Paused' : `Recording ${state.testCaseId} · ${state.steps} steps`;
    }
  };

  function highlight(el: Element | null) {
    const hl = root?.querySelector('.hl') as HTMLElement | null;
    if (!hl) return;
    if (!el) {
      hl.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    Object.assign(hl.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  // ---- capture ------------------------------------------------------------
  // A typed field is sent when typing pauses, and always before any other
  // action, so steps keep the tester's order even when no blur happened.
  let dirty: Element | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function sendFill(el: Element) {
    if (isSensitive(el)) send(el, { kind: 'fill', desc: describe(el), sensitive: true });
    else send(el, { kind: 'fill', desc: describe(el), value: (el as HTMLInputElement).value, sensitive: false });
  }
  function flush() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (dirty) {
      const el = dirty;
      dirty = null;
      sendFill(el);
    }
  }

  const INTERACTIVE = 'button, a[href], [role=button], [role=link], [role=checkbox], [role=radio], [role=tab], [role=menuitem], [role=option], [role=switch], input[type=checkbox], input[type=radio], input[type=submit], input[type=button], input[type=reset], input[type=image], summary';

  const unsupported = (what: string) => send(null, { kind: 'unsupported', what });

  const block = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };

  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
    window.addEventListener(type, (e) => {
      if (mode === 'pick' && !fromToolbar(e)) block(e);
    }, true);
  }
  window.addEventListener('mousemove', (e) => {
    if (mode !== 'pick' || fromToolbar(e)) return;
    highlight(e.target as Element);
  }, true);

  // Enter on a form field or a button makes the browser fire a click of its
  // own (implicit submission, activation): the recorded press already is it.
  let lastEnterAt = -1;
  window.addEventListener('click', (e) => {
    if (fromToolbar(e)) return;
    const target = e.target as Element;
    if (mode === 'record' && (e as MouseEvent).detail === 0 && performance.now() - lastEnterAt < 100) return;
    if (mode === 'pick') {
      block(e);
      picked = target;
      highlight(null);
      mode = 'assert';
      render();
      return;
    }
    if (mode !== 'record') return;
    if (inFrame) {
      unsupported('action inside a frame');
      return;
    }
    if (target.closest('input, textarea, select, option')) {
      const field = target.closest('input, textarea, select, option') as HTMLInputElement;
      const t = (field.getAttribute('type') || '').toLowerCase();
      if (!(field.tagName === 'INPUT' && ['checkbox', 'radio', 'submit', 'button', 'reset', 'image'].includes(t))) return;
    }
    const label = target.closest('label') as HTMLLabelElement | null;
    // A click on a label is passed on to its control as a click of its own.
    if (label && label.control && !target.closest(INTERACTIVE)) return;
    const el = target.closest(INTERACTIVE) || target;
    const link = el.closest('a[target=_blank]');
    flush();
    if (link) {
      unsupported('new tab or window');
      return;
    }
    send(el, { kind: 'click', desc: describe(el) });
  }, true);

  const UNSUPPORTED_INPUTS: Record<string, string> = {
    date: 'date field', time: 'date field', 'datetime-local': 'date field', month: 'date field', week: 'date field',
    color: 'colour picker', range: 'slider'
  };
  const noted = new WeakSet<Element>();
  const noteOnce = (el: Element, what: string) => {
    if (noted.has(el)) return;
    noted.add(el);
    unsupported(what);
  };

  document.addEventListener('input', (e) => {
    const el = e.target as Element;
    if (fromToolbar(e) || inFrame || mode !== 'record') return;
    const type = ((el as HTMLInputElement).getAttribute?.('type') || '').toLowerCase();
    if (el.tagName === 'INPUT' && UNSUPPORTED_INPUTS[type]) return noteOnce(el, UNSUPPORTED_INPUTS[type]);
    if ((el as HTMLElement).isContentEditable) return noteOnce((el as HTMLElement).closest('[contenteditable]') || el, 'rich-text editor');
    if (!isTextField(el)) return;
    isSensitive(el);
    if (dirty && dirty !== el) flush();
    dirty = el;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, 250);
  }, true);

  document.addEventListener('change', (e) => {
    const el = e.target as Element;
    if (fromToolbar(e)) return;
    if (inFrame) {
      unsupported('action inside a frame');
      return;
    }
    if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'file') {
      unsupported('file upload');
      return;
    }
    if (el.tagName === 'SELECT') {
      flush();
      const select = el as HTMLSelectElement;
      const option = select.selectedOptions[0];
      send(el, { kind: 'select', desc: describe(el), option: norm(option ? option.label || option.textContent : '') });
      return;
    }
    if (isTextField(el) && dirty === el) flush();
  }, true);

  document.addEventListener('focusin', (e) => {
    if (isTextField(e.target as Element)) isSensitive(e.target as Element);
  }, true);

  document.addEventListener('keydown', (e) => {
    const el = e.target as Element;
    if (fromToolbar(e) || mode !== 'record' || inFrame) return;
    const key = e.key;
    if (key !== 'Enter' && key !== 'Escape' && key !== 'Tab') return;
    // Tab between text fields only moves focus: not worth a step of its own.
    if (key === 'Tab' && isTextField(el)) {
      flush();
      return;
    }
    flush();
    if (el === document.body || el === document.documentElement) return;
    if (key === 'Enter') lastEnterAt = performance.now();
    send(el, { kind: 'press', desc: describe(el), key });
  }, true);

  window.addEventListener('pagehide', flush, true);
  // RC-05: drops a typed field not yet sent, so what a replay typed before
  // recording started is never sent as the tester's own step.
  (window as any).__srckubeDiscard = () => { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (timer) clearTimeout(timer);
    timer = undefined;
    dirty = null;
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountToolbar);
  else mountToolbar();
}
