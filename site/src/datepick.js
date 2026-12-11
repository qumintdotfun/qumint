// Qumint date + time picker. Replaces the browser's own calendar (which can't be styled) for every
// <input type="datetime-local"> on the site. The input keeps its name and its value format
// ("YYYY-MM-DDTHH:MM", local time), so forms read it exactly as before.

const CSS = `
.dp{position:relative;display:inline-flex;align-items:center;gap:8px;max-width:100%}
.dp-btn{display:inline-flex;align-items:center;gap:10px;min-width:230px;padding:10px 14px;margin:0;font:inherit;font-size:14px;color:#E2E0F2;text-align:left;cursor:pointer;
  background:rgba(226,224,242,.05);border:1px solid rgba(226,224,242,.16);border-radius:10px;transition:border-color .15s,background .15s}
.dp-btn:hover,.dp-btn[aria-expanded=true]{border-color:#7FD8B4;background:rgba(127,216,180,.06)}
.dp-btn .dp-ic{width:16px;height:16px;flex:none;color:#7FD8B4}
.dp-btn .dp-ph{color:#A6A3C4}
.dp-pop{position:absolute;z-index:60;top:calc(100% + 8px);left:0;width:300px;padding:14px;border-radius:14px;color:#E2E0F2;
  background:linear-gradient(180deg,rgba(38,30,70,.98),rgba(24,19,46,.98));border:1px solid rgba(226,224,242,.14);
  box-shadow:0 18px 50px rgba(8,5,20,.6),0 0 0 1px rgba(165,143,224,.08),0 0 40px rgba(127,216,180,.06);backdrop-filter:blur(10px)}
.dp-pop[hidden]{display:none}
.dp-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
.dp-head b{font-size:14px;font-weight:600;letter-spacing:.02em}
.dp-nav{width:30px;height:30px;padding:0;margin:0;border-radius:8px;border:1px solid rgba(226,224,242,.12);background:transparent;color:#E2E0F2;cursor:pointer;font:inherit;font-size:15px;line-height:1}
.dp-nav:hover:not(:disabled){border-color:#7FD8B4;color:#7FD8B4}
.dp-nav:disabled{opacity:.3;cursor:default}
.dp-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px}
.dp-dow{font-size:10px;text-transform:lowercase;letter-spacing:.06em;color:#8D89B0;text-align:center;padding:2px 0 6px}
.dp-day{height:34px;padding:0;margin:0;border:0;border-radius:8px;background:transparent;color:#E2E0F2;font:inherit;font-size:13px;cursor:pointer}
.dp-day:hover:not(:disabled){background:rgba(165,143,224,.18)}
.dp-day.out{visibility:hidden}
.dp-day:disabled{color:#5E5A80;cursor:default}
.dp-day.today{box-shadow:inset 0 0 0 1px rgba(165,143,224,.7)}
.dp-day.on{background:#7FD8B4;color:#16122B;font-weight:700;box-shadow:0 0 14px rgba(127,216,180,.45)}
.dp-time{display:flex;align-items:center;gap:6px;margin-top:12px;padding-top:12px;border-top:1px solid rgba(226,224,242,.08)}
.dp-time .lab{flex:1;font-size:12px;color:#A6A3C4}
.dp-time select{width:auto;margin:0;padding:6px 8px;font:inherit;font-size:14px;color:#E2E0F2;background:rgba(226,224,242,.06);border:1px solid rgba(226,224,242,.14);border-radius:8px;cursor:pointer}
.dp-time select:focus{outline:none;border-color:#7FD8B4}
.dp-time option{background:#1E1838;color:#E2E0F2}
.dp-quick{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.dp-chip{padding:5px 10px;margin:0;font:inherit;font-size:12px;color:#CFCBEA;background:rgba(226,224,242,.05);border:1px solid rgba(226,224,242,.12);border-radius:99px;cursor:pointer}
.dp-chip:hover{border-color:#7FD8B4;color:#7FD8B4}
.dp-foot{display:flex;justify-content:space-between;align-items:center;margin-top:12px}
.dp-foot .dp-tz{font-size:11px;color:#8D89B0}
.dp-foot div{display:flex;gap:6px}
.dp-clear,.dp-done{padding:6px 12px;margin:0;font:inherit;font-size:12px;border-radius:8px;cursor:pointer}
.dp-clear{background:transparent;color:#A6A3C4;border:1px solid rgba(226,224,242,.12)}
.dp-done{background:#7FD8B4;color:#16122B;border:1px solid #7FD8B4;font-weight:700}
@media (max-width:420px){.dp-pop{position:fixed;left:50%;top:auto;bottom:16px;transform:translateX(-50%);width:calc(100vw - 24px)}}
`;

const pad = (n) => String(n).padStart(2, '0');
const toVal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fromVal = (v) => { const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(v || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null; };
const sameDay = (a, b) => a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ICON = '<svg class="dp-ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="3" width="12" height="11" rx="2"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"/></svg>';
const nice = (d) => d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const valueDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

let open = null; // the picker that is open now
function closeOpen() { if (open) { open.close(); open = null; } }
document.addEventListener('mousedown', (e) => { if (open && !open.root.contains(e.target)) closeOpen(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeOpen(); });

function enhance(input) {
  if (input.dataset.dp) return;
  input.dataset.dp = '1';
  const ph = input.getAttribute('placeholder') || 'pick a date and time';
  const root = document.createElement('span'); root.className = 'dp';
  root.innerHTML = `<button type="button" class="dp-btn" aria-haspopup="dialog" aria-expanded="false">${ICON}<span class="dp-txt"></span></button><div class="dp-pop" role="dialog" aria-label="pick a date and time" hidden></div>`;
  input.insertAdjacentElement('afterend', root);
  root.prepend(input);
  input.type = 'hidden';
  const btn = root.querySelector('.dp-btn'); const txt = root.querySelector('.dp-txt'); const pop = root.querySelector('.dp-pop');
  const paint = () => { const d = fromVal(valueDesc.get.call(input)); txt.innerHTML = d ? nice(d) : `<span class="dp-ph">${ph}</span>`; };
  // keep the label right when code sets input.value directly
  Object.defineProperty(input, 'value', { configurable: true, get() { return valueDesc.get.call(this); }, set(v) { valueDesc.set.call(this, v); paint(); } });
  let view = new Date(); view.setDate(1);
  let pick = null; // the draft while the popup is open

  const setValue = (d) => {
    input.value = d ? toVal(d) : '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const draw = () => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const first = new Date(view.getFullYear(), view.getMonth(), 1);
    const lead = (first.getDay() + 6) % 7; // weeks start on monday
    const days = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
    const atStart = view.getFullYear() === today.getFullYear() && view.getMonth() === today.getMonth();
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<button type="button" class="dp-day out" tabindex="-1" disabled></button>';
    for (let n = 1; n <= days; n++) {
      const d = new Date(view.getFullYear(), view.getMonth(), n);
      const cls = ['dp-day', sameDay(d, today) ? 'today' : '', sameDay(d, pick) ? 'on' : ''].join(' ');
      cells += `<button type="button" class="${cls}" data-day="${n}" ${d < today ? 'disabled' : ''}>${n}</button>`;
    }
    const h = pick ? pick.getHours() : 12; const m = pick ? pick.getMinutes() : 0;
    const hours = Array.from({ length: 24 }, (_, i) => `<option value="${i}" ${i === h ? 'selected' : ''}>${pad(i)}</option>`).join('');
    const mins = Array.from({ length: 12 }, (_, i) => i * 5);
    if (!mins.includes(m)) mins.push(m), mins.sort((a, b) => a - b);
    const minOpts = mins.map((i) => `<option value="${i}" ${i === m ? 'selected' : ''}>${pad(i)}</option>`).join('');
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';
    pop.innerHTML = `<div class="dp-head"><button type="button" class="dp-nav" data-nav="-1" aria-label="previous month" ${atStart ? 'disabled' : ''}>‹</button><b>${MONTHS[view.getMonth()]} ${view.getFullYear()}</b><button type="button" class="dp-nav" data-nav="1" aria-label="next month">›</button></div>
      <div class="dp-grid">${['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'].map((x) => `<span class="dp-dow">${x}</span>`).join('')}${cells}</div>
      <div class="dp-time"><span class="lab">time</span><select data-h aria-label="hour">${hours}</select><b>:</b><select data-m aria-label="minute">${minOpts}</select></div>
      <div class="dp-quick"><button type="button" class="dp-chip" data-q="15">in 15 min</button><button type="button" class="dp-chip" data-q="60">in 1 hour</button><button type="button" class="dp-chip" data-q="tom">tomorrow, same time</button></div>
      <div class="dp-foot"><span class="dp-tz">${tz.replace(/_/g, ' ')}</span><div><button type="button" class="dp-clear">clear</button><button type="button" class="dp-done">done</button></div></div>`;
  };
  const show = () => {
    closeOpen();
    pick = fromVal(input.value);
    view = new Date(pick || Date.now()); view.setDate(1);
    draw(); pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
    open = { root, close: () => { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); } };
  };
  btn.addEventListener('click', () => (pop.hidden ? show() : closeOpen()));
  pop.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.nav) { view.setMonth(view.getMonth() + Number(t.dataset.nav)); draw(); return; }
    if (t.dataset.day) {
      const base = pick || (() => { const d = new Date(Date.now() + 3600e3); d.setMinutes(0, 0, 0); return d; })();
      pick = new Date(view.getFullYear(), view.getMonth(), Number(t.dataset.day), base.getHours(), base.getMinutes());
      setValue(pick); draw(); return;
    }
    if (t.dataset.q) {
      const now = new Date();
      if (t.dataset.q === 'tom') { pick = new Date(pick || now); if (!fromVal(input.value)) pick.setMinutes(Math.ceil(pick.getMinutes() / 5) * 5, 0, 0); pick.setDate(now.getDate() + 1); pick.setMonth(now.getMonth()); pick.setFullYear(now.getFullYear()); }
      else { pick = new Date(now.getTime() + Number(t.dataset.q) * 60e3); pick.setSeconds(0, 0); pick.setMinutes(Math.ceil(pick.getMinutes() / 5) * 5); }
      view = new Date(pick); view.setDate(1); setValue(pick); draw(); return;
    }
    if (t.classList.contains('dp-clear')) { pick = null; setValue(null); closeOpen(); return; }
    if (t.classList.contains('dp-done')) closeOpen();
  });
  pop.addEventListener('change', (e) => {
    const s = e.target; if (s.tagName !== 'SELECT') return;
    if (!pick) { pick = new Date(); pick.setSeconds(0, 0); }
    if (s.dataset.h != null) pick.setHours(Number(s.value)); else pick.setMinutes(Number(s.value));
    setValue(pick);
  });
  paint();
}

let styled = false;
export function enhanceAll(scope = document) {
  if (!styled) { const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st); styled = true; }
  scope.querySelectorAll('input[type="datetime-local"]:not([data-dp])').forEach(enhance);
}
// pick up date inputs whenever a page renders
new MutationObserver(() => enhanceAll()).observe(document.documentElement, { childList: true, subtree: true });
