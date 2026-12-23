// rou.video 数据层：SSR HTML 解析。只取内容链接，不碰广告位/登录。
export const BASE = "https://rou.video"
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1"

// --- 繁转简（界面文字用；标题优先用页面自带的简体隐藏块） ---
const T2S: Record<string, string> = { "視": "视", "頻": "频", "劇": "剧", "國": "国", "產": "产", "傳": "传", "選": "选", "熱": "热", "門": "门", "尋": "寻", "類": "类", "標": "标", "籤": "签", "簡": "简", "關": "关", "這": "这", "裡": "里", "麼": "么", "們": "们", "為": "为", "觀": "观", "萬": "万", "週": "周", "結": "结", "連": "连", "載": "载", "態": "态", "剛": "刚", "發": "发", "歡": "欢", "數": "数", "頁": "页", "條": "条", "個": "个", "顯": "显", "從": "从", "開": "开", "還": "还", "沒": "没", "時": "时", "長": "长", "鐘": "钟", "於": "于", "內": "内", "後": "后", "點": "点", "擊": "击", "進": "进", "來": "来", "過": "过", "對": "对", "與": "与", "將": "将", "應": "应", "該": "该", "讓": "让", "給": "给", "說": "说", "話": "话", "語": "语", "認": "认", "識": "识", "讀": "读", "寫": "写", "聽": "听", "見": "见", "買": "买", "賣": "卖", "錢": "钱", "問": "问", "間": "间", "題": "题", "風": "风", "雲": "云", "電": "电", "車": "车", "馬": "马", "龍": "龙", "鳳": "凤", "龜": "龟", "齊": "齐", "齒": "齿", "齡": "龄", "夢": "梦", "貓": "猫", "亂": "乱", "倫": "伦", "單": "单", "親": "亲", "媽": "妈", "課": "课", "膚": "肤", "藝": "艺", "術": "术", "濕": "湿", "掰": "掰", "瘋": "疯", "無": "无", "套": "套", "喬": "乔", "膽": "胆", "約": "约", "紋": "纹", "魚": "鱼", "離": "离", "婦": "妇", "當": "当", "藥": "药", "佔": "占", "兒": "儿", "則": "则", "繩": "绳", "頸": "颈", "絕": "绝", "奪": "夺", "現": "现", "宮": "宫", "綠": "绿", "帽": "帽", "總": "总", "體": "体", "屬": "属", "廠": "厂", "製": "制", "俠": "侠", "懸": "悬", "娛": "娱", "樂": "乐", "襪": "袜", "靈": "灵", "異": "异", "誘": "诱", "學": "学", "寶": "宝", "調": "调", "東": "东", "業": "业", "華": "华", "凍": "冻", "攝": "摄", "陰": "阴", "際": "际", "愛": "爱", "領": "领", "蘿": "萝", "絕": "绝", "鳴": "鸣", "島": "岛", "場": "场", "啟": "启", "頭": "头", "髮": "发", "歡": "欢", "歡": "欢", "選": "选", "門": "门", "尋": "寻", "類": "类", "標": "标", "籤": "签", "精": "精", "絕": "绝" }
export function toSimplified(text: string): string {
  let out = ""
  for (const ch of text) out += T2S[ch] ?? ch
  return out
}

/** 名字匹配：简体输入能筛繁体名（两边都转简体再比），原样也匹配。 */
export function matchesName(name: string, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return name.toLowerCase().includes(q) ||
    toSimplified(name).toLowerCase().includes(toSimplified(q).toLowerCase())
}

export function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
}
export function stripTags(html: string): string {
  return decodeEntities(
    html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ").trim()
}

type FetchData = {
  data(): Promise<{
    toRawString(enc?: string): string | null
    toDecodedString(enc?: string): string
    toUint8Array(): Uint8Array | null
  }>
}

export async function fetchText(path: string): Promise<string> {
  const url = path.startsWith("http") ? path : BASE + path
  const response = await fetch(url, {
    headers: { "User-Agent": UA, "Referer": `${BASE}/home` },
  })
  if (!response.ok) throw new Error(`站点返回 ${response.status}`)
  const raw = typeof (response as Partial<FetchData>).data === "function"
    ? await (response as FetchData).data().catch(() => null)
    : null
  const text = raw?.toRawString("utf-8") ?? raw?.toDecodedString("utf8") ??
    await response.text()
  if (!text) throw new Error("站点返回空内容")
  return text
}

export async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url, {
    headers: { "User-Agent": UA, "Referer": `${BASE}/home` },
  })
  if (!response.ok) throw new Error(`站点返回 ${response.status}`)
  const data = await (response as FetchData).data()
  const bytes = data.toUint8Array()
  if (!bytes) throw new Error("响应不是二进制数据")
  return bytes
}

// --- 卡片 ---
export type Item = {
  id: string
  kind: "video" | "series"
  title: string
  cover: string
  badge: string      // 左上角标：720P / 本周更新 等
  duration: string   // 右下角标：时长 / 全 X 集
  meta: string       // 来源 · 播放量 · 时间
}

const CARD_RE = /<a href="\/(v|s)\/([a-z0-9]{20,})" class="group block min-w-0">([\s\S]*?)<\/a>/g

function parseCard(kind: "video" | "series", id: string, inner: string): Item {
  const imgs = [...inner.matchAll(/<img src="([^"]+)" alt="([^"]*)"/g)]
  const cover = imgs.length ? decodeEntities(imgs[imgs.length - 1][1]) : ""
  const h3 = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? ""
  const hidden = inner.match(/<div class="hidden">([\s\S]*?)<\/div>/)?.[1] ?? ""
  const title = stripTags(hidden) || toSimplified(stripTags(h3)) ||
    toSimplified(decodeEntities(imgs[imgs.length - 1]?.[2] ?? ""))
  // 角标：absolute 的 span，第一个是左上（清晰度/本週更新），带 bottom 的是右下（时长/全X集）
  let badge = ""
  let duration = ""
  for (const m of inner.matchAll(/<span class="[^"]*(?:absolute|bg-\[#071015bd\])[^"]*">([\s\S]*?)<\/span>/g)) {
    const text = stripTags(m[1])
    if (!text) continue
    if (/071015bd/.test(m[0]) || /分|秒|集/.test(text)) duration = text
    else if (!badge) badge = text
  }
  const metaHtml = inner.match(/<div class="flex items-center[^"]*">([\s\S]*?)<\/div>\s*$/)?.[1] ?? ""
  const meta = toSimplified(stripTags(metaHtml).replace(/\s*·\s*/g, " · "))
  return {
    id, kind, title, cover,
    badge: toSimplified(badge), duration: toSimplified(duration), meta,
  }
}

export function parseCards(html: string, kind?: "video" | "series"): Item[] {
  const items: Item[] = []
  const seen = new Set<string>()
  for (const m of html.matchAll(CARD_RE)) {
    const itemKind = m[1] === "v" ? "video" : "series"
    if (kind && itemKind !== kind) continue
    if (seen.has(m[2])) continue
    seen.add(m[2])
    items.push(parseCard(itemKind, m[2], m[3]))
  }
  return items
}

/** 相关视频的横向小卡（左封面右标题），标记和普通卡不同。 */
export function parseRelated(html: string): Item[] {
  const items: Item[] = []
  const re = /<a href="\/v\/([a-z0-9]{20,})" class="group grid[^"]*">([\s\S]*?)<\/a>/g
  for (const m of html.matchAll(re)) {
    const inner = m[2]
    const cover = decodeEntities(inner.match(/<img src="([^"]+)"/)?.[1] ?? "")
    const title = toSimplified(stripTags(inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? ""))
    const duration = stripTags(inner.match(/<span class="absolute bottom[^"]*">([\s\S]*?)<\/span>/)?.[1] ?? "")
    const meta = toSimplified(stripTags(inner.match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ""))
    items.push({ id: m[1], kind: "video", title, cover, badge: "", duration, meta })
  }
  return items
}

export function parseTotal(html: string): number {
  const m = html.match(/([\d,]+)<!-- --> 個結果/)
  return m ? Number(m[1].replace(/,/g, "")) : 0
}

// --- 首页 ---
export type HomeSection = {
  title: string
  morePath: string
  items: Item[]
}
export type HomeData = {
  watching: Item[]   // 大家正在看（剧集大卡）
  sections: HomeSection[]
}

export function parseHome(html: string): HomeData {
  // 大家正在看：轮播封面在 h2 之前，排名列表在 h2 之后
  const watching: Item[] = []
  const watchIdx = html.indexOf("大家正在看</h2>")
  if (watchIdx >= 0) {
    const before = html.slice(Math.max(0, watchIdx - 12000), watchIdx)
    const covers = [...before.matchAll(/<img src="(https:\/\/v\.rn252\.xyz\/m\/[^"]+\.jpg)"/g)]
      .map(m => decodeEntities(m[1]))
    const after = html.slice(watchIdx, html.indexOf("AI短劇</h2>", watchIdx))
    const rows = [...after.matchAll(
      /<a href="\/s\/([a-z0-9]{20,})"[^>]*>[\s\S]*?<span class="block truncate[^"]*">([^<]+)<\/span><small[^>]*>([\s\S]*?)<\/small>/g,
    )]
    rows.forEach((row, i) => {
      watching.push({
        id: row[1], kind: "series",
        title: toSimplified(stripTags(row[2])),
        cover: covers[covers.length - rows.length + i] ?? covers[i] ?? "",
        badge: "", duration: "",
        meta: toSimplified(stripTags(row[3])),
      })
    })
  }
  const sections: HomeSection[] = []
  const parts = html.split(/<h2[^>]*>([^<]+)<\/h2>/)
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const rawTitle = parts[i].trim()
    if (rawTitle === "大家正在看") continue
    const body = parts[i + 1]
    const items = parseCards(body)
    if (!items.length) continue
    const more = body.match(/href="([^"]+)"[^>]*>(?:更多|全部劇集) →<\/a>/)?.[1] ?? ""
    sections.push({
      title: toSimplified(rawTitle),
      morePath: decodeEntities(more),
      items,
    })
  }
  return { watching, sections }
}

// --- 搜索初始页 ---
export function parseSearchHome(html: string): { hot: string[]; weekly: Item[] } {
  const hot: string[] = []
  const hotIdx = html.indexOf("熱門搜尋")
  if (hotIdx >= 0) {
    const seg = html.slice(hotIdx, hotIdx + 6000)
    for (const m of seg.matchAll(/href="\/search\?q=([^"]+)"/g)) {
      try { hot.push(decodeURIComponent(m[1])) } catch { hot.push(m[1]) }
      if (hot.length >= 10) break
    }
  }
  const weeklyIdx = html.indexOf("本週熱門")
  const weekly = weeklyIdx >= 0 ? parseCards(html.slice(weeklyIdx), "video") : []
  return { hot, weekly }
}

export function parseSearchCounts(html: string): { videos: number; series: number } {
  const v = html.match(/影片<span[^>]*>([\d,]+)<\/span>/)
  const s = html.match(/劇集<span[^>]*>([\d,]+)<\/span>/)
  return {
    videos: v ? Number(v[1].replace(/,/g, "")) : 0,
    series: s ? Number(s[1].replace(/,/g, "")) : 0,
  }
}

// --- 分类页子标签 / 剧集标签 ---
export function parseSiblings(html: string): { id: string; count: string }[] {
  const idx = html.indexOf("片商 / 子標籤")
  if (idx < 0) return []
  const seg = html.slice(idx, idx + 20000)
  const out: { id: string; count: string }[] = []
  for (const m of seg.matchAll(/href="\/t\/([^"?]+)(?:\?[^"]*)?"[^>]*>([\s\S]*?)<\/a>/g)) {
    let id = m[1]
    try { id = decodeURIComponent(id) } catch { /* keep */ }
    const text = stripTags(m[2])
    const count = text.match(/([\d,]+)\s*$/)?.[1] ?? ""
    if (id && !out.some(entry => entry.id === id)) out.push({ id, count })
    if (out.length >= 40) break
  }
  return out
}

export function parseSeriesTags(html: string): { id: string; count: string }[] {
  const out: { id: string; count: string }[] = []
  for (const m of html.matchAll(/href="\/series\?tag=([^"&]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    let id = m[1]
    try { id = decodeURIComponent(id) } catch { /* keep */ }
    const text = stripTags(m[2])
    const count = text.match(/([\d,]+)\s*$/)?.[1] ?? ""
    if (id && !out.some(entry => entry.id === id)) out.push({ id, count })
  }
  return out
}

// --- 详情 ---
export type VideoDetail = {
  title: string
  meta: string
  tags: string[]       // 繁体原名（请求用），显示时转简
  description: string  // 空表示无简介
  related: Item[]
  watching: Item[]
  chase: Item[]        // 猜你想追（剧集）
}

function sectionBody(html: string, heading: string): string {
  const idx = html.indexOf(`${heading}</h2>`)
  if (idx < 0) return ""
  const rest = html.slice(idx)
  const next = rest.indexOf("</h2>", heading.length + 10)
  // 下一个 h2 之前；找不到就取到结尾
  const nextH2 = rest.slice(heading.length + 6).search(/<h2[^>]*>/)
  return nextH2 >= 0 ? rest.slice(0, heading.length + 6 + nextH2) : rest
}

export function parseVideoDetail(html: string): VideoDetail {
  const h1 = stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "")
  const hidden = html.match(/<div class="hidden">([^<]{2,120})<\/div>/)?.[1] ?? ""
  const title = stripTags(hidden) || toSimplified(h1)
  const afterH1 = html.slice(html.indexOf("</h1>"))
  const metaMatch = afterH1.match(
    /<div class="flex items-center gap-2 text-xs[^"]*">([\s\S]*?)<\/div>/)
  const meta = metaMatch ? toSimplified(stripTags(metaMatch[1])) : ""
  const tags: string[] = []
  for (const m of html.matchAll(/href="\/t\/([^"?]+)"[^>]*>#\s*<!-- -->([^<]+)<\/a>/g)) {
    let id = m[1]
    try { id = decodeURIComponent(id) } catch { /* keep */ }
    if (!tags.includes(id)) tags.push(id)
  }
  let description = ""
  const desc = html.match(/影片簡介<\/summary><p[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ""
  const descText = stripTags(desc)
  if (descText && descText !== "這部影片還沒有簡介。") description = toSimplified(descText)
  return {
    title, meta, tags, description,
    related: parseRelated(sectionBody(html, "相關視頻")),
    watching: parseCards(sectionBody(html, "大家正在看"), "video"),
    chase: parseCards(sectionBody(html, "猜你想追"), "series"),
  }
}

export type SeriesDetail = {
  title: string
  cover: string
  meta: string
  description: string
  tags: string[]
  episodes: { id: string; no: number; label: string }[]
  similar: Item[]
}

export function parseSeriesDetail(html: string): SeriesDetail {
  const h1 = stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "")
  const hidden = html.match(/<div class="hidden">([^<]{2,120})<\/div>/)?.[1] ?? ""
  const title = stripTags(hidden) || toSimplified(h1)
  const coverImg = [...html.matchAll(/<img src="(https:\/\/v\.rn252\.xyz\/m\/[^"]+\.jpg)"/g)]
    .map(m => decodeEntities(m[1]))
  const afterH1 = html.slice(html.indexOf("</h1>"))
  const metaMatch = afterH1.match(/((?:已完結|連載中)[\s\S]{0,160}?前)/)
  const meta = metaMatch ? toSimplified(stripTags(metaMatch[1])) : ""
  let description = ""
  const descMatch = afterH1.match(/<\/div>\s*<p[^>]*>([\s\S]{10,600}?)<\/p>/)
  if (descMatch) description = toSimplified(stripTags(descMatch[1]))
  const tags: string[] = []
  for (const m of html.matchAll(/href="\/t\/([^"?]+)"[^>]*>#\s*<!-- -->([^<]+)<\/a>/g)) {
    let id = m[1]
    try { id = decodeURIComponent(id) } catch { /* keep */ }
    if (!tags.includes(id)) tags.push(id)
  }
  const episodes: { id: string; no: number; label: string }[] = []
  const seen = new Set<string>()
  for (const m of html.matchAll(/<a href="\/v\/([a-z0-9]{20,})"[^>]*>([\s\S]*?)<\/a>/g)) {
    const text = stripTags(m[2])
    const noMatch = text.match(/^第\s*(\d+)\s*集/)
    if (!noMatch || seen.has(m[1])) continue
    seen.add(m[1])
    episodes.push({ id: m[1], no: Number(noMatch[1]), label: toSimplified(text) })
  }
  episodes.sort((a, b) => a.no - b.no)
  return {
    title,
    cover: coverImg[0] ?? "",
    meta, description, tags, episodes,
    similar: parseCards(sectionBody(html, "你可能也喜歡"), "series"),
  }
}

// --- 探索分类 /cat ---
// 全量数据在 SSR 内嵌的 taxonomy 里（cats/genre/byParent），渲染只露一部分，
// 内嵌的是全的：主分类带 coverImageUrl，子分类 200 个都在 byParent。
export type CatMain = { id: string; count: number; kids: number; cover: string }
export type CatTag = { id: string; count: number }
export type CatGroup = { parent: string; tags: CatTag[] }
export type CategoryData = {
  main: CatMain[]
  genre: CatTag[]
  groups: CatGroup[]
}

function parseCatEntries(seg: string): (CatTag & { kids?: number; cover?: string })[] {
  const out: (CatTag & { kids?: number; cover?: string })[] = []
  const re = /\{id:"([^"]+)",count:(\d+)(?:,kids:(\d+),coverImageUrl:"([^"]*)")?\}/g
  for (const m of seg.matchAll(re)) {
    out.push({
      id: m[1], count: Number(m[2]),
      kids: m[3] ? Number(m[3]) : undefined,
      cover: m[4] ? decodeEntities(m[4]) : undefined,
    })
  }
  return out
}

export function parseCategoryPage(html: string): CategoryData {
  const taxIdx = html.indexOf("taxonomy:")
  const scope = taxIdx >= 0 ? html.slice(taxIdx) : html
  const catsIdx = scope.indexOf("cats:")
  const genreIdx = scope.indexOf("genre:")
  const byIdx = scope.indexOf("byParent:")
  if (catsIdx < 0 || genreIdx < 0 || byIdx < 0) {
    return { main: [], genre: [], groups: [] }
  }
  const main = parseCatEntries(scope.slice(catsIdx, genreIdx)).map(entry => ({
    id: entry.id, count: entry.count,
    kids: entry.kids ?? 0, cover: entry.cover ?? "",
  }))
  const genre = parseCatEntries(scope.slice(genreIdx, byIdx))
    .map(entry => ({ id: entry.id, count: entry.count }))
  let bySeg = scope.slice(byIdx)
  const adsIdx = bySeg.indexOf(",ads:")
  if (adsIdx >= 0) bySeg = bySeg.slice(0, adsIdx)
  const groups: CatGroup[] = []
  const headerRe = /(?:^|[,{])(?:"([^"]+)"|([A-Za-z]+)):\$R\[\d+\]=\[/g
  const headers = [...bySeg.matchAll(headerRe)]
  headers.forEach((header, i) => {
    const start = (header.index ?? 0) + header[0].length
    const end = i + 1 < headers.length ? headers[i + 1].index : bySeg.length
    const tags = parseCatEntries(bySeg.slice(start, end))
      .map(entry => ({ id: entry.id, count: entry.count }))
    groups.push({ parent: header[1] ?? header[2], tags })
  })
  return { main, genre, groups }
}

// --- PNG 包裹解包（播放流） ---
// 清单和分片都是 PNG，真实数据在 roUd chunk 里；首字节 flag，bit0=1 表示 deflate 压缩。
export function unwrapPng(bytes: Uint8Array): Uint8Array {
  const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10]
  if (bytes.length < 8 || PNG_MAGIC.some((b, i) => bytes[i] !== b)) return bytes
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(
      bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    const dataStart = offset + 8
    if (dataStart + length > bytes.length) break
    if (type === "roUd") {
      const flag = bytes[dataStart]
      const payload = bytes.subarray(dataStart + 1, dataStart + length)
      return flag & 1 ? inflate(payload) : payload.slice()
    }
    offset = dataStart + length + 4
  }
  throw new Error("PNG 包裹里没有播放数据")
}

// --- 纯 JS inflate（RFC 1951，zlib 格式带 2 字节头和 Adler 尾） ---
export function inflate(input: Uint8Array): Uint8Array {
  let bytes = input
  // zlib 头：CMF 低 4 位为 8
  if (bytes.length > 2 && (bytes[0] & 0x0f) === 8) bytes = bytes.subarray(2)
  let bitPos = 0
  const readBits = (count: number): number => {
    let value = 0
    for (let i = 0; i < count; i++) {
      const byte = bytes[bitPos >> 3]
      value |= ((byte >> (bitPos & 7)) & 1) << i
      bitPos++
    }
    return value
  }
  type Huffman = { counts: number[]; symbols: number[] }
  const buildHuffman = (lengths: number[]): Huffman => {
    const counts = new Array(16).fill(0)
    for (const len of lengths) counts[len]++
    counts[0] = 0
    const offsets = new Array(16).fill(0)
    for (let i = 1; i < 16; i++) offsets[i] = offsets[i - 1] + counts[i - 1]
    const symbols = new Array(lengths.filter(l => l > 0).length)
    lengths.forEach((len, symbol) => {
      if (len > 0) symbols[offsets[len]++] = symbol
    })
    return { counts, symbols }
  }
  const decodeSymbol = (huff: Huffman): number => {
    let code = 0
    let first = 0
    let index = 0
    for (let len = 1; len <= 15; len++) {
      code |= readBits(1)
      const count = huff.counts[len]
      if (code - first < count) return huff.symbols[index + (code - first)]
      index += count
      first = (first + count) << 1
      code <<= 1
    }
    throw new Error("inflate 解码失败")
  }
  const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
    35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
  const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
    3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
  const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
    257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
  const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
    7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
  const out: number[] = []
  for (;;) {
    const finalBlock = readBits(1)
    const blockType = readBits(2)
    if (blockType === 0) {
      bitPos = Math.ceil(bitPos / 8) * 8
      const length = bytes[bitPos >> 3] | (bytes[(bitPos >> 3) + 1] << 8)
      bitPos += 32
      for (let i = 0; i < length; i++) {
        out.push(bytes[bitPos >> 3])
        bitPos += 8
      }
    } else {
      let litHuff: Huffman
      let distHuff: Huffman
      if (blockType === 1) {
        const litLengths = [
          ...new Array(144).fill(8), ...new Array(112).fill(9),
          ...new Array(24).fill(7), ...new Array(8).fill(8),
        ]
        litHuff = buildHuffman(litLengths)
        distHuff = buildHuffman(new Array(30).fill(5))
      } else if (blockType === 2) {
        const hlit = readBits(5) + 257
        const hdist = readBits(5) + 1
        const hclen = readBits(4) + 4
        const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
        const codeLengths = new Array(19).fill(0)
        for (let i = 0; i < hclen; i++) codeLengths[order[i]] = readBits(3)
        const codeHuff = buildHuffman(codeLengths)
        const lengths: number[] = []
        while (lengths.length < hlit + hdist) {
          const symbol = decodeSymbol(codeHuff)
          if (symbol < 16) {
            lengths.push(symbol)
          } else if (symbol === 16) {
            const repeat = 3 + readBits(2)
            const prev = lengths[lengths.length - 1]
            for (let i = 0; i < repeat; i++) lengths.push(prev)
          } else if (symbol === 17) {
            const repeat = 3 + readBits(3)
            for (let i = 0; i < repeat; i++) lengths.push(0)
          } else {
            const repeat = 11 + readBits(7)
            for (let i = 0; i < repeat; i++) lengths.push(0)
          }
        }
        litHuff = buildHuffman(lengths.slice(0, hlit))
        distHuff = buildHuffman(lengths.slice(hlit, hlit + hdist))
      } else {
        throw new Error("inflate 块类型无效")
      }
      for (;;) {
        const symbol = decodeSymbol(litHuff)
        if (symbol < 256) {
          out.push(symbol)
        } else if (symbol === 256) {
          break
        } else {
          const lengthIndex = symbol - 257
          const length = LENGTH_BASE[lengthIndex] + readBits(LENGTH_EXTRA[lengthIndex])
          const distSymbol = decodeSymbol(distHuff)
          const distance = DIST_BASE[distSymbol] + readBits(DIST_EXTRA[distSymbol])
          let start = out.length - distance
          for (let i = 0; i < length; i++) out.push(out[start++])
        }
      }
    }
    if (finalBlock) break
  }
  return Uint8Array.from(out)
}
