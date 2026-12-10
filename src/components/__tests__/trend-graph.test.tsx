import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../../locales/en/translation.json';
import TrendGraph from '../trend-graph';
import { formatCurrency } from '@/lib/utils';
import type { DailyRecord } from '@/lib/types';
import { bucketize } from '@/lib/trend-buckets';

// Mock formatCurrency; the Badge and Button the graph uses need the real cn.
jest.mock('@/lib/utils', () => ({
  ...jest.requireActual('@/lib/utils'),
  formatCurrency: jest.fn((value: number) => `₹${value.toLocaleString('en-IN')}`),
}));

// Recharts is mocked to plain elements; the props the graph passes are recorded for the assertions.
const mockProps: Record<string, any> = {};
jest.mock('recharts', () => ({
  LineChart: (props: any) => {
    mockProps.LineChart = props;
    return <div data-testid="line-chart">{props.children}</div>;
  },
  Line: (props: any) => {
    mockProps.Line = props;
    return <div data-testid="line" />;
  },
  XAxis: (props: any) => {
    mockProps.XAxis = props;
    return <div data-testid="xaxis" />;
  },
  YAxis: () => <div data-testid="yaxis" />,
  CartesianGrid: () => <div data-testid="cartesian-grid" />,
  Tooltip: ({ content }: { content: React.ReactElement }) => <div data-testid="tooltip">{content}</div>,
}));

// The tooltip is rendered with whichever point a test puts here.
let mockTooltipPayload: any = null;
// When true, ChartContainer renders no children until after its first render, as recharts'
// ResponsiveContainer does before it has measured itself.
let mockDeferChildren = false;
jest.mock('@/components/ui/chart', () => {
  const React = jest.requireActual('react');
  return {
    ChartContainer: React.forwardRef(function ChartContainer({ children, className }: { children: React.ReactNode; className?: string }, ref: React.Ref<HTMLDivElement>) {
      const [ready, setReady] = React.useState(!mockDeferChildren);
      React.useEffect(() => setReady(true), []);
      return <div ref={ref} data-testid="chart-container" className={className}>{ready ? children : null}</div>;
    }),
    ChartTooltipContent: ({ formatter }: { formatter: (value: number, name: string, item: any) => React.ReactNode }) => (
      <div data-testid="chart-tooltip-content">
        {formatter && mockTooltipPayload && formatter(mockTooltipPayload.totalBalance, 'totalBalance', { payload: mockTooltipPayload })}
      </div>
    ),
  };
});

beforeAll(async () => {
  await i18next.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
});

const account = (balance: number, fds: { id: string; principal: number; maturityDate: string }[] = []) => ({
  id: '1',
  holderName: 'John Doe',
  bankName: 'Test Bank',
  accountNumber: '1234567890',
  balance,
  fds,
});

const mockRecords: DailyRecord[] = [
  { date: '2023-01-01', accounts: [account(1000)] },
  { date: '2023-01-02', accounts: [account(1500)] },
  { date: '2023-01-03', accounts: [account(2000)] },
];

/** 60 consecutive days from 1 Oct 2026, so every level has several points. */
function longRecordFor(i: number): DailyRecord {
  const day = new Date(2026, 9, 1 + i);
  const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  return { date: iso, accounts: [account(10000 + i * 100)] };
}
const longRecords: DailyRecord[] = Array.from({ length: 60 }, (_, i) => longRecordFor(i));

const badge = () => screen.getByTestId('trend-level-badge');
const zoomOut = () => screen.getByRole('button', { name: 'Zoom out' });
const zoomIn = () => screen.getByRole('button', { name: 'Zoom in' });
const scroller = () => screen.getByTestId('trend-scroller');

describe('TrendGraph', () => {
  beforeEach(() => {
    mockTooltipPayload = null;
    mockDeferChildren = false;
    for (const k of Object.keys(mockProps)) delete mockProps[k];
    global.ResizeObserver = jest.fn().mockImplementation(() => ({
      observe: jest.fn(),
      unobserve: jest.fn(),
      disconnect: jest.fn(),
    }));
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('displays "Not enough data" message when allRecords is empty', () => {
    render(<TrendGraph allRecords={[]} />);
    expect(screen.getByText('Not enough data to display a trend.')).toBeInTheDocument();
    expect(screen.queryByTestId('trend-level-badge')).not.toBeInTheDocument();
  });

  it('displays "Not enough data" message when allRecords has only one item', () => {
    render(<TrendGraph allRecords={[mockRecords[0]]} title="Balance Trend" />);
    expect(screen.getByText('Not enough data to display a trend.')).toBeInTheDocument();
    expect(screen.getByText('Balance Trend')).toBeInTheDocument();
  });

  it('renders the chart and the title when allRecords has 2 or more items', () => {
    render(<TrendGraph allRecords={mockRecords} title="Balance Trend" />);
    expect(screen.queryByText('Not enough data to display a trend.')).not.toBeInTheDocument();
    expect(screen.getByText('Balance Trend')).toBeInTheDocument();
    expect(screen.getByTestId('line-chart')).toBeInTheDocument();
    expect(screen.getByTestId('xaxis')).toBeInTheDocument();
    expect(screen.getByTestId('yaxis')).toBeInTheDocument();
    expect(screen.getByTestId('line')).toBeInTheDocument();
  });

  it('opens at Day level with one point per record', () => {
    render(<TrendGraph allRecords={mockRecords} />);
    expect(badge()).toHaveTextContent('Day');
    expect(mockProps.LineChart.data).toHaveLength(3);
    expect(mockProps.Line.isAnimationActive).toBe(false);
  });

  it('sums balances and FD principals into the total', () => {
    const recordsWithFDs: DailyRecord[] = [
      { date: '2023-01-01', accounts: [account(1000, [{ id: 'fd1', principal: 500, maturityDate: '2024-01-01' }])] },
      { date: '2023-01-02', accounts: [account(1500, [{ id: 'fd2', principal: 700, maturityDate: '2024-01-02' }])] },
    ];
    render(<TrendGraph allRecords={recordsWithFDs} />);
    expect(mockProps.LineChart.data.map((p: any) => p.totalBalance)).toEqual([1500, 2200]);
  });

  it('puts the zoom buttons in the header and hides them below 768 px', () => {
    render(<TrendGraph allRecords={mockRecords} title="Balance Trend" />);
    const buttons = screen.getByTestId('trend-zoom-buttons');
    expect(buttons).toHaveClass('hidden', 'md:flex');
    expect(buttons).toContainElement(zoomOut());
    expect(buttons).toContainElement(zoomIn());
  });

  it('steps the level coarser with the zoom-out button, 1.6x per press', () => {
    render(<TrendGraph allRecords={longRecords} />);
    fireEvent.click(zoomOut()); // 70 / 1.6 = 43.75 px per day, under 44
    expect(badge()).toHaveTextContent('Week');
    for (let i = 0; i < 5; i += 1) fireEvent.click(zoomOut()); // 4.17 px per day: 29 px per week
    expect(badge()).toHaveTextContent('Month');
    for (let i = 0; i < 3; i += 1) fireEvent.click(zoomOut()); // 1.02 px per day: 31 px per month
    expect(badge()).toHaveTextContent('Year');
    expect(mockProps.LineChart.data).toHaveLength(1);
  });

  it('disables zoom-out at one year per 44 px and zoom-in at 140 px per day', () => {
    render(<TrendGraph allRecords={longRecords} />);
    expect(zoomIn()).not.toBeDisabled();
    fireEvent.click(zoomIn()); // 112
    fireEvent.click(zoomIn()); // 179, clamped to 140
    expect(zoomIn()).toBeDisabled();
    expect(badge()).toHaveTextContent('Day');
    for (let i = 0; i < 16; i += 1) fireEvent.click(zoomOut());
    expect(zoomOut()).toBeDisabled();
    expect(badge()).toHaveTextContent('Year');
  });

  it('zooms back in to a finer level with the zoom-in button', () => {
    render(<TrendGraph allRecords={longRecords} />);
    fireEvent.click(zoomOut());
    expect(badge()).toHaveTextContent('Week');
    fireEvent.click(zoomIn()); // back to 70 px per day
    expect(badge()).toHaveTextContent('Day');
  });

  it('zooms with ctrl+wheel and keeps the page from zooming', () => {
    jest.useFakeTimers();
    render(<TrendGraph allRecords={longRecords} />);
    const notPrevented = fireEvent.wheel(scroller(), { ctrlKey: true, deltaY: 300 });
    expect(notPrevented).toBe(false);
    act(() => {
      jest.advanceTimersByTime(20);
    });
    expect(badge()).toHaveTextContent('Week'); // 70 x 0.5 = 35 px per day
  });

  it('leaves a plain wheel to the browser', () => {
    jest.useFakeTimers();
    render(<TrendGraph allRecords={longRecords} />);
    const notPrevented = fireEvent.wheel(scroller(), { deltaY: 300 });
    expect(notPrevented).toBe(true);
    act(() => {
      jest.advanceTimersByTime(20);
    });
    expect(badge()).toHaveTextContent('Day');
  });

  it('zooms with a two-finger pinch and leaves one finger to scroll', () => {
    jest.useFakeTimers();
    render(<TrendGraph allRecords={longRecords} />);
    const el = scroller();
    // One finger: not intercepted.
    fireEvent.touchStart(el, { touches: [{ clientX: 100, clientY: 10 }] });
    expect(fireEvent.touchMove(el, { touches: [{ clientX: 40, clientY: 10 }] })).toBe(true);
    // Two fingers moving from 400 px apart to 40 px apart: 0.1x, 7 px per day.
    fireEvent.touchStart(el, { touches: [{ clientX: 0, clientY: 10 }, { clientX: 400, clientY: 10 }] });
    const notPrevented = fireEvent.touchMove(el, { touches: [{ clientX: 180, clientY: 10 }, { clientX: 220, clientY: 10 }] });
    expect(notPrevented).toBe(false);
    fireEvent.touchEnd(el, { touches: [] });
    act(() => {
      jest.advanceTimersByTime(20);
    });
    expect(badge()).toHaveTextContent('Week');
  });

  it('zooms with the plus and minus keys on the chart', () => {
    render(<TrendGraph allRecords={longRecords} />);
    fireEvent.keyDown(scroller(), { key: '-' });
    expect(badge()).toHaveTextContent('Week');
    fireEvent.keyDown(scroller(), { key: '+' });
    expect(badge()).toHaveTextContent('Day');
  });

  it('leaves ctrl or cmd with plus and minus to the browser page zoom', () => {
    render(<TrendGraph allRecords={longRecords} />);
    expect(fireEvent.keyDown(scroller(), { key: '-', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(scroller(), { key: '=', metaKey: true })).toBe(true);
    expect(badge()).toHaveTextContent('Day');
  });

  it('attaches the gesture listeners when the chart mounts after the first render', () => {
    jest.useFakeTimers();
    mockDeferChildren = true;
    render(<TrendGraph allRecords={longRecords} />);
    const notPrevented = fireEvent.wheel(scroller(), { ctrlKey: true, deltaY: 300 });
    expect(notPrevented).toBe(false);
    act(() => {
      jest.advanceTimersByTime(20);
    });
    expect(badge()).toHaveTextContent('Week');
  });

  it('ignores Safari gesture events while a two-finger touch pinch is zooming', () => {
    jest.useFakeTimers();
    render(<TrendGraph allRecords={longRecords} />);
    const el = scroller();
    fireEvent.touchStart(el, { touches: [{ clientX: 0, clientY: 10 }, { clientX: 400, clientY: 10 }] });
    const gesture = Object.assign(new Event('gesturechange', { cancelable: true }), { scale: 0.1, clientX: 200 });
    el.dispatchEvent(gesture);
    act(() => {
      jest.advanceTimersByTime(20);
    });
    expect(badge()).toHaveTextContent('Day');
    fireEvent.touchEnd(el, { touches: [] });
  });

  it('opens at the newest point again when the chart returns with the same data', () => {
    // jsdom has no layout, so record what the component writes to scrollLeft.
    const writes: number[] = [];
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft')!;
    const scrollWidth = jest.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(4290);
    Object.defineProperty(Element.prototype, 'scrollLeft', {
      configurable: true,
      get: desc.get,
      set(v: number) { writes.push(v); desc.set!.call(this, v); },
    });
    try {
      const { rerender } = render(<TrendGraph allRecords={longRecords} />);
      expect(writes).toContain(4290);
      rerender(<TrendGraph allRecords={longRecords.slice(0, 1)} />);
      writes.length = 0;
      rerender(<TrendGraph allRecords={longRecords} />);
      expect(writes).toContain(4290);
    } finally {
      Object.defineProperty(Element.prototype, 'scrollLeft', desc);
      scrollWidth.mockRestore();
    }
  });

  it('keeps the newest point at its screen x when a button zooms while it is on screen', () => {
    // 60 points at 70 px: newest centre at 70 + 59.5 * 70 = 4235 in content x.
    const zoomFrom = (scrollLeft: number, button: () => HTMLElement) => {
      const { unmount } = render(<TrendGraph allRecords={longRecords} />);
      const el = scroller();
      Object.defineProperty(el, 'clientWidth', { configurable: true, value: 300 });
      el.scrollLeft = scrollLeft;
      fireEvent.click(button());
      const n = mockProps.LineChart.data.length;
      const spacing = (mockProps.LineChart.width - 90) / n; // the chart is 90 px of margins and axis plus n points
      const newestOnScreen = 70 + (n - 0.5) * spacing - el.scrollLeft;
      unmount();
      return newestOnScreen;
    };
    expect(zoomFrom(3990, zoomOut)).toBeCloseTo(245); // at the newest end; now at Week
    expect(zoomFrom(3950, zoomIn)).toBeCloseTo(285); // newest still on screen: 4235 - 3950 = 285 <= 300
    expect(zoomFrom(100, zoomOut)).toBeGreaterThan(300); // far from the end: the centre date is kept
  });

  describe('height in a short viewport', () => {
    /** A ResizeObserver that reports the given content box as soon as it observes. */
    const measureAs = (width: number, height: number) => {
      global.ResizeObserver = jest.fn().mockImplementation((cb: ResizeObserverCallback) => ({
        observe: jest.fn(() => cb([{ contentRect: { width, height } } as ResizeObserverEntry], {} as ResizeObserver)),
        unobserve: jest.fn(),
        disconnect: jest.fn(),
      }));
    };

    it('draws the chart at the height its container measures', () => {
      measureAs(658, 156);
      render(<TrendGraph allRecords={longRecords} />);
      expect(mockProps.LineChart.height).toBe(156);
    });

    it('draws the chart 250 px high until the container has been measured', () => {
      render(<TrendGraph allRecords={longRecords} />);
      expect(mockProps.LineChart.height).toBe(250);
    });

    it('caps the chart height by the viewport, at most 250 px, so the card fits a landscape phone', () => {
      render(<TrendGraph allRecords={longRecords} />);
      const classes = screen.getByTestId('chart-container').className.split(' ');
      // The space the page header, the main padding and the card take besides the plot: 204 px on phones, 232 px from 768 px.
      expect(classes).toEqual(expect.arrayContaining([
        '[--trend-chrome:204px]',
        'md:[--trend-chrome:232px]',
        'h-[250px]',
        'min-h-[80px]',
        'max-h-[calc(100vh_-_var(--trend-chrome))]',
        'supports-[height:1svh]:max-h-[calc(100svh_-_var(--trend-chrome))]',
      ]));
    });

    it('rounds a fractional measured height down so the chart never overflows its box', () => {
      measureAs(658, 156.6);
      render(<TrendGraph allRecords={longRecords} />);
      expect(mockProps.LineChart.height).toBe(156);
    });

    it('sizes the "Not enough data" box by the same rule', () => {
      render(<TrendGraph allRecords={[]} />);
      const box = screen.getByText('Not enough data to display a trend.');
      expect(box.className).toContain('max-h-[calc(100vh_-_var(--trend-chrome))]');
      expect(box.className).toContain('min-h-[80px]');
    });
  });

  it('hides the value labels when points are closer than 60 px', () => {
    render(<TrendGraph allRecords={longRecords} />);
    expect(mockProps.Line.label).not.toBe(false); // 70 px at Day
    for (let i = 0; i < 5; i += 1) fireEvent.click(zoomOut()); // 6.68 px per day: 47 px per week
    expect(badge()).toHaveTextContent('Week');
    expect(mockProps.Line.label).toBe(false);
    expect(mockProps.XAxis.interval).toBe(1); // every 2nd tick between 28 and 56 px
  });

  it('formats the x ticks per level', () => {
    render(<TrendGraph allRecords={longRecords} />);
    expect(mockProps.XAxis.tickFormatter('2026-11-30')).toBe('Nov 30');
    fireEvent.click(zoomOut());
    expect(mockProps.XAxis.tickFormatter('2026-11-30')).toBe('w/c 30 Nov');
  });

  it('renders the Day tooltip with the date and the total', () => {
    mockTooltipPayload = bucketize([{ date: new Date(2023, 0, 1), totalBalance: 1000 }], 'day')[0];
    render(<TrendGraph allRecords={mockRecords} />);
    const tooltipContent = screen.getByTestId('chart-tooltip-content');
    expect(formatCurrency).toHaveBeenCalledWith(1000);
    expect(tooltipContent).toHaveTextContent('January 1st, 2023');
    expect(tooltipContent).toHaveTextContent('₹1,000');
    expect(tooltipContent).not.toHaveTextContent('closing');
  });

  describe('Week tooltip', () => {
    // 61 days, 1 Oct to Mon 30 Nov 2026: the last week has one record and is not finished.
    const records = Array.from({ length: 61 }, (_, i) => longRecordFor(i));
    const weeks = bucketize(
      records.map((r) => ({ date: new Date(`${r.date}T00:00:00`), totalBalance: r.accounts[0].balance })),
      'week',
    );

    it('shows the closing date, low to high, the record count and "to date" for the unfinished week', () => {
      mockTooltipPayload = weeks[weeks.length - 1];
      render(<TrendGraph allRecords={records} />);
      fireEvent.click(zoomOut());
      const tip = screen.getByTestId('chart-tooltip-content');
      expect(tip).toHaveTextContent('Week of 30 Nov 2026 (to date)');
      expect(tip).toHaveTextContent('₹16,000');
      expect(tip).toHaveTextContent('closing, 30 Nov 2026');
      expect(tip).toHaveTextContent('low 16.00K · high 16.00K · 1 record');
    });

    it('does not say "to date" for a finished week', () => {
      mockTooltipPayload = weeks[weeks.length - 2];
      render(<TrendGraph allRecords={records} />);
      fireEvent.click(zoomOut());
      const tip = screen.getByTestId('chart-tooltip-content');
      expect(tip).toHaveTextContent('Week of 23 Nov 2026');
      expect(tip).not.toHaveTextContent('to date');
      expect(tip).toHaveTextContent('closing, 29 Nov 2026');
      expect(tip).toHaveTextContent('low 15.30K · high 15.90K · 7 records');
    });
  });
});
