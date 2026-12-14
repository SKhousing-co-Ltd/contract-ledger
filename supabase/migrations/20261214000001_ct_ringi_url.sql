-- 稟議書のURL（契約書URLと同じく、開くボタンで参照する）
alter table public.ct_contracts add column if not exists ringi_url text;
comment on column public.ct_contracts.ringi_url is '稟議書URL';
comment on column public.ct_contracts.first_billing_date is '初回支払日（参考。計算には使わない）';
