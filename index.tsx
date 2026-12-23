import {
  AVPlayerView, Button, HStack, Image, LazyVStack, Navigation,
  NavigationStack, Picker, ProgressView, Rectangle, Script, ScrollView,
  Spacer, Tab as NativeTab, TabView, Text, TextField, VStack, ZStack,
  useEffect, useMemo, useObservable, useRef, useState,
} from "scripting"
import {
  Item, fetchText, parseCards, parseHome, parseSearchCounts,
  parseSearchHome, parseSeriesDetail, parseSeriesTags, parseSiblings,
  parseTotal, parseVideoDetail, toSimplified,
} from "./core"
import { prepareStream } from "./proxy"

type Anim = unknown
type ThumbImage = { width: number; height: number }
const runtime = globalThis as {
  Animation?: { easeOut(duration?: number): Anim }
  withAnimation?: (animation: Anim, body: () => void) => Promise<void>
  AVPlayer?: new () => {
    setSource(url: string): boolean
    play(): void
    pause(): void
    stop(): void
    dispose(): void
    onError?: (message: string) => void
  }
  UIImage?: { fromData(data: unknown): ThumbImage | null; fromFile?(path: string): ThumbImage | null }
  Data?: { fromUint8Array(bytes: Uint8Array): unknown }
  Device?: { screen: { width: number } }
  FileManager?: {
    documentsDirectory: string
    exists(path: string): Promise<boolean>
    existsSync?(path: string): boolean
    createDirectory(path: string, intermediate?: boolean): Promise<void>
    writeAsBytes(path: string, bytes: Uint8Array): Promise<void>
    remove(path: string): Promise<void>
  }
}
const easeOut = (duration: number): Anim | undefined => {
  try { return runtime.Animation?.easeOut(duration) } catch { return undefined }
}
const screenWidth = () => runtime.Device?.screen.width ?? 390
const ACCENT = "#e11d48"
const BG = "#ffffff"
const VERSION = "1.0.0"
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "加载失败，检查网络后重试"

function hideKeyboard() {
  try {
    (globalThis as { Keyboard?: { hide(): void } }).Keyboard?.hide()
  } catch { /* ignore */ }
}

// ---------- 图片：磁盘缓存 + FIFO 队列（封面是明文 jpg） ----------
type LoadedImage = { path: string; image?: ThumbImage }
const imageCache = new Map<string, LoadedImage>()
const imageInflight = new Map<string, Promise<LoadedImage | null>>()
let imageActive = 0
const imageWaiters: { url: string; resolve: () => void }[] = []
function boostImage(url: string) {
  const index = imageWaiters.findIndex(waiter => waiter.url === url)
  if (index > 0) imageWaiters.unshift(imageWaiters.splice(index, 1)[0])
}
function cacheDir(): string | null {
  const docs = runtime.FileManager?.documentsDirectory
  return docs ? `${docs}/rou-video-image-cache` : null
}
function cachePath(url: string): string | null {
  const dir = cacheDir()
  if (!dir) return null
  let hash = 5381
  for (let i = 0; i < url.length; i++) hash = ((hash << 5) + hash + url.charCodeAt(i)) >>> 0
  return `${dir}/${hash.toString(16)}-${url.length}.jpg`
}
const diskMiss = new Set<string>()
function cachedFilePath(url: string): string | null {
  if (diskMiss.has(url)) return null
  const path = cachePath(url)
  if (!path || !runtime.FileManager?.existsSync) return null
  try {
    if (runtime.FileManager.existsSync(path)) return path
  } catch { /* ignore */ }
  diskMiss.add(url)
  return null
}
let cacheDirReady: Promise<void> | null = null
function ensureCacheDir(): Promise<void> {
  if (!cacheDirReady) {
    cacheDirReady = (async () => {
      const dir = cacheDir()
      if (dir && runtime.FileManager && !(await runtime.FileManager.exists(dir))) {
        await runtime.FileManager.createDirectory(dir, true)
      }
    })().catch(() => {})
  }
  return cacheDirReady
}
async function clearImageCache(): Promise<void> {
  imageCache.clear()
  diskMiss.clear()
  const dir = cacheDir()
  if (dir && runtime.FileManager) {
    try { await runtime.FileManager.remove(dir) } catch { /* already gone */ }
  }
  cacheDirReady = null
}

async function loadImage(url: string): Promise<LoadedImage | null> {
  const cached = imageCache.get(url)
  if (cached) return cached
  const onDisk = cachedFilePath(url)
  if (onDisk) {
    const loaded: LoadedImage = { path: onDisk }
    try { loaded.image = runtime.UIImage?.fromFile?.(onDisk) ?? undefined } catch { /* ignore */ }
    imageCache.set(url, loaded)
    return loaded
  }
  const inflight = imageInflight.get(url)
  if (inflight) return inflight
  const task = (async () => {
    if (imageActive >= 6) await new Promise<void>(resolve => imageWaiters.push({ url, resolve }))
    imageActive++
    try {
      const response = await fetch(url, { headers: { "Referer": "https://rou.video/home" } })
      if (!response.ok) return null
      const data = await (response as {
        data(): Promise<{ toUint8Array(): Uint8Array | null }>
      }).data()
      const bytes = data.toUint8Array()
      if (!bytes || bytes.length < 100) return null
      const path = cachePath(url)
      if (!path || !runtime.FileManager) return null
      void ensureCacheDir()
        .then(() => runtime.FileManager!.writeAsBytes(path, bytes))
        .catch(() => {})
      diskMiss.delete(url)
      const loaded: LoadedImage = { path }
      try {
        const plainData = runtime.Data?.fromUint8Array(bytes)
        const image = plainData ? runtime.UIImage?.fromData(plainData) : null
        if (image) loaded.image = image
      } catch { /* ignore */ }
      imageCache.set(url, loaded)
      return loaded
    } catch {
      return null
    } finally {
      imageActive--
      imageWaiters.shift()?.resolve()
      imageInflight.delete(url)
    }
  })()
  imageInflight.set(url, task)
  return task
}

function ImagePlaceholder({ width, height, failed }: {
  width: number; height: number; failed?: boolean
}) {
  return <ZStack frame={{ width, height, alignment: "center" }}
    clipShape={{ type: "rect", cornerRadius: 8 }}>
    <Rectangle fill="rgba(120,120,128,0.12)" frame={{ width, height }} />
    <VStack spacing={4}>
      {failed
        ? <Image systemName="photo" foregroundStyle="secondaryLabel" font="title3" />
        : <ProgressView />}
      <Text font={10} foregroundStyle="secondaryLabel">
        {failed ? "加载失败，点按重试" : "加载中"}
      </Text>
    </VStack>
  </ZStack>
}

function RemoteImage({ url, width, height }: { url: string; width: number; height: number }) {
  const initial = useMemo(() => {
    const cached = imageCache.get(url)
    if (cached) return cached
    const path = cachedFilePath(url)
    if (!path) return null
    const loaded: LoadedImage = { path }
    try { loaded.image = runtime.UIImage?.fromFile?.(path) ?? undefined } catch { /* ignore */ }
    imageCache.set(url, loaded)
    return loaded
  }, [url])
  const image = useObservable<LoadedImage | null>(initial)
  const failed = useObservable(false)
  const started = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function startLoad() {
    if (started.current || image.value || timer.current) return
    timer.current = setTimeout(() => {
      timer.current = null
      if (started.current) return
      started.current = true
      void loadImage(url).then(loaded => {
        if (loaded) image.setValue(loaded)
        else failed.setValue(true)
      })
    }, 150)
  }
  useEffect(() => {
    const fallback = setTimeout(() => startLoad(), 900)
    return () => clearTimeout(fallback)
  }, [])
  if (!url) return <ImagePlaceholder width={width} height={height} failed />
  if (!image.value && failed.value) {
    return <Button buttonStyle="plain" action={() => {
      failed.setValue(false)
      started.current = false
      startLoad()
    }}>
      <ImagePlaceholder width={width} height={height} failed />
    </Button>
  }
  if (!image.value) {
    return <ZStack onScrollVisibilityChange={{
      threshold: 0.1,
      onChanged: (visible: boolean) => { if (visible) { boostImage(url); startLoad() } },
    }}>
      <ImagePlaceholder width={width} height={height} />
    </ZStack>
  }
  return image.value.image
    ? <Image image={image.value.image} resizable scaleToFill
        frame={{ width, height, alignment: "center" }}
        clipShape={{ type: "rect", cornerRadius: 8 }} />
    : <Image key={image.value.path} filePath={image.value.path} resizable scaleToFill
        frame={{ width, height, alignment: "center" }}
        clipShape={{ type: "rect", cornerRadius: 8 }} />
}

// ---------- 卡片 ----------
function Pressable({ action, children }: {
  action: () => void; children: unknown
}) {
  const pressed = useObservable(false)
  return <Button buttonStyle="plain" action={() => {
    pressed.setValue(true)
    setTimeout(() => { pressed.setValue(false); action() }, 120)
  }}>
    <VStack spacing={0}
      background={pressed.value ? "rgba(120,120,128,0.18)" : "rgba(0,0,0,0)"}
      clipShape={{ type: "rect", cornerRadius: 10 }}
      scaleEffect={pressed.value ? 0.97 : 1}
      opacity={pressed.value ? 0.85 : 1}
      animation={{ animation: easeOut(0.15), value: pressed.value }}>
      {children as never}
    </VStack>
  </Button>
}

function VideoCard({ item, width, onOpen }: {
  item: Item; width: number; onOpen: (item: Item) => void
}) {
  const coverH = Math.round(width * 10 / 16)
  return <Pressable action={() => onOpen(item)}>
    <VStack alignment="leading" spacing={4} frame={{ width }}>
      <ZStack alignment="topLeading" frame={{ width, height: coverH }}>
        <RemoteImage url={item.cover} width={width} height={coverH} />
        {item.badge
          ? <Text font={10} foregroundStyle="#111111"
              padding={{ horizontal: 5, vertical: 2 }}
              background="#facc15" clipShape={{ type: "rect", cornerRadius: 4 }}
              offset={{ x: 6, y: 6 }}>{item.badge}</Text>
          : null}
      </ZStack>
      <ZStack alignment="bottomTrailing" frame={{ width, height: 0 }}>
        {item.duration
          ? <Text font={10} foregroundStyle="white"
              padding={{ horizontal: 5, vertical: 2 }}
              background="rgba(7,16,21,0.74)"
              clipShape={{ type: "rect", cornerRadius: 4 }}
              offset={{ x: -6, y: -24 }}>{item.duration}</Text>
          : null}
      </ZStack>
      <Text font="footnote" lineLimit={2} foregroundStyle="primary"
        frame={{ width, alignment: "leading" }}>{item.title}</Text>
      {item.meta
        ? <Text font={11} lineLimit={1} foregroundStyle="secondaryLabel"
            frame={{ width, alignment: "leading" }}>{item.meta}</Text>
        : null}
    </VStack>
  </Pressable>
}

function SeriesCard({ item, width, onOpen }: {
  item: Item; width: number; onOpen: (item: Item) => void
}) {
  const coverH = Math.round(width * 4 / 3)
  return <Pressable action={() => onOpen(item)}>
    <VStack alignment="leading" spacing={4} frame={{ width }}>
      <ZStack alignment="topLeading" frame={{ width, height: coverH }}>
        <RemoteImage url={item.cover} width={width} height={coverH} />
        {item.badge
          ? <Text font={10} foregroundStyle="#111111"
              padding={{ horizontal: 5, vertical: 2 }}
              background="#facc15" clipShape={{ type: "rect", cornerRadius: 4 }}
              offset={{ x: 6, y: 6 }}>{item.badge}</Text>
          : null}
      </ZStack>
      <ZStack alignment="bottomTrailing" frame={{ width, height: 0 }}>
        {item.duration
          ? <Text font={10} foregroundStyle="white"
              padding={{ horizontal: 5, vertical: 2 }}
              background="rgba(7,16,21,0.74)"
              clipShape={{ type: "rect", cornerRadius: 4 }}
              offset={{ x: -6, y: -24 }}>{item.duration}</Text>
          : null}
      </ZStack>
      <Text font="footnote" lineLimit={2} foregroundStyle="primary"
        frame={{ width, alignment: "leading" }}>{item.title}</Text>
      {item.meta
        ? <Text font={11} lineLimit={1} foregroundStyle="secondaryLabel"
            frame={{ width, alignment: "leading" }}>{item.meta}</Text>
        : null}
    </VStack>
  </Pressable>
}

function GridRows({ items, cols, onOpen }: {
  items: Item[]; cols: number; onOpen: (item: Item) => void
}) {
  const cardW = Math.floor((screenWidth() - 24 - (cols - 1) * 12) / cols)
  const rows: Item[][] = []
  for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols))
  return <>
    {rows.map((row, index) =>
      <HStack key={`row-${index}-${row[0].id}`} spacing={12} alignment="top"
        frame={{ maxWidth: "infinity", alignment: "leading" }}>
        {row.map(item => item.kind === "series"
          ? <SeriesCard key={item.id} item={item} width={cardW} onOpen={onOpen} />
          : <VideoCard key={item.id} item={item} width={cardW} onOpen={onOpen} />)}
      </HStack>)}
  </>
}

function StateView({ loading, error, empty, onRetry }: {
  loading: boolean; error: string; empty: boolean; onRetry: () => void
}) {
  if (loading && empty) {
    return <VStack spacing={10} padding={32} frame={{ maxWidth: "infinity" }}>
      <ProgressView />
      <Text font="footnote" foregroundStyle="secondaryLabel">加载中…</Text>
    </VStack>
  }
  if (error && empty) {
    return <VStack spacing={10} padding={32} frame={{ maxWidth: "infinity" }}>
      <Text font="footnote" foregroundStyle="secondaryLabel">{error}</Text>
      <Button title="重试" action={onRetry} />
    </VStack>
  }
  if (!loading && empty) {
    return <Text font="footnote" foregroundStyle="secondaryLabel"
      padding={32} frame={{ maxWidth: "infinity", alignment: "center" }}>
      没有内容
    </Text>
  }
  return null
}

function ChipsRow({ options, value, onPick }: {
  options: { value: string; label: string }[]
  value: string
  onPick: (value: string) => void
}) {
  return <ScrollView axes="horizontal" scrollIndicator="never">
    <HStack spacing={8} padding={{ horizontal: 12, vertical: 2 }}>
      {options.map(option =>
        <Button key={option.value || "all"} buttonStyle="plain"
          action={() => onPick(option.value)}>
          <Text font="footnote"
            foregroundStyle={option.value === value ? "white" : "primary"}
            padding={{ horizontal: 12, vertical: 6 }}
            background={option.value === value ? ACCENT : "rgba(120,120,128,0.14)"}
            clipShape="capsule">{option.label}</Text>
        </Button>)}
    </HStack>
  </ScrollView>
}

function MenuPicker({ title, value, options, onPick }: {
  title: string
  value: string
  options: { value: string; label: string }[]
  onPick: (value: string) => void
}) {
  return <HStack spacing={4}>
    <Text font="footnote" foregroundStyle="secondaryLabel">{title}</Text>
    <Picker value={value} onChanged={onPick} pickerStyle="menu" title={title}>
      {options.map(option =>
        <Text key={option.value || "default"} tag={option.value}>{option.label}</Text>)}
    </Picker>
  </HStack>
}

// ---------- 分页列表（自动加载更多，失败可点按重试） ----------
type PageResult = { items: Item[]; total: number }
function PagedList({ active, resetKey, cols, header, fetchPage, onOpen }: {
  active: boolean
  resetKey: string
  cols: number
  header?: unknown
  fetchPage: (page: number) => Promise<PageResult>
  onOpen: (item: Item) => void
}) {
  const items = useObservable<Item[]>([])
  const page = useObservable(0)
  const total = useObservable(0)
  const loading = useObservable(false)
  const error = useObservable("")
  const startedFor = useRef("")
  const fetchRef = useRef(fetchPage)
  fetchRef.current = fetchPage

  async function load(nextPage: number) {
    if (loading.value) return
    loading.setValue(true)
    error.setValue("")
    try {
      const result = await fetchRef.current(nextPage)
      const merged = nextPage > 1 ? [...items.value, ...result.items] : result.items
      const seen = new Set<string>()
      items.setValue(merged.filter(item => {
        if (seen.has(item.id)) return false
        seen.add(item.id)
        return true
      }))
      page.setValue(nextPage)
      total.setValue(result.total || items.value.length)
    } catch (caught) {
      error.setValue(errorText(caught))
    } finally {
      loading.setValue(false)
    }
  }

  useEffect(() => {
    if (active && startedFor.current !== resetKey) {
      startedFor.current = resetKey
      items.setValue([])
      page.setValue(0)
      total.setValue(0)
      void load(1)
    }
  }, [active, resetKey])

  const hasMore = items.value.length > 0 &&
    (total.value === 0 || items.value.length < total.value)
  return <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
    <LazyVStack alignment="leading" spacing={14}
      padding={{ top: 10, bottom: 40 }}>
      {header as never}
      <VStack alignment="leading" spacing={14} padding={{ horizontal: 12 }}>
        <StateView loading={loading.value} error={error.value}
          empty={!items.value.length} onRetry={() => void load(1)} />
        {items.value.length
          ? <GridRows items={items.value} cols={cols} onOpen={onOpen} />
          : null}
        {hasMore
          ? <Button buttonStyle="plain"
              action={() => { if (!loading.value) void load(page.value + 1) }}>
              <Text font="footnote"
                foregroundStyle={error.value ? ACCENT : "secondaryLabel"}
                padding={10}
                frame={{ maxWidth: "infinity", alignment: "center" }}
                onScrollVisibilityChange={{
                  threshold: 0.1,
                  onChanged: (visible: boolean) => {
                    if (visible && !error.value && !loading.value) {
                      void load(page.value + 1)
                    }
                  },
                }}>
                {loading.value ? "加载中…"
                  : error.value ? "加载失败，点按重试" : "加载更多"}
              </Text>
            </Button>
          : items.value.length
            ? <Text font="footnote" foregroundStyle="secondaryLabel" padding={10}
                frame={{ maxWidth: "infinity", alignment: "center" }}>
                已经到底了
              </Text>
            : null}
      </VStack>
    </LazyVStack>
  </ScrollView>
}

// ---------- 推入页面 ----------
type Push =
  | { type: "item"; item: Item }
  | { type: "category"; tag: string }
  | { type: "seriesList"; tag: string; fresh: boolean; title: string }
  | { type: "videoList"; order: string; title: string }

function pushForItem(item: Item): Push {
  return { type: "item", item }
}

function PushContent({ push }: { push: Push }) {
  if (push.type === "item") {
    return push.item.kind === "series"
      ? <SeriesDetailPage key={push.item.id} initial={push.item} />
      : <VideoDetailPage key={push.item.id} initial={push.item} />
  }
  if (push.type === "category") {
    return <CategoryListPage key={push.tag} initialTag={push.tag} />
  }
  if (push.type === "seriesList") {
    return <SeriesListPage key={`${push.tag}-${push.fresh}`}
      initialTag={push.tag} fresh={push.fresh} title={push.title} />
  }
  return <VideoListPage key={push.order} initialOrder={push.order} title={push.title} />
}

function destination(push: { value: Push | null; setValue: (v: Push | null) => void }) {
  return {
    isPresented: push.value != null,
    onChanged: (value: boolean) => { if (!value) push.setValue(null) },
    content: push.value ? <PushContent push={push.value} /> : <Text>加载中…</Text>,
  }
}

// ---------- 播放器（本地代理 + 原生 AVPlayer，不自动播放） ----------
function PlayerBlock({ videoId }: { videoId: string }) {
  const pipStatus = useObservable()
  const [player, setPlayer] = useState<InstanceType<NonNullable<typeof runtime.AVPlayer>> | null>(null)
  const [status, setStatus] = useState("正在准备播放…")
  useEffect(() => {
    let alive = true
    let av: InstanceType<NonNullable<typeof runtime.AVPlayer>> | null = null
    void (async () => {
      try {
        const stream = await prepareStream(videoId)
        if (!alive) return
        if (!runtime.AVPlayer) { setStatus("拉不到播放地址"); return }
        try {
          const audio = (globalThis as { SharedAudioSession?: {
            setCategory(c: string, o: string[]): Promise<void>
            setActive(a: boolean): Promise<void>
          } }).SharedAudioSession
          await audio?.setCategory("playback", [])
          await audio?.setActive(true)
        } catch { /* ignore */ }
        if (!alive) return
        av = new runtime.AVPlayer()
        av.onError = () => { if (alive) setStatus("播放失败，点按选集重试") }
        if (!av.setSource(stream)) { setStatus("拉不到播放地址"); return }
        setStatus("")
        setPlayer(av)
      } catch {
        if (alive) setStatus("拉不到播放地址")
      }
    })()
    return () => {
      alive = false
      setPlayer(null)
      try { av?.stop(); av?.dispose() } catch { /* ignore */ }
    }
  }, [videoId])
  const width = screenWidth() - 24
  const height = Math.round(width * 9 / 16)
  return <ZStack frame={{ width, height }}
    background={{ style: "black", shape: { type: "rect", cornerRadius: 10 } }}
    clipShape={{ type: "rect", cornerRadius: 10 }}>
    {player
      ? <AVPlayerView player={player} pipStatus={pipStatus}
          renderingMode="controller" showsPlaybackControls
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }} />
      : <VStack spacing={8} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
          {status === "正在准备播放…"
            ? <ProgressView progressViewStyle="circular" tint="white" />
            : null}
          <Text foregroundStyle="white">{status}</Text>
        </VStack>}
  </ZStack>
}

function TagChips({ tags, onTag }: { tags: string[]; onTag: (tag: string) => void }) {
  if (!tags.length) return null
  return <HStack spacing={8}>
    {tags.slice(0, 5).map(tag =>
      <Button key={tag} buttonStyle="plain" action={() => onTag(tag)}>
        <Text font="footnote" foregroundStyle={ACCENT}
          padding={{ horizontal: 10, vertical: 5 }}
          background="rgba(225,29,72,0.08)" clipShape="capsule">
          {`#${toSimplified(tag)}`}
        </Text>
      </Button>)}
  </HStack>
}

// ---------- 视频详情 ----------
function VideoDetailPage({ initial }: { initial: Item }) {
  const detail = useObservable<ReturnType<typeof parseVideoDetail> | null>(null)
  const loading = useObservable(false)
  const error = useObservable("")
  const push = useObservable<Push | null>(null)

  async function load() {
    if (loading.value) return
    loading.setValue(true)
    error.setValue("")
    try {
      detail.setValue(parseVideoDetail(await fetchText(`/v/${initial.id}`)))
    } catch (caught) {
      error.setValue(errorText(caught))
    } finally {
      loading.setValue(false)
    }
  }
  useEffect(() => { void load() }, [])

  const data = detail.value
  return <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background={BG} navigationContainerBackground={BG}
      tabBarVisibility="hidden"
      navigationTitle="视频"
      navigationBarTitleDisplayMode="inline"
      navigationDestination={destination(push)}>
    <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <LazyVStack alignment="leading" spacing={14}
        padding={{ top: 12, leading: 12, trailing: 12, bottom: 40 }}>
        <PlayerBlock key={initial.id} videoId={initial.id} />
        <Text font="headline">{data?.title || initial.title}</Text>
        {data?.meta
          ? <Text font="caption" foregroundStyle="secondaryLabel">{data.meta}</Text>
          : null}
        {data
          ? <TagChips tags={data.tags}
              onTag={tag => push.setValue({ type: "category", tag })} />
          : null}
        {data?.description
          ? <VStack alignment="leading" spacing={6} padding={12}
              background="rgba(120,120,128,0.08)"
              clipShape={{ type: "rect", cornerRadius: 10 }}>
              <Text font="subheadline" foregroundStyle={ACCENT}>影片简介</Text>
              <Text font="footnote" foregroundStyle="secondaryLabel">
                {data.description}
              </Text>
            </VStack>
          : null}
        <StateView loading={loading.value} error={error.value} empty={!data}
          onRetry={() => void load()} />
        {data?.related.length
          ? <VStack alignment="leading" spacing={10}>
              <Text font="headline">相关视频</Text>
              {data.related.map(item =>
                <Pressable key={item.id}
                  action={() => push.setValue(pushForItem(item))}>
                  <HStack spacing={12} alignment="center"
                    frame={{ maxWidth: "infinity", alignment: "leading" }}>
                    <ZStack alignment="bottomTrailing"
                      frame={{ width: 132, height: 74 }}>
                      <RemoteImage url={item.cover} width={132} height={74} />
                    </ZStack>
                    <VStack alignment="leading" spacing={4}>
                      <Text font="footnote" lineLimit={2}>{item.title}</Text>
                      <Text font={11} foregroundStyle="secondaryLabel">
                        {[item.duration, item.meta].filter(Boolean).join(" · ")}
                      </Text>
                    </VStack>
                    <Spacer />
                  </HStack>
                </Pressable>)}
            </VStack>
          : null}
        {data?.watching.length
          ? <VStack alignment="leading" spacing={10}>
              <Text font="headline">大家正在看</Text>
              <GridRows items={data.watching} cols={2}
                onOpen={item => push.setValue(pushForItem(item))} />
            </VStack>
          : null}
        {data?.chase.length
          ? <VStack alignment="leading" spacing={10}>
              <Text font="headline">猜你想追</Text>
              <GridRows items={data.chase} cols={3}
                onOpen={item => push.setValue(pushForItem(item))} />
            </VStack>
          : null}
      </LazyVStack>
    </ScrollView>
  </VStack>
}

// ---------- 剧集详情（选集切换只换流） ----------
function SeriesDetailPage({ initial }: { initial: Item }) {
  const detail = useObservable<ReturnType<typeof parseSeriesDetail> | null>(null)
  const loading = useObservable(false)
  const error = useObservable("")
  const episodeId = useObservable("")
  const push = useObservable<Push | null>(null)

  async function load() {
    if (loading.value) return
    loading.setValue(true)
    error.setValue("")
    try {
      const data = parseSeriesDetail(await fetchText(`/s/${initial.id}`))
      detail.setValue(data)
      if (data.episodes.length && !episodeId.value) {
        episodeId.setValue(data.episodes[0].id)
      }
    } catch (caught) {
      error.setValue(errorText(caught))
    } finally {
      loading.setValue(false)
    }
  }
  useEffect(() => { void load() }, [])

  const data = detail.value
  const currentNo = data?.episodes.find(ep => ep.id === episodeId.value)?.no
  return <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background={BG} navigationContainerBackground={BG}
      tabBarVisibility="hidden"
      navigationTitle="剧集"
      navigationBarTitleDisplayMode="inline"
      navigationDestination={destination(push)}>
    <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <LazyVStack alignment="leading" spacing={14}
        padding={{ top: 12, leading: 12, trailing: 12, bottom: 40 }}>
        {episodeId.value
          ? <PlayerBlock key={episodeId.value} videoId={episodeId.value} />
          : <ZStack frame={{ width: screenWidth() - 24, height: Math.round((screenWidth() - 24) * 9 / 16) }}
              background={{ style: "black", shape: { type: "rect", cornerRadius: 10 } }}
              clipShape={{ type: "rect", cornerRadius: 10 }}>
              {loading.value
                ? <ProgressView progressViewStyle="circular" tint="white" />
                : <Text foregroundStyle="white">拉不到播放地址</Text>}
            </ZStack>}
        <Text font="headline">
          {(data?.title || initial.title) + (currentNo ? ` · 第${currentNo}集` : "")}
        </Text>
        {data?.meta
          ? <Text font="caption" foregroundStyle="secondaryLabel">{data.meta}</Text>
          : initial.meta
            ? <Text font="caption" foregroundStyle="secondaryLabel">{initial.meta}</Text>
            : null}
        {data
          ? <TagChips tags={data.tags}
              onTag={tag => push.setValue({ type: "category", tag })} />
          : null}
        {data?.description
          ? <VStack alignment="leading" spacing={6} padding={12}
              background="rgba(120,120,128,0.08)"
              clipShape={{ type: "rect", cornerRadius: 10 }}>
              <Text font="subheadline" foregroundStyle={ACCENT}>简介</Text>
              <Text font="footnote" foregroundStyle="secondaryLabel">
                {data.description}
              </Text>
            </VStack>
          : null}
        <StateView loading={loading.value} error={error.value} empty={!data}
          onRetry={() => void load()} />
        {data?.episodes.length
          ? <VStack alignment="leading" spacing={10}>
              <Text font="headline">选集</Text>
              {Array.from({ length: Math.ceil(data.episodes.length / 4) }, (_, row) =>
                <HStack key={row} spacing={8}>
                  {data.episodes.slice(row * 4, row * 4 + 4).map(episode =>
                    <Button key={episode.id} buttonStyle="plain"
                      action={() => episodeId.setValue(episode.id)}>
                      <Text font="footnote"
                        foregroundStyle={episode.id === episodeId.value ? "white" : "primary"}
                        frame={{ width: (screenWidth() - 24 - 24) / 4, height: 40 }}
                        background={episode.id === episodeId.value
                          ? ACCENT : "rgba(120,120,128,0.14)"}
                        clipShape={{ type: "rect", cornerRadius: 8 }}>
                        {`第${episode.no}集`}
                      </Text>
                    </Button>)}
                </HStack>)}
            </VStack>
          : null}
        {data?.similar.length
          ? <VStack alignment="leading" spacing={10}>
              <Text font="headline">你可能也喜欢</Text>
              <GridRows items={data.similar} cols={3}
                onOpen={item => push.setValue(pushForItem(item))} />
            </VStack>
          : null}
      </LazyVStack>
    </ScrollView>
  </VStack>
}

// ---------- 列表页 ----------
const TAXONOMY = ["自拍流出", "國產AV", "探花", "日本", "麻豆傳媒", "OnlyFans"]
const VIDEO_SORTS = [
  { value: "createdAt", label: "最新发布" },
  { value: "viewCount", label: "最多观看" },
  { value: "likeCount", label: "最多喜欢" },
]
const SERIES_SORTS = [
  { value: "updated", label: "最新更新" },
  { value: "hot", label: "最多观看" },
  { value: "likes", label: "最多喜欢" },
  { value: "most", label: "集数最多" },
]
const SERIES_STATUS = [
  { value: "all", label: "全部状态" },
  { value: "ongoing", label: "连载中" },
  { value: "completed", label: "已完结" },
  { value: "fresh", label: "本周更新" },
]

function pageShell(title: string, push: {
  value: Push | null; setValue: (v: Push | null) => void
}, children: unknown) {
  return <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background={BG} navigationContainerBackground={BG}
      tabBarVisibility="hidden"
      navigationTitle={title}
      navigationBarTitleDisplayMode="inline"
      navigationDestination={destination(push)}>
    {children as never}
  </VStack>
}

/** 视频库 / 最新视频：分类 chip + 排序，chip 在本页切换来源。 */
function VideoListPage({ initialOrder, title, active = true, embedded = false }: {
  initialOrder: string; title: string; active?: boolean; embedded?: boolean
}) {
  const push = useObservable<Push | null>(null)
  const chip = useObservable("")
  const order = useObservable(initialOrder || "createdAt")
  const header = <VStack alignment="leading" spacing={8}>
    <ChipsRow
      options={[{ value: "", label: "全部" },
        ...TAXONOMY.map(tag => ({ value: tag, label: toSimplified(tag) }))]}
      value={chip.value} onPick={value => chip.setValue(value)} />
    <HStack padding={{ horizontal: 12 }}>
      <Spacer />
      <MenuPicker title="排序" value={order.value} options={VIDEO_SORTS}
        onPick={value => order.setValue(value)} />
    </HStack>
  </VStack>
  const list = <PagedList
    active={active}
    resetKey={`video-${chip.value}-${order.value}`}
    cols={2}
    header={header}
    fetchPage={async page => {
      const path = chip.value
        ? `/t/${encodeURIComponent(chip.value)}?order=${order.value}&page=${page}`
        : `/v?order=${order.value}&page=${page}`
      const html = await fetchText(path)
      return { items: parseCards(html, "video"), total: parseTotal(html) }
    }}
    onOpen={item => push.setValue(pushForItem(item))} />
  return embedded
    ? <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        navigationDestination={destination(push)}>{list}</VStack>
    : pageShell(title, push, list)
}

/** 分类列表：主分类 chip + 片商/子标签 chip + 排序。 */
function CategoryListPage({ initialTag }: { initialTag: string }) {
  const push = useObservable<Push | null>(null)
  const tag = useObservable(initialTag)
  const order = useObservable("createdAt")
  const siblings = useObservable<{ id: string; count: string }[]>([])
  const header = <VStack alignment="leading" spacing={8}>
    <ChipsRow
      options={TAXONOMY.map(entry => ({ value: entry, label: toSimplified(entry) }))}
      value={tag.value} onPick={value => tag.setValue(value)} />
    {siblings.value.length
      ? <ChipsRow
          options={siblings.value.map(entry => ({
            value: entry.id,
            label: toSimplified(entry.id) + (entry.count ? ` ${entry.count}` : ""),
          }))}
          value={tag.value} onPick={value => tag.setValue(value)} />
      : null}
    <HStack padding={{ horizontal: 12 }}>
      <Text font="footnote" foregroundStyle="secondaryLabel">
        {toSimplified(tag.value)}
      </Text>
      <Spacer />
      <MenuPicker title="排序" value={order.value} options={VIDEO_SORTS}
        onPick={value => order.setValue(value)} />
    </HStack>
  </VStack>
  const list = <PagedList
    active
    resetKey={`cat-${tag.value}-${order.value}`}
    cols={2}
    header={header}
    fetchPage={async page => {
      const html = await fetchText(
        `/t/${encodeURIComponent(tag.value)}?order=${order.value}&page=${page}`)
      if (page === 1) {
        const found = parseSiblings(html)
        if (found.length) siblings.setValue(found)
      }
      return { items: parseCards(html, "video"), total: parseTotal(html) }
    }}
    onOpen={item => push.setValue(pushForItem(item))} />
  return pageShell(toSimplified(initialTag), push, list)
}

/** 剧集库 / AI短剧 / 最新剧集：标签 chip + 状态 + 排序。 */
function SeriesListPage({ initialTag, fresh, title, active = true, embedded = false }: {
  initialTag: string; fresh: boolean; title: string
  active?: boolean; embedded?: boolean
}) {
  const push = useObservable<Push | null>(null)
  const tag = useObservable(initialTag)
  const status = useObservable(fresh ? "fresh" : "all")
  const sort = useObservable("updated")
  const tags = useObservable<{ id: string; count: string }[]>([
    { id: "AI短劇", count: "" }, { id: "現代", count: "" }, { id: "都市", count: "" },
    { id: "熟女", count: "" }, { id: "大男主", count: "" }, { id: "亂倫", count: "" },
    { id: "後宮", count: "" }, { id: "綠帽", count: "" },
  ])
  const header = <VStack alignment="leading" spacing={8}>
    <ChipsRow
      options={[{ value: "", label: "全部" },
        ...tags.value.map(entry => ({
          value: entry.id,
          label: toSimplified(entry.id) + (entry.count ? ` ${entry.count}` : ""),
        }))]}
      value={tag.value} onPick={value => tag.setValue(value)} />
    <HStack spacing={16} padding={{ horizontal: 12 }}>
      <Spacer />
      <MenuPicker title="排序" value={sort.value} options={SERIES_SORTS}
        onPick={value => sort.setValue(value)} />
      <MenuPicker title="状态" value={status.value} options={SERIES_STATUS}
        onPick={value => status.setValue(value)} />
    </HStack>
  </VStack>
  const list = <PagedList
    active={active}
    resetKey={`series-${tag.value}-${status.value}-${sort.value}`}
    cols={3}
    header={header}
    fetchPage={async page => {
      const params = new URLSearchParams()
      if (tag.value) params.set("tag", tag.value)
      if (status.value !== "all") params.set("f", status.value)
      if (sort.value !== "updated") params.set("s", sort.value)
      params.set("page", String(page))
      const html = await fetchText(`/series?${params.toString()}`)
      if (page === 1) {
        const found = parseSeriesTags(html)
        if (found.length) tags.setValue(found)
      }
      return { items: parseCards(html, "series"), total: parseTotal(html) }
    }}
    onOpen={item => push.setValue(pushForItem(item))} />
  return embedded
    ? <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        navigationDestination={destination(push)}>{list}</VStack>
    : pageShell(title, push, list)
}

// ---------- 首页 ----------
function HomePage({ active, onSearch }: { active: boolean; onSearch: () => void }) {
  const data = useObservable<ReturnType<typeof parseHome> | null>(null)
  const loading = useObservable(false)
  const error = useObservable("")
  const push = useObservable<Push | null>(null)
  const started = useRef(false)

  async function load() {
    if (loading.value) return
    loading.setValue(true)
    error.setValue("")
    try {
      data.setValue(parseHome(await fetchText("/home")))
    } catch (caught) {
      error.setValue(errorText(caught))
    } finally {
      loading.setValue(false)
    }
  }
  useEffect(() => {
    if (active && !started.current) {
      started.current = true
      void load()
    }
  }, [active])

  function openMore(section: { title: string; morePath: string }) {
    const path = section.morePath
    if (!path) return
    if (path.startsWith("/series")) {
      const tag = path.includes("tag=")
        ? decodeURIComponent(path.split("tag=")[1].split("&")[0]) : ""
      push.setValue({
        type: "seriesList", tag,
        fresh: path.includes("f=fresh"), title: section.title,
      })
    } else if (path.startsWith("/t/")) {
      const tag = decodeURIComponent(path.slice(3).split("?")[0])
      push.setValue({ type: "category", tag })
    } else {
      push.setValue({
        type: "videoList",
        order: path.includes("order=likeCount") ? "likeCount" : "createdAt",
        title: section.title,
      })
    }
  }

  const home = data.value
  return <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      navigationDestination={destination(push)}>
    <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <LazyVStack alignment="leading" spacing={18}
        padding={{ top: 12, bottom: 40 }}>
        <VStack padding={{ horizontal: 12 }}>
        <Button buttonStyle="plain" action={onSearch}>
          <HStack spacing={8} padding={{ horizontal: 14, vertical: 10 }}
            frame={{ width: screenWidth() - 24, alignment: "leading" }}
            background="rgba(120,120,128,0.12)" clipShape="capsule">
            <Image systemName="magnifyingglass" foregroundStyle="secondaryLabel" />
            <Text foregroundStyle="secondaryLabel">找影片</Text>
            <Spacer />
          </HStack>
        </Button>
        </VStack>
        <StateView loading={loading.value} error={error.value} empty={!home}
          onRetry={() => void load()} />
        {home?.watching.length
          ? <VStack alignment="leading" spacing={10}>
              <Text font="headline" padding={{ horizontal: 12 }}>大家正在看</Text>
              <ScrollView axes="horizontal" scrollIndicator="never">
                <HStack spacing={12} padding={{ horizontal: 12 }}>
                  {home.watching.map((item, index) => {
                    const width = Math.round(screenWidth() * 0.72)
                    const height = Math.round(width * 9 / 16)
                    return <Pressable key={item.id}
                      action={() => push.setValue(pushForItem(item))}>
                      <VStack alignment="leading" spacing={6} frame={{ width }}>
                        <ZStack alignment="topLeading" frame={{ width, height }}>
                          <RemoteImage url={item.cover} width={width} height={height} />
                          <Text font="title3" foregroundStyle="white"
                            padding={{ horizontal: 8, vertical: 2 }}
                            background={ACCENT}
                            clipShape={{ type: "rect", cornerRadius: 6 }}
                            offset={{ x: 8, y: 8 }}>{String(index + 1)}</Text>
                        </ZStack>
                        <Text font="subheadline" lineLimit={1}>{item.title}</Text>
                        <Text font={11} foregroundStyle="secondaryLabel">{item.meta}</Text>
                      </VStack>
                    </Pressable>
                  })}
                </HStack>
              </ScrollView>
            </VStack>
          : null}
        {home?.sections.map(section =>
          <VStack key={section.title} alignment="leading" spacing={10}
              padding={{ horizontal: 12 }}>
            <HStack>
              <Text font="headline">{section.title}</Text>
              <Spacer />
              {section.morePath
                ? <Button buttonStyle="plain" action={() => openMore(section)}>
                    <Text font="footnote" foregroundStyle="secondaryLabel">更多 →</Text>
                  </Button>
                : null}
            </HStack>
            <GridRows
              items={section.items.slice(0, section.items[0]?.kind === "series" ? 6 : 6)}
              cols={section.items[0]?.kind === "series" ? 3 : 2}
              onOpen={item => push.setValue(pushForItem(item))} />
          </VStack>)}
      </LazyVStack>
    </ScrollView>
  </VStack>
}

// ---------- 分类栏 ----------
const CATEGORIES = [
  { tag: "國產AV", label: "国产AV", icon: "film.fill", series: false },
  { tag: "探花", label: "探花", icon: "camera.fill", series: false },
  { tag: "自拍流出", label: "自拍流出", icon: "iphone", series: false },
  { tag: "OnlyFans", label: "OnlyFans", icon: "star.fill", series: false },
  { tag: "日本", label: "日本", icon: "globe.asia.australia.fill", series: false },
  { tag: "AI短劇", label: "AI短剧", icon: "sparkles", series: true },
]
function CategoryPage() {
  const push = useObservable<Push | null>(null)
  const tileW = Math.floor((screenWidth() - 24 - 12) / 2)
  const rows = [CATEGORIES.slice(0, 2), CATEGORIES.slice(2, 4), CATEGORIES.slice(4, 6)]
  return <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      navigationDestination={destination(push)}>
    <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <LazyVStack alignment="leading" spacing={14}
        padding={{ top: 12, leading: 12, trailing: 12, bottom: 40 }}>
        <Text font="headline">探索分类</Text>
        {rows.map((row, index) =>
          <HStack key={index} spacing={12}>
            {row.map(category =>
              <Pressable key={category.tag} action={() => push.setValue(
                category.series
                  ? { type: "seriesList", tag: category.tag, fresh: false, title: category.label }
                  : { type: "category", tag: category.tag })}>
                <VStack alignment="leading" spacing={10}
                  frame={{ width: tileW, height: 92, alignment: "leading" }}
                  padding={14}
                  background="rgba(225,29,72,0.07)"
                  clipShape={{ type: "rect", cornerRadius: 12 }}>
                  <Image systemName={category.icon} foregroundStyle={ACCENT} font="title3" />
                  <Text font="headline">{category.label}</Text>
                </VStack>
              </Pressable>)}
          </HStack>)}
      </LazyVStack>
    </ScrollView>
  </VStack>
}

// ---------- 搜索（无历史） ----------
const SEARCH_FILTERS = [
  { value: "", label: "全部" },
  { value: "國產AV", label: "国产AV" },
  { value: "探花", label: "探花" },
  { value: "自拍流出", label: "自拍流出" },
  { value: "OnlyFans", label: "OnlyFans" },
  { value: "日本", label: "日本" },
  { value: "麻豆傳媒", label: "麻豆传媒" },
]
const SEARCH_SORTS = [
  { value: "", label: "相关度" },
  { value: "createdAt:desc", label: "最新发布" },
  { value: "viewCount:desc", label: "最多播放" },
  { value: "likeCount:desc", label: "最多喜欢" },
]

function SearchPage({ active }: { active: boolean }) {
  const push = useObservable<Push | null>(null)
  const keyword = useObservable("")
  const submitted = useObservable("")
  const tab = useObservable("video")
  const filter = useObservable("")
  const sort = useObservable("")
  const counts = useObservable({ videos: 0, series: 0 })
  const hot = useObservable<string[]>([])
  const weekly = useObservable<Item[]>([])
  const homeLoading = useObservable(false)
  const homeError = useObservable("")
  const started = useRef(false)

  async function loadHome() {
    if (homeLoading.value) return
    homeLoading.setValue(true)
    homeError.setValue("")
    try {
      const data = parseSearchHome(await fetchText("/search"))
      hot.setValue(data.hot)
      weekly.setValue(data.weekly)
    } catch (caught) {
      homeError.setValue(errorText(caught))
    } finally {
      homeLoading.setValue(false)
    }
  }
  useEffect(() => {
    if (active && !started.current) {
      started.current = true
      void loadHome()
    }
  }, [active])

  function submit(word: string) {
    const clean = word.trim()
    if (!clean) return
    hideKeyboard()
    keyword.setValue(clean)
    submitted.setValue(clean)
  }

  const searching = submitted.value.length > 0
  return <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      navigationDestination={destination(push)}>
    <HStack spacing={8} padding={{ horizontal: 12, vertical: 10 }}>
      <HStack spacing={8} padding={{ horizontal: 12, vertical: 8 }}
        background="rgba(120,120,128,0.12)" clipShape="capsule">
        <Image systemName="magnifyingglass" foregroundStyle="secondaryLabel" />
        <TextField title="搜索" prompt="搜索影片、剧集、标签"
          value={keyword.value} onChanged={value => keyword.setValue(value)}
          onSubmit={() => submit(keyword.value)} />
        {keyword.value
          ? <Button buttonStyle="plain" accessibilityLabel="清除" action={() => {
              keyword.setValue("")
              submitted.setValue("")
            }}>
              <Image systemName="xmark.circle.fill" foregroundStyle="tertiaryLabel" />
            </Button>
          : null}
      </HStack>
      <Button buttonStyle="plain" action={() => submit(keyword.value)}>
        <Text font="subheadline" foregroundStyle="white"
          padding={{ horizontal: 14, vertical: 8 }}
          background={ACCENT} clipShape="capsule">搜索</Text>
      </Button>
    </HStack>
    {searching
      ? <PagedList
          active
          resetKey={`search-${submitted.value}-${tab.value}-${filter.value}-${sort.value}`}
          cols={tab.value === "series" ? 3 : 2}
          header={<VStack alignment="leading" spacing={8}>
            <VStack padding={{ horizontal: 12 }}>
              <Picker value={tab.value} onChanged={value => tab.setValue(value)}
                  pickerStyle="segmented" title="类型">
                <Text tag="video">{`影片 ${counts.value.videos.toLocaleString()}`}</Text>
                <Text tag="series">{`剧集 ${counts.value.series.toLocaleString()}`}</Text>
              </Picker>
            </VStack>
            <ChipsRow options={SEARCH_FILTERS} value={filter.value}
              onPick={value => filter.setValue(value)} />
            <HStack padding={{ horizontal: 12 }}>
              <Spacer />
              <MenuPicker title="排序" value={sort.value} options={SEARCH_SORTS}
                onPick={value => sort.setValue(value)} />
            </HStack>
          </VStack>}
          fetchPage={async page => {
            const params = new URLSearchParams()
            params.set("q", submitted.value)
            if (filter.value) params.set("t", filter.value)
            if (sort.value) params.set("sort", sort.value)
            if (tab.value === "series") params.set("tab", "series")
            params.set("page", String(page))
            const html = await fetchText(`/search?${params.toString()}`)
            if (page === 1) counts.setValue(parseSearchCounts(html))
            return {
              items: parseCards(html, tab.value === "series" ? "series" : "video"),
              total: parseTotal(html),
            }
          }}
          onOpen={item => push.setValue(pushForItem(item))} />
      : <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
          <LazyVStack alignment="leading" spacing={18}
            padding={{ top: 8, leading: 12, trailing: 12, bottom: 40 }}>
            <StateView loading={homeLoading.value} error={homeError.value}
              empty={!hot.value.length && !weekly.value.length}
              onRetry={() => void loadHome()} />
            {hot.value.length
              ? <VStack alignment="leading" spacing={10}>
                  <Text font="headline">热门搜索</Text>
                  {[0, 1].map(row =>
                    <HStack key={row} spacing={8}>
                      {hot.value.slice(row * 5, row * 5 + 5).map((word, index) =>
                        <Button key={word} buttonStyle="plain"
                          action={() => submit(word)}>
                          <Text font="footnote" padding={{ horizontal: 10, vertical: 6 }}
                            background="rgba(120,120,128,0.12)" clipShape="capsule">
                            {`${String(row * 5 + index + 1).padStart(2, "0")} ${word}`}
                          </Text>
                        </Button>)}
                    </HStack>)}
                </VStack>
              : null}
            {weekly.value.length
              ? <VStack alignment="leading" spacing={10}>
                  <Text font="headline">本周热门</Text>
                  <GridRows items={weekly.value} cols={2}
                    onOpen={item => push.setValue(pushForItem(item))} />
                </VStack>
              : null}
          </LazyVStack>
        </ScrollView>}
  </VStack>
}

// ---------- 根界面：原生五栏 ----------
const TABS = [
  { title: "首页", icon: "house.fill" },
  { title: "视频", icon: "play.rectangle.fill" },
  { title: "剧集", icon: "tv.fill" },
  { title: "分类", icon: "square.grid.2x2.fill" },
  { title: "搜索", icon: "magnifyingglass" },
]

function TabShell({ index, active, notice, onSettings, onSearch }: {
  index: number
  active: boolean
  notice: string
  onSettings: () => void
  onSearch: () => void
}) {
  const dismiss = Navigation.useDismiss()
  return <NavigationStack>
    <ZStack alignment="bottom"
      frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background={BG} navigationContainerBackground={BG}
      navigationTitle="肉视频"
      navigationBarTitleDisplayMode="inline"
      toolbar={{
        cancellationAction: <Button title="退出" action={() => dismiss()} />,
        primaryAction: <Button accessibilityLabel="设置" buttonStyle="plain"
          action={onSettings}>
          <Image systemName="gearshape" />
        </Button>,
      }}>
      {index === 0
        ? <HomePage active={active} onSearch={onSearch} />
        : index === 1
          ? <VideoListPage initialOrder="createdAt" title="视频"
              active={active} embedded />
          : index === 2
            ? <SeriesListPage initialTag="" fresh={false} title="剧集"
                active={active} embedded />
            : index === 3
              ? <CategoryPage />
              : <SearchPage active={active} />}
      {notice
        ? <Text font="caption" foregroundStyle="white"
            padding={{ horizontal: 14, vertical: 8 }}
            background="rgba(0,0,0,0.72)" clipShape="capsule"
            offset={{ x: 0, y: -16 }}>{notice}</Text>
        : null}
    </ZStack>
  </NavigationStack>
}

function RootView() {
  const selection = useObservable<number>(0)
  const notice = useObservable("")

  async function openSettings() {
    const choice = await Dialog.actionSheet({
      title: `设置 · 版本 ${VERSION}`,
      actions: [{ label: "清理图片缓存", destructive: true }],
    })
    if (choice === 0) {
      await clearImageCache()
      notice.setValue("图片缓存已清理")
      setTimeout(() => notice.setValue(""), 2500)
    }
  }

  return <TabView selection={selection}>
    {TABS.map((tab, index) =>
      <NativeTab key={tab.title} title={tab.title}
        systemImage={tab.icon} value={index}>
        <TabShell index={index} active={selection.value === index}
          notice={notice.value}
          onSettings={() => void openSettings()}
          onSearch={() => selection.setValue(4)} />
      </NativeTab>)}
  </TabView>
}

async function main() {
  try {
    await Navigation.present({
      element: <RootView />,
      modalPresentationStyle: "fullScreen",
    })
  } catch {
    await Dialog.alert({
      title: "肉视频",
      message: "脚本界面启动失败，请更新 Scripting 后重试。",
      buttonLabel: "好",
    })
  } finally {
    Script.exit()
  }
}

void main()
