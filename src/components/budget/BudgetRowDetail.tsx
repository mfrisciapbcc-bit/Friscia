import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ArrowRight, Percent, Plus, ReceiptText, Trash2 } from 'lucide-react';
import { fmtDate, fmtMoney } from '../../lib/format';
import { Button, cx } from '../ui';
import { roundPercent, type BudgetInvoice, type BudgetRow } from './compute';
import { Money, PercentMeter, hasCosts } from './parts';

export interface RowActions {
  addInvoice: (row: BudgetRow) => void;
  removeInvoice: (row: BudgetRow, invoice: BudgetInvoice) => void;
  setPercent: (row: BudgetRow) => void;
  clearPercent: (row: BudgetRow) => void;
  createLine: (row: BudgetRow) => void;
}

function Card({ title, figure, children }: { title: string; figure?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-md border border-line bg-surface p-3.5">
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <h3 className="text-[15px] font-bold">{title}</h3>
        {figure !== undefined && <span className="font-display text-[19px] font-bold tnum">{figure}</span>}
      </div>
      {children}
    </section>
  );
}

function SubHead({ children, total }: { children: ReactNode; total?: number }) {
  return (
    <div className="mt-3 mb-1 flex items-baseline justify-between gap-3 text-[12.5px] font-semibold text-muted first:mt-0">
      <span>{children}</span>
      {total !== undefined && <span className="tnum">{fmtMoney(total, true)}</span>}
    </div>
  );
}

/** What a cost code with no budget line is used by, for the banner on its row. */
function usedBy(row: BudgetRow): string {
  const parts: string[] = [];
  if (row.changeOrders.length) parts.push(row.changeOrders.length === 1 ? 'a change order' : 'change orders');
  if (row.commitments.length === 1) {
    const status = row.commitments[0]!.status.toLowerCase();
    parts.push(status ? `${/^[aeiou]/.test(status) ? 'an' : 'a'} ${status} commitment` : 'a commitment');
  } else if (row.commitments.length) parts.push('commitments that are not counted yet');
  return parts.length ? `${parts.join(' and ')} ${row.changeOrders.length + row.commitments.length === 1 ? 'uses' : 'use'}` : 'nothing yet uses';
}

function InvoiceLine({ invoice, onRemove }: { invoice: BudgetInvoice; onRemove: () => void }) {
  const [asking, setAsking] = useState(false);
  const label = invoice.invoiceNo ? `Invoice ${invoice.invoiceNo}` : 'Invoice';
  return (
    <li className="border-t border-line py-1.5 first:border-t-0" data-invoice data-amount={invoice.amount}>
      <div className="flex items-baseline gap-2.5">
        <span className="w-[5.4rem] shrink-0 whitespace-nowrap text-ink-2 max-sm:hidden">{fmtDate(invoice.date) || 'No date'}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{label}</span>
          {/* On a phone the date goes under the invoice number, leaving the number room on one line. */}
          <span className="block text-[13px] text-ink-2 sm:hidden">{fmtDate(invoice.date) || 'No date'}</span>
          {invoice.note && <span className="block text-[13px] text-ink-2">{invoice.note}</span>}
        </span>
        <span className="shrink-0 font-medium tnum">
          <Money v={invoice.amount} cents />
        </span>
        <button
          type="button"
          className="focus-ring -my-1 shrink-0 self-center rounded p-1.5 text-muted hover:bg-danger-soft hover:text-danger max-sm:-my-2.5 max-sm:p-3 pointer-coarse:-my-2.5 pointer-coarse:p-3"
          aria-label={`Remove ${label.toLowerCase()} for ${fmtMoney(invoice.amount, true)}`}
          aria-expanded={asking}
          onClick={() => setAsking((a) => !a)}
        >
          <Trash2 size={14} />
        </button>
      </div>
      {asking && (
        <div className="mt-1.5 mb-1 flex flex-wrap items-center justify-end gap-2 rounded-md border border-danger/40 bg-danger-soft px-2 py-1">
          <span className="text-[13px] font-semibold text-danger">Remove this invoice?</span>
          <Button size="sm" variant="danger" onClick={onRemove}>
            Yes, remove
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
            Cancel
          </Button>
        </div>
      )}
    </li>
  );
}

/** What sits under a budget row when it is opened: where its figures come from, and the things you can do to it. */
export function BudgetRowDetail({ row, projectId, actions }: { row: BudgetRow; projectId: string; actions: RowActions }) {
  const approved = row.changeOrders.filter((c) => c.state === 'approved');
  const pending = row.changeOrders.filter((c) => c.state === 'pending');
  const billed = row.commitments.filter((c) => c.billed);
  const typed = row.percentBasis === 'typed';
  const mixed = row.percentBasis === 'mixed';
  const worked = row.percentFromInvoices;
  const itemLink = 'focus-ring rounded font-medium text-brand hover:underline';

  return (
    <div className="px-3 pt-1 pb-4 sm:px-4" data-detail={row.code}>
      {!row.hasCode ? (
        <p className="mb-3 rounded-md border border-line-strong bg-surface px-3.5 py-2.5 text-[14px] text-ink-2">
          <span className="font-semibold text-ink">These items have no cost code</span>, so they cannot be matched to a budget line. Open each one below and choose its cost code.
          {row.setAgainstOpenBudget > 0 && (
            <>
              {' '}
              Until then, {fmtMoney(row.setAgainstOpenBudget)} of the commitments is counted against the open budget of subcontract, material and equipment cost codes that have nothing committed yet, so the same work is not added to projected cost twice. That makes projected cost
              and margin an estimate.
            </>
          )}
        </p>
      ) : (
        !row.lineId && (
          <div className={cx('mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border px-3.5 py-2.5', hasCosts(row) ? 'border-danger/40 bg-danger-soft' : 'border-line-strong bg-surface')}>
            <p className="min-w-0 flex-1 text-[14px] text-ink">
              {hasCosts(row) ? (
                <>
                  <span className="font-semibold text-danger">Unbudgeted.</span> There are costs under this cost code but no budget line for it. Create the line to give it a budget and to log invoices against it.
                </>
              ) : (
                <>
                  <span className="font-semibold">No budget line.</span> {usedBy(row).replace(/^./, (c) => c.toUpperCase())} this cost code but the budget has no line for it.
                  {row.commitments.length > 0 && row.changeOrders.length === 0 && ' A commitment is only counted once it is out for signature or signed.'} Create the line to give it a budget and to log invoices against it.
                </>
              )}
            </p>
            <Button variant="primary" size="sm" icon={<Plus size={15} />} onClick={() => actions.createLine(row)}>
              Create budget line
            </Button>
          </div>
        )
      )}

      {row.similarTo.length > 0 && (
        <p className="mb-3 rounded-md border border-line-strong bg-surface px-3.5 py-2.5 text-[14px] text-ink-2" data-similar-note>
          <span className="font-semibold text-ink">Written differently from {row.similarTo.map((c) => `“${c}”`).join(' and ')}.</span> Cost codes are matched exactly as typed, so these are separate rows. To
          put them together, change the cost code on this row’s items to the same spelling.
        </p>
      )}

      <div className="grid gap-3 lg:grid-cols-3">
        <Card title="Invoiced to date" figure={<Money v={row.invoiced} />}>
          <SubHead total={row.invoices.length ? row.invoicedOnLines : undefined}>Invoices logged on this budget line</SubHead>
          {row.invoices.length ? (
            <ul className="text-[13.5px]">
              {row.invoices.map((inv) => (
                <InvoiceLine key={`${inv.lineId}-${inv.index}`} invoice={inv} onRemove={() => actions.removeInvoice(row, inv)} />
              ))}
            </ul>
          ) : (
            <p className="text-[13.5px] text-ink-2">{row.lineId ? 'None logged yet.' : 'There is no budget line to log invoices on yet.'}</p>
          )}

          <SubHead total={billed.length ? row.invoicedOnCommitments : undefined}>Billed to date on commitments</SubHead>
          {billed.length ? (
            <ul className="text-[13.5px]">
              {billed.map((c) => (
                <li key={c.id} className="flex items-baseline gap-2.5 border-t border-line py-1.5 first:border-t-0" data-billed data-amount={c.billed}>
                  <span className="min-w-0 flex-1">
                    <Link to={`/p/${projectId}/commitments/${c.id}`} className={itemLink}>
                      {c.number}
                    </Link>{' '}
                    <span className="text-ink-2">{c.company || c.title}</span>
                  </span>
                  <span className="shrink-0 font-medium tnum">
                    <Money v={c.billed} cents />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13.5px] text-ink-2">{row.commitments.length ? 'Nothing billed on them yet.' : 'No commitments under this cost code.'}</p>
          )}

          {row.lineId && (
            <div className="mt-3">
              <Button size="sm" icon={<ReceiptText size={15} />} onClick={() => actions.addInvoice(row)}>
                Add invoice
              </Button>
            </div>
          )}
        </Card>

        <Card title="% complete">
          <PercentMeter figures={row} basis={row.percentBasis} size="lg" />
          <p className="mt-2.5 text-[13.5px] text-ink-2" data-percent-basis={row.percentBasis}>
            {typed ? (
              <>
                Typed on the budget line.
                {worked !== null && (
                  <>
                    {' '}
                    Invoices alone work out to {roundPercent(worked)}% ({fmtMoney(row.invoiced)} of {fmtMoney(row.revised)}).
                  </>
                )}
              </>
            ) : mixed ? (
              <>
                Typed on some of this cost code’s budget lines ({roundPercent(row.percentTyped ?? 0)}% of their budget). The rest of the budget counts what has been invoiced on the other lines and on commitments.
              </>
            ) : row.percentBasis === 'invoiced' ? (
              <>
                Worked out from invoices: {fmtMoney(row.invoiced)} invoiced of a {fmtMoney(row.revised)} revised budget.
              </>
            ) : row.group === 'Profit' ? (
              'Profit is not work in place, so it has no % complete.'
            ) : (
              'There is no revised budget to measure against yet.'
            )}
            {row.overInvoiced && <span className="font-semibold text-danger"> More has been invoiced than the revised budget.</span>}
          </p>
          {row.lineId && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" icon={<Percent size={14} />} onClick={() => actions.setPercent(row)}>
                {typed || mixed ? 'Change %' : 'Set % complete'}
              </Button>
              {(typed || mixed) && (
                <Button size="sm" variant="ghost" onClick={() => actions.clearPercent(row)}>
                  Clear typed %
                </Button>
              )}
            </div>
          )}
        </Card>

        <Card title="Budget and commitments">
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-[13.5px]">
            <dt className="text-ink-2">Original budget</dt>
            <dd className="text-right tnum">
              <Money v={row.original} />
            </dd>
            <dt className="text-ink-2">Approved change orders</dt>
            <dd className="text-right tnum">
              <Money v={row.approved} />
            </dd>
            <dt className="font-semibold">Revised budget</dt>
            <dd className="text-right font-semibold tnum">
              <Money v={row.revised} />
            </dd>
          </dl>

          {(approved.length > 0 || pending.length > 0) && (
            <>
              <SubHead>Change orders on the prime contract</SubHead>
              <ul className="text-[13.5px]">
                {[...approved, ...pending].map((c) => (
                  <li key={c.id} className="flex items-baseline gap-2.5 border-t border-line py-1.5 first:border-t-0">
                    <span className="min-w-0 flex-1">
                      <Link to={`/p/${projectId}/changeOrders/${c.id}`} className={itemLink}>
                        {c.number}
                      </Link>{' '}
                      <span className="text-ink-2">{c.title}</span>
                      {c.state === 'pending' && <span className="text-muted"> · {c.status}, not in the budget yet</span>}
                    </span>
                    <span className="shrink-0 tnum">
                      <Money v={c.amount} />
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}

          <SubHead>Commitments</SubHead>
          {row.commitments.length ? (
            <ul className="text-[13.5px]">
              {row.commitments.map((c) => (
                <li key={c.id} className="flex items-baseline gap-2.5 border-t border-line py-1.5 first:border-t-0">
                  <span className="min-w-0 flex-1">
                    <Link to={`/p/${projectId}/commitments/${c.id}`} className={itemLink}>
                      {c.number}
                    </Link>{' '}
                    <span className="text-ink-2">{c.title}</span>
                    <span className="text-muted">
                      {' '}
                      · {c.status}
                      {!c.committed && !c.pending && ', not counted'}
                    </span>
                  </span>
                  <span className="shrink-0 text-right tnum">
                    {c.committed ? <Money v={c.committed} /> : !c.pending && <span className="text-muted">—</span>}
                    {c.pending !== 0 && <div className="text-[12px] text-muted">{fmtMoney(c.pending)} pending</div>}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13.5px] text-ink-2">None yet. Projected cost stays at the revised budget until this code is bought out.</p>
          )}
        </Card>
      </div>

      {row.lineIds.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[13.5px]">
          {row.lineIds.map((id) => (
            <Link key={id} to={`/p/${projectId}/budget/${id}`} className={`${itemLink} inline-flex items-center gap-1`}>
              Open the budget line <ArrowRight size={14} />
            </Link>
          ))}
          {row.lineIds.length > 1 && <span className="text-ink-2">This cost code is on {row.lineIds.length} budget lines; their figures are added together here.</span>}
        </div>
      )}
    </div>
  );
}
