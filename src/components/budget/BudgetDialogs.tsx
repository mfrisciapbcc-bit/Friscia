import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Company } from '../../lib/types';
import { fmtMoney, todayISO } from '../../lib/format';
import { Button, Modal } from '../ui';
import { roundPercent, type BudgetRow } from './compute';

/** Puts the cursor in the dialog's first field once the dialog has opened. */
function useFirstField() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = window.setTimeout(() => ref.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, []);
  return ref;
}

function Field({ id, label, error, help, children }: { id: string; label: ReactNode; error?: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="mt-1 text-[13px] font-semibold text-danger" role="alert">
          {error}
        </p>
      ) : help ? (
        <p className="mt-1 text-[13px] text-muted">{help}</p>
      ) : null}
    </div>
  );
}

function CodeLine({ row }: { row: BudgetRow }) {
  return (
    <p className="mb-4 text-[14px] text-ink-2">
      Cost code <span className="font-semibold text-ink">{row.code}</span>
      {row.vendor && <> · {row.vendor}</>}
    </p>
  );
}

export interface NewInvoice {
  date: string;
  invoiceNo: string;
  amount: number;
  note: string;
}

function InvoiceForm({ row, onSave, onClose }: { row: BudgetRow; onSave: (inv: NewInvoice) => void; onClose: () => void }) {
  const [date, setDate] = useState(todayISO());
  const [invoiceNo, setInvoiceNo] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const first = useFirstField();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = Number(amount);
    if (amount.trim() === '' || !isFinite(value) || value === 0) {
      setError('Enter the invoice amount. Use a minus sign for a credit.');
      document.getElementById('inv-amount')?.focus();
      return;
    }
    onSave({ date, invoiceNo: invoiceNo.trim(), amount: Math.round(value * 100) / 100, note: note.trim() });
  };

  const after = row.invoiced + (Number(amount) || 0);
  return (
    <form id="invoice-form" onSubmit={submit} noValidate>
      <CodeLine row={row} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field id="inv-number" label="Invoice number">
          <input ref={first} id="inv-number" className="input" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="As printed on the invoice" autoComplete="off" />
        </Field>
        <Field id="inv-date" label="Invoice date">
          <input id="inv-date" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field id="inv-amount" label="Amount" error={error}>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted">$</span>
            <input
              id="inv-amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              className="input pl-6 tnum"
              value={amount}
              aria-invalid={!!error || undefined}
              onChange={(e) => {
                setAmount(e.target.value);
                setError('');
              }}
            />
          </div>
        </Field>
        <Field id="inv-note" label="Note">
          <input id="inv-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What it covers" autoComplete="off" />
        </Field>
      </div>
      <p className="mt-4 rounded-md bg-surface-2 px-3 py-2 text-[13.5px] text-ink-2">
        Invoiced to date goes from <span className="font-semibold tnum text-ink">{fmtMoney(row.invoiced)}</span> to <span className="font-semibold tnum text-ink">{fmtMoney(after)}</span> of a{' '}
        <span className="tnum">{fmtMoney(row.revised)}</span> revised budget.
      </p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary">
          Add invoice
        </Button>
      </div>
    </form>
  );
}

export function InvoiceDialog({ row, onSave, onClose }: { row: BudgetRow | null; onSave: (inv: NewInvoice) => void; onClose: () => void }) {
  return (
    <Modal open={!!row} onClose={onClose} title="Add invoice">
      {row && <InvoiceForm key={row.code} row={row} onSave={onSave} onClose={onClose} />}
    </Modal>
  );
}

function PercentForm({ row, onSave, onClose }: { row: BudgetRow; onSave: (pct: number | null) => void; onClose: () => void }) {
  const [value, setValue] = useState(row.percentTyped !== null ? String(Math.round(row.percentTyped * 10) / 10) : '');
  const [error, setError] = useState('');
  const first = useFirstField();
  const worked = row.percentFromInvoices;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim() === '') {
      onSave(null);
      return;
    }
    const n = Number(value);
    if (!isFinite(n) || n < 0 || n > 100) {
      setError('Enter a number from 0 to 100, or leave it blank.');
      first.current?.focus();
      return;
    }
    onSave(Math.round(n * 10) / 10);
  };

  return (
    <form onSubmit={submit} noValidate>
      <CodeLine row={row} />
      <Field
        id="pct-value"
        label="% complete"
        error={error}
        help={
          worked !== null ? (
            <>
              Leave it blank to use what the invoices work out to: {roundPercent(worked)}% ({fmtMoney(row.invoiced)} invoiced of a {fmtMoney(row.revised)} revised budget).
            </>
          ) : (
            'Leave it blank to work it out from what has been invoiced.'
          )
        }
      >
        <div className="relative max-w-[10rem]">
          <input
            ref={first}
            id="pct-value"
            type="number"
            inputMode="decimal"
            min={0}
            max={100}
            step="1"
            className="input pr-7 tnum"
            value={value}
            aria-invalid={!!error || undefined}
            onChange={(e) => {
              setValue(e.target.value);
              setError('');
            }}
          />
          <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-muted">%</span>
        </div>
      </Field>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        {row.percentTyped !== null && <Button onClick={() => onSave(null)}>Clear and use invoices</Button>}
        <Button type="submit" variant="primary">
          Save
        </Button>
      </div>
    </form>
  );
}

export function PercentDialog({ row, onSave, onClose }: { row: BudgetRow | null; onSave: (pct: number | null) => void; onClose: () => void }) {
  return (
    <Modal open={!!row} onClose={onClose} title="Set % complete">
      {row && <PercentForm key={row.code} row={row} onSave={onSave} onClose={onClose} />}
    </Modal>
  );
}

export interface NewLine {
  originalBudget: number;
  companyId: string;
}

function CreateLineForm({ row, companies, onSave, onClose }: { row: BudgetRow; companies: Company[]; onSave: (line: NewLine) => void; onClose: () => void }) {
  const holders = [...new Set(row.commitments.map((c) => c.companyId).filter(Boolean))];
  const [budget, setBudget] = useState('');
  const [companyId, setCompanyId] = useState(holders.length === 1 ? holders[0]! : '');
  const [error, setError] = useState('');
  const first = useFirstField();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = budget.trim() === '' ? 0 : Number(budget);
    if (!isFinite(n)) {
      setError('Enter the budget as a number, or leave it blank for $0.');
      first.current?.focus();
      return;
    }
    onSave({ originalBudget: Math.round(n * 100) / 100, companyId });
  };

  const known = row.committed + row.pendingCommit;
  return (
    <form onSubmit={submit} noValidate>
      <CodeLine row={row} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field
          id="new-line-budget"
          label="Original budget"
          error={error}
          help={known > 0 ? `${fmtMoney(known)} is committed or pending under this code. Leave blank for $0.` : 'Leave blank for $0. You can change it later.'}
        >
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted">$</span>
            <input
              ref={first}
              id="new-line-budget"
              type="number"
              inputMode="decimal"
              step="0.01"
              className="input pl-6 tnum"
              value={budget}
              aria-invalid={!!error || undefined}
              onChange={(e) => {
                setBudget(e.target.value);
                setError('');
              }}
            />
          </div>
        </Field>
        <Field id="new-line-company" label="Sub / vendor" help="Optional.">
          <select id="new-line-company" className="input" value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
            <option value="">Select company…</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary">
          Create budget line
        </Button>
      </div>
    </form>
  );
}

export function CreateLineDialog({ row, companies, onSave, onClose }: { row: BudgetRow | null; companies: Company[]; onSave: (line: NewLine) => void; onClose: () => void }) {
  return (
    <Modal open={!!row} onClose={onClose} title="Create budget line">
      {row && <CreateLineForm key={row.code} row={row} companies={companies} onSave={onSave} onClose={onClose} />}
    </Modal>
  );
}
