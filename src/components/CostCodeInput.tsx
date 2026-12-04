import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import {
  DISTRIBUTION_CODES,
  compareCostCodes,
  costCodeParts,
  costCodeTextScore,
  distributionName,
  formatCostCode,
  isStandardCostCode,
  normalizeCostCode,
  PBCC_CODES,
  parseCostCode,
  pbccCode,
  pbccCodeForText,
  searchPbccCodes,
  standardCostCode,
} from '../lib/costCodes';
import { cx } from './ui';

/**
 * Cost code picker. Search the company (PBCC) cost codes by number or name,
 * choose the distribution code, and get the standard spelling
 * "CODE-DIST Description". Codes already on this project's budget come first,
 * so commitments and change orders land on the right budget row.
 *
 * The value is plain text and only ever changes when the person types, picks
 * from the list or changes the distribution code: an older or one-off code
 * ("GC - Bond (1%)", "03 05 13 00-0016") is shown and saved exactly as it is.
 */

interface Option {
  key: string;
  value: string;
  section: 'tidy' | 'budget' | 'pbcc';
  head: string;
  name: string;
  hint: string;
}

const SECTION_LABEL: Record<Option['section'], string> = {
  tidy: 'Standard spelling',
  budget: "On this project's budget",
  pbcc: 'Company cost codes',
};

interface Placement {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

interface Props {
  id: string;
  value: string;
  onChange: (v: string) => void;
  /** Cost codes already used on this project's budget, offered first. */
  budgetCodes?: string[];
  /** The smaller version used inside table rows. */
  compact?: boolean;
  invalid?: boolean;
}

export function CostCodeInput({ id, value, onChange, budgetCodes, compact, invalid }: Props) {
  const listId = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** True once the person has typed since the list opened: only then does the text filter the list. */
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<Placement | null>(null);

  const parsed = parseCostCode(value);
  const onBudget = useMemo(() => [...new Set((budgetCodes ?? []).map((c) => c.trim()).filter(Boolean))].sort(compareCostCodes), [budgetCodes]);

  const options = useMemo<Option[]>(() => {
    const needle = typed ? value.trim() : '';
    const out: Option[] = [];
    const current = value.trim();
    if (current && parseCostCode(current) && !isStandardCostCode(current)) {
      const tidy = normalizeCostCode(current);
      out.push({ key: `tidy:${tidy}`, value: tidy, section: 'tidy', ...costCodeParts(tidy), hint: 'Use this' });
    }
    const used = new Set<string>();
    // Codes on the budget that match the search, best match first (a tie keeps company order).
    const budgetHits = onBudget
      .map((code, i) => ({ code, i, score: needle ? costCodeTextScore(code, needle) : 0 }))
      .filter((x): x is { code: string; i: number; score: number } => x.score !== null)
      .sort((a, b) => a.score - b.score || a.i - b.i);
    for (const { code } of budgetHits) {
      used.add(code);
      out.push({ key: `budget:${code}`, value: code, section: 'budget', ...costCodeParts(code), hint: 'On budget' });
    }
    for (const c of searchPbccCodes(needle)) {
      const std = standardCostCode(c);
      if (used.has(std)) continue;
      out.push({ key: `pbcc:${c.code}`, value: std, section: 'pbcc', head: `${c.code}-${c.dist}`, name: c.name, hint: distributionName(c.dist) });
    }
    return out;
  }, [value, typed, onBudget]);

  // Once the person is typing, the best match is highlighted, so Enter takes it.
  const highlighted = active >= 0 && active < options.length ? active : typed && options.length ? 0 : -1;

  // Text left in the box that is not a company cost code is kept exactly as typed. When it looks like
  // one ("roof", "142 Soil & Concrete Tests"), say so under the box and offer the company spelling.
  const suggestion = useMemo(() => {
    const current = value.trim();
    if (!current || onBudget.includes(current)) return null;
    if (parseCostCode(current)) return isStandardCostCode(current) ? null : { kind: 'spelling' as const, value: normalizeCostCode(current) };
    const named = pbccCodeForText(current);
    const hits = named ? [named] : searchPbccCodes(current);
    return hits.length && hits.length < PBCC_CODES.length ? { kind: 'custom' as const, value: standardCostCode(hits[0]!) } : null;
  }, [value, onBudget]);

  /* ----- where the list goes: under the box, or above it when there is no room ----- */
  const reposition = useCallback(() => {
    const el = anchor.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // On a phone the distribution code sits under the search box; the list opens against the box itself.
    const field = input.current?.getBoundingClientRect() ?? r;
    const vv = window.visualViewport;
    const viewW = vv?.width ?? window.innerWidth;
    const viewH = vv?.height ?? window.innerHeight;
    const width = Math.min(Math.max(r.width, 320), viewW - 16);
    const left = Math.max(8, Math.min(r.left, viewW - width - 8));
    const below = viewH - field.bottom - 12;
    const above = field.top - 12;
    if (below < 200 && above > below) setPlace({ left, width, bottom: window.innerHeight - field.top + 4, maxHeight: Math.max(120, Math.min(340, above)) });
    else setPlace({ left, width, top: field.bottom + 4, maxHeight: Math.max(120, Math.min(340, below)) });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    // Capture scrolling anywhere (the page, a table, a dialog) so the list follows the box.
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    window.visualViewport?.addEventListener('resize', reposition);
    return () => {
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      window.visualViewport?.removeEventListener('resize', reposition);
    };
  }, [open, reposition]);

  useEffect(() => {
    if (open && highlighted >= 0) list.current?.querySelector(`[data-index="${highlighted}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, highlighted]);

  const skipFocus = useRef(false);
  const show = () => {
    if (skipFocus.current) {
      skipFocus.current = false;
      return;
    }
    if (open) return;
    setTyped(false);
    setActive(-1);
    setOpen(true);
  };
  const hide = () => {
    setOpen(false);
    setActive(-1);
  };
  const choose = (o: Option) => {
    onChange(o.value);
    hide();
    if (document.activeElement !== input.current) {
      // Put the cursor back in the box without that reopening the list.
      skipFocus.current = true;
      input.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        show();
        return;
      }
      if (!options.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(highlighted < 0 ? (step > 0 ? 0 : options.length - 1) : (highlighted + step + options.length) % options.length);
    } else if (e.key === 'Enter' && open) {
      // With the list open, Enter only ever deals with the list: it never saves the form behind it.
      e.preventDefault();
      if (highlighted >= 0 && options[highlighted]) choose(options[highlighted]);
      else hide();
    } else if (e.key === 'Escape' && open) {
      // Close the list only, not the dialog the field may be sitting in.
      e.preventDefault();
      e.stopPropagation();
      hide();
    }
  };

  const setDist = (dist: string) => {
    if (!parsed) return;
    onChange(formatCostCode(parsed.code, dist, parsed.name || pbccCode(parsed.code)?.name || ''));
  };

  const distLabel = 'Distribution code';
  // While a search is still finding codes the text is not a cost code yet, so it is not called "kept as typed".
  const searching = open && typed && options.some((o) => o.section !== 'tidy');
  const distOptions = (
    <>
      {!parsed?.dist && <option value="">{compact ? '—' : parsed ? 'Distribution code…' : value.trim() && !searching ? 'Kept as typed' : 'Distribution code'}</option>}
      {DISTRIBUTION_CODES.map((d) => (
        <option key={d.code} value={d.code}>
          {d.code} {d.name}
        </option>
      ))}
    </>
  );

  let lastSection: Option['section'] | '' = '';

  const noteId = `${listId}-note`;

  return (
    <div>
      <div ref={anchor} className={cx('flex', compact ? 'gap-1' : 'flex-col gap-2 sm:flex-row')}>
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && highlighted >= 0 ? `${listId}-${highlighted}` : undefined}
          aria-describedby={!open && suggestion ? noteId : undefined}
          aria-invalid={invalid || undefined}
          autoComplete="off"
          spellCheck={false}
          className={cx('input min-w-0 flex-1', compact && 'input-sm')}
          value={value}
          // In a table row the box is narrow, so the whole cost code is also there on hover.
          title={compact && value ? value : undefined}
          placeholder={compact ? 'Number or name' : 'Search by number or name, e.g. 7500 or roofing'}
          onChange={(e) => {
            onChange(e.target.value);
            setTyped(true);
            setActive(-1);
            setOpen(true);
          }}
          onFocus={show}
          onMouseDown={show}
          onKeyDown={onKeyDown}
          onBlur={(e) => {
            if (!list.current?.contains(e.relatedTarget as Node | null)) hide();
          }}
        />

        {compact ? (
          <span className="relative shrink-0">
            <select
              className="peer absolute inset-0 z-[1] h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
              aria-label={distLabel}
              title={parsed?.dist ? `${parsed.dist} ${distributionName(parsed.dist)}` : distLabel}
              value={parsed?.dist ?? ''}
              disabled={!parsed}
              onChange={(e) => setDist(e.target.value)}
            >
              {distOptions}
            </select>
            <span
              aria-hidden
              className={cx(
                'input input-sm flex h-full w-[3.5rem] items-center justify-between gap-0.5 px-2! tnum peer-focus-visible:border-brand peer-focus-visible:shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-brand)_22%,transparent)]',
                !parsed && 'text-muted opacity-60',
              )}
            >
              {parsed?.dist || '—'}
              <ChevronDown size={13} className="shrink-0 text-muted" />
            </span>
          </span>
        ) : (
          <select className="input sm:w-[15.5rem] sm:shrink-0" aria-label={distLabel} value={parsed?.dist ?? ''} disabled={!parsed} onChange={(e) => setDist(e.target.value)}>
            {distOptions}
          </select>
        )}
      </div>

      {!open && suggestion && (
        <p id={noteId} className={cx('mt-1 leading-snug text-ink-2', compact ? 'text-[12px]' : 'text-[13px]')} data-cost-code-note={suggestion.kind}>
          {suggestion.kind === 'custom' ? 'Not a company cost code, so it is kept as typed.' : 'Kept as typed. The company list writes it differently.'}{' '}
          <button
            type="button"
            className="focus-ring -my-1 rounded py-1 font-semibold text-brand hover:underline"
            onClick={() => {
              onChange(suggestion.value);
              skipFocus.current = true;
              input.current?.focus();
            }}
          >
            Use {suggestion.value}
          </button>
        </p>
      )}
      {open &&
        place &&
        createPortal(
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label="Cost codes"
            className="no-print fixed z-[70] overflow-y-auto overscroll-contain rounded-md border border-line-strong bg-surface py-1 shadow-xl"
            style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }}
            // Keep the typing cursor in the box while the list is clicked or scrolled.
            onMouseDown={(e) => e.preventDefault()}
          >
            {options.map((o, i) => {
              const heading = o.section !== lastSection ? SECTION_LABEL[o.section] : '';
              lastSection = o.section;
              const isCurrent = o.value === value.trim();
              return (
                <div key={o.key} role="presentation">
                  {heading && (
                    <div className={cx('px-3 pt-2 pb-1 text-[12px] font-semibold text-muted', i > 0 && 'mt-1 border-t border-line')} role="presentation">
                      {heading}
                    </div>
                  )}
                  <div
                    id={`${listId}-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={i === highlighted}
                    className={cx('flex cursor-pointer items-baseline gap-2.5 px-3 py-2 text-[14px] leading-snug', i === highlighted ? 'bg-brand-soft' : 'hover:bg-surface-2')}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(o)}
                  >
                    {o.head && <span className="w-[4.6rem] shrink-0 font-semibold tnum">{o.head}</span>}
                    <span className="min-w-0 flex-1">{o.name}</span>
                    <span className="flex shrink-0 items-center gap-1 text-[12.5px] text-muted">
                      {isCurrent && <Check size={13} className="text-ok" aria-label="Current value" />}
                      {o.hint}
                    </span>
                  </div>
                </div>
              );
            })}
            {typed && value.trim() && !options.some((o) => o.section !== 'tidy') && (
              <div className="px-3 py-2.5 text-[13.5px] text-ink-2">
                Not one of the company cost codes. <span className="font-semibold text-ink">{value.trim()}</span> will be kept exactly as typed.
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
