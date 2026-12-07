-- 会計ソフトの「共通補助残高一覧表（月次）」から取り込んだ、科目×取引先の月末残高
-- アプリの経過勘定残高と取引先ごとに突き合わせ、差額（アプリ以外で計上している分）を見るために使う
create table if not exists public.ct_gl_balances (
  period        date    not null,             -- 対象月（月初日）
  account_code  integer not null,
  vendor_code   integer not null,
  vendor_name   text,
  opening       numeric not null default 0,   -- 前月残高
  debit         numeric not null default 0,   -- 当月借方
  credit        numeric not null default 0,   -- 当月貸方
  closing       numeric not null default 0,   -- 当月残高
  imported_at   timestamptz not null default now(),
  imported_by   uuid default auth.uid(),
  primary key (period, account_code, vendor_code)
);
comment on table public.ct_gl_balances is '会計ソフトの取引先別残高（共通補助残高一覧表の取込）';

alter table public.ct_gl_balances enable row level security;
create policy ct_gl_balances_select on public.ct_gl_balances for select to authenticated
  using (public.ct_is_accounting());
create policy ct_gl_balances_write on public.ct_gl_balances for all to authenticated
  using (public.ct_is_accounting() and public.ct_can_edit())
  with check (public.ct_is_accounting() and public.ct_can_edit());
grant select, insert, update, delete on public.ct_gl_balances to authenticated;
