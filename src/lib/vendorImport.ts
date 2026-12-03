// 取引先リスト（会計ソフトの「実在取引先登録リスト(簡略型)」CSV）の読み取り
//   見出し：ｺｰﾄﾞ,正式名称,簡略名称,連想,得意先採用,仕入先採用,資産購入先,資産売却先,リース取引先
//   正式名称にカンマが入っていて列が増える行があるため、後ろの7列を固定として名前を組み立てる
import { parseCsv } from './contractImport'

/** 半角カナだけを全角にする（英数字・記号はそのまま）。濁点・半濁点も1文字にまとめる */
export function toFullWidthKana(s: string): string {
  return s.replace(/[｡-ﾟ]+/g, (run) => run.normalize('NFKC'))
}

export interface VendorRow {
  code: number
  name: string
}

export interface VendorListResult {
  rows: VendorRow[]
  /** 読めなかった行（行番号と理由） */
  skipped: { line: number; reason: string }[]
}

export function readVendorList(text: string): VendorListResult {
  const table = parseCsv(text)
  const rows: VendorRow[] = []
  const skipped: VendorListResult['skipped'] = []
  const seen = new Set<number>()
  table.forEach((cells, i) => {
    const line = i + 1
    const codeText = (cells[0] ?? '').normalize('NFKC').trim()
    if (i === 0 && !/^\d+$/.test(codeText)) return // 見出し
    if (!/^\d+$/.test(codeText)) { skipped.push({ line, reason: `コード「${cells[0] ?? ''}」が数字ではありません` }); return }
    const code = Number(codeText)
    // 正式名称：2列目から「後ろの7列（簡略名称〜リース取引先）」の手前まで
    const nameCells = cells.length > 9 ? cells.slice(1, cells.length - 7) : [cells[1] ?? '']
    const name = toFullWidthKana(nameCells.join(',')).trim()
    if (!name) { skipped.push({ line, reason: '正式名称が空です' }); return }
    if (seen.has(code)) { skipped.push({ line, reason: `コード ${code} が重複しています（後の行を読み飛ばしました）` }); return }
    seen.add(code)
    rows.push({ code, name })
  })
  return { rows, skipped }
}
