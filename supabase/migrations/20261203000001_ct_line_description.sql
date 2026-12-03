-- =====================================================================
-- 金額の内訳が複数行の契約の摘要を「物件名 項目名 ○年○月分」にする
--   以前：「神戸 ビル管理費 / ビル管理費（ホテル棟） 2026年11月分 （ビル管理費（ホテル棟））」（契約名と項目名が重複）
--   以後：「神戸 ビル管理費（ホテル棟） 2026年11月分」
--   項目名が空の行・1行だけの契約は従来どおり「物件名 契約名 ○年○月分」。物件名は契約の物件。
-- =====================================================================

create or replace function public.ct_generate_month(p_period date) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  m          date := date_trunc('month', p_period)::date;
  m_end      date := (date_trunc('month', p_period) + interval '1 month - 1 day')::date;
  v_cash     integer;
  v_auto_pay boolean;
  r          record;
  v_date     date;
  v_n_alloc  integer;
  v_sum_alloc numeric;
  v_rest_ex  numeric;
  v_rest_tx  numeric;
  v_ex       numeric;
  v_tx       numeric;
  v_lag      integer;
  li         record;
  v_n_line   integer;
  v_sum_line numeric;
  v_mode     text;
  v_j        integer;
  v_desc     text;
  v_wh       numeric;
  v_wh_acc   integer;
  v_wh_sub   text;
  n_accrual  integer := 0;
  n_withholding integer := 0;
  n_payment  integer := 0;
  n_skipped  integer := 0;
begin
  if not (public.ct_is_accounting() and public.ct_can_edit()) then
    raise exception '月次仕訳の生成は総務経理部の編集権限が必要です';
  end if;
  if exists (select 1 from ct_periods where period = m and status = 'closed') then
    raise exception '% は締め済みです', to_char(m, 'YYYY年MM月');
  end if;

  select value::integer into v_cash from ct_settings where key = 'cash_account';
  v_auto_pay := coalesce((select value from ct_settings where key = 'auto_payment'), 'true') = 'true';
  v_wh_acc := coalesce((select nullif(value, '')::integer from ct_settings where key = 'withholding_account'), 3180);
  v_wh_sub := (select nullif(value, '') from ct_settings where key = 'withholding_sub_code');

  delete from ct_journal_entries where period = m and source = 'auto' and exported_at is null;

  -- (1) 費用・収益の計上
  for r in select * from ct_calc_month(m) where judgement in ('計上', '実績入力済') loop
    if exists (select 1 from ct_journal_entries e where e.period = m and e.source = 'auto'
                 and e.entry_type = 'accrual' and e.contract_id = r.contract_id) then
      n_skipped := n_skipped + 1;  -- 出力済みのため残す
      continue;
    end if;
    v_date := case when r.journal_date_rule = '月初' then m else m_end end;

    -- 計上の行の作り方：明細（科目のある行）＞ 旧来の按分 ＞ 契約1行
    select count(*), coalesce(sum(amount_excl), 0) into v_n_line, v_sum_line
      from ct_contract_items where contract_id = r.contract_id and pl_account_code is not null and coalesce(amount_excl, 0) <> 0;
    select count(*), coalesce(sum(amount_excl), 0) into v_n_alloc, v_sum_alloc
      from ct_contract_allocations where contract_id = r.contract_id;
    if v_n_line > 0 and v_sum_line <> 0 then
      v_mode := 'items';
    elsif v_n_alloc > 0 and v_sum_alloc <> 0 then
      v_mode := 'alloc'; v_n_line := v_n_alloc; v_sum_line := v_sum_alloc;
    else
      v_mode := 'single'; v_n_line := 1; v_sum_line := 1;
    end if;

    -- 各行の金額の割合で、その月の計上額（年払いなら月割額）を分ける。端数は最大の行で調整
    v_rest_ex := r.amount_excl;
    v_rest_tx := r.tax_amount;
    v_j := 0;
    for li in
      select coalesce(i.property_code, r.property_code) as dept, i.pl_account_code as acc, i.pl_sub_code as sub,
             i.item_name as nm, i.amount_excl as w
        from ct_contract_items i
       where i.contract_id = r.contract_id and v_mode = 'items' and i.pl_account_code is not null and coalesce(i.amount_excl, 0) <> 0
      union all
      select a.property_code, r.pl_account_code, r.pl_sub_code, null::text, a.amount_excl
        from ct_contract_allocations a where a.contract_id = r.contract_id and v_mode = 'alloc'
      union all
      select r.property_code, r.pl_account_code, r.pl_sub_code, null::text, 1::numeric where v_mode = 'single'
      order by 5 asc  -- 最後（最大）の行で端数を吸収
    loop
      v_j := v_j + 1;
      if v_j = v_n_line then
        v_ex := v_rest_ex; v_tx := v_rest_tx;
      else
        v_ex := trunc(r.amount_excl * li.w / v_sum_line);
        v_tx := trunc(r.tax_amount  * li.w / v_sum_line);
      end if;
      v_rest_ex := v_rest_ex - v_ex;
      v_rest_tx := v_rest_tx - v_tx;
      -- 複数行で項目名がある行は「物件名 項目名 ○年○月分」（契約名との重複を避ける）
      v_desc := case
        when v_n_line > 1 and nullif(trim(li.nm), '') is not null
          then concat_ws(' ', r.property_name, trim(li.nm), to_char(m, 'YYYY"年"FMMM"月分"'))
        else r.description
      end;

      if r.txn_type = '収益' then
        insert into ct_journal_entries (period, entry_date, entry_type, source, contract_id, contract_no,
          dr_account, dr_sub_code, dr_dept, dr_vendor, dr_amount, dr_tax_amount, dr_tax_code,
          cr_account, cr_sub_code, cr_dept, cr_vendor, cr_amount, cr_tax_amount, cr_tax_code, description)
        values (m, v_date, 'accrual', 'auto', r.contract_id, r.contract_no,
          r.counter_account_code, r.counter_sub_code, r.property_code, r.vendor_code, v_ex + v_tx, 0, null,
          li.acc, li.sub, li.dept, r.vendor_code, v_ex, v_tx, r.tax_code, v_desc);
      else
        insert into ct_journal_entries (period, entry_date, entry_type, source, contract_id, contract_no,
          dr_account, dr_sub_code, dr_dept, dr_vendor, dr_amount, dr_tax_amount, dr_tax_code,
          cr_account, cr_sub_code, cr_dept, cr_vendor, cr_amount, cr_tax_amount, cr_tax_code, description)
        values (m, v_date, 'accrual', 'auto', r.contract_id, r.contract_no,
          li.acc, li.sub, li.dept, r.vendor_code, v_ex, v_tx, r.tax_code,
          r.counter_account_code, r.counter_sub_code, r.property_code, r.vendor_code, v_ex + v_tx, 0, null,
          v_desc);
      end if;
      n_accrual := n_accrual + 1;
    end loop;

    -- 預り源泉税（2行目）：相手科目 ／ 預り金。按分があっても契約の物件で1行
    v_wh := ct_withholding_of(r.contract_id);
    if v_wh > 0 and not exists (select 1 from ct_journal_entries e where e.period = m and e.source = 'auto'
                                  and e.entry_type = 'withholding' and e.contract_id = r.contract_id) then
      insert into ct_journal_entries (period, entry_date, entry_type, source, contract_id, contract_no,
        dr_account, dr_sub_code, dr_dept, dr_vendor, dr_amount, dr_tax_amount, dr_tax_code,
        cr_account, cr_sub_code, cr_dept, cr_vendor, cr_amount, cr_tax_amount, cr_tax_code, description)
      values (m, v_date, 'withholding', 'auto', r.contract_id, r.contract_no,
        r.counter_account_code, r.counter_sub_code, r.property_code, r.vendor_code, v_wh, 0, null,
        v_wh_acc, v_wh_sub, r.property_code, r.vendor_code, v_wh, 0, null,
        concat_ws(' ', r.description, '源泉税'));
      n_withholding := n_withholding + 1;
    end if;
  end loop;

  -- (2) 支払（入金）予定：経過勘定の取崩し
  if v_auto_pay and v_cash is not null then
    -- 月次契約：当月に支払う分（支払月のずれ分だけ前後の月の計上額）
    for v_lag in select unnest(array[-1, 0, 1, 2]) loop
      for r in
        select * from ct_calc_month((m - make_interval(months => v_lag))::date) c
         where c.judgement in ('計上', '実績入力済') and c.billing_cycle = '月次'
           and ct_payment_lag(c.payment_timing) = v_lag
      loop
        if exists (select 1 from ct_journal_entries e where e.period = m and e.source = 'auto'
                     and e.entry_type = 'payment' and e.contract_id = r.contract_id) then
          continue;
        end if;
        perform public.ct_insert_payment(m, m_end, r.contract_id, r.contract_no, r.txn_type,
          r.counter_account_code, r.counter_sub_code, r.property_code, r.vendor_code, v_cash,
          r.amount_incl - ct_withholding_of(r.contract_id),  -- 源泉税を差し引いた振込額
          concat_ws(' ', r.property_name, r.contract_name,
                    to_char((m - make_interval(months => v_lag))::date, 'YYYY"年"FMMM"月分"'),
                    case when r.txn_type = '収益' then '入金' else '支払' end));
        n_payment := n_payment + 1;
      end loop;
    end loop;

    -- 年次・半年契約：支払月に1期間分（税込）を支払
    for r in
      select * from ct_calc_month(m) c
       where c.judgement = '計上' and c.billing_cycle in ('年次', '半年')
         and ct_is_cycle_payment_month(c.billing_cycle, c.annual_payment_month, m)
    loop
      if exists (select 1 from ct_journal_entries e where e.period = m and e.source = 'auto'
                   and e.entry_type = 'payment' and e.contract_id = r.contract_id) then
        continue;
      end if;
      perform public.ct_insert_payment(m, m_end, r.contract_id, r.contract_no, r.txn_type,
        r.counter_account_code, r.counter_sub_code, r.property_code, r.vendor_code, v_cash, r.contract_amount_incl,
        concat_ws(' ', r.property_name, r.contract_name, case r.billing_cycle when '半年' then '半年分' else '年額' end,
                  case when r.txn_type = '収益' then '入金' else '支払' end));
      n_payment := n_payment + 1;
    end loop;
  end if;

  return jsonb_build_object('accrual', n_accrual, 'withholding', n_withholding, 'payment', n_payment, 'kept_exported', n_skipped);
end $$;
