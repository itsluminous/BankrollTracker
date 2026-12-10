"use client"

import * as React from "react"
import { Line, LineChart, CartesianGrid, XAxis, YAxis, Tooltip } from "recharts"
import { format, parseISO } from "date-fns"
import { ZoomIn, ZoomOut } from "lucide-react"
import { useTranslation } from "react-i18next"

import {
  ChartContainer,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import type { DailyRecord } from "@/lib/types"
import { formatCurrency } from "@/lib/utils"
import {
  DEFAULT_PX_PER_DAY,
  LABEL_MIN_SPACING_PX,
  MAX_PX_PER_DAY,
  MIN_PX_PER_DAY,
  TREND_LEVELS,
  bucketize,
  clampPxPerDay,
  levelFor,
  pointSpacing,
  rangeText,
  tickEvery,
  timeAtX,
  visiblePointRange,
  wheelZoomRatio,
  xAtTime,
  zoomStep,
  type PointLayout,
  type TrendLevel,
  type TrendPoint,
} from "@/lib/trend-buckets"

interface TrendGraphProps {
  allRecords: DailyRecord[];
  /** Card title; the level badge and zoom buttons sit beside it in the card header. */
  title?: React.ReactNode;
}

const chartConfig = {
  totalBalance: {
    label: "Total Balance",
    color: "hsl(var(--primary))",
  },
} satisfies ChartConfig

/** The chart's height until its container has been measured, and its most. */
const CHART_HEIGHT = 250
/**
 * The chart's height: 250 px, less in a viewport too short for the whole card (a phone in
 * landscape), so the card header, the x-axis labels and the hint stay on screen. It never drops
 * below 80 px, so the card still fits a WebView about 312 px tall (a 360 px phone less its
 * status and navigation bars). --trend-chrome is the height everything but the plot takes above and below it:
 * the 64 px page header, the main padding (16 px, 32 px from md), the card's borders, header
 * (72 px, 84 px from md with the zoom buttons), hint and bottom padding, plus 4 px to spare.
 * vh is the fallback where svh is unknown; svh is the viewport with any browser toolbar showing.
 * The bounds are min-height and max-height, not clamp(), so a WebView without clamp() (Chrome
 * below 79) still gets a 250 px box, as before.
 */
const CHART_HEIGHT_CLASSES =
  "[--trend-chrome:204px] md:[--trend-chrome:232px] h-[250px] min-h-[80px] max-h-[calc(100vh_-_var(--trend-chrome))] supports-[height:1svh]:max-h-[calc(100svh_-_var(--trend-chrome))]"
const MARGIN = { top: 20, right: 20, left: 20, bottom: 5 }
const Y_AXIS_WIDTH = 50
/** x of the plot's left edge inside the chart: the left margin plus the Y axis. */
const PLOT_LEFT = MARGIN.left + Y_AXIS_WIDTH
/** Chart width that is not plot: both margins and the Y axis. */
const NON_PLOT_WIDTH = MARGIN.left + MARGIN.right + Y_AXIS_WIDTH

const TICK_FORMAT: Record<TrendLevel, string> = {
  day: "MMM d",
  week: "'w/c' d MMM",
  month: "MMM ''yy",
  year: "yyyy",
}

const CustomizedLabel: React.FC<any> = (props) => {
  const { x, y, value, formatter } = props;
  if (value === undefined || formatter === undefined) {
      return null;
  }
  const formattedValue = formatter(value);
  return (
    <text x={x} y={y} dy={-10} fill="hsl(var(--foreground))" fontSize={12} textAnchor="middle">
      {formattedValue}
    </text>
  );
};

// useLayoutEffect warns during server rendering; the scroll position only matters in the browser.
const useBrowserLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect

interface ZoomState {
  pxPerDay: number;
  level: TrendLevel;
}

/** Safari's non-standard trackpad pinch event. */
interface GestureEventLike extends UIEvent {
  scale: number;
  clientX: number;
}

export default function TrendGraph({ allRecords, title }: TrendGraphProps) {
  const { t } = useTranslation()
  const chartContainerRef = React.useRef<HTMLDivElement>(null)
  const scrollContainerRef = React.useRef<HTMLDivElement | null>(null)
  // The dataKey the scroller last jumped to the newest point for.
  const autoScrollKeyRef = React.useRef<string | null>(null)
  // ResponsiveContainer renders no children until it has measured itself, so the
  // scroller mounts after the first render; the gesture effect waits for it.
  const [scrollerEl, setScrollerEl] = React.useState<HTMLDivElement | null>(null)
  const scrollerRef = React.useCallback((node: HTMLDivElement | null) => {
    scrollContainerRef.current = node
    // A remounted scroller starts at scrollLeft 0, so it must open at the newest point again.
    if (!node) autoScrollKeyRef.current = null
    setScrollerEl(node)
  }, [])
  const [width, setWidth] = React.useState(0)
  // The container's measured height, which CSS caps by the viewport; 0 until measured.
  const [height, setHeight] = React.useState(0)
  // Opens at Day level with 70 px per point on every visit; not saved.
  const [zoom, setZoom] = React.useState<ZoomState>({ pxPerDay: DEFAULT_PX_PER_DAY, level: "day" })
  const [range, setRange] = React.useState("")
  const enoughData = allRecords.length >= 2

  React.useEffect(() => {
    if (!chartContainerRef.current) return

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setWidth(entry.contentRect.width)
        setHeight(entry.contentRect.height)
      }
    })

    observer.observe(chartContainerRef.current)
    return () => observer.disconnect()
  }, [enoughData])

  // One series per level, rebuilt only when the records change.
  const seriesByLevel = React.useMemo(() => {
    const daily = allRecords
      .map(record => ({
        date: parseISO(record.date),
        totalBalance: record.accounts.reduce((acc, curr) => acc + curr.balance + curr.fds.reduce((fdAcc, fd) => fdAcc + fd.principal, 0), 0),
      }))
      .sort((a, b) => a.date.getTime() - b.date.getTime());
    const out = {} as Record<TrendLevel, TrendPoint[]>
    for (const level of TREND_LEVELS) out[level] = bucketize(daily, level)
    return out
  }, [allRecords])

  const chartData = seriesByLevel[zoom.level]
  // Changes when a day is added or removed or the card is resized, not when the caller
  // re-renders with an equal list, so a re-render does not throw away the zoomed position.
  const dayCount = seriesByLevel.day.length
  const newestDay = dayCount > 0 ? seriesByLevel.day[dayCount - 1].key : ""
  const dataKey = `${dayCount}|${newestDay}|${width}`

  const { yAxisFormatter, labelFormatter } = React.useMemo(() => {
    const maxBalance = chartData.length > 0 ? Math.max(...chartData.map(d => d.totalBalance)) : 0;

    let divisor = 1;
    let suffix = '';

    if (maxBalance >= 10000000) { // Crores
        divisor = 10000000;
        suffix = 'Cr';
    } else if (maxBalance >= 100000) { // Lakhs
        divisor = 100000;
        suffix = 'L';
    } else if (maxBalance >= 1000) { // Thousands
        divisor = 1000;
        suffix = 'K';
    }

    const yAxisFormatter = (value: number) => {
        if (divisor === 1) return `₹${value}`;
        return `₹${(value / divisor).toFixed(1)}${suffix}`;
    };

    const labelFormatter = (value: number) => {
        if (divisor === 1) return value.toString();
        return `${(value / divisor).toFixed(2)}${suffix}`;
    };

    return { yAxisFormatter, labelFormatter };
  }, [chartData]);

  const plotWidth = Math.max(0, width - NON_PLOT_WIDTH)
  const spacing = pointSpacing(zoom.pxPerDay, zoom.level, plotWidth, chartData.length)
  const chartWidth = NON_PLOT_WIDTH + chartData.length * spacing
  const layout = React.useMemo<PointLayout>(
    () => ({ points: chartData, plotLeft: PLOT_LEFT, spacing }),
    [chartData, spacing],
  )

  // Read by the native gesture listeners, which are registered once.
  const zoomRef = React.useRef(zoom)
  const layoutRef = React.useRef(layout)
  // The level the current layout was built for; zoomRef can run ahead of the render.
  const layoutLevelRef = React.useRef(zoom.level)
  // A date to hold under x, or the screen x to keep the newest point at.
  const pendingAnchorRef = React.useRef<{ time: number; x: number } | { newestAt: number } | null>(null)
  const rangeFrameRef = React.useRef(0)

  const updateRange = React.useCallback(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const lay = layoutRef.current
    // The Y axis scrolls with the plot, so the whole scroller width shows data once scrolled;
    // at scrollLeft 0 the axis gutter holds no point centres.
    const vis = visiblePointRange(lay, el.scrollLeft, el.scrollLeft + el.clientWidth)
    if (!vis) {
      setRange("")
      return
    }
    const first = lay.points[vis[0]]
    const last = lay.points[vis[1]]
    setRange(rangeText(layoutLevelRef.current, first.start, last.end))
  }, [])

  const onScroll = React.useCallback(() => {
    if (rangeFrameRef.current) return
    rangeFrameRef.current = requestAnimationFrame(() => {
      rangeFrameRef.current = 0
      updateRange()
    })
  }, [updateRange])

  useBrowserLayoutEffect(() => {
    layoutRef.current = layout
    layoutLevelRef.current = zoom.level
    const el = scrollContainerRef.current
    if (!el) return
    const anchor = pendingAnchorRef.current
    const last = autoScrollKeyRef.current
    if (anchor && "newestAt" in anchor) {
      // Keep the newest point at the same screen x at the new scale.
      pendingAnchorRef.current = null
      el.scrollLeft = layout.plotLeft + (layout.points.length - 0.5) * layout.spacing - anchor.newestAt
    } else if (anchor) {
      // Keep the date that was under the pinch (or the scroller centre) under it at the new scale.
      pendingAnchorRef.current = null
      el.scrollLeft = xAtTime(layout, anchor.time) - anchor.x
    } else if (last !== dataKey) {
      // New data or a new card width: open at the newest point, as before zoom existed.
      el.scrollLeft = el.scrollWidth
    }
    autoScrollKeyRef.current = dataKey
    updateRange()
    // zoom.pxPerDay: a zoom that leaves the layout unchanged (a short history that fills the
    // card) still consumes its anchor, so a stale one cannot move a later scroll.
  }, [layout, dataKey, updateRange, zoom.level, zoom.pxPerDay, scrollerEl])

  const zoomTo = React.useCallback((nextPxPerDay: number, anchorX: number | { newestAt: number }) => {
    const current = zoomRef.current
    const pxPerDay = clampPxPerDay(nextPxPerDay)
    if (pxPerDay === current.pxPerDay) return
    const el = scrollContainerRef.current
    if (typeof anchorX !== "number") {
      pendingAnchorRef.current = anchorX
    } else {
      const time = el ? timeAtX(layoutRef.current, el.scrollLeft + anchorX) : null
      pendingAnchorRef.current = time === null ? null : { time, x: anchorX }
    }
    const next = { pxPerDay, level: levelFor(pxPerDay, current.level) }
    zoomRef.current = next
    setZoom(next)
  }, [])

  const stepZoom = React.useCallback((direction: 1 | -1) => {
    const el = scrollContainerRef.current
    // While the newest point is on screen it keeps its screen x; otherwise the centre date does.
    const lay = layoutRef.current
    const newestX = lay.plotLeft + (lay.points.length - 0.5) * lay.spacing
    if (!el) return
    const newestOnScreen = newestX - el.scrollLeft
    zoomTo(
      zoomStep(zoomRef.current.pxPerDay, direction),
      newestOnScreen <= el.clientWidth ? { newestAt: newestOnScreen } : el.clientWidth / 2,
    )
  }, [zoomTo])

  // Pinch and ctrl+wheel. Native listeners, because React registers wheel and
  // touchmove as passive and they then cannot stop the page from zooming.
  React.useEffect(() => {
    const el = scrollerEl
    if (!el) return

    const pending = { ratio: 1, x: 0, frame: 0 }
    const queueZoom = (ratio: number, x: number) => {
      if (!Number.isFinite(ratio) || ratio <= 0) return
      pending.ratio *= ratio
      pending.x = x
      if (pending.frame) return
      // One zoom per animation frame, however many events the gesture sends.
      pending.frame = requestAnimationFrame(() => {
        pending.frame = 0
        const r = pending.ratio
        pending.ratio = 1
        zoomTo(zoomRef.current.pxPerDay * r, pending.x)
      })
    }
    const localX = (clientX: number) =>
      Number.isFinite(clientX) ? clientX - el.getBoundingClientRect().left : el.clientWidth / 2
    // iOS Safari sends gesture events alongside touch events for one pinch; while two
    // fingers are down the touch handler zooms and the gesture handler stays out.
    let touchPinch = false

    const onWheel = (e: WheelEvent) => {
      // A plain wheel scrolls as before; ctrl+wheel is also what a trackpad pinch sends in Chrome, Edge and Firefox.
      if (!e.ctrlKey) return
      e.preventDefault()
      queueZoom(wheelZoomRatio(e.deltaY, e.deltaMode), localX(e.clientX))
    }

    let gestureScale = 1
    const onGestureStart = (e: Event) => {
      e.preventDefault()
      gestureScale = 1
    }
    const onGestureChange = (e: Event) => {
      const g = e as GestureEventLike
      e.preventDefault()
      if (touchPinch) return
      if (gestureScale > 0 && g.scale > 0) queueZoom(g.scale / gestureScale, localX(g.clientX))
      gestureScale = g.scale
    }

    let lastDistance: number | null = null
    const distance = (ts: TouchList) => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY)
    const onTouchStart = (e: TouchEvent) => {
      touchPinch = e.touches.length >= 2
      lastDistance = e.touches.length === 2 ? distance(e.touches) : null
    }
    const onTouchMove = (e: TouchEvent) => {
      // One finger is left to the browser's horizontal scroll.
      if (e.touches.length !== 2 || lastDistance === null) return
      if (e.cancelable) e.preventDefault()
      const d = distance(e.touches)
      if (lastDistance > 0 && d > 0) queueZoom(d / lastDistance, localX((e.touches[0].clientX + e.touches[1].clientX) / 2))
      lastDistance = d
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        lastDistance = null
        touchPinch = false
      }
    }

    el.addEventListener("wheel", onWheel, { passive: false })
    el.addEventListener("gesturestart", onGestureStart)
    el.addEventListener("gesturechange", onGestureChange)
    el.addEventListener("touchstart", onTouchStart, { passive: true })
    el.addEventListener("touchmove", onTouchMove, { passive: false })
    el.addEventListener("touchend", onTouchEnd)
    el.addEventListener("touchcancel", onTouchEnd)
    return () => {
      if (pending.frame) cancelAnimationFrame(pending.frame)
      el.removeEventListener("wheel", onWheel)
      el.removeEventListener("gesturestart", onGestureStart)
      el.removeEventListener("gesturechange", onGestureChange)
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
      el.removeEventListener("touchend", onTouchEnd)
      el.removeEventListener("touchcancel", onTouchEnd)
    }
  }, [scrollerEl, zoomTo])

  React.useEffect(() => () => {
    if (rangeFrameRef.current) cancelAnimationFrame(rangeFrameRef.current)
  }, [])

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Ctrl/Cmd/Alt with + or - is the browser's page zoom; leave it alone.
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === "+" || e.key === "=") {
      e.preventDefault()
      stepZoom(1)
    } else if (e.key === "-") {
      e.preventDefault()
      stepZoom(-1)
    }
  }

  const level = zoom.level
  const showLabels = spacing >= LABEL_MIN_SPACING_PX
  const tickFormatter = (value: string) => format(parseISO(value), TICK_FORMAT[level])

  const periodName = (p: TrendPoint) => {
    switch (level) {
      case "day":
        return format(p.date, "PPP")
      case "week":
        return t("trend.weekOf", { date: format(p.start, "d MMM yyyy") })
      case "month":
        return format(p.start, "MMM yyyy")
      case "year":
        return format(p.start, "yyyy")
    }
  }

  const header = (
    <CardHeader className="flex-row flex-wrap items-center gap-3 space-y-0">
      {title !== undefined && <CardTitle className="flex-1">{title}</CardTitle>}
      {enoughData && (
        <div className="ml-auto flex items-center gap-1.5">
          <Badge variant="outline" className="gap-1.5 whitespace-nowrap" data-testid="trend-level-badge">
            <span className="text-blue-600 dark:text-primary" aria-live="polite">{t(`trend.level.${level}`)}</span>
            {range && <span className="font-normal text-muted-foreground">{range}</span>}
          </Badge>
          {/* The buttons are for mouse users; below 768 px the chart is pinched instead. */}
          <div className="hidden items-center gap-1.5 md:flex" data-testid="trend-zoom-buttons">
            <Button
              variant="outline"
              size="icon"
              className="h-9 w-9"
              aria-label={t("trend.zoomOut")}
              title={`${t("trend.zoomOut")} (−)`}
              disabled={zoom.pxPerDay <= MIN_PX_PER_DAY}
              onClick={() => stepZoom(-1)}
            >
              <ZoomOut aria-hidden />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="h-9 w-9"
              aria-label={t("trend.zoomIn")}
              title={`${t("trend.zoomIn")} (+)`}
              disabled={zoom.pxPerDay >= MAX_PX_PER_DAY}
              onClick={() => stepZoom(1)}
            >
              <ZoomIn aria-hidden />
            </Button>
          </div>
        </div>
      )}
    </CardHeader>
  )

  if (!enoughData) {
    return (
      <>
        {header}
        <CardContent>
          <div className={`flex items-center justify-center ${CHART_HEIGHT_CLASSES} text-muted-foreground`}>
            {t("trend.notEnoughData")}
          </div>
        </CardContent>
      </>
    );
  }

  return (
    <>
      {header}
      <CardContent>
        <ChartContainer ref={chartContainerRef} config={chartConfig} className={`${CHART_HEIGHT_CLASSES} w-full`}>
          <div
            ref={scrollerRef}
            className="w-full h-full overflow-x-auto overflow-y-hidden touch-pan-x touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-ring"
            tabIndex={0}
            role="group"
            aria-label={t("trend.chartLabel")}
            data-testid="trend-scroller"
            onScroll={onScroll}
            onKeyDown={onKeyDown}
          >
            <LineChart
              data={chartData}
              margin={MARGIN}
              width={chartWidth}
              height={height > 0 ? Math.floor(height) : CHART_HEIGHT}
            >
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis
                dataKey="key"
                tickFormatter={tickFormatter}
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                interval={tickEvery(spacing) - 1}
                // Half a point of padding each side centres point i at PLOT_LEFT + (i + 0.5) * spacing.
                padding={{ left: spacing / 2, right: spacing / 2 }}
              />
              <YAxis
                tickFormatter={yAxisFormatter}
                width={Y_AXIS_WIDTH}
                tickLine={false}
                axisLine={false}
                tickMargin={8}
              />
              <Tooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    formatter={(value, name, item) => {
                      const p = item.payload as TrendPoint
                      return (
                        <div className="flex flex-col">
                          <span className="text-muted-foreground text-xs">
                            {periodName(p)}
                            {level !== "day" && p.inProgress ? ` (${t("trend.toDate")})` : ""}
                          </span>
                          <span className="font-semibold">{formatCurrency(value as number)}</span>
                          {level !== "day" && (
                            <>
                              <span className="text-muted-foreground text-xs">
                                {t("trend.closing", { date: format(p.date, "d MMM yyyy") })}
                              </span>
                              <span className="text-muted-foreground text-xs">
                                {t("trend.lowHigh", { low: labelFormatter(p.low), high: labelFormatter(p.high) })}
                                {" · "}
                                {t("trend.records", { count: p.count })}
                              </span>
                            </>
                          )}
                        </div>
                      )
                    }}
                  />
                }
              />
              <Line
                dataKey="totalBalance"
                type="monotone"
                stroke="var(--color-totalBalance)"
                strokeWidth={2}
                dot={true}
                // Without this every zoom frame would restart the draw-in animation.
                isAnimationActive={false}
                label={showLabels ? <CustomizedLabel formatter={labelFormatter} /> : false}
              />
            </LineChart>
          </div>
        </ChartContainer>
        <p className="mt-1.5 text-xs text-muted-foreground">
          <span className="md:hidden">{t("trend.hintTouch")}</span>
          <span className="hidden md:inline">{t("trend.hintDesktop")}</span>
        </p>
      </CardContent>
    </>
  )
}
