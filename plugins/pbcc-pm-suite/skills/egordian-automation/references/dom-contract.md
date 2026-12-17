# eGordian DOM contract — JavaScript entry method

Drive the page's own jQuery-UI controls from Claude in Chrome `javascript_tool`, not coordinate clicks. Coordinate batching works for ~6 lines, then the page scrolls after a save and every following keystroke lands on the wrong committed row (silently overwriting Category 1 / qty on an existing line). The JS method entered 292 <Job A> lines with zero failures and line totals matching the takeoff to the penny.

Page: `https://apps.egordian.com/proposal.aspx?tab=NNN` (Price Proposal Details). The local MCP opens estimates as `Estimate.aspx?tab=...`; same grid.

## Contract (verified on live proposals, 2026)

| Element | Selector / access |
|---|---|
| CSI search box | `#txtCSISearch` — jQuery-UI autocomplete: `$('#txtCSISearch').data('ui-autocomplete')` |
| Trigger search | set value via the native setter + dispatch `input`/`change`, then `ac.search(code)` |
| Results | `ul.ui-autocomplete:visible li`; each li's `$(li).data('ui-autocomplete-item')` holds the task |
| **Single-match guard** | exactly ONE li whose item data contains the code; 0 or 2+ → skip and log |
| Select | `ac.options.select.call(inp, $.Event('autocompleteselect'), {item: item})` |
| Draft edit row | `document.getElementById('btnResetLISearch').closest('tr')` — lives in **THEAD**, class `pssnewdtrow`, not tbody |
| Cell map (draft row) | 4 = Install Qty · 5 = Demo Qty · 8 = User Note · 9 = Category 1 · 10 = Category 2 · 11 = Save |
| Save | `$(row.cells[11]).find('span.sprite-Save').trigger('click')` |
| Grid | DataTables 1.11.3 server-side, `#DetailTable`, wrapper `#DetailTable_wrapper`, length select `select[name="DetailTable_length"]` |
| Verify | "Showing X to Y of N entries" count +1 and Grand Total delta = expected line total |

jQuery 3.6.0 is the page's own `jQuery`/`$`. Modifiers are **not** settable on the draft row — committed rows show "(0 out of N modifiers applied.)" and need a second pass.

## Step 0 — calibrate on the first line

Before queuing, run one line and confirm by screenshot that: the draft row filled the right cells, the Grand Total regex below reads the real Grand Total, and the count regex reads the grid info line. If either regex returns `NaN`, read `document.body.innerText` around "Grand Total" / "entries" and adjust the pattern. If a cell has no `input`/`textarea` until clicked, click the cell first in `put()`.

## Single-line entry function (install once per page load)

Re-install after any reload or ASP.NET postback.

```js
window.__egEnter = async function (it) {
  // it = {code, install_qty, demo_qty, user_note, category1, expected}
  const $ = window.jQuery;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const setVal = (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const count = () => {
    const src = document.getElementById('DetailTable_info') || document.body;
    const m = src.innerText.match(/of\s+([\d,]+)\s+entries/);
    return m ? Number(m[1].replace(/,/g, '')) : NaN;
  };
  const gt = () => {
    const m = document.body.innerText.match(/Grand Total[^$]*\$\s*([\d,]+\.\d{2})/);
    return m ? Number(m[1].replace(/,/g, '')) : NaN;
  };

  const before = { n: count(), gt: gt() };
  const inp = document.getElementById('txtCSISearch');
  const ac = $(inp).data('ui-autocomplete');
  setVal(inp, it.code);
  ac.search(it.code);

  let hits = [];
  for (let t = 0; t < 35; t++) {            // poll up to ~7 s
    await sleep(200);
    hits = $('ul.ui-autocomplete:visible li').toArray()
      .filter(li => JSON.stringify($(li).data('ui-autocomplete-item') || {}).includes(it.code));
    if (hits.length) break;
  }
  if (hits.length !== 1) {
    return { code: it.code, ok: false, reason: hits.length ? 'multiple matches' : 'no match' };
  }
  const item = $(hits[0]).data('ui-autocomplete-item');
  ac.options.select.call(inp, $.Event('autocompleteselect'), { item: item });
  await sleep(1500);

  const row = document.getElementById('btnResetLISearch').closest('tr');
  const put = (i, v) => {
    if (v === undefined || v === null || v === '') return true;   // 0 is written
    const el = row.cells[i] && row.cells[i].querySelector('input, textarea');
    if (!el) return false;
    setVal(el, String(v));
    return true;
  };
  if (!put(4, it.install_qty)) return { code: it.code, ok: false, reason: 'install qty cell not found' };
  put(5, it.demo_qty);
  put(8, it.user_note);
  put(9, it.category1);
  // cell 10 (Category 2) is left blank for Mike

  $(row.cells[11]).find('span.sprite-Save').trigger('click');
  for (let t = 0; t < 40; t++) {            // wait up to ~8 s for the commit
    await sleep(200);
    if (count() === before.n + 1) break;
  }
  await sleep(800);                          // let the Grand Total refresh
  const after = { n: count(), gt: gt() };
  const delta = Number((after.gt - before.gt).toFixed(2));
  const countOk = after.n === before.n + 1;
  const totalOk = it.expected == null || Math.abs(delta - it.expected) < 0.015;
  return {
    code: it.code, ok: countOk && totalOk, delta: delta, expected: it.expected, n: after.n,
    reason: countOk ? (totalOk ? '' : 'total mismatch') : 'not committed'
  };
};
'installed';
```

## Background queue (250+ lines without tool timeouts)

```js
window.__queue = [ /* {code, install_qty, demo_qty, user_note, category1, expected}, ... */ ];
window.__log = []; window.__stop = false; window.__done = false;
window.__run = async function () {
  while (window.__queue.length && !window.__stop) {
    const it = window.__queue.shift();
    let r;
    try { r = await window.__egEnter(it); }
    catch (e) { r = { code: it.code, ok: false, reason: 'error: ' + e.message }; }
    window.__log.push(r);
    // A committed line that doesn't tie means something landed wrong — stop and look.
    if (r.reason === 'total mismatch' || r.reason === 'not committed') window.__stop = true;
    await new Promise(res => setTimeout(res, 500));
  }
  window.__done = true;
};
window.__run(); 'started';
```

Poll with a tiny call (costs almost nothing):

```js
JSON.stringify({ left: __queue.length, done: __done, stopped: __stop,
  ok: __log.filter(r => r.ok).length, bad: __log.filter(r => !r.ok) })
```

Load the queue in chunks if the literal is very large. 'no match' and 'multiple matches' are skips — the queue keeps going and they go to the exception log. On a stop, screenshot, check the last committed row against the queue, fix, then set `__stop = false` and re-call `__run()`.

## Show all line items (past the 100-row cap)

The "Show N Line Items" dropdown offers only 25/50/75/100.

```js
const dt = jQuery('#DetailTable').DataTable();
dt.page.info().recordsTotal;        // real total, e.g. 448
dt.page.len(500).draw(false);       // any number above the total shows everything
```

- `dt.page.len(-1)` does **not** work — the server-side handler ignores `length=-1` and falls back to 100. Use an explicit large integer.
- `jQuery.fn.dataTable.tables({api:true})` returns empty on this page; reach the table via `jQuery('#DetailTable').DataTable()` or `jQuery.fn.dataTable.settings`.
- DOM row counts exceed line-item counts — each item can add a "(N out of M modifiers applied.)" child row.
- Optional: add matching options to `select[name="DetailTable_length"]` so the dropdown isn't lying.
- Client-side only; resets on any reload or postback. Writes nothing to the proposal.

For a JS read-back, inspect `dt.rows().data()[0]` once to learn the row shape, then map all rows. With the local MCP available, `egordian_get_estimate` is simpler.
