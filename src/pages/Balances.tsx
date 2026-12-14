import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, check } from '../lib/supabase'
import { useSession } from '../lib/session'
import type { BalanceRow, OpeningBalance } from '../lib/types'
import { addMonths, downloadCsvUtf8, fromMonthInput, monthLabel, monthStart, toMonthInput, yen } from '../lib/format'
import { readGlBalances, type GlBalanceResult } from '../lib/glBalanceImport'
import { AccountSelect, Empty, ErrorBox, Field, Loading, MoneyInput, Notice, PageHeader } from '../components/ui'

interface ContractRef { id: number; contract_no: number; version: number; contract_name: string; property_code: number; vendor_code: number | null; vendor_name: string | null }
interface Suggest { contract_no: number; account_code: number; account_name: string; contract_name: string; property_name: string; amount: number; basis: string }

export default function Balances() {
  const { masters, propertyName, canEdit, isAccounting } = useSession()
  const [from, setFrom] = useState(addMonths(monthStart(), -5))
  const [to, setTo] = useState(monthStart())
  const [rows, setRows] = useState<BalanceRow[] | null>(null)
  const [refs, setRefs] = useState<Map<number, ContractRef>>(new Map())
  const [sel, setSel] = useState<{ account: number; period: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'balance' | 'vendor' | 'opening'>('balance')

  const load = useCallback(async () => {
    setRows(null)
    setError(null)
    try {
      const [b, c] = await Promise.all([
        supabase.rpc('ct_accrual_balances', { p_from: from, p_to: to }),
        supabase.from('ct_contracts').select('id, contract_no, version, contract_name, property_code, vendor_code, vendor_name').order('version').range(0, 9999),
      ])
      setRows(check(b) as BalanceRow[])
      const m = new Map<number, ContractRef>()
      ;(check(c) as ContractRef[]).forEach((r) => m.set(r.contract_no, r))
      setRefs(m)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [from, to])

  useEffect(() => {
    load()
  }, [load])

  const months = useMemo(() => {
    const out: string[] = []
    for (let p = from; p <= to; p = addMonths(p, 1)) out.push(p)
    return out
  }, [from, to])

  const accrualAccounts = masters.accounts.filter((a) => a.is_accrual)

  const matrix = useMemo(() => {
    const m = new Map<string, { closing: number; debit: number; credit: number; opening: number; negatives: number }>()
    ;(rows ?? []).forEach((r) => {
      const k = `${r.account_code}|${r.period}`
      const v = m.get(k) ?? { closing: 0, debit: 0, credit: 0, opening: 0, negatives: 0 }
      v.closing += Number(r.closing)
      v.debit += Number(r.debit)
      v.credit += Number(r.credit)
      v.opening += Number(r.opening)
      if (Number(r.closing) < 0) v.negatives++
      m.set(k, v)
    })
    return m
  }, [rows])

  const detail = useMemo(() => {
    if (!sel || !rows) return []
    return rows
      .filter((r) => r.account_code === sel.account && r.period === sel.period)
      .sort((a, b) => Number(b.closing) - Number(a.closing))
  }, [sel, rows])

  function exportCsv() {
    if (!rows) return
    const head = ['年月', '科目コード', '科目名', '契約ID', '物件', '契約名', '月初残高', '借方', '貸方', '月末残高']
    const body = rows.map((r) => {
      const c = r.contract_no ? refs.get(r.contract_no) : undefined
      return [r.period.slice(0, 7), r.account_code, r.account_name, r.contract_no, c ? propertyName(c.property_code) : '', c?.contract_name ?? '', r.opening, r.debit, r.credit, r.closing]
    })
    downloadCsvUtf8([head, ...body], `経過勘定残高_${from.slice(0, 7)}_${to.slice(0, 7)}.csv`)
  }

  return (
    <>
      <PageHeader
        title="経過勘定残高"
        sub="前払費用・未払費用・未払金など、経過勘定として残高管理する科目の月末残高（税込）。月次計上・支払仕訳と開始残高から集計します。"
        actions={
          <>
            <input type="month" value={toMonthInput(from)} onChange={(e) => e.target.value && setFrom(fromMonthInput(e.target.value))} />
            <span>〜</span>
            <input type="month" value={toMonthInput(to)} onChange={(e) => e.target.value && setTo(fromMonthInput(e.target.value))} />
            <button onClick={exportCsv} disabled={!rows}>CSV出力</button>
          </>
        }
      />
      <ErrorBox error={error} />
      <div className="tabs">
        <button className={tab === 'balance' ? 'on' : ''} onClick={() => setTab('balance')}>月末残高</button>
        {isAccounting && <button className={tab === 'vendor' ? 'on' : ''} onClick={() => setTab('vendor')}>取引先別（会計と照合）</button>}
        <button className={tab === 'opening' ? 'on' : ''} onClick={() => setTab('opening')}>開始残高</button>
      </div>

      {tab === 'balance' &&
        (!rows ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty>
            残高がありません。まず「開始残高」タブで運用開始月の残高を登録し、<Link to="/monthly">月次計上</Link>で仕訳を生成してください。
          </Empty>
        ) : (
          <>
            <div className="table-wrap">
              <table className="data matrix">
                <thead>
                  <tr>
                    <th>科目</th>
                    {months.map((m) => <th key={m} className="r">{monthLabel(m)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {accrualAccounts.filter((a) => months.some((m) => matrix.has(`${a.code}|${m}`))).map((a) => (
                    <tr key={a.code}>
                      <th className="nowrap">{a.code} {a.name}<div className="muted small">{a.normal_side}残</div></th>
                      {months.map((m) => {
                        const v = matrix.get(`${a.code}|${m}`)
                        const on = sel?.account === a.code && sel.period === m
                        return (
                          <td key={m} className={`r mono clickable${on ? ' selected' : ''}`} onClick={() => setSel({ account: a.code, period: m })}>
                            {v ? yen(v.closing) : '—'}
                            {v && v.negatives > 0 && <div className="neg small">マイナス{v.negatives}件</div>}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">金額をクリックすると、その月の契約別内訳を表示します。</p>
            {sel && (
              <section className="card">
                <h2>
                  {sel.account} {masters.accounts.find((a) => a.code === sel.account)?.name}　{monthLabel(sel.period)}　契約別
                </h2>
                {detail.length === 0 ? (
                  <p className="muted">この月の残高・動きはありません。</p>
                ) : (
                  <table className="data compact">
                    <thead>
                      <tr><th>契約ID</th><th>物件</th><th>契約名</th><th className="r">月初残高</th><th className="r">借方</th><th className="r">貸方</th><th className="r">月末残高</th></tr>
                    </thead>
                    <tbody>
                      {detail.map((r) => {
                        const c = r.contract_no ? refs.get(r.contract_no) : undefined
                        return (
                          <tr key={`${r.contract_no}`}>
                            <td className="mono">{c ? <Link to={`/contracts/${c.id}`}>{r.contract_no}</Link> : r.contract_no ?? '（契約なし）'}</td>
                            <td className="nowrap">{c ? propertyName(c.property_code) : ''}</td>
                            <td className="ellipsis">{c?.contract_name}<span className="muted small">　{c?.vendor_name}</span></td>
                            <td className="r mono">{yen(r.opening)}</td>
                            <td className="r mono">{yen(r.debit)}</td>
                            <td className="r mono">{yen(r.credit)}</td>
                            <td className={`r mono${Number(r.closing) < 0 ? ' neg' : ''}`}>{yen(r.closing)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={3}>合計</td>
                        <td className="r mono">{yen(detail.reduce((a, r) => a + Number(r.opening), 0))}</td>
                        <td className="r mono">{yen(detail.reduce((a, r) => a + Number(r.debit), 0))}</td>
                        <td className="r mono">{yen(detail.reduce((a, r) => a + Number(r.credit), 0))}</td>
                        <td className="r mono">{yen(detail.reduce((a, r) => a + Number(r.closing), 0))}</td>
                      </tr>
                    </tfoot>
                  </table>
                )}
              </section>
            )}
          </>
        ))}

      {tab === 'vendor' && <VendorReconcile period={to} from={from} months={months} rows={rows} refs={refs} />}
      {tab === 'opening' && <Opening defaultPeriod={from} canEdit={canEdit} refs={refs} onChanged={load} />}
    </>
  )
}

function Opening({ defaultPeriod, canEdit, refs, onChanged }: { defaultPeriod: string; canEdit: boolean; refs: Map<number, ContractRef>; onChanged: () => void }) {
  const { masters, propertyName } = useSession()
  const [period, setPeriod] = useState(defaultPeriod)
  const [list, setList] = useState<OpeningBalance[] | null>(null)
  const [suggest, setSuggest] = useState<Suggest[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [add, setAdd] = useState<{ contract_no: string; account: number | null; amount: number | null; note: string }>({ contract_no: '', account: null, amount: null, note: '' })

  const load = useCallback(async () => {
    setList(null)
    const r = await supabase.from('ct_opening_balances').select('*').eq('period', period).order('account_code').order('contract_no')
    if (r.error) setError(r.error.message)
    else setList(r.data as OpeningBalance[])
  }, [period])

  useEffect(() => {
    load()
    setSuggest(null)
  }, [load])

  // 開いたときは、登録済みの開始残高がある月を表示する
  useEffect(() => {
    supabase.from('ct_opening_balances').select('period').order('period', { ascending: false }).limit(1)
      .then((r) => { const p = (r.data as { period: string }[] | null)?.[0]?.period; if (p) setPeriod(p) })
  }, [])

  async function preview() {
    setBusy(true)
    setError(null)
    const r = await supabase.rpc('ct_suggest_opening', { p_period: period })
    setBusy(false)
    if (r.error) setError(r.error.message)
    else setSuggest(r.data as Suggest[])
  }

  async function apply() {
    setBusy(true)
    setError(null)
    const r = await supabase.rpc('ct_apply_suggested_opening', { p_period: period })
    setBusy(false)
    if (r.error) setError(r.error.message)
    else {
      setMsg(`${r.data} 件の開始残高を登録しました`)
      setSuggest(null)
      load()
      onChanged()
    }
  }

  async function addOne() {
    if (!add.account || add.amount == null) {
      setError('科目と金額を入力してください')
      return
    }
    const r = await supabase.from('ct_opening_balances').insert({
      period,
      contract_no: add.contract_no ? Number(add.contract_no) : null,
      account_code: add.account,
      amount: add.amount,
      note: add.note || '手入力',
    })
    if (r.error) setError(r.error.message)
    else {
      setAdd({ contract_no: '', account: null, amount: null, note: '' })
      load()
      onChanged()
    }
  }

  async function del(id: number) {
    const r = await supabase.from('ct_opening_balances').delete().eq('id', id)
    if (r.error) setError(r.error.message)
    else {
      load()
      onChanged()
    }
  }

  const sumBy = (xs: { account_code: number; amount: number }[]) => {
    const m = new Map<number, number>()
    xs.forEach((x) => m.set(x.account_code, (m.get(x.account_code) ?? 0) + Number(x.amount)))
    return [...m.entries()]
  }

  return (
    <section className="card">
      <h2>開始残高（運用開始月の月初残高）</h2>
      <p className="muted small">
        このアプリで仕訳を作り始める前の時点で残っている前払費用・未払費用などです。契約の支払ルールから自動計算できます
        （月次契約：未払いのままの過去月分／前月払い分、年次契約：未償却の前払額・未払の累計額）。
        会計ソフトの残高と突き合わせて、差があれば手入力で調整してください。
      </p>
      <ErrorBox error={error} />
      {msg && <Notice tone="ok">{msg}</Notice>}
      <div className="row wrap">
        <Field label="対象月（この月の月初残高）">
          <input type="month" value={toMonthInput(period)} onChange={(e) => e.target.value && setPeriod(fromMonthInput(e.target.value))} />
        </Field>
        {canEdit && <button onClick={preview} disabled={busy}>自動計算（プレビュー）</button>}
        {canEdit && suggest && <button className="primary" onClick={apply} disabled={busy}>この内容で登録（既存を置き換え）</button>}
      </div>

      {suggest && (
        <>
          <h3>自動計算の結果（{suggest.length} 件・未登録）</h3>
          <div className="sum-line">
            {sumBy(suggest).map(([code, amt]) => (
              <span key={code}>{code} {masters.accounts.find((a) => a.code === code)?.name}：<b>{yen(amt)}</b> 円</span>
            ))}
          </div>
          <div className="table-wrap short">
            <table className="data compact">
              <thead><tr><th>契約ID</th><th>物件</th><th>契約名</th><th>科目</th><th className="r">金額</th><th>根拠</th></tr></thead>
              <tbody>
                {suggest.map((s, i) => (
                  <tr key={i}>
                    <td className="mono">{s.contract_no}</td>
                    <td className="nowrap">{s.property_name}</td>
                    <td className="ellipsis">{s.contract_name}</td>
                    <td className="nowrap">{s.account_name}</td>
                    <td className={`r mono${s.amount < 0 ? ' neg' : ''}`}>{yen(s.amount)}</td>
                    <td className="small">{s.basis}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h3>登録済みの開始残高（{monthLabel(period)}）</h3>
      {!list ? (
        <Loading />
      ) : list.length === 0 ? (
        <p className="muted">未登録です。</p>
      ) : (
        <>
          <div className="sum-line">
            {sumBy(list).map(([code, amt]) => (
              <span key={code}>{code} {masters.accounts.find((a) => a.code === code)?.name}：<b>{yen(amt)}</b> 円</span>
            ))}
          </div>
          <div className="table-wrap short">
            <table className="data compact">
              <thead><tr><th>契約ID</th><th>物件</th><th>契約名</th><th>科目</th><th className="r">金額</th><th>メモ</th><th /></tr></thead>
              <tbody>
                {list.map((o) => {
                  const c = o.contract_no ? refs.get(o.contract_no) : undefined
                  return (
                    <tr key={o.id}>
                      <td className="mono">{o.contract_no}</td>
                      <td className="nowrap">{c ? propertyName(c.property_code) : ''}</td>
                      <td className="ellipsis">{c?.contract_name}</td>
                      <td className="nowrap">{o.account_code} {masters.accounts.find((a) => a.code === o.account_code)?.name}</td>
                      <td className="r mono">{yen(o.amount)}</td>
                      <td className="small">{o.note}</td>
                      <td>{canEdit && <button className="small" onClick={() => del(o.id)}>削除</button>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {canEdit && (
        <div className="row wrap add-row">
          <Field label="契約（取引先名・物件・契約名で検索）">
            <input className="mono" list="opening-contracts" placeholder="例：大阪ガス" value={add.contract_no} onChange={(e) => setAdd({ ...add, contract_no: e.target.value.trim() })} />
            <datalist id="opening-contracts">
              {[...refs.values()].map((c) => (
                <option key={c.contract_no} value={String(c.contract_no)}>{`${c.vendor_name ?? masters.vendors.find((v) => v.code === c.vendor_code)?.name ?? ''}｜${propertyName(c.property_code)}｜${c.contract_name}`}</option>
              ))}
            </datalist>
            {(() => {
              const c = /^\d+$/.test(add.contract_no) ? refs.get(Number(add.contract_no)) : undefined
              return c ? <span className="small muted">{c.vendor_name}｜{propertyName(c.property_code)}｜{c.contract_name}</span> : null
            })()}
          </Field>
          <Field label="科目"><AccountSelect value={add.account} onChange={(v) => setAdd({ ...add, account: v })} accounts={masters.accounts} filter={(a) => a.is_accrual} /></Field>
          <Field label="金額（正残でプラス）"><MoneyInput value={add.amount} onChange={(v) => setAdd({ ...add, amount: v })} /></Field>
          <Field label="メモ"><input value={add.note} onChange={(e) => setAdd({ ...add, note: e.target.value })} /></Field>
          <button onClick={addOne}>追加</button>
        </div>
      )}
    </section>
  )
}

interface GlBalance { period: string; account_code: number; vendor_code: number; vendor_name: string | null; opening: number; debit: number; credit: number; closing: number; imported_at: string }

/** 取引先別の残高：アプリの残高と、会計ソフトの「共通補助残高一覧表」を突き合わせる */
function VendorReconcile({ period, from, months, rows, refs }: { period: string; from: string; months: string[]; rows: BalanceRow[] | null; refs: Map<number, ContractRef> }) {
  const { masters, propertyName, canEdit } = useSession()
  const accrualCodes = masters.accounts.filter((a) => a.is_accrual).map((a) => a.code)
  const [glAll, setGl] = useState<GlBalance[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<{ name: string; result: GlBalanceResult } | null>(null)
  const [diffOnly, setDiffOnly] = useState(false)
  const [open, setOpen] = useState<string | null>(null)

  const load = useCallback(async () => {
    setGl(null)
    try {
      // 1回に1000行までしか返らないので、期間分を1000行ずつ読む
      const all: GlBalance[] = []
      for (let i = 0; ; i += 1000) {
        const r = check(await supabase.from('ct_gl_balances').select('*').gte('period', from).lte('period', period)
          .order('period').order('account_code').order('vendor_code').range(i, i + 999)) as GlBalance[]
        all.push(...r)
        if (r.length < 1000) break
      }
      setGl(all)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [period, from])
  useEffect(() => { load() }, [load])
  const gl = useMemo(() => glAll?.filter((g) => g.period === period) ?? null, [glAll, period])
  const [view, setView] = useState<'month' | 'trend'>('month')
  const [measure, setMeasure] = useState<'app' | 'gl' | 'diff'>('diff')

  // 月別推移：科目×取引先 → 月ごとのアプリ残高・会計残高
  const trend = useMemo(() => {
    type Cell = { app: number; gl: number | null }
    type T = { key: string; account: number; vendor: number | null; name: string; cells: Map<string, Cell>; contracts: Set<number> }
    const m = new Map<string, T>()
    const get = (account: number, vendor: number | null) => {
      const key = `${account}|${vendor ?? ''}`
      let t = m.get(key)
      if (!t) { t = { key, account, vendor, name: masters.vendors.find((v) => v.code === vendor)?.name ?? '', cells: new Map(), contracts: new Set() }; m.set(key, t) }
      return t
    }
    const cell = (t: T, p: string) => { let c = t.cells.get(p); if (!c) { c = { app: 0, gl: null }; t.cells.set(p, c) } return c }
    ;(rows ?? []).forEach((r) => {
      const c = r.contract_no ? refs.get(r.contract_no) : undefined
      const t = get(r.account_code, c?.vendor_code ?? null)
      if (!t.name && c?.vendor_name) t.name = c.vendor_name
      cell(t, r.period).app += Number(r.closing)
      if (r.contract_no && Number(r.closing) !== 0) t.contracts.add(r.contract_no)
    })
    ;(glAll ?? []).forEach((g) => {
      const t = get(g.account_code, g.vendor_code)
      if (!t.name && g.vendor_name) t.name = g.vendor_name
      const c = cell(t, g.period)
      c.gl = (c.gl ?? 0) + Number(g.closing)
    })
    return [...m.values()]
      .filter((t) => [...t.cells.values()].some((c) => c.app !== 0 || (c.gl ?? 0) !== 0))
      .sort((a, b) => a.account - b.account || (a.vendor ?? 0) - (b.vendor ?? 0))
  }, [rows, glAll, refs, masters.vendors])
  const glMonths = new Set((glAll ?? []).map((g) => g.period))
  const valueOf = (c: { app: number; gl: number | null } | undefined, p: string): number | null => {
    if (measure === 'app') return c?.app ?? 0
    if (!glMonths.has(p)) return null
    if (measure === 'gl') return c?.gl ?? 0
    return (c?.gl ?? 0) - (c?.app ?? 0)
  }

  function exportTrend() {
    const head = ['科目コード', '科目名', '取引先コード', '取引先', '区分', ...months.map((p) => p.slice(0, 7))]
    const body: (string | number)[][] = []
    trend.forEach((t) => {
      const an = masters.accounts.find((a) => a.code === t.account)?.name ?? ''
      ;([['アプリ', 'app'], ['会計', 'gl'], ['差額', 'diff']] as const).forEach(([label, k]) => {
        body.push([t.account, an, t.vendor ?? '', t.name, label, ...months.map((p) => {
          const c = t.cells.get(p)
          if (k === 'app') return c?.app ?? 0
          if (!glMonths.has(p)) return ''
          return k === 'gl' ? (c?.gl ?? 0) : (c?.gl ?? 0) - (c?.app ?? 0)
        })])
      })
    })
    downloadCsvUtf8([head, ...body], `取引先別残高_${months[0]?.slice(0, 7)}_${period.slice(0, 7)}.csv`)
  }

  async function onFile(f: File | undefined) {
    setError(null); setMsg(null); setPending(null)
    if (!f) return
    try {
      const buf = new Uint8Array(await f.arrayBuffer())
      const { default: Encoding } = await import('encoding-japanese')
      const text = Encoding.convert(buf, { to: 'UNICODE', from: Encoding.detect(buf) || 'SJIS', type: 'string' }) as unknown as string
      setPending({ name: f.name, result: readGlBalances(text, accrualCodes) })
    } catch (e) {
      setError(`ファイルを読み込めませんでした：${(e as Error).message}`)
    }
  }

  async function save() {
    if (!pending) return
    setBusy(true); setError(null)
    try {
      // その月の分は入れ替える（取り込み直しても重ならない）
      check(await supabase.from('ct_gl_balances').delete().eq('period', period))
      const data = pending.result.rows.map((r) => ({ ...r, period }))
      for (let i = 0; i < data.length; i += 500) check(await supabase.from('ct_gl_balances').insert(data.slice(i, i + 500)))
      setMsg(`${monthLabel(period)}の会計残高を ${data.length} 行取り込みました`)
      setPending(null)
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // 科目×取引先で、アプリ残高と会計残高を並べる
  const lines = useMemo(() => {
    type Line = { key: string; account: number; vendor: number | null; name: string; app: number; gl: number | null; contracts: BalanceRow[] }
    const m = new Map<string, Line>()
    const get = (account: number, vendor: number | null) => {
      const key = `${account}|${vendor ?? ''}`
      let l = m.get(key)
      if (!l) {
        l = { key, account, vendor, name: masters.vendors.find((v) => v.code === vendor)?.name ?? '', app: 0, gl: null, contracts: [] }
        m.set(key, l)
      }
      return l
    }
    ;(rows ?? []).filter((r) => r.period === period).forEach((r) => {
      const c = r.contract_no ? refs.get(r.contract_no) : undefined
      const l = get(r.account_code, c?.vendor_code ?? null)
      if (!l.name && c?.vendor_name) l.name = c.vendor_name
      l.app += Number(r.closing)
      if (Number(r.closing) !== 0 || Number(r.debit) !== 0 || Number(r.credit) !== 0) l.contracts.push(r)
    })
    ;(gl ?? []).forEach((g) => {
      const l = get(g.account_code, g.vendor_code)
      l.gl = (l.gl ?? 0) + Number(g.closing)
      if (!l.name && g.vendor_name) l.name = g.vendor_name
    })
    return [...m.values()]
      .filter((l) => l.app !== 0 || (l.gl ?? 0) !== 0)
      .sort((a, b) => a.account - b.account || (a.vendor ?? 0) - (b.vendor ?? 0))
  }, [rows, gl, refs, period, masters.vendors])

  const hasGl = (gl ?? []).length > 0
  const shown = lines.filter((l) => !diffOnly || !hasGl || l.app !== (l.gl ?? 0))
  const accounts = [...new Set(lines.map((l) => l.account))]
  const accName = (c: number) => masters.accounts.find((a) => a.code === c)?.name ?? ''
  const importedAt = gl?.[0]?.imported_at

  return (
    <>
      <ErrorBox error={error} />
      {msg && <Notice>{msg}</Notice>}
      <section className="card">
        <h2>{monthLabel(period)}　会計ソフトの残高を取り込む</h2>
        <p className="muted small">
          月末を締めたら、会計ソフトの「共通補助残高一覧表（月次）」（部門なし）を CSV で出力して取り込みます。
          対象月は画面右上の「〜」側の月です。取り込むのは経過勘定の科目（{accrualCodes.join('・')}）だけで、同じ月を取り込み直すと入れ替わります。
        </p>
        {canEdit && <input type="file" accept=".csv,text/csv" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = '' }} />}
        {importedAt && <p className="muted small">取込済み：{new Date(importedAt).toLocaleString('ja-JP')}（{gl?.length}行）</p>}
        {pending && (
          <div className="sub-grid">
            <p>
              {pending.name}：取り込む行 <b>{pending.result.rows.length}</b> 行
              （対象外の科目 {pending.result.otherAccounts} 行は読み飛ばし）
            </p>
            <ul className="small">
              {[...new Set(pending.result.rows.map((r) => r.account_code))].map((a) => (
                <li key={a}>{a} {accName(a)}：{pending.result.rows.filter((r) => r.account_code === a).length} 取引先　月末残高 {yen(pending.result.rows.filter((r) => r.account_code === a).reduce((s, r) => s + r.closing, 0))}</li>
              ))}
            </ul>
            {pending.result.skipped.length > 0 && (
              <ul className="danger-text small">{pending.result.skipped.slice(0, 10).map((s) => <li key={s.line}>{s.line}行目：{s.reason}</li>)}</ul>
            )}
            <button className="primary" disabled={busy || pending.result.rows.length === 0} onClick={save}>{monthLabel(period)}分として取り込む</button>
            <button onClick={() => setPending(null)}>やめる</button>
          </div>
        )}
      </section>

      <div className="toolbar">
        <span className="seg">
          <button className={view === 'month' ? 'on' : ''} onClick={() => setView('month')}>{monthLabel(period)}の残高</button>
          <button className={view === 'trend' ? 'on' : ''} onClick={() => setView('trend')}>月別推移</button>
        </span>
        {view === 'trend' && (
          <>
            <label>表示
              <select value={measure} onChange={(e) => setMeasure(e.target.value as typeof measure)}>
                <option value="diff">差額（会計 − アプリ）</option>
                <option value="app">アプリの残高</option>
                <option value="gl">会計の残高</option>
              </select>
            </label>
            <button onClick={exportTrend} disabled={!rows || !glAll}>CSV出力</button>
            <span className="muted small">期間は画面右上で選びます。会計の残高・差額は、一覧表を取り込んだ月だけ表示します（取込なしは「—」）</span>
          </>
        )}
      </div>

      {view === 'trend' && (!rows || !glAll ? <Loading /> : (
        [...new Set(trend.map((t) => t.account))].map((a) => {
          const ts = trend.filter((t) => t.account === a)
          return (
            <section className="card" key={a}>
              <h2>{a} {accName(a)}</h2>
              <div className="table-wrap">
                <table className="data compact matrix">
                  <thead><tr><th>取引先</th>{months.map((p) => <th key={p} className="r">{monthLabel(p)}{measure !== 'app' && !glMonths.has(p) && <div className="muted small">未取込</div>}</th>)}</tr></thead>
                  <tbody>
                    {ts.map((t) => (
                      <Fragment key={t.key}>
                        <tr className="clickable" onClick={() => setOpen(open === t.key ? null : t.key)}>
                          <td className="nowrap"><span className="mono">{t.vendor ?? '—'}</span>　{t.name || (t.vendor == null ? '（取引先未設定）' : '')}<span className="muted small">　{open === t.key ? '▲' : '▼'}</span></td>
                          {months.map((p) => {
                            const v = valueOf(t.cells.get(p), p)
                            return <td key={p} className={`r mono${measure === 'diff' && v ? ' neg' : ''}`}>{v == null ? '—' : measure === 'diff' && v === 0 ? '一致' : v === 0 ? '0' : yen(v)}</td>
                          })}
                        </tr>
                        {open === t.key && (
                          <>
                            {([['アプリ', 'app'], ['会計', 'gl'], ['差額', 'diff']] as const).map(([label, k]) => (
                              <tr key={k} className="sub-row">
                                <td className="small">　└ {label}</td>
                                {months.map((p) => {
                                  const c = t.cells.get(p)
                                  const v = k === 'app' ? (c?.app ?? 0) : !glMonths.has(p) ? null : k === 'gl' ? (c?.gl ?? 0) : (c?.gl ?? 0) - (c?.app ?? 0)
                                  return <td key={p} className={`r mono small${k === 'diff' && v ? ' neg' : ''}`}>{v == null ? '—' : yen(v)}</td>
                                })}
                              </tr>
                            ))}
                            {[...t.contracts].map((no) => {
                              const c = refs.get(no)
                              return (
                                <tr key={no} className="sub-row">
                                  <td className="small" colSpan={months.length + 1}>　└ 契約 {c ? <Link to={`/contracts/${c.id}`}>{no}</Link> : no}　{c ? propertyName(c.property_code) : ''} {c?.contract_name}</td>
                                </tr>
                              )
                            })}
                          </>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>合計</td>
                      {months.map((p) => {
                        const vs = ts.map((t) => valueOf(t.cells.get(p), p))
                        return <td key={p} className="r mono">{vs.every((v) => v == null) ? '—' : yen(vs.reduce<number>((s, v) => s + (v ?? 0), 0))}</td>
                      })}
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>
          )
        })
      ))}

      {view === 'month' && (!rows || !gl ? <Loading /> : (
        <>
          <div className="toolbar">
            <label className="check"><input type="checkbox" checked={diffOnly} onChange={(e) => setDiffOnly(e.target.checked)} disabled={!hasGl} /> 差額がある取引先だけ</label>
            {!hasGl && <span className="muted small">この月の会計残高はまだ取り込まれていません（アプリの残高だけ表示しています）</span>}
          </div>
          {accounts.map((a) => {
            const ls = shown.filter((l) => l.account === a)
            const all = lines.filter((l) => l.account === a)
            const sum = (f: (l: (typeof lines)[number]) => number) => all.reduce((s, l) => s + f(l), 0)
            return (
              <section className="card" key={a}>
                <h2>{a} {accName(a)}</h2>
                <table className="data compact">
                  <thead>
                    <tr><th>取引先</th><th className="r">アプリの残高</th>{hasGl && <><th className="r">会計の残高</th><th className="r">差額（アプリ以外）</th></>}</tr>
                  </thead>
                  <tbody>
                    {ls.map((l) => {
                      const diff = (l.gl ?? 0) - l.app
                      return (
                        <Fragment key={l.key}>
                          <tr className={l.contracts.length ? 'clickable' : ''} onClick={() => l.contracts.length && setOpen(open === l.key ? null : l.key)}>
                            <td>
                              <span className="mono">{l.vendor ?? '—'}</span>　{l.name || (l.vendor == null ? '（取引先未設定）' : '')}
                              {l.vendor === 999999 && <span className="muted small">　取引先を決めずに入れた仕訳の合計（中身は会計ソフトの補助元帳で確認）</span>}
                              {l.contracts.length > 0 && <span className="muted small">　{open === l.key ? '▲' : '▼'} 契約 {l.contracts.length}件</span>}
                            </td>
                            <td className="r mono">{l.app || l.contracts.length ? yen(l.app) : '—'}</td>
                            {hasGl && <>
                              <td className="r mono">{l.gl == null ? '—' : yen(l.gl)}</td>
                              <td className={`r mono${diff !== 0 ? ' neg' : ''}`}>{diff === 0 ? '一致' : yen(diff)}</td>
                            </>}
                          </tr>
                          {open === l.key && l.contracts.map((r) => {
                            const c = r.contract_no ? refs.get(r.contract_no) : undefined
                            return (
                              <tr key={`${l.key}-${r.contract_no}`} className="sub-row">
                                <td className="small">　└ {c ? <Link to={`/contracts/${c.id}`}>{r.contract_no}</Link> : r.contract_no}　{c ? propertyName(c.property_code) : ''} {c?.contract_name}</td>
                                <td className="r mono small">{yen(r.closing)}</td>
                                {hasGl && <><td /><td /></>}
                              </tr>
                            )
                          })}
                        </Fragment>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>合計</td>
                      <td className="r mono">{yen(sum((l) => l.app))}</td>
                      {hasGl && <>
                        <td className="r mono">{yen(sum((l) => l.gl ?? 0))}</td>
                        <td className="r mono">{yen(sum((l) => (l.gl ?? 0) - l.app))}</td>
                      </>}
                    </tr>
                  </tfoot>
                </table>
              </section>
            )
          })}
        </>
      ))}
    </>
  )
}
