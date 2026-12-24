// 本地播放代理：站点清单和分片都是 PNG 包裹，原生 AVPlayer 不能直连。
// 起一个本地 HttpServer，请求时抓原站、解包 roUd chunk，再以标准 HLS/TS 返回。
import { BASE, fetchBytes, unwrapPng } from "./core"

type HttpRequestLike = { params: Record<string, string>; path: string }
type ServerLike = {
  port: number | null
  state: string
  registerAsyncHandler(
    path: string,
    handler: (req: HttpRequestLike) => Promise<unknown>,
  ): void
  start(options?: { port?: number; forceIPv4?: boolean }): string | null
  stop(): void
}
const runtime = globalThis as {
  HttpServer?: new () => ServerLike
  HttpResponse?: {
    raw(status: number, phrase: string, options?: {
      headers?: Record<string, string>; body?: unknown
    }): unknown
    notFound(): unknown
    internalServerError(): unknown
  }
  Data?: { fromUint8Array(bytes: Uint8Array): unknown }
  Device?: {
    networkInterfaces(): Record<string, {
      address: string; family: string; isInternal: boolean
    }[]>
  }
}

type ManifestCache = {
  text: string; segments: string[]; at: number; portrait: boolean | null
  firstSegment?: Uint8Array   // 探尺寸时拉的第一片，播放器来拿时直接给
}

// --- 本地视频尺寸：解第一片 TS 里的 H.264 SPS ---
// 清单是直达媒体清单、没有 RESOLUTION（实测），详情页也没有宽高；
// AVAsset 探 HLS 轨道在 iOS 上经常返回空（v2.1.0 竖视频没转过来就是
// 这个原因）。分片已经拉到本地了，直接读 SPS 里的真实宽高最可靠。
class BitReader {
  private pos = 0
  constructor(private bytes: Uint8Array) {}
  bit(): number {
    const byte = this.bytes[this.pos >> 3]
    if (byte === undefined) throw new Error("eof")
    const value = (byte >> (7 - (this.pos & 7))) & 1
    this.pos++
    return value
  }
  bits(count: number): number {
    let value = 0
    for (let i = 0; i < count; i++) value = (value << 1) | this.bit()
    return value
  }
  ue(): number {
    let zeros = 0
    while (this.bit() === 0) {
      zeros++
      if (zeros > 31) throw new Error("ue too long")
    }
    return (1 << zeros) - 1 + (zeros ? this.bits(zeros) : 0)
  }
  se(): number {
    const value = this.ue()
    return value % 2 ? (value + 1) / 2 : -value / 2
  }
}

function parseSps(nal: Uint8Array): { width: number; height: number } | null {
  try {
    // RBSP 去转义：00 00 03 -> 00 00
    const rbsp: number[] = []
    for (let i = 1; i < nal.length; i++) {
      if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) {
        continue
      }
      rbsp.push(nal[i])
    }
    const r = new BitReader(new Uint8Array(rbsp))
    const profile = r.bits(8)
    r.bits(8)  // constraint flags
    r.bits(8)  // level
    r.ue()     // sps id
    let chroma = 1
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]
        .includes(profile)) {
      chroma = r.ue()
      if (chroma === 3) r.bit()
      r.ue(); r.ue()          // bit depth luma/chroma minus8
      r.bit()                 // qpprime
      if (r.bit()) {          // seq scaling matrix present：逐个跳过
        const count = chroma !== 3 ? 8 : 12
        for (let i = 0; i < count; i++) {
          if (!r.bit()) continue
          const size = i < 6 ? 16 : 64
          let last = 8
          let next = 8
          for (let j = 0; j < size; j++) {
            if (next !== 0) {
              const delta = r.se()
              next = (last + delta + 256) % 256
            }
            last = next === 0 ? last : next
          }
        }
      }
    }
    r.ue()                    // log2 max frame num minus4
    const pocType = r.ue()
    if (pocType === 0) r.ue()
    else if (pocType === 1) {
      r.bit(); r.se(); r.se()
      const cycles = r.ue()
      for (let i = 0; i < cycles; i++) r.se()
    }
    r.ue()                    // max num ref frames
    r.bit()                   // gaps
    const widthMbs = r.ue() + 1
    const heightMap = r.ue() + 1
    const frameMbsOnly = r.bit()
    if (!frameMbsOnly) r.bit()
    r.bit()                   // direct 8x8
    let cropLeft = 0, cropRight = 0, cropTop = 0, cropBottom = 0
    if (r.bit()) {
      cropLeft = r.ue(); cropRight = r.ue()
      cropTop = r.ue(); cropBottom = r.ue()
    }
    const subWidth = chroma === 1 || chroma === 2 ? 2 : 1
    const subHeight = chroma === 1 ? 2 : 1
    const cropUnitX = chroma === 0 ? 1 : subWidth
    const cropUnitY = chroma === 0 ? 2 - frameMbsOnly
      : subHeight * (2 - frameMbsOnly)
    const width = widthMbs * 16 - (cropLeft + cropRight) * cropUnitX
    const height = (2 - frameMbsOnly) * heightMap * 16 -
      (cropTop + cropBottom) * cropUnitY
    if (width < 16 || height < 16 || width > 7680 || height > 7680) {
      return null
    }
    return { width, height }
  } catch {
    return null
  }
}

/** 从 TS 分片里找 H.264 视频轨的 SPS，读真实宽高。找不到返回 null。 */
export function parseTsDimensions(
  ts: Uint8Array,
): { width: number; height: number } | null {
  if (ts.length < 188 || ts[0] !== 0x47) return null
  // 先找 PMT 里的视频 PID（stream_type 0x1b = H.264）
  let pmtPid = -1
  let videoPid = -1
  const payloadOf = (pkt: Uint8Array): Uint8Array | null => {
    const adaptation = (pkt[3] >> 4) & 3
    if (adaptation === 0 || adaptation === 2) return null
    let offset = 4
    if (adaptation === 3) offset += 1 + pkt[4]
    return offset < 188 ? pkt.subarray(offset) : null
  }
  for (let off = 0; off + 188 <= ts.length && videoPid < 0; off += 188) {
    const pkt = ts.subarray(off, off + 188)
    if (pkt[0] !== 0x47) continue
    const pid = ((pkt[1] & 0x1f) << 8) | pkt[2]
    const payload = payloadOf(pkt)
    if (!payload) continue
    if (pid === 0 && pmtPid < 0) {
      // PAT：pointer_field 后是表，找第一个节目条目的 PMT PID
      let p = 1 + payload[0]
      if (payload[p] !== 0x00) continue
      const sectionLength = ((payload[p + 1] & 0x0f) << 8) | payload[p + 2]
      const end = Math.min(p + 3 + sectionLength - 4, payload.length)
      p += 8
      while (p + 4 <= end) {
        const program = (payload[p] << 8) | payload[p + 1]
        const entryPid = ((payload[p + 2] & 0x1f) << 8) | payload[p + 3]
        if (program !== 0) { pmtPid = entryPid; break }
        p += 4
      }
    } else if (pid === pmtPid) {
      let p = 1 + payload[0]
      if (payload[p] !== 0x02) continue
      const sectionLength = ((payload[p + 1] & 0x0f) << 8) | payload[p + 2]
      const end = Math.min(p + 3 + sectionLength - 4, payload.length)
      const programInfoLength =
        ((payload[p + 10] & 0x0f) << 8) | payload[p + 11]
      p += 12 + programInfoLength
      while (p + 5 <= end) {
        const streamType = payload[p]
        const streamPid = ((payload[p + 1] & 0x1f) << 8) | payload[p + 2]
        const esInfoLength = ((payload[p + 3] & 0x0f) << 8) | payload[p + 4]
        if (streamType === 0x1b) { videoPid = streamPid; break }
        p += 5 + esInfoLength
      }
    }
  }
  if (videoPid < 0) return null
  // 拼视频 PES 载荷，扫 Annex B NAL 找 SPS（type 7）
  const chunks: Uint8Array[] = []
  let total = 0
  for (let off = 0; off + 188 <= ts.length && total < 512 * 1024; off += 188) {
    const pkt = ts.subarray(off, off + 188)
    if (pkt[0] !== 0x47) continue
    const pid = ((pkt[1] & 0x1f) << 8) | pkt[2]
    if (pid !== videoPid) continue
    const payload = payloadOf(pkt)
    if (!payload) continue
    chunks.push(payload)
    total += payload.length
  }
  const data = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) { data.set(chunk, at); at += chunk.length }
  for (let i = 0; i + 4 < data.length; i++) {
    if (data[i] !== 0 || data[i + 1] !== 0) continue
    let nalStart = -1
    if (data[i + 2] === 1) nalStart = i + 3
    else if (data[i + 2] === 0 && data[i + 3] === 1) nalStart = i + 4
    if (nalStart < 0 || nalStart >= data.length) continue
    if ((data[nalStart] & 0x1f) !== 7) continue
    // SPS NAL 到下一个起始码为止
    let end = data.length
    for (let j = nalStart + 1; j + 3 < data.length; j++) {
      if (data[j] === 0 && data[j + 1] === 0 &&
          (data[j + 2] === 1 ||
           (data[j + 2] === 0 && data[j + 3] === 1))) {
        end = j
        break
      }
    }
    const size = parseSps(data.subarray(nalStart, end))
    if (size) return size
  }
  return null
}
const manifests = new Map<string, ManifestCache>()
const MANIFEST_TTL = 10 * 60 * 1000

async function loadManifest(videoId: string, force = false): Promise<ManifestCache> {
  const cached = manifests.get(videoId)
  if (!force && cached && Date.now() - cached.at < MANIFEST_TTL) return cached
  const bytes = await fetchBytes(`${BASE}/api/hls/${videoId}`)
  const plain = unwrapPng(bytes)
  const text = new TextDecoder().decode(plain)
  if (!text.startsWith("#EXTM3U")) throw new Error("播放清单格式不对")
  const segments = text.split(/\r?\n/).filter(line => /^https?:\/\//.test(line.trim()))
  if (!segments.length) throw new Error("播放清单没有分片")
  // 清单若带 RESOLUTION 就直接定方向；没有则由播放器探轨道尺寸。
  const resolution = /RESOLUTION=(\d+)x(\d+)/.exec(text)
  const entry = {
    text, segments, at: Date.now(),
    portrait: resolution
      ? Number(resolution[2]) > Number(resolution[1]) : null,
  }
  manifests.set(videoId, entry)
  return entry
}

function rewrittenManifest(entry: ManifestCache): string {
  let index = 0
  return entry.text.split(/\r?\n/).map(line => {
    if (/^https?:\/\//.test(line.trim())) return `${index++}.ts`
    return line
  }).join("\n")
}

async function loadSegment(videoId: string, index: number): Promise<Uint8Array> {
  let entry = await loadManifest(videoId)
  if (index === 0 && entry.firstSegment) return entry.firstSegment
  let url = entry.segments[index]
  if (!url) throw new Error("分片不存在")
  try {
    return unwrapPng(await fetchBytes(url))
  } catch {
    // 分片地址带时效签名，过期就重拉清单再试一次
    entry = await loadManifest(videoId, true)
    url = entry.segments[index]
    if (!url) throw new Error("分片不存在")
    return unwrapPng(await fetchBytes(url))
  }
}

let server: ServerLike | null = null
let serverPort: number | null = null

function ensureServer(): number {
  if (server && serverPort) return serverPort
  if (!runtime.HttpServer || !runtime.HttpResponse || !runtime.Data) {
    throw new Error("本地播放代理不可用")
  }
  server = new runtime.HttpServer()
  server.registerAsyncHandler("/hls/:id/:file", async req => {
    const videoId = req.params.id ?? ""
    const file = req.params.file ?? ""
    try {
      if (file === "index.m3u8") {
        const entry = await loadManifest(videoId)
        const body = runtime.Data!.fromUint8Array(
          new TextEncoder().encode(rewrittenManifest(entry)))
        return runtime.HttpResponse!.raw(200, "OK", {
          headers: { "Content-Type": "application/vnd.apple.mpegurl" },
          body,
        })
      }
      const index = Number(file.replace(/\.ts$/, ""))
      if (!Number.isInteger(index) || index < 0) return runtime.HttpResponse!.notFound()
      const plain = await loadSegment(videoId, index)
      return runtime.HttpResponse!.raw(200, "OK", {
        headers: { "Content-Type": "video/mp2t" },
        body: runtime.Data!.fromUint8Array(plain),
      })
    } catch {
      return runtime.HttpResponse!.internalServerError()
    }
  })
  const error = server.start({ port: 0, forceIPv4: true })
  if (error || !server.port) {
    server = null
    throw new Error(error || "本地播放代理启动失败")
  }
  serverPort = server.port
  return serverPort
}

// 代理引用计数：详情页推入相关视频时新旧两个播放器会短暂共存，
// 旧的离开不能把新的代理关掉；最后一个使用者归还时才停服务器。
let streamUsers = 0

/** 手机在 WiFi 里的局域网 IPv4（en0 优先）；拿不到返回 null。
 *  投屏时电视要连到手机上的本地服务拿解包后的流，127.0.0.1 电视连不上，
 *  所以播放地址用局域网地址拼（本机播也通），分片在清单里是相对地址，
 *  电视会按同一个主机来拿。 */
function lanAddress(): string | null {
  try {
    const interfaces = runtime.Device?.networkInterfaces() ?? {}
    const names = Object.keys(interfaces).sort((a, b) =>
      (a === "en0" ? -1 : 0) - (b === "en0" ? -1 : 0))
    for (const name of names) {
      if (name === "lo0") continue
      for (const item of interfaces[name] ?? []) {
        if (item.family !== "IPv4" || item.isInternal) continue
        if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/
            .test(item.address)) {
          return item.address
        }
      }
    }
  } catch { /* ignore */ }
  return null
}

/** 先验证清单能拿到，再把本地代理地址给 AVPlayer。拿不到抛错，界面显示拉不到播放地址。
 *  成功即占一份代理引用，离开详情页必须 releaseStream 归还。
 *  地址优先用局域网 IP（投屏电视能连），拿不到回退 127.0.0.1。 */
export async function prepareStream(
  videoId: string, force = false,
): Promise<{ url: string; portrait: boolean | null }> {
  // force：重新拉取时绕过清单缓存，拿新签名地址。
  const entry = await loadManifest(videoId, force)
  // 方向优先从本地视频本身拿：拉第一片解 SPS 宽高（清单没有
  // RESOLUTION）。这片缓存下来，播放器马上就来拿，不多等一趟。
  // 探失败/超时不挡播放，portrait 留 null 由上层兜底。
  if (entry.portrait === null && entry.segments[0]) {
    try {
      const first = await Promise.race([
        (async () => unwrapPng(await fetchBytes(entry.segments[0])))(),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 4000)),
      ])
      if (first) {
        entry.firstSegment = first
        const size = parseTsDimensions(first)
        if (size) entry.portrait = size.height > size.width
      }
    } catch { /* ignore */ }
  }
  const port = ensureServer()
  streamUsers += 1
  const host = lanAddress() ?? "127.0.0.1"
  return {
    url: `http://${host}:${port}/hls/${videoId}/index.m3u8`,
    portrait: entry.portrait,
  }
}

/** 归还一份代理引用；没有使用者时停掉本地服务器并清清单缓存。 */
export function releaseStream(): void {
  streamUsers = Math.max(0, streamUsers - 1)
  if (streamUsers > 0) return
  try { server?.stop() } catch { /* ignore */ }
  server = null
  serverPort = null
  manifests.clear()
}
