-- Allocating a payment (payment_apply_event) and undoing it (payment_reverse)
-- now keep the invoice's stored status in step with what has been paid, so
-- the invoice reads "Partially paid" or "Paid" everywhere, not just in sums.
--
-- Only rows written by those two functions (money_event_id set) move a
-- status. Rows the books integrations write keep their own status handling.
-- Draft, void and written-off invoices are never touched.

create or replace function app.sync_invoice_paid_status(p_invoice uuid, p_may_lower boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices;
  v_settled numeric(15, 2);
  v_status  public.invoice_status;
begin
  select * into v_invoice from public.invoices i where i.id = p_invoice for update;
  if v_invoice.id is null or v_invoice.status not in ('open', 'partially_paid', 'paid') then
    return;
  end if;

  -- Settled is cash plus TDS, the same sum as v_invoice_aging.
  select coalesce(sum(p.amount + p.tds_amount), 0) into v_settled
    from public.payments p where p.invoice_id = p_invoice;

  v_status := case
    when v_settled >= v_invoice.amount then 'paid'
    when v_settled > 0 then 'partially_paid'
    else 'open'
  end;

  -- An allocation only ever moves a status forward; a reversal can move it
  -- back. A status marked paid elsewhere isn't lowered by adding money.
  if v_status = v_invoice.status
     or (not p_may_lower
         and array_position(array['open', 'partially_paid', 'paid']::text[], v_status::text)
           < array_position(array['open', 'partially_paid', 'paid']::text[], v_invoice.status::text)) then
    return;
  end if;

  update public.invoices i set status = v_status where i.id = p_invoice;
end;
$$;

create or replace function app.tg_payment_allocation_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.money_event_id is not null then
      perform app.sync_invoice_paid_status(new.invoice_id, false);
    end if;
    return new;
  end if;
  if old.money_event_id is not null then
    perform app.sync_invoice_paid_status(old.invoice_id, true);
  end if;
  return old;
end;
$$;

revoke execute on function app.sync_invoice_paid_status(uuid, boolean) from public, anon, authenticated;
revoke execute on function app.tg_payment_allocation_status() from public, anon, authenticated;

create trigger payments_allocation_status
  after insert or delete on public.payments
  for each row execute function app.tg_payment_allocation_status();
