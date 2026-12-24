import {
  AVPlayerView, Button, FlowLayout, GeometryReader, HStack, Image,
  LazyHStack, LazyVStack,
  Menu, Navigation, NavigationStack, Picker, ProgressView, Rectangle, Script,
  ScrollView, Slider, Spacer, Tab as NativeTab, TabView, Text, TextField, VStack,
  ZStack, useEffect, useObservable, useRef, useState,
} from "scripting"
import {
  Item, fetchBytes, fetchText, matchesName, parseCards, parseCategoryPage, parseHome,
  parseSearchCounts, parseSearchHome, parseSeriesDetail, parseSeriesTags,
  parseSiblings, parseTotal, parseVideoDetail, toSimplified,
} from "./core"
import { prepareStream, releaseStream } from "./proxy"

type Anim = unknown
type Trans = unknown
const runtime = globalThis as {
  Animation?: {
    easeOut(duration?: number): Anim
    smooth(options?: { duration?: number; extraBounce?: number }): Anim
  }
  Transition?: {
    opacity(): Trans
    offset(position?: { x: number; y: number }): Trans
  }
  withAnimation?: {
    (body: () => void): Promise<void>
    (animation: Anim, body: () => void): Promise<void>
  }
  AVPlayer?: new () => {
    setSource(url: string): boolean
    play(): void
    pause(): void
    stop(): void
    dispose(): void
    rate: number
    defaultRate?: number
    allowsExternalPlayback?: boolean
    currentTime: number
    duration: number
    timeControlStatus?: string
    onReadyToPlay?: () => void
    onEnded?: () => void
    onTimeControlStatusChanged?: (status: string) => void
    onError?: (message: string) => void
  }
  Device?: {
    screen: { width: number; height: number }
    supportedInterfaceOrientations: string[]
    userConfiguredInterfaceOrientations: string[]
  }
  AVAsset?: new (url: string) => {
    loadTracks(mediaType?: string): Promise<{
      loadNaturalSize(): Promise<{ width: number; height: number }>
      loadPreferredTransform(): Promise<{ a: number; b: number }>
    }[]>
  }
  // AirPlay 是运行时全局（Scripting 3.2.2+），不从 scripting 导入。
  AirPlay?: {
    presentRoutePicker(options?: {
      prioritizesVideoDevices?: boolean
    }): Promise<void>
  }
  // Dialog 是运行时全局，不从 scripting 导入（导入得到 undefined）。
  Dialog?: {
    alert(options: {
      title: string; message: string; buttonLabel: string
    }): Promise<void>
  }
}
const easeOut = (duration: number): Anim | undefined => {
  try { return runtime.Animation?.easeOut(duration) } catch { return undefined }
}
const smoothAnim = (): Anim | undefined => {
  try { return runtime.Animation?.smooth({ duration: 0.35 }) } catch { return undefined }
}
// 展开/收起走系统动画：状态变更包进 withAnimation，内容带淡入+上移过渡。
function animateChange(body: () => void) {
  const anim = smoothAnim()
  try {
    if (runtime.withAnimation && anim) void runtime.withAnimation(anim, body)
    else if (runtime.withAnimation) void runtime.withAnimation(body)
    else body()
  } catch { body() }
}
function expandTransition(): Trans | undefined {
  try {
    const t = runtime.Transition
    if (!t) return undefined
    const fade = t.opacity() as { combined?: (other: Trans) => Trans }
    return fade.combined ? fade.combined(t.offset({ x: 0, y: -8 })) : fade
  } catch { return undefined }
}
const screenWidth = () => runtime.Device?.screen.width ?? 390
// 详情页永远竖屏：退出全屏瞬间屏幕尺寸可能还是横屏的，取短边当宽度，
// 避免播放器/选集/推荐按横屏宽度排版、右半边被挡住。
const portraitWidth = () => {
  const screen = runtime.Device?.screen
  return screen ? Math.min(screen.width, screen.height) : 390
}
const ACCENT = "#e11d48"
const BG = "#ffffff"
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "加载失败，检查网络后重试"

function hideKeyboard() {
  try {
    (globalThis as { Keyboard?: { hide(): void } }).Keyboard?.hide()
  } catch { /* ignore */ }
}

// ---------- 图片：每次直接拉取，不保存本地 ----------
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
  const failed = useObservable(false)
  const attempt = useObservable(0)
  if (!url || failed.value) {
    return <Button buttonStyle="plain" action={() => {
      failed.setValue(false)
      attempt.setValue(attempt.value + 1)
    }}>
      <ImagePlaceholder width={width} height={height} failed />
    </Button>
  }
  return <Image key={`${url}#${attempt.value}`} imageUrl={url} resizable scaleToFill
    frame={{ width, height, alignment: "center" }}
    clipShape={{ type: "rect", cornerRadius: 8 }}
    placeholder={<ImagePlaceholder width={width} height={height} />}
    onError={() => failed.setValue(true)} />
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
  const current = options.find(option => option.value === value)?.label ?? ""
  // 标签和值字号统一 subheadline；给足最长选项 + 箭头的横向宽度，一行不折行。
  // 保持紧凑高度（v1.2.0 上下内边距 11 撑出大块空白，真机反馈太高），
  // 只留小内边距，不加背景/边框，不做胶囊。原生 Menu 小下拉框（用户不要
  // v1.4.0 的底部 actionSheet）。label 与 Menu 本身都给显式高度和
  // contentShape，确保整块标签命中——真机上视频栏排序字看得见却点不到、
  // 点击漏到下面视频卡，能点范围与看见位置没对上。
  const longest = Math.max(...options.map(option => option.label.length), 2)
  // 按 subheadline 实际字宽收紧（v1.1.0 的 *17+8 偏宽，剧集两个按钮
  // 并排时间隔看着太宽，用户要求改回去）；4 字仍一行不折、箭头不挤。
  const valueWidth = longest * 15 + 4
  return <Menu
      frame={{ height: 32 }}
      contentShape={{ kind: "interaction", shape: { type: "rect", cornerRadius: 8 } }}
      zIndex={1}
      label={
    <HStack spacing={8}
        padding={{ horizontal: 4, vertical: 4 }}
        frame={{ height: 32 }}
        contentShape={{ kind: "interaction", shape: { type: "rect", cornerRadius: 8 } }}>
      <Text font="subheadline" foregroundStyle="secondaryLabel">{title}</Text>
      <HStack spacing={4} frame={{ width: valueWidth + 16, alignment: "leading" }}>
        <Text font="subheadline" lineLimit={1} foregroundStyle="#007aff"
          frame={{ width: valueWidth, alignment: "leading" }}>{current}</Text>
        <Image systemName="chevron.up.chevron.down" font={11}
          foregroundStyle="#007aff" />
      </HStack>
    </HStack>
  }>
    {options.map(option =>
      <Button key={option.value || "default"} title={option.label}
        systemImage={option.value === value ? "checkmark" : undefined}
        action={() => onPick(option.value)} />)}
  </Menu>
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
  // header（分类 chip + 排序/状态行）放在滚动区内随列表一起滚动
  // （用户不要固定表头）。header 容器垫页面底色并抬到卡片层之上
  // （视觉不变），避免排序行点击漏到下面卡片。
  return <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
    <LazyVStack alignment="leading" spacing={14}
      padding={{ top: 10, bottom: 40 }}>
      {header
        ? <VStack alignment="leading" spacing={0} background={BG} zIndex={1}
            frame={{ maxWidth: "infinity", alignment: "leading" }}>
            {header as never}
          </VStack>
        : null}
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
  | { type: "category"; tag: string; order?: string }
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
    return <CategoryListPage key={`${push.tag}-${push.order ?? ""}`}
      initialTag={push.tag} initialOrder={push.order ?? "createdAt"} />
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
    onChanged: (value: boolean) => {
      if (!value) {
        // 真正 pop 返回（右滑完成/点返回）才触发：全屏进出不触发、
        // 滑一半取消不触发。组件卸载清理真机没触发暂停（详情内容被
        // 导航保留），改在这里暂停缓存播放器，只暂停不释放，保留
        // 进度和不重拉。各页共用 destination，pop 任何推入页时暂停
        // 都无害；从相关视频返回旧详情时暂停的是相关视频播放器。
        pauseCachedPlayer()
        push.setValue(null)
      }
    },
    content: push.value ? <PushContent push={push.value} /> : <Text>加载中…</Text>,
  }
}

// ---------- 手搓播放器（v2.0.0） ----------
// 画面用 AVPlayerView layer 模式（只有画面、没有系统控件），控件全部手搓
// 叠在画面上。打开详情不拉流：封面 + 播放按钮，点播放才走 proxy 解包链
// 拉流并在内嵌播放器里播。全屏是 Navigation.present 的横屏 modal，和
// 内嵌共用同一个 AVPlayer 实例（PlayerSession 持有），进出全屏不重拉、
// 进度接着。绝不在 onDisappear 暂停/释放（全屏触发 disappear，v1.2.0
// 的坑）；退出详情靠 destination() 的 pop 信号暂停，缓存保留进度，
// 再进同一视频不重拉、点播放接着播；换视频/切集才释放旧的。
type AVPlayerInstance = InstanceType<NonNullable<typeof runtime.AVPlayer>>
type CachedPlayer = {
  videoId: string
  player: AVPlayerInstance
  owner: object | null   // 当前使用它的 PlayerSession；离开详情后置空
  session: PlayerSession | null   // 同步暂停状态回界面用
  portrait: boolean | null   // 视频本身是否竖向；null=还没探到
}
let cachedPlayer: CachedPlayer | null = null

/** 只暂停缓存播放器，不释放：保留进度，重新点进同一视频不重拉地址。
 *  由 destination() 的 pop 信号调用。必须连 session 状态一起同步，
 *  只 pause 播放器的话再进来图标还显示播放中、要点两次才能继续
 *  （v2.2.0 实测）。 */
function pauseCachedPlayer() {
  try { cachedPlayer?.player.pause() } catch { /* ignore */ }
  cachedPlayer?.session?.syncPausedOutside()
}

function releaseCachedPlayer() {
  const cached = cachedPlayer
  cachedPlayer = null
  if (!cached) return
  try { cached.player.onError = undefined } catch { /* ignore */ }
  try { cached.player.onEnded = undefined } catch { /* ignore */ }
  try { cached.player.onReadyToPlay = undefined } catch { /* ignore */ }
  try { cached.player.onTimeControlStatusChanged = undefined } catch { /* ignore */ }
  try { cached.player.pause() } catch { /* ignore */ }
  try { cached.player.stop() } catch { /* ignore */ }
  try { cached.player.dispose() } catch { /* ignore */ }
  releaseStream()
}

type Episode = { id: string; no: number; label: string }
type PlayerPhase = "idle" | "loading" | "ready" | "failed"

const fmtTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m)
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`
}

/** 一个详情页一个会话：内嵌与全屏共用，状态变更通知两个界面重绘。 */
class PlayerSession {
  owner: object = {}
  videoId = ""
  title = ""
  episodes: Episode[] = []
  onEpisodeChange: ((id: string) => void) | null = null
  player: AVPlayerInstance | null = null
  phase: PlayerPhase = "idle"
  playing = false
  buffering = false
  ended = false
  error = ""
  current = 0
  duration = 0
  scrubbing = false
  scrubValue = 0
  controls = true
  speed = 1            // 底部栏选的倍速，持续生效
  speed2 = false       // 长按临时 2 倍速
  portrait: boolean | null = null   // 当前视频是否竖向，全屏方向按它定
  hintPortrait: boolean | null = null   // 封面宽高兜底（单视频才用）
  panelOpen = false   // 全屏选集面板打开时不自动隐藏控件
  inFullscreen = false
  private gen = 0
  private wantPlay = false
  private resumeAt = 0
  private streamUrl = ""
  private mounted = false
  private listeners = new Set<() => void>()
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private hideTimer: ReturnType<typeof setTimeout> | null = null

  subscribe(fn: () => void) {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  notify() { this.listeners.forEach(fn => { try { fn() } catch { /* ignore */ } }) }

  get episodeIndex() {
    return this.episodes.findIndex(ep => ep.id === this.videoId)
  }
  get currentEpisode() {
    const index = this.episodeIndex
    return index >= 0 ? this.episodes[index] : null
  }
  /** 全屏方向：本地视频尺寸优先，封面兜底，都没有为 null（不锁方向）。 */
  get orientationPortrait(): boolean | null {
    return this.portrait ?? this.hintPortrait
  }

  /** 外部暂停（返回主界面 pop）后同步状态：图标显示播放三角，
   *  再进来点一次就能继续，不用先点暂停再点播放。 */
  syncPausedOutside() {
    this.wantPlay = false
    this.playing = false
    this.buffering = false
    this.speed2 = false
    this.controls = true
    this.clearHideTimer()
    this.notify()
  }

  setPanelOpen(open: boolean) {
    this.panelOpen = open
    if (open) {
      this.controls = true
      this.clearHideTimer()
    } else {
      this.scheduleHide()
    }
    this.notify()
  }

  /** 详情页挂载：缓存里正是这个视频就接管（暂停态、保留进度、不拉流），
   *  否则停在封面 + 播放按钮，什么都不拉。 */
  attach(videoId: string) {
    this.mounted = true
    if (this.videoId !== videoId) {
      // 选集在详情页里切换时 videoId 先变：已在拉/已就绪的不重置。
      if (this.phase === "idle" || this.phase === "failed") this.videoId = videoId
    }
    const cached = cachedPlayer
    if (cached && cached.videoId === this.videoId &&
        (cached.owner === null || cached.owner === this.owner)) {
      cached.owner = this.owner
      cached.session = this
      if (this.player !== cached.player) {
        this.player = cached.player
        this.phase = "ready"
        this.ended = false
        this.error = ""
        this.portrait = cached.portrait
        this.attachCallbacks(cached.player)
        this.readTimes()
      }
      // 图标必须与播放器实际状态一致：返回时已被暂停就显示播放三角，
      // 点一次继续。同一 session 被导航保留时 playing 可能还是旧值。
      const status = (() => {
        try { return cached.player.timeControlStatus } catch { return undefined }
      })()
      const actuallyPlaying = status === "playing" ||
        status === "waitingToPlayAtSpecifiedRate"
      this.wantPlay = actuallyPlaying
      this.playing = actuallyPlaying
      this.buffering = status === "waitingToPlayAtSpecifiedRate"
      if (!actuallyPlaying) this.controls = true
      this.startPoll()
    } else if (this.player && cachedPlayer?.player !== this.player) {
      // 缓存已被相关视频占用、本页播放器已释放：回到封面，点播放重拉。
      this.player = null
      this.phase = "idle"
      this.playing = false
      this.current = 0
      this.duration = 0
    }
    this.notify()
  }

  /** 离开详情：只暂停断声，播放器留缓存供再进同一视频复用。 */
  detach() {
    this.mounted = false
    this.wantPlay = false
    this.stopPoll()
    this.clearHideTimer()
    if (this.player && cachedPlayer?.player === this.player) {
      try { this.player.pause() } catch { /* ignore */ }
      if (cachedPlayer.owner === this.owner) cachedPlayer.owner = null
    }
    this.syncPausedOutside()
  }

  /** 点内嵌播放按钮：已就绪就接着播（播完则从头），否则拉流后播。 */
  pressPlay(videoId: string) {
    if (this.phase === "ready" && this.player && this.videoId === videoId &&
        cachedPlayer?.player === this.player) {
      if (this.ended) this.seekTo(0)
      this.resume()
      return
    }
    void this.load(videoId, false)
  }

  /** 重新拉取：停掉当前、绕过清单缓存强制重拉当前视频/集、从头播。
   *  拉取中也能点，gen 让旧请求回来时直接作废，不盖新状态。 */
  refetch() {
    if (!this.videoId) return
    void this.load(this.videoId, true)
  }

  playEpisode(id: string) {
    if (id === this.videoId &&
        (this.phase === "ready" || this.phase === "loading")) return
    this.onEpisodeChange?.(id)
    void this.load(id, false)
  }

  stepEpisode(delta: number) {
    const index = this.episodeIndex
    const next = this.episodes[index + delta]
    if (next) this.playEpisode(next.id)
  }

  async load(videoId: string, force: boolean) {
    const gen = ++this.gen
    if (videoId !== this.videoId) this.hintPortrait = null
    this.videoId = videoId
    this.phase = "loading"
    this.playing = false
    this.buffering = false
    this.ended = false
    this.error = ""
    this.wantPlay = true
    this.controls = true
    this.notify()
    const cached = cachedPlayer
    if (!force && cached && cached.videoId === videoId &&
        (cached.owner === null || cached.owner === this.owner)) {
      cached.owner = this.owner
      cached.session = this
      this.player = cached.player
      this.phase = "ready"
      this.portrait = cached.portrait
      this.attachCallbacks(cached.player)
      this.readTimes()
      this.startPoll()
      this.resume()
      this.notify()
      return
    }
    releaseCachedPlayer()
    this.player = null
    this.portrait = null
    let stream: string
    let streamPortrait: boolean | null = null
    try {
      const prepared = await prepareStream(videoId, force)
      stream = prepared.url
      streamPortrait = prepared.portrait
    } catch {
      if (gen === this.gen) {
        this.phase = "failed"
        this.notify()
      }
      return
    }
    if (gen !== this.gen) { releaseStream(); return }
    if (!runtime.AVPlayer) {
      releaseStream()
      this.phase = "failed"
      this.notify()
      return
    }
    try {
      const audio = (globalThis as { SharedAudioSession?: {
        setCategory(c: string, o: string[]): Promise<void>
        setActive(a: boolean): Promise<void>
        configure?(options: {
          category: string; mode?: string; routeSharingPolicy?: string
        }): Promise<void>
      } }).SharedAudioSession
      // longFormVideo 让系统隔空播放按长视频处理；不支持就退回旧设置。
      if (audio?.configure) {
        await audio.configure({
          category: "playback", mode: "moviePlayback",
          routeSharingPolicy: "longFormVideo",
        })
      } else {
        await audio?.setCategory("playback", [])
      }
      await audio?.setActive(true)
    } catch { /* ignore */ }
    if (gen !== this.gen) { releaseStream(); return }
    const av = new runtime.AVPlayer()
    try { av.allowsExternalPlayback = true } catch { /* ignore */ }
    if (!av.setSource(stream)) {
      try { av.dispose() } catch { /* ignore */ }
      releaseStream()
      if (gen === this.gen) {
        this.phase = "failed"
        this.notify()
      }
      return
    }
    cachedPlayer = {
      videoId, player: av, owner: this.mounted ? this.owner : null,
      session: this, portrait: streamPortrait,
    }
    this.player = av
    this.streamUrl = stream
    // 方向在拉流时已从本地第一片读好并缓存（prepareStream），
    // 点全屏直接用；极端情况下没拿到才在就绪后探轨道兜底。
    this.portrait = streamPortrait
    this.phase = "ready"
    if (streamPortrait === null) void this.probePortrait(videoId, stream)
    this.current = 0
    this.duration = 0
    this.attachCallbacks(av)
    this.startPoll()
    if (this.wantPlay && this.mounted) this.resume()
    this.notify()
  }

  /** 本地分片没读到尺寸时的兜底：探播放轨道。HLS 轨道在 iOS 上
   *  经常返回空，所以这只是兜底，主方案是 prepareStream 读分片。
   *  用 127.0.0.1 地址探，避开局域网地址的本地网络限制。 */
  async probePortrait(videoId: string, stream: string) {
    try {
      if (!runtime.AVAsset || this.portrait !== null) return
      const local = stream.replace(/http:\/\/[^/]+/, "http://127.0.0.1")
      const tracks = await new runtime.AVAsset(local).loadTracks("video")
      if (!tracks.length) return
      const size = await tracks[0].loadNaturalSize()
      let width = size.width
      let height = size.height
      try {
        const t = await tracks[0].loadPreferredTransform()
        if (Math.abs(t.b) > Math.abs(t.a)) { width = size.height; height = size.width }
      } catch { /* ignore */ }
      if (!width || !height || this.videoId !== videoId) return
      this.portrait = height > width
      if (cachedPlayer?.videoId === videoId) {
        cachedPlayer.portrait = this.portrait
      }
      this.notify()
    } catch { /* 探不到就不锁方向，封面兜底 */ }
  }

  /** 封面宽高兜底（只单视频调用；剧集封面是海报不能代表每集）。
   *  本地尺寸拿到后以本地为准，这里只填 hintPortrait。 */
  async probeCoverHint(cover: string) {
    if (!cover || this.hintPortrait !== null) return
    try {
      const bytes = await fetchBytes(cover)
      let width = 0
      let height = 0
      if (bytes[0] === 0x89 && bytes[1] === 0x50) {
        // PNG IHDR
        const view = new DataView(bytes.buffer, bytes.byteOffset)
        width = view.getUint32(16)
        height = view.getUint32(20)
      } else {
        // JPEG SOF0/1/2
        let i = 2
        while (i + 9 < bytes.length) {
          if (bytes[i] !== 0xff) { i++; continue }
          const marker = bytes[i + 1]
          if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
            height = (bytes[i + 5] << 8) | bytes[i + 6]
            width = (bytes[i + 7] << 8) | bytes[i + 8]
            break
          }
          const length = (bytes[i + 2] << 8) | bytes[i + 3]
          if (length < 2) break
          i += 2 + length
        }
      }
      if (width > 0 && height > 0) {
        this.hintPortrait = height > width
        this.notify()
      }
    } catch { /* ignore */ }
  }

  private attachCallbacks(av: AVPlayerInstance) {
    av.onReadyToPlay = () => {
      if (this.player !== av) return
      // 播放器一就绪就确认方向（拉流时没读到的在这里补探一次）。
      if (this.portrait === null && this.streamUrl) {
        void this.probePortrait(this.videoId, this.streamUrl)
      }
      this.readTimes()
      if (this.wantPlay && this.mounted && !this.playing) this.resume()
      this.notify()
    }
    av.onTimeControlStatusChanged = (status: string) => {
      if (this.player !== av) return
      // 用户意图为准：已暂停却报在播（长按松手写 rate 等误恢复），
      // 立刻再暂停，图标不被状态回调带偏。
      if (!this.wantPlay &&
          (status === "playing" ||
           status === "waitingToPlayAtSpecifiedRate")) {
        try { av.pause() } catch { /* ignore */ }
        this.playing = false
        this.buffering = false
        this.notify()
        return
      }
      this.buffering = status === "waitingToPlayAtSpecifiedRate" &&
        this.wantPlay
      if (status === "playing") this.error = ""
      this.notify()
    }
    av.onEnded = () => {
      if (this.player !== av) return
      this.playing = false
      this.buffering = false
      const next = this.episodes[this.episodeIndex + 1]
      if (next) {
        this.playEpisode(next.id)   // 播完自动下一集
        return
      }
      this.ended = true
      this.controls = true
      this.clearHideTimer()
      this.notify()
    }
    av.onError = () => {
      if (this.player !== av) return
      if (this.current <= 0 && !this.playing) {
        this.phase = "failed"
      } else {
        this.error = "播放卡住了，可点重新拉取"
        this.controls = true
      }
      this.notify()
    }
  }

  resume() {
    if (!this.player) return
    this.wantPlay = true
    this.resumeAt = Date.now()
    this.ended = false
    // 用 defaultRate 定起播速度，不直接写 rate：给暂停中的播放器写
    // 非零 rate 等于恢复播放，正是 v2.0.0 暂停失效的根因（长按手势
    // 松手回调无条件把 rate 写回 1，刚暂停就被顶回去播）。
    try {
      this.player.defaultRate = this.speed2 ? 2 : this.speed
    } catch { /* ignore */ }
    try { this.player.play() } catch { /* ignore */ }
    this.playing = true
    this.scheduleHide()
    this.notify()
  }

  pause() {
    this.wantPlay = false
    this.speed2 = false
    try { this.player?.pause() } catch { /* ignore */ }
    this.playing = false
    this.buffering = false
    this.controls = true
    this.clearHideTimer()
    this.notify()
  }

  togglePlay() {
    if (this.phase !== "ready" || !this.player) return
    // 以播放器实际状态为准：已被外部暂停时点一次就继续。
    let status: string | undefined
    try { status = this.player.timeControlStatus } catch { /* ignore */ }
    if (this.wantPlay && status !== "paused") this.pause()
    else {
      if (this.ended) this.seekTo(0)
      this.resume()
    }
  }

  /** 底部栏倍速：选了持续生效。只在正在播时写 rate，暂停时只记下，
   *  下次起播用 defaultRate 带上，绝不靠写 rate 把暂停顶成播放。 */
  setSpeed(value: number) {
    this.speed = value
    try {
      if (this.player) this.player.defaultRate = value
      if (this.player && this.wantPlay && !this.speed2) {
        this.player.rate = value
      }
    } catch { /* ignore */ }
    this.showControls()
  }

  seekTo(seconds: number) {
    if (!this.player) return
    const max = this.duration > 0 ? this.duration : seconds
    const target = Math.min(Math.max(0, seconds), max)
    try { this.player.currentTime = target } catch { /* ignore */ }
    this.current = target
    if (target < max) this.ended = false
    this.notify()
  }

  seekBy(delta: number) {
    this.seekTo((this.scrubbing ? this.scrubValue : this.current) + delta)
    this.showControls()
  }

  setSpeed2(on: boolean) {
    if (on && !this.wantPlay) return   // 暂停时长按不误播
    this.speed2 = on
    // 松手回到所选倍速；暂停状态绝不写 rate，否则等于恢复播放。
    try {
      if (this.player && this.wantPlay) {
        this.player.rate = on ? 2 : this.speed
      }
    } catch { /* ignore */ }
    this.notify()
  }

  showControls() {
    this.controls = true
    this.scheduleHide()
    this.notify()
  }

  toggleControls() {
    this.controls = !this.controls
    if (this.controls) this.scheduleHide()
    else this.clearHideTimer()
    this.notify()
  }

  private scheduleHide() {
    this.clearHideTimer()
    if (!this.playing || this.panelOpen) return
    this.hideTimer = setTimeout(() => {
      this.controls = false
      this.notify()
    }, 3000)
  }
  private clearHideTimer() {
    if (this.hideTimer) clearTimeout(this.hideTimer)
    this.hideTimer = null
  }

  private readTimes() {
    if (!this.player) return
    try {
      const duration = this.player.duration
      if (Number.isFinite(duration) && duration > 0) this.duration = duration
      const current = this.player.currentTime
      if (Number.isFinite(current) && current >= 0) {
        this.current = current
        if (!this.scrubbing) this.scrubValue = current
      }
    } catch { /* ignore */ }
  }

  private startPoll() {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => {
      if (!this.player || cachedPlayer?.player !== this.player) return
      const beforeCurrent = Math.floor(this.current)
      const beforeDuration = Math.floor(this.duration)
      const beforePlaying = this.playing
      this.readTimes()
      try {
        const status = this.player.timeControlStatus
        if (status) {
          // 轮询只同步缓冲状态，不覆盖用户暂停/播放意图。
          this.buffering = this.wantPlay &&
            status === "waitingToPlayAtSpecifiedRate"
          if (!this.wantPlay && status === "playing") {
            try { this.player.pause() } catch { /* ignore */ }
          }
          // 系统层面暂停（返回/来电等）后同步图标；起播后 1.5 秒内
          // 状态可能短暂报 paused，不误判。
          if (this.wantPlay && status === "paused" &&
              Date.now() - this.resumeAt > 1500 && !this.ended) {
            this.syncPausedOutside()
          }
        }
      } catch { /* ignore */ }
      if (Math.floor(this.current) !== beforeCurrent ||
          Math.floor(this.duration) !== beforeDuration ||
          this.playing !== beforePlaying) {
        this.notify()
      }
    }, 500)
  }
  private stopPoll() {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
  }
}

function useSession(session: PlayerSession) {
  const [, setTick] = useState(0)
  useEffect(() => session.subscribe(() => setTick(tick => tick + 1)), [session])
}

function PlayerIconButton({ icon, size = 20, action, disabled, hitSize }: {
  icon: string; size?: number; action: () => void; disabled?: boolean
  hitSize?: number   // 点击范围边长（图标大小不变）
}) {
  const hit = hitSize ?? size + 20
  return <Button buttonStyle="plain" action={action}>
    <Image systemName={icon} font={size} foregroundStyle="white"
      frame={{ width: hit, height: hit }}
      contentShape="rect"
      shadow={{ color: "rgba(0,0,0,0.85)", radius: 4, x: 0, y: 1 }}
      opacity={disabled ? 0.35 : 1} />
  </Button>
}

/** 全屏中间三按钮：纯白色图标 + 黑底阴影，不要液态玻璃；
 *  点击范围保持整个圆的直径大小。 */
function CenterIconButton({ icon, size, diameter, action }: {
  icon: string; size: number; diameter: number; action: () => void
}) {
  return <Button buttonStyle="plain" action={action}>
    <Image systemName={icon} font={size} foregroundStyle="white"
      frame={{ width: diameter, height: diameter }}
      contentShape="circle"
      shadow={{ color: "rgba(0,0,0,0.85)", radius: 5, x: 0, y: 1 }} />
  </Button>
}

function ProgressRow({ session, compact, showNext }: {
  session: PlayerSession; compact?: boolean; showNext?: boolean
}) {
  const index = session.episodeIndex
  const hasNext = session.episodes.length > 0 &&
    index >= 0 && index < session.episodes.length - 1
  const duration = session.duration > 0 ? session.duration : 1
  const value = Math.min(
    session.scrubbing ? session.scrubValue : session.current, duration)
  return <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
    {showNext
      ? <PlayerIconButton icon="forward.end.fill" size={18}
          disabled={!hasNext}
          action={() => { if (hasNext) session.stepEpisode(1) }} />
      : null}
    <Text font={11} foregroundStyle="white"
      shadow={{ color: "rgba(0,0,0,0.85)", radius: 4, x: 0, y: 1 }}>
      {fmtTime(session.scrubbing ? session.scrubValue : session.current)}
    </Text>
    <Slider min={0} max={duration} step={1} value={value}
      onChanged={(next: number) => {
        session.scrubValue = next
        if (!session.scrubbing) session.scrubbing = true
        session.notify()
      }}
      onEditingChanged={(editing: boolean) => {
        if (editing) {
          session.scrubbing = true
          session.controls = true
        } else {
          session.scrubbing = false
          session.seekTo(session.scrubValue)
          session.showControls()
        }
        session.notify()
      }}
      frame={{ maxWidth: "infinity" }} />
    <Text font={11} foregroundStyle="white"
      shadow={{ color: "rgba(0,0,0,0.85)", radius: 4, x: 0, y: 1 }}>
      {session.duration > 0 ? fmtTime(session.duration) : "--:--"}
    </Text>
    {compact ? null : null}
  </HStack>
}

/** 画面上的手势层：小窗和全屏一样，单击显隐控件、双击播放/暂停；
 *  全屏另有长按 2 倍速。单击延迟判定，避免双击时先闪两次控件显隐。 */
function GestureLayer({ session, fullscreen, onIdleTap }: {
  session: PlayerSession; fullscreen?: boolean; onIdleTap?: () => void
}) {
  const lastTapRef = useRef(0)
  const singleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longPressedRef = useRef(false)

  function handleTap() {
    if (longPressedRef.current) {
      longPressedRef.current = false
      return
    }
    if (session.phase === "idle" || session.phase === "failed") {
      onIdleTap?.()
      return
    }
    const now = Date.now()
    if (now - lastTapRef.current < 320) {
      lastTapRef.current = 0
      if (singleTimerRef.current) clearTimeout(singleTimerRef.current)
      singleTimerRef.current = null
      session.togglePlay()
      session.showControls()
      return
    }
    lastTapRef.current = now
    if (singleTimerRef.current) clearTimeout(singleTimerRef.current)
    singleTimerRef.current = setTimeout(() => {
      singleTimerRef.current = null
      session.toggleControls()
    }, 320)
  }

  return <Rectangle fill="rgba(0,0,0,0.001)"
    frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
    onTapGesture={handleTap}
    onLongPressGesture={fullscreen ? {
      minDuration: 400,
      perform: () => {
        longPressedRef.current = true
        session.setSpeed2(true)
      },
      onPressingChanged: (pressing: boolean) => {
        // 只有真长按触发过才恢复速度：普通点按松手也会走这里，
        // 无条件恢复会把刚点的暂停顶回去（v2.0.0 暂停失效根因）。
        if (!pressing && longPressedRef.current) {
          session.setSpeed2(false)
          // 长按松手若没触发单击，别让标记吞掉下一次真单击。
          setTimeout(() => { longPressedRef.current = false }, 400)
        }
      },
    } : undefined} />
}

function CenterOverlay({ session, onPlay, fullscreen }: {
  session: PlayerSession; onPlay: () => void; fullscreen?: boolean
}) {
  if (session.phase === "loading") {
    return <VStack spacing={8}>
      <ProgressView progressViewStyle="circular" tint="white" />
      <Text font="footnote" foregroundStyle="white">正在拉取…</Text>
    </VStack>
  }
  if (session.phase === "failed") {
    return <VStack spacing={10}>
      <Text foregroundStyle="white">拉不到播放地址</Text>
      <Button buttonStyle="plain" action={() => session.refetch()}>
        <Text font="footnote" foregroundStyle="white"
          padding={{ horizontal: 14, vertical: 7 }}
          background={ACCENT} clipShape="capsule">重新拉取</Text>
      </Button>
    </VStack>
  }
  if (session.phase === "idle") {
    return <Button buttonStyle="plain" action={onPlay}>
      <ZStack frame={{ width: 64, height: 64 }}>
        <Rectangle fill="rgba(0,0,0,0.55)" clipShape="circle"
          frame={{ width: 64, height: 64 }} />
        <Image systemName="play.fill" font={28} foregroundStyle="white"
          offset={{ x: 2, y: 0 }} />
      </ZStack>
    </Button>
  }
  if (session.buffering && session.playing) {
    return <ProgressView progressViewStyle="circular" tint="white" />
  }
  // 全屏暂停时中间已有播放钮，不再叠一个。
  if (!fullscreen && !session.playing && session.controls) {
    return <Button buttonStyle="plain" action={() => session.togglePlay()}>
      <ZStack frame={{ width: 56, height: 56 }}>
        <Rectangle fill="rgba(0,0,0,0.45)" clipShape="circle"
          frame={{ width: 56, height: 56 }} />
        <Image systemName="play.fill" font={24} foregroundStyle="white"
          offset={{ x: 2, y: 0 }} />
      </ZStack>
    </Button>
  }
  return null
}

/** 全屏选集面板：横屏右侧窄栏，竖屏底部半屏。点集数切集关闭，
 *  当前集高亮；关闭靠点空白处或右上角叉（遮罩在调用处）。 */
function EpisodePanel({ session, portrait, onClose }: {
  session: PlayerSession; portrait?: boolean; onClose: () => void
}) {
  const screen = runtime.Device?.screen
  const longEdge = screen ? Math.max(screen.width, screen.height) : 844
  const cellWidth = portrait
    ? Math.floor((portraitWidth() - 32 - 24) / 4)
    : 66
  return <VStack alignment="leading" spacing={10}
      frame={portrait
        ? { maxWidth: "infinity", height: Math.round(longEdge * 0.52) }
        : { width: 330, maxHeight: "infinity" }}
      padding={{ top: 18, leading: 16, trailing: 16, bottom: portrait ? 30 : 18 }}
      background="rgba(18,18,20,0.94)">
    <HStack frame={{ maxWidth: "infinity" }}>
      <Text font="headline" foregroundStyle="white">选集</Text>
      <Spacer />
      <PlayerIconButton icon="xmark" size={16} action={onClose} />
    </HStack>
    <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <LazyVStack alignment="leading" spacing={8}>
        {Array.from(
          { length: Math.ceil(session.episodes.length / 4) },
          (_, row) =>
            <HStack key={row} spacing={8}>
              {session.episodes.slice(row * 4, row * 4 + 4).map(ep =>
                <Button key={ep.id} buttonStyle="plain" action={() => {
                  onClose()
                  session.playEpisode(ep.id)
                }}>
                  <Text font="footnote"
                    foregroundStyle={ep.id === session.videoId
                      ? "white" : "rgba(255,255,255,0.85)"}
                    frame={{ width: cellWidth, height: 40 }}
                    background={ep.id === session.videoId
                      ? ACCENT : "rgba(255,255,255,0.14)"}
                    clipShape={{ type: "rect", cornerRadius: 8 }}>
                    {`第${ep.no}集`}
                  </Text>
                </Button>)}
            </HStack>)}
      </LazyVStack>
    </ScrollView>
  </VStack>
}

function FullscreenPlayer({ session }: { session: PlayerSession }) {
  useSession(session)
  const pipStatus = useObservable()
  const dismiss = Navigation.useDismiss()
  const [panel, setPanel] = useState(false)
  const episode = session.currentEpisode

  // 全屏方向按视频本身：拉流/就绪时已从本地读好尺寸并缓存，进全屏
  // 直接用；竖视频竖屏、横视频横屏。极端情况下还没拿到就先不锁
  // （横竖都行），尺寸一到立刻转过来，哪怕已在全屏里。切集同理。
  // 退出先强制竖屏把详情页转回来，再延迟恢复用户配置。
  const orientationPortrait = session.orientationPortrait
  useEffect(() => {
    try {
      if (runtime.Device) {
        runtime.Device.supportedInterfaceOrientations =
          orientationPortrait === null
            ? ["allButUpsideDown"]
            : orientationPortrait
              ? ["portrait"]
              : ["landscapeLeft", "landscapeRight"]
      }
    } catch { /* ignore */ }
  }, [orientationPortrait])
  // 选集面板打开期间不自动隐藏控件（也不会被 3 秒计时关掉）。
  useEffect(() => {
    session.setPanelOpen(panel)
    return () => session.setPanelOpen(false)
  }, [panel])
  // 投屏：普通按钮调系统隔空播放面板，点了必有反应；打不开给提示。
  // （之前的 AirPlayRoutePicker 在手势层上点了没反应，换掉。）
  async function presentAirPlay() {
    try {
      if (!runtime.AirPlay?.presentRoutePicker) {
        throw new Error("当前版本不支持投屏")
      }
      await runtime.AirPlay.presentRoutePicker({
        prioritizesVideoDevices: true,
      })
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "未知错误"
      try {
        if (runtime.Dialog) {
          await runtime.Dialog.alert({
            title: "投屏打不开", message, buttonLabel: "知道了",
          })
          return
        }
      } catch { /* ignore */ }
      session.error = `投屏打不开：${message}`
      session.showControls()
    }
  }

  useEffect(() => {
    session.showControls()
    return () => {
      try {
        if (runtime.Device) {
          runtime.Device.supportedInterfaceOrientations = ["portrait"]
          const configured = runtime.Device.userConfiguredInterfaceOrientations
          setTimeout(() => {
            try {
              if (runtime.Device) {
                runtime.Device.supportedInterfaceOrientations = configured
              }
            } catch { /* ignore */ }
          }, 700)
        }
      } catch { /* ignore */ }
      session.setSpeed2(false)
    }
  }, [])

  // 上下栏间距按当前设备安全区自适应，不写死：灵动岛/刘海/无刘海/iPad
  // 系统给的安全区都不同，读出来加小边距即可。GeometryReader 在
  // ignoresSafeArea 的 ZStack 外层读，拿到的是真实安全区。
  // 横屏取 max(原间距, 安全区+边距)，避开左右刘海/Home 条且观感接近原样；
  // 拿不到安全区时回退基础边距。
  return <GeometryReader>{proxy => {
    const insets = proxy?.safeAreaInsets
    const hasInsets = !!insets
      && [insets.top, insets.bottom, insets.leading, insets.trailing]
        .every(value => typeof value === "number" && isFinite(value))
    const margin = 8
    const topPadding = hasInsets
      ? (orientationPortrait
        ? insets.top + margin
        : Math.max(14, insets.top + margin))
      : 14
    const bottomPadding = hasInsets
      ? (orientationPortrait
        ? insets.bottom + margin
        : Math.max(14, insets.bottom + margin))
      : 14
    const topLeading = hasInsets
      ? Math.max(16, insets.leading + margin) : 16
    const topTrailing = hasInsets
      ? Math.max(16, insets.trailing + margin) : 16
    const bottomLeading = hasInsets
      ? Math.max(20, insets.leading + margin) : 20
    const bottomTrailing = hasInsets
      ? Math.max(20, insets.trailing + margin) : 20
    return <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background="black" ignoresSafeArea>
    {session.player
      ? <AVPlayerView player={session.player} pipStatus={pipStatus}
          renderingMode="layer" videoGravity="resizeAspect"
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }} />
      : null}
    <GestureLayer session={session} fullscreen />
    <CenterOverlay session={session} fullscreen onPlay={() => session.refetch()} />
    {session.speed2
      ? <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "top" }}
          padding={{ top: 54 }}>
          <Text font="footnote" foregroundStyle="white"
            padding={{ horizontal: 12, vertical: 5 }}
            background="rgba(0,0,0,0.55)" clipShape="capsule">2倍速</Text>
        </VStack>
      : null}
    {session.error
      ? <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "top" }}
          padding={{ top: 54 }}>
          <Text font="footnote" foregroundStyle="white"
            padding={{ horizontal: 12, vertical: 5 }}
            background="rgba(0,0,0,0.55)" clipShape="capsule">{session.error}</Text>
        </VStack>
      : null}
    {session.controls
      ? <VStack spacing={0}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
          <HStack spacing={4} padding={{ leading: topLeading, trailing: topTrailing, top: topPadding, bottom: 8 }}
              frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <PlayerIconButton icon="chevron.down" size={20} hitSize={64}
              action={() => dismiss()} />
            <Text font="subheadline" foregroundStyle="white" lineLimit={1}
              shadow={{ color: "rgba(0,0,0,0.85)", radius: 4, x: 0, y: 1 }}>
              {session.title + (episode ? ` · 第${episode.no}集` : "")}
            </Text>
            <Spacer />
            <Button buttonStyle="plain" action={() => session.refetch()}>
              <HStack spacing={4} padding={{ horizontal: 10, vertical: 6 }}
                  background="rgba(0,0,0,0.35)" clipShape="capsule">
                <Image systemName="arrow.counterclockwise" font={14}
                  foregroundStyle="white" />
                <Text font="footnote" foregroundStyle="white">重新拉取</Text>
              </HStack>
            </Button>
          </HStack>
          <Spacer />
          <HStack spacing={36} frame={{ maxWidth: "infinity", alignment: "center" }}>
            <CenterIconButton icon="gobackward.15" size={28} diameter={64}
              action={() => session.seekBy(-15)} />
            <CenterIconButton
              icon={session.playing ? "pause.fill" : "play.fill"}
              size={34} diameter={76}
              action={() => session.togglePlay()} />
            <CenterIconButton icon="goforward.15" size={28} diameter={64}
              action={() => session.seekBy(15)} />
          </HStack>
          <Spacer />
          <VStack spacing={4} padding={{ leading: bottomLeading, trailing: bottomTrailing, top: 8, bottom: bottomPadding }}>
            <ProgressRow session={session} showNext />
            <HStack spacing={6} frame={{ maxWidth: "infinity" }}>
              <Spacer />
              <Button buttonStyle="plain"
                  action={() => {
                    if (session.episodes.length) setPanel(!panel)
                  }}>
                <Text font="footnote" foregroundStyle="white"
                  padding={{ horizontal: 10, vertical: 6 }}
                  background="rgba(0,0,0,0.35)" clipShape="capsule"
                  opacity={session.episodes.length ? 1 : 0.35}>选集</Text>
              </Button>
              <Menu label={
                <Text font="footnote" foregroundStyle="white"
                  padding={{ horizontal: 10, vertical: 6 }}
                  background="rgba(0,0,0,0.35)" clipShape="capsule">
                  {`倍速 ${session.speed}x`}
                </Text>
              }>
                {[0.5, 1, 2, 3].map(value =>
                  <Button key={value} title={`${value} 倍速`}
                    systemImage={session.speed === value
                      ? "checkmark" : undefined}
                    action={() => session.setSpeed(value)} />)}
              </Menu>
              <Button buttonStyle="plain"
                  action={() => void presentAirPlay()}>
                <HStack spacing={4} padding={{ horizontal: 10, vertical: 6 }}
                    background="rgba(0,0,0,0.35)" clipShape="capsule"
                    contentShape="capsule">
                  <Image systemName="airplayvideo" font={13}
                    foregroundStyle="white" />
                  <Text font="footnote" foregroundStyle="white">投屏</Text>
                </HStack>
              </Button>
            </HStack>
          </VStack>
        </VStack>
      : null}
    {panel && session.episodes.length
      ? <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
          {/* 点空白处收起选集 */}
          <Rectangle fill="rgba(0,0,0,0.001)"
            frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
            onTapGesture={() => setPanel(false)} />
          {orientationPortrait
            // 竖屏：选集从下往上推出，宽度铺满、约半屏高，
            // 不从右侧推（会把可看区域压得太小）。
            ? <VStack spacing={0}
                frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "bottom" }}>
                <Spacer />
                <EpisodePanel session={session} portrait
                  onClose={() => setPanel(false)} />
              </VStack>
            // 横屏：从右侧推出，只占小部分屏幕（li 认可，保持现状）。
            : <HStack spacing={0}
                frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "trailing" }}>
                <Spacer />
                <EpisodePanel session={session}
                  onClose={() => setPanel(false)} />
              </HStack>}
        </ZStack>
      : null}
    </ZStack>
  }}</GeometryReader>
}

async function presentFullscreen(session: PlayerSession) {
  if (session.inFullscreen) return
  // 方向正常在拉流/就绪时已缓存好，直接用；极端情况下还没拿到，
  // 最多短等 1.2 秒，还没有就先进全屏不锁方向，拿到再转。
  if (session.orientationPortrait === null) {
    const deadline = Date.now() + 1200
    while (session.orientationPortrait === null && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  session.inFullscreen = true
  session.notify()
  try {
    await Navigation.present({
      element: <FullscreenPlayer session={session} />,
      modalPresentationStyle: "fullScreen",
    })
  } catch { /* ignore */ } finally {
    session.inFullscreen = false
    session.setSpeed2(false)
    // 退出全屏先强制竖屏，详情页转回来后再恢复用户配置；
    // 延迟再通知一次，让内嵌播放器按竖屏宽度重排。
    try {
      if (runtime.Device) {
        runtime.Device.supportedInterfaceOrientations = ["portrait"]
        const configured = runtime.Device.userConfiguredInterfaceOrientations
        setTimeout(() => {
          try {
            if (runtime.Device) {
              runtime.Device.supportedInterfaceOrientations = configured
            }
          } catch { /* ignore */ }
          session.notify()
        }, 700)
      }
    } catch { /* ignore */ }
    session.showControls()
    session.notify()
  }
}

/** 详情页内嵌播放器：点中间播放就在小框里播，点全屏按钮才进全屏。 */
function DetailPlayer({ session, videoId, cover, coverHint }: {
  session: PlayerSession; videoId: string; cover: string
  coverHint?: boolean   // 单视频封面宽高可作方向兜底；剧集海报不行
}) {
  useSession(session)
  const pipStatus = useObservable()
  const width = portraitWidth() - 24
  const height = Math.round(width * 9 / 16)

  // 只在挂载/卸载时 attach/detach：选集切换改 videoId 不能触发 detach，
  // 否则会把刚开始拉的新一集暂停掉。切集由 session.playEpisode 直接驱动。
  useEffect(() => {
    session.attach(videoId)
    if (coverHint) void session.probeCoverHint(cover)
    return () => session.detach()
  }, [])

  // 从相关视频返回时缓存可能已被占用：重新出现时校准到封面态，不自动拉。
  function handleAppear() {
    if (!session.inFullscreen) session.attach(videoId)
  }

  return <VStack alignment="leading" spacing={8}>
    <ZStack frame={{ width, height }}
        background={{ style: "black", shape: { type: "rect", cornerRadius: 10 } }}
        clipShape={{ type: "rect", cornerRadius: 10 }}
        onAppear={handleAppear}>
      {session.player && !session.inFullscreen
        ? <AVPlayerView player={session.player} pipStatus={pipStatus}
            renderingMode="layer" videoGravity="resizeAspect"
            frame={{ width, height }} />
        : cover
          ? <Image imageUrl={cover} resizable scaleToFit
              frame={{ width, height, alignment: "center" }} />
          : null}
      {session.phase === "idle" || session.phase === "failed"
        ? <Rectangle fill="rgba(0,0,0,0.35)" frame={{ width, height }} />
        : null}
      <GestureLayer session={session}
        onIdleTap={() => session.pressPlay(videoId)} />
      <CenterOverlay session={session}
        onPlay={() => session.pressPlay(videoId)} />
      {session.error && session.phase === "ready"
        ? <VStack frame={{ width, height, alignment: "top" }}
            padding={{ top: 10 }}>
            <Text font={11} foregroundStyle="white"
              padding={{ horizontal: 10, vertical: 4 }}
              background="rgba(0,0,0,0.55)" clipShape="capsule">
              {session.error}
            </Text>
          </VStack>
        : null}
      {session.phase === "ready" && session.controls && !session.inFullscreen
        ? <VStack spacing={0} frame={{ width, height, alignment: "bottom" }}>
            <HStack spacing={2}
                padding={{ horizontal: 8, top: 4, bottom: 6 }}
                background="rgba(0,0,0,0.45)"
                frame={{ maxWidth: "infinity" }}>
              <PlayerIconButton
                icon={session.playing ? "pause.fill" : "play.fill"} size={18}
                action={() => session.togglePlay()} />
              <ProgressRow session={session} compact />
              <PlayerIconButton
                icon="arrow.up.left.and.arrow.down.right" size={16}
                action={() => void presentFullscreen(session)} />
            </HStack>
          </VStack>
        : null}
    </ZStack>
  </VStack>
}

/** 详情页标题行最右边的重新拉取胶囊按钮（视频/剧集详情共用）。 */
function RefetchCapsule({ session }: { session: PlayerSession }) {
  return <Button buttonStyle="plain" action={() => session.refetch()}>
    <HStack spacing={4} padding={{ horizontal: 12, vertical: 6 }}
        background="rgba(225,29,72,0.10)" clipShape="capsule"
        contentShape="capsule">
      <Image systemName="arrow.counterclockwise" font={12}
        foregroundStyle={ACCENT} />
      <Text font="footnote" foregroundStyle={ACCENT}>重新拉取</Text>
    </HStack>
  </Button>
}

function usePlayerSession(): PlayerSession {
  const ref = useRef<PlayerSession | null>(null)
  if (!ref.current) ref.current = new PlayerSession()
  return ref.current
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
  const session = usePlayerSession()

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
  session.title = data?.title || initial.title
  session.episodes = []
  session.onEpisodeChange = null
  return <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      background={BG} navigationContainerBackground={BG}
      tabBarVisibility="hidden"
      navigationTitle="视频"
      navigationBarTitleDisplayMode="inline"
      navigationDestination={destination(push)}>
    <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <LazyVStack alignment="leading" spacing={14}
        padding={{ top: 12, leading: 12, trailing: 12, bottom: 40 }}>
        <DetailPlayer session={session} videoId={initial.id}
          cover={initial.cover} coverHint />
        <HStack spacing={10} alignment="center"
            frame={{ maxWidth: "infinity" }}>
          <Text font="headline"
            frame={{ maxWidth: "infinity", alignment: "leading" }}>
            {data?.title || initial.title}
          </Text>
          <RefetchCapsule session={session} />
        </HStack>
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
  const session = usePlayerSession()

  async function load() {
    if (loading.value) return
    loading.setValue(true)
    error.setValue("")
    try {
      const data = parseSeriesDetail(await fetchText(`/s/${initial.id}`))
      detail.setValue(data)
      if (data.episodes.length && !episodeId.value) {
        // 再进同一部剧：缓存播放器停在哪集就恢复哪集，进度保留不重拉。
        const cachedId = cachedPlayer?.videoId
        const resume = data.episodes.find(ep => ep.id === cachedId)
        episodeId.setValue(resume ? resume.id : data.episodes[0].id)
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
  session.title = data?.title || initial.title
  session.episodes = data?.episodes ?? []
  session.onEpisodeChange = id => episodeId.setValue(id)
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
          ? <DetailPlayer session={session} videoId={episodeId.value}
              cover={data?.cover || initial.cover} />
          : <ZStack frame={{ width: portraitWidth() - 24, height: Math.round((portraitWidth() - 24) * 9 / 16) }}
              background={{ style: "black", shape: { type: "rect", cornerRadius: 10 } }}
              clipShape={{ type: "rect", cornerRadius: 10 }}>
              {loading.value
                ? <ProgressView progressViewStyle="circular" tint="white" />
                : <Text foregroundStyle="white">拉不到播放地址</Text>}
            </ZStack>}
        <HStack spacing={10} alignment="center"
            frame={{ maxWidth: "infinity" }}>
          <Text font="headline"
              frame={{ maxWidth: "infinity", alignment: "leading" }}>
            {(data?.title || initial.title) +
              (currentNo ? ` · 第${currentNo}集` : "")}
          </Text>
          <RefetchCapsule session={session} />
        </HStack>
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
                      action={() => session.playEpisode(episode.id)}>
                      <Text font="footnote"
                        foregroundStyle={episode.id === episodeId.value ? "white" : "primary"}
                        frame={{ width: (portraitWidth() - 24 - 24) / 4, height: 40 }}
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
  const header = <VStack alignment="leading" spacing={7}>
    <ChipsRow
      options={[{ value: "", label: "全部" },
        ...TAXONOMY.map(tag => ({ value: tag, label: toSimplified(tag) }))]}
      value={chip.value} onPick={value => chip.setValue(value)} />
    {/* 排序靠右（Spacer 撑到右边，左右留白 12）。v1.5.0 用 frame
        alignment trailing 真机结果靠左，改回 Spacer 结构；同时保留让它
        能点的不可见修复：整行显式高度、垫底色、抬层、整行可命中。
        真机上只有这一行点不到、点击漏进下面视频详情。 */}
    <HStack padding={{ horizontal: 12 }} background={BG} zIndex={1}
        frame={{ height: 32 }}
        contentShape={{ kind: "interaction", shape: { type: "rect", cornerRadius: 8 } }}>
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
function CategoryListPage({ initialTag, initialOrder = "createdAt" }: {
  initialTag: string; initialOrder?: string
}) {
  const push = useObservable<Push | null>(null)
  const tag = useObservable(initialTag)
  const order = useObservable(initialOrder)
  const siblings = useObservable<{ id: string; count: string }[]>([])
  const header = <VStack alignment="leading" spacing={7}>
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
  const header = <VStack alignment="leading" spacing={7}>
    <ChipsRow
      options={[{ value: "", label: "全部" },
        ...tags.value.map(entry => ({
          value: entry.id,
          label: toSimplified(entry.id) + (entry.count ? ` ${entry.count}` : ""),
        }))]}
      value={tag.value} onPick={value => tag.setValue(value)} />
    <HStack spacing={0} padding={{ horizontal: 12 }}>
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

function WatchingCarousel({ items, onOpen }: {
  items: Item[]; onOpen: (item: Item) => void
}) {
  const count = items.length
  // 不循环（用户明确不要）：真实卡数左右 paging 滑动，到头停住。
  // 指示点跟踪换文档 demo 的确切形式：useState<string|null> +
  // scrollPosition={{value,onChanged,anchor:"leading"}}，卡 key 用字符串
  // card-${index}（v1.3.0 的 Observable<number>+key={index} 真机仍不跟随）。
  // 再加 onScrollTargetVisibilityChange 第二路跟踪（文档说可共存），
  // 任一路更新当前索引；索引钳制，任何情况指示点不全空白。
  const [visibleId, setVisibleId] = useState<string | null>("card-0")
  const [realIndex, setRealIndex] = useState(0)
  const width = screenWidth() - 24
  const height = Math.round(width * 9 / 16)
  function trackId(id: string | number | null) {
    if (typeof id !== "string") return
    const match = /^card-(\d+)$/.exec(id)
    if (!match || count <= 0) return
    const next = Math.min(Math.max(Number(match[1]), 0), count - 1)
    setRealIndex(next)
  }
  const dotIndex = count > 0
    ? Math.min(Math.max(realIndex, 0), count - 1)
    : 0

  return <VStack alignment="leading" spacing={10}>
    <Text font="headline" padding={{ horizontal: 12 }}>大家正在看</Text>
    <ScrollView axes="horizontal" scrollIndicator="never"
        scrollTargetBehavior="paging"
        scrollPosition={{
          value: visibleId,
          onChanged: (id: string | number | null) => {
            setVisibleId(typeof id === "string" ? id : null)
            trackId(id)
          },
          anchor: "leading",
        }}
        onScrollTargetVisibilityChange={{
          idType: "string",
          threshold: 0.5,
          onChanged: (ids: string[] | number[]) => {
            if (ids.length) trackId(ids[0])
          },
        }}>
      <LazyHStack spacing={0} scrollTargetLayout>
        {items.map((item, index) =>
          <VStack key={`card-${index}`} alignment="center" spacing={0}
              frame={{ width: screenWidth() }}>
            <Pressable action={() => onOpen(item)}>
              <VStack alignment="leading" spacing={6} frame={{ width }}>
                <ZStack alignment="topLeading" frame={{ width, height }}>
                  <RemoteImage url={item.cover} width={width} height={height} />
                  <Text font="title3" foregroundStyle="white"
                    padding={{ horizontal: 8, vertical: 2 }}
                    background={ACCENT}
                    clipShape={{ type: "rect", cornerRadius: 6 }}
                    offset={{ x: 8, y: 8 }}>{String(index + 1)}</Text>
                </ZStack>
                <Text font="subheadline" lineLimit={1}
                  frame={{ width, alignment: "leading" }}>{item.title}</Text>
                <Text font={11} foregroundStyle="secondaryLabel"
                  frame={{ width, alignment: "leading" }}>{item.meta}</Text>
              </VStack>
            </Pressable>
          </VStack>)}
      </LazyHStack>
    </ScrollView>
    <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "center" }}>
      {items.map((item, index) =>
        <Rectangle key={item.id}
          fill={index === dotIndex ? ACCENT : "rgba(120,120,128,0.35)"}
          frame={{ width: index === dotIndex ? 16 : 6, height: 6 }}
          clipShape="capsule"
          animation={{ animation: easeOut(0.2), value: dotIndex }} />)}
    </HStack>
  </VStack>
}

// ---------- 首页 ----------
/** 首页板块只显示能铺满整行的数量：向下取列数的倍数（10→9、11→9、
 * 12→12，3 列；11→10、12→12，2 列）；总数不足一整行时全显示。 */
function fullRows<T>(items: T[], cols: number): T[] {
  const count = Math.floor(items.length / cols) * cols
  return count > 0 ? items.slice(0, count) : items
}

function HomePage({ active }: { active: boolean }) {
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
        <StateView loading={loading.value} error={error.value} empty={!home}
          onRetry={() => void load()} />
        {home?.watching.length
          ? <WatchingCarousel items={home.watching}
              onOpen={item => push.setValue(pushForItem(item))} />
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
              items={fullRows(section.items,
                section.items[0]?.kind === "series" ? 3 : 2)}
              cols={section.items[0]?.kind === "series" ? 3 : 2}
              onOpen={item => push.setValue(pushForItem(item))} />
          </VStack>)}
      </LazyVStack>
    </ScrollView>
  </VStack>
}

// ---------- 分类栏（照原站 /cat 一页到底） ----------
function CatPill({ label, count, onPick }: {
  label: string; count?: number; onPick: () => void
}) {
  return <Button buttonStyle="plain" action={onPick}>
    <HStack spacing={5} padding={{ horizontal: 12, vertical: 7 }}
      background="rgba(120,120,128,0.10)"
      clipShape={{ type: "rect", cornerRadius: 8 }}>
      <Text font="footnote">{label}</Text>
      {count != null
        ? <Text font="footnote" foregroundStyle="secondaryLabel">
            {count.toLocaleString()}
          </Text>
        : null}
    </HStack>
  </Button>
}

function CategoryPage({ active }: { active: boolean }) {
  const push = useObservable<Push | null>(null)
  const data = useObservable<ReturnType<typeof parseCategoryPage> | null>(null)
  const loading = useObservable(false)
  const error = useObservable("")
  const query = useObservable("")
  const expanded = useObservable<Record<string, boolean>>({})
  const started = useRef(false)

  async function load() {
    if (loading.value) return
    loading.setValue(true)
    error.setValue("")
    try {
      const parsed = parseCategoryPage(await fetchText("/cat"))
      if (!parsed.main.length) throw new Error("分类数据解析失败")
      data.setValue(parsed)
      const initial: Record<string, boolean> = {}
      parsed.groups.slice(0, 2).forEach(group => { initial[group.parent] = true })
      expanded.setValue(initial)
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

  const cat = data.value
  const tileW = Math.floor((screenWidth() - 24 - 12) / 2)
  const searching = query.value.trim().length > 0
  const openTag = (tag: string, order?: string) =>
    push.setValue({ type: "category", tag, order })

  return <VStack spacing={0} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      navigationDestination={destination(push)}>
    <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        scrollDismissesKeyboard="interactively">
      <LazyVStack alignment="leading" spacing={16}
        padding={{ top: 12, leading: 12, trailing: 12, bottom: 40 }}>
        <VStack alignment="leading" spacing={4}>
          <Text font="title2">探索分类</Text>
          <Text font="footnote" foregroundStyle="secondaryLabel">
            按主分类、题材或片商，找到想看的内容。
          </Text>
        </VStack>
        <StateView loading={loading.value} error={error.value} empty={!cat}
          onRetry={() => void load()} />
        {cat
          ? <>
              <VStack alignment="leading" spacing={10}>
                <HStack>
                  <Text font="headline">主分类</Text>
                  <Spacer />
                  <Text font="footnote" foregroundStyle="secondaryLabel">
                    {`${cat.main.length} 个分类`}
                  </Text>
                </HStack>
                {[0, 2, 4].map(rowStart =>
                  <HStack key={rowStart} spacing={12} alignment="top">
                    {cat.main.slice(rowStart, rowStart + 2).map((entry, i) =>
                      <Pressable key={entry.id} action={() => openTag(entry.id)}>
                        <ZStack alignment="bottomLeading"
                            frame={{ width: tileW, height: 144 }}
                            clipShape={{ type: "rect", cornerRadius: 12 }}>
                          <RemoteImage url={entry.cover} width={tileW} height={144} />
                          <Rectangle fill="rgba(7,19,25,0.55)"
                            frame={{ width: tileW, height: 144 }} />
                          <VStack alignment="leading" spacing={4} padding={14}
                              frame={{ width: tileW, height: 144, alignment: "bottomLeading" }}>
                            <Text font={11} foregroundStyle="#ffc3a5">
                              {`${String(rowStart + i + 1).padStart(2, "0")} / COLLECTION`}
                            </Text>
                            <Spacer />
                            <Text font="title3" foregroundStyle="white">
                              {toSimplified(entry.id)}
                            </Text>
                            <Text font="footnote" foregroundStyle="rgba(255,255,255,0.85)">
                              {`${entry.count.toLocaleString()} 部影片` +
                                (entry.kids > 0 ? ` · ${entry.kids} 个片商／子标签` : "")}
                            </Text>
                          </VStack>
                        </ZStack>
                      </Pressable>)}
                  </HStack>)}
              </VStack>
              <VStack alignment="leading" spacing={10}>
                <Text font="headline">分类精选</Text>
                <FlowLayout spacing={8}>
                  {cat.main.map(entry =>
                    <CatPill key={entry.id}
                      label={`${toSimplified(entry.id)}精选`}
                      onPick={() => openTag(entry.id, "likeCount")} />)}
                </FlowLayout>
              </VStack>
              <VStack alignment="leading" spacing={10}>
                <Text font="headline">题材 / 属性</Text>
                <FlowLayout spacing={8}>
                  {cat.genre.slice(0, 24).map(tag =>
                    <CatPill key={tag.id} label={toSimplified(tag.id)}
                      count={tag.count} onPick={() => openTag(tag.id)} />)}
                </FlowLayout>
              </VStack>
              <VStack alignment="leading" spacing={8}>
                <Text font="headline">按主分类找片商</Text>
                <HStack spacing={8} padding={{ horizontal: 12, vertical: 8 }}
                  background="rgba(120,120,128,0.12)" clipShape="capsule">
                  <Image systemName="magnifyingglass" foregroundStyle="secondaryLabel" />
                  <TextField title="查找" prompt="快速查找分类或片商，例如：糖心Vlog"
                    value={query.value}
                    onChanged={value => query.setValue(value)}
                    onSubmit={() => hideKeyboard()} />
                  {query.value
                    ? <Button buttonStyle="plain" accessibilityLabel="清除"
                        action={() => query.setValue("")}>
                        <Image systemName="xmark.circle.fill"
                          foregroundStyle="tertiaryLabel" />
                      </Button>
                    : null}
                </HStack>
                {cat.groups.map(group => {
                  const matched = searching
                    ? group.tags.filter(tag => matchesName(tag.id, query.value))
                    : group.tags
                  if (searching && !matched.length) return null
                  const open = searching || expanded.value[group.parent]
                  return <VStack key={group.parent} alignment="leading" spacing={4}>
                    <Button buttonStyle="plain" action={() => {
                      if (!searching) {
                        animateChange(() => {
                          expanded.setValue({
                            ...expanded.value,
                            [group.parent]: !expanded.value[group.parent],
                          })
                        })
                      }
                    }}>
                      <HStack spacing={8}
                          padding={{ vertical: 8, horizontal: 4 }}
                          frame={{ maxWidth: "infinity", alignment: "leading" }}
                          contentShape={{ kind: "interaction", shape: { type: "rect", cornerRadius: 8 } }}>
                        <Text font="subheadline">{toSimplified(group.parent)}</Text>
                        <Spacer />
                        <Text font="footnote" foregroundStyle="secondaryLabel">
                          {`${group.tags.length} 个片商／子标签`}
                        </Text>
                        <Image
                          systemName="chevron.right"
                          font={12} foregroundStyle="secondaryLabel"
                          rotationEffect={open ? 90 : 0}
                          animation={{ animation: smoothAnim(), value: open }} />
                      </HStack>
                    </Button>
                    {open
                      ? <FlowLayout spacing={8} transition={expandTransition()}>
                          {matched.map(tag =>
                            <CatPill key={tag.id} label={toSimplified(tag.id)}
                              count={tag.count} onPick={() => openTag(tag.id)} />)}
                        </FlowLayout>
                      : null}
                  </VStack>
                })}
                {searching && cat.groups.every(group =>
                    !group.tags.some(tag => matchesName(tag.id, query.value)))
                  ? <Text font="footnote" foregroundStyle="secondaryLabel">
                      没有符合的片商。
                    </Text>
                  : null}
              </VStack>
            </>
          : null}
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
          header={<VStack alignment="leading" spacing={7}>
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

function TabShell({ index, active }: {
  index: number
  active: boolean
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
      }}>
      {index === 0
        ? <HomePage active={active} />
        : index === 1
          ? <VideoListPage initialOrder="createdAt" title="视频"
              active={active} embedded />
          : index === 2
            ? <SeriesListPage initialTag="" fresh={false} title="剧集"
                active={active} embedded />
            : index === 3
              ? <CategoryPage active={active} />
              : <SearchPage active={active} />}
    </ZStack>
  </NavigationStack>
}

function RootView() {
  const selection = useObservable<number>(0)
  return <TabView selection={selection}>
    {TABS.map((tab, index) =>
      <NativeTab key={tab.title} title={tab.title}
        systemImage={tab.icon} value={index}>
        <TabShell index={index} active={selection.value === index} />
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
    await runtime.Dialog?.alert({
      title: "肉视频",
      message: "脚本界面启动失败，请更新 Scripting 后重试。",
      buttonLabel: "好",
    })
  } finally {
    Script.exit()
  }
}

void main()
