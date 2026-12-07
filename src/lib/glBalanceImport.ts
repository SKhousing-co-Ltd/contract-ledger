// 会計ソフトの「共通補助残高一覧表（月次）」CSV の読み取り
//   見出し：科目コード,科目名称,コード,取引先,前月残高,当月借方,当月貸方,当月残高
//   金額は "1,234" のようにカンマ入り。「＊＊合計＊＊」の行（取引先コードが空）は読み飛ばす
import { parseCsv } from './contractImport'
import { toFullWidthKana } from './vendorImport'

export interface GlBalanceRow {
  account_code: number
  vendor_code: number
  vendor_name: string
  opening: number
  debit: number
  credit: number
  closing: number
}

export interface GlBalanceResult {
  rows: GlBalanceRow[]
  /** 対象外の科目として読み飛ばした行数 */
  otherAccounts: number
  skipped: { line: number; reason: string }[]
}

const money = (s: string | undefined) => {
  const t = (s ?? '').normalize('NFKC').replace(/[,\s]/g, '')
  if (!t) return 0
  const n = Number(t)
  return Number.isFinite(n) ? n : NaN
}

export function readGlBalances(text: string, accounts: number[]): GlBalanceResult {
  const table = parseCsv(text)
  const rows: GlBalanceRow[] = []
  const skipped: GlBalanceResult['skipped'] = []
  let otherAccounts = 0
  const head = (table[0] ?? []).map((c) => c.trim())
  if (head.includes('部門コード')) {
    return { rows, otherAccounts, skipped: [{ line: 1, reason: '部門別の一覧です。部門なしの「共通補助残高一覧表（月次）」を出力して取り込んでください' }] }
  }
  table.forEach((cells, i) => {
    const line = i + 1
    const acc = (cells[0] ?? '').normalize('NFKC').trim()
    if (i === 0 && !/^\d+$/.test(acc)) return // 見出し
    if (!/^\d+$/.test(acc)) { if (cells.some((c) => c.trim())) skipped.push({ line, reason: '科目コードが数字ではありません' }); return }
    const code = (cells[2] ?? '').normalize('NFKC').trim()
    if (!code) return // 合計行
    if (!accounts.includes(Number(acc))) { otherAccounts++; return }
    if (!/^\d+$/.test(code)) { skipped.push({ line, reason: `取引先コード「${cells[2]}」が数字ではありません` }); return }
    const [opening, debit, credit, closing] = [4, 5, 6, 7].map((j) => money(cells[j]))
    if ([opening, debit, credit, closing].some((n) => Number.isNaN(n))) { skipped.push({ line, reason: '金額が読めません' }); return }
    rows.push({ account_code: Number(acc), vendor_code: Number(code), vendor_name: toFullWidthKana(cells[3] ?? '').trim(), opening, debit, credit, closing })
  })
  return { rows, otherAccounts, skipped }
}
