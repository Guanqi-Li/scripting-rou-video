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
