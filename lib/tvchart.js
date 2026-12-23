// Draws one saved run like a TradingView chart. Candles, scales and panes: Lightweight Charts (TradingView, Apache-2.0).
// Everything a Pine script draws (plots, fills, lines, boxes, labels, polylines, tables, orders) is painted here.
// The sizes were measured on pictures of the real chart. Change them only together with a new comparison.
(() => {
  const LC = LightweightCharts,
    MIN = 60000,
    DAY = 864e5;
  const FONT = "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
    MONO = 'monospace';
  const SIZE = { tiny: 8, small: 10, normal: 14, large: 20, huge: 36, auto: 14 },
    LABEL = { tiny: 7.2, small: 9.6, normal: 12, large: 18, huge: 24 },
    sizeOf = s => (typeof s === 'number' ? s || 14 : (SIZE[s] ?? 14));
  const THEMES = {
    dark: {
      bg: ['#0F0F0F'],
      grid: 'rgba(242, 242, 242, 0.06)',
      text: '#DBDBDB',
      title: '#DBDBDB',
      line: 'rgba(242, 242, 242, 0.15)',
      session: 'rgba(41, 98, 255, 0.08)',
      margins: [0.1, 0.08],
      prevClose: false,
      lastPrice: true,
      up: { body: '#089981', border: '#089981', wick: '#089981' },
      down: { body: '#F23645', border: '#F23645', wick: '#F23645' },
    },
    light: {
      bg: ['#FFFFFF'],
      grid: 'rgba(46, 46, 46, 0.06)',
      text: '#0F0F0F',
      title: '#0F0F0F',
      line: 'rgba(46, 46, 46, 0.2)',
      session: 'rgba(41, 98, 255, 0.08)',
      margins: [0.1, 0.08],
      prevClose: false,
      lastPrice: true,
      up: { body: '#089981', border: '#089981', wick: '#089981' },
      down: { body: '#F23645', border: '#F23645', wick: '#F23645' },
    },
  };
  const ARROW = { buy: '#2962FF', sell: '#FF1744', exit: '#D500F9' };
  const DASH = { solid: w => [], dashed: w => [5 * w, 6 * w], dotted: w => [w, 2 * w] };
  const alpha = c => {
    if (!c) return 0;
    if (c[0] === '#') return c.length === 9 ? parseInt(c.slice(7), 16) / 255 : c.length === 5 ? parseInt(c[4], 16) / 15 : 1;
    const m = c.match(/rgba?\(([^)]+)\)/);
    return m && m[1].split(',').length === 4 ? +m[1].split(',')[3] : c === 'transparent' ? 0 : 1;
  };
  const solid = c => (c[0] === '#' ? c.slice(0, 7) : c.replace(/rgba\(([^,]+,[^,]+,[^,]+),[^)]+\)/, 'rgb($1)'));
  const black = c => {
    const x = document.createElement('canvas').getContext('2d');
    x.fillStyle = solid(c);
    const n = parseInt(x.fillStyle.slice(1), 16);
    return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150;
  };

  function draw(el, R, opt = {}) {
    const T = { ...THEMES.dark, ...(typeof opt.theme === 'string' ? THEMES[opt.theme] : opt.theme) },
      bars = R.bars,
      n = bars.length,
      m = R.model,
      V = R.chart ?? {};
    const step = n > 1 ? Math.min(...bars.slice(-20).map((b, i, a) => (i ? b.time - a[i - 1].time : Infinity))) : MIN,
      daily = !/^\d+$/.test(R.tf);
    // ---- time zone
    const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: R.tz ?? 'America/New_York',
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
      }),
      offs = new Map();
    const local = t => {
      const h = Math.floor(t / 36e5);
      if (!offs.has(h)) {
        const p = Object.fromEntries(fmt.formatToParts(h * 36e5).map(x => [x.type, +x.value]));
        offs.set(h, Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - h * 36e5);
      }
      return t + offs.get(h);
    };
    const dayOf = t => (daily ? local(t) + 6 * 36e5 : local(t)); // a daily futures bar opens at 18:00 of the day before
    const tickText = R.tick >= 1 ? 0 : Math.max(0, (String(R.tick ?? 0.01).split('.')[1] ?? '').length),
      digits = R.tick === 0.25 ? 2 : Math.max(tickText, R.tick >= 1 ? 0 : 2) * (tickText === 1 ? 0.5 : 1);
    const price = (v, d = digits) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    const indexOf = t => {
      let a = 0,
        z = n;
      while (a < z) {
        const k = (a + z) >> 1;
        bars[k].time <= t ? (a = k + 1) : (z = k);
      }
      if (a === n && t >= bars[n - 1].time + step) {
        let i = n;
        while (i < n + 5000 && future(i + 1) <= t) i++;
        return future(i) <= t ? i : n - 1;
      }
      return a - 1;
    };
    const WEEK = 7 * DAY,
      slots = new Set(daily ? [] : bars.map(b => local(b.time) % WEEK)),
      ahead = [],
      regular = daily || bars[n - 1].time - bars[0].time < WEEK;
    const future = i => {
      const k = i - n;
      while (ahead.length <= k) {
        let t = (ahead.at(-1) ?? bars[n - 1].time) + step;
        if (!regular) for (let g = 0; g < 2000 && !slots.has(local(t) % WEEK); g++) t += step;
        ahead.push(t);
      }
      return ahead[k];
    };
    const X = (xloc, v) => (xloc === 'bar_time' ? indexOf(v) : v);
    // ---- chart
    const pad = R.axisWidth ?? 65,
      W = el.clientWidth - pad,
      right = V.right ?? 10,
      fit = W / ((V.bars ?? 283) + right + 0.5),
      spacing = V.spacing ?? (Math.abs(fit - Math.round(fit)) < 0.05 ? Math.round(fit) : Math.max(0.5, Math.round(fit * 100) / 100));
    const hide = 'rgba(0,0,0,0)',
      bg = T.bg.length > 1 ? { type: 'gradient', topColor: T.bg[0], bottomColor: T.bg[1] } : { type: 'solid', color: T.bg[0] };
    const chart = LC.createChart(el, {
      autoSize: true,
      layout: {
        background: bg,
        textColor: hide,
        fontSize: 12,
        fontFamily: FONT,
        attributionLogo: !!T.logo,
        panes: { separatorColor: T.separator ?? T.line, enableResize: true },
      },
      grid: { vertLines: { color: T.grid }, horzLines: { color: T.grid } },
      crosshair: { mode: 0 },
      rightPriceScale: { borderColor: T.line, minimumWidth: pad, scaleMargins: { top: T.margins[0], bottom: T.margins[1] } },
      timeScale: {
        borderColor: T.line,
        timeVisible: !daily,
        barSpacing: spacing,
        minBarSpacing: 0.1,
        rightOffset: right + 1 - 1 / spacing,
        minimumHeight: 26,
      },
      localization: { priceFormatter: v => price(v), timeFormatter: t => new Date(local(t * 1000)).toISOString().slice(0, 16).replace('T', ' ') },
    });
    const own = !(m?.overlay ?? true),
      pTop = {},
      ts = chart.timeScale();
    const paint = (z, f, axis) => ({
      zOrder: () => z,
      renderer: () => ({
        draw: t =>
          t.useBitmapCoordinateSpace(s => {
            const c = s.context;
            const k = s.horizontalPixelRatio;
            c.save();
            c.scale(k, s.verticalPixelRatio);
            try {
              f(c, s.mediaSize.width, s.mediaSize.height);
            } catch (e) {
              window.FAULT ??= String(e?.stack ?? e).slice(0, 600);
            }
            c.restore();
          }),
      }),
    });
    const prim = o => ({ updateAllViews() {}, ...o });
    const c = new Map((m?.barColors ?? []).map(b => [b.time, b.color]));
    const main = chart.addSeries(LC.CandlestickSeries, {
      priceLineVisible: false,
      lastValueVisible: false,
      upColor: hide,
      downColor: hide,
      wickVisible: false,
      borderVisible: false,
      priceFormat: { type: 'price', precision: digits, minMove: R.tick ?? 0.01 },
    });
    main.setData(bars.map(b => ({ time: b.time / 1000, open: b.open, high: b.high, low: b.low, close: b.close })));
    const look = bars.map((b, i) => {
      const s = T.prevClose && i ? (b.close >= bars[i - 1].close ? T.up : T.down) : b.close >= b.open ? T.up : T.down,
        k = c.get(b.time);
      return k ? { body: alpha(s.body) ? k : hide, border: k, wick: k } : s;
    });
    const widthOf = sp => {
      let w =
        sp >= 2.5 && sp <= 4
          ? 3
          : Math.max(1, Math.min(Math.floor(sp * (1 - (0.2 * Math.atan(Math.max(4, sp) - 4)) / (Math.PI / 2))), Math.floor(sp)));
      return w >= 2 && w % 2 === 0 ? w - 1 : w;
    };
    function candle(g, Y, b, q, cx, w) {
      const h = w >> 1,
        [o, hi, lo, cl] = [Y(b.open), Y(b.high), Y(b.low), Y(b.close)],
        t = Math.min(o, cl),
        d = Math.max(o, cl);
      g.fillStyle = q.wick;
      g.fillRect(cx, hi, 1, t - hi);
      g.fillRect(cx, d + 1, 1, lo - d - 1);
      if (w <= 2) {
        g.fillStyle = q.border;
        g.fillRect(cx - h, t, w, d - t + 1);
        return;
      }
      g.fillStyle = q.border;
      g.fillRect(cx - h, t, w, 1);
      if (d > t) {
        g.fillRect(cx - h, d, w, 1);
        g.fillRect(cx - h, t + 1, 1, d - t - 1);
        g.fillRect(cx - h + w - 1, t + 1, 1, d - t - 1);
        g.fillStyle = q.body;
        g.fillRect(cx - h + 1, t + 1, w - 2, d - t - 1);
      }
    }
    const candles = g => {
      const [a, z] = range(),
        w = widthOf(spacingNow()),
        Y = v => Math.round(main.priceToCoordinate(v));
      for (let i = a; i <= z; i++) candle(g, Y, bars[i], look[i], Math.round(x(i)), w);
    };
    const pane2 = own
      ? chart.addSeries(
          LC.LineSeries,
          { priceLineVisible: false, lastValueVisible: false, color: hide, pointMarkersVisible: false, crosshairMarkerVisible: false },
          1,
        )
      : null;
    if (pane2) {
      pane2.setData(bars.map(b => ({ time: b.time / 1000, value: 0 })));
      const [a, b] = chart.panes();
      a.setStretchFactor(2);
      b.setStretchFactor(1);
      pane2.priceScale().applyOptions({ scaleMargins: { top: T.margins[0], bottom: T.margins[1] }, minimumWidth: pad, borderColor: T.line });
    }
    const here = x => (own && !x.overlay ? pane2 : main),
      x = i => ts.logicalToCoordinate(i),
      range = () => {
        const r = ts.getVisibleLogicalRange();
        return [Math.max(0, Math.floor(r.from)), Math.min(n - 1, Math.ceil(r.to))];
      };
    // ---- plots
    const at = new Map(bars.map((b, i) => [b.time, i])),
      kindOf = s => s.kind;
    const plots = (m?.series ?? []).map(s => ({
        ...s,
        show: s.display ? s.display.pane !== false : s.visible !== false,
        scale: s.display ? s.display.priceScale !== false : s.visible !== false,
        v: (() => {
          const a = new Array(n).fill(null),
            b = [];
          for (const p of s.points ?? []) {
            let i = at.get(p.time);
            if (i === undefined) i = indexOf(p.time);
            if (i >= 0 && p.value != null) {
              const q = { y: p.value, c: p.color ?? s.style.color };
              i < n ? (a[i] = q) : b.push([i, q]);
            }
          }
          for (const [i, q] of b) a[i] = q;
          return a;
        })(),
      })),
      byId = new Map(plots.map(p => [p.id, p]));
    const extent = (series, from, to) => {
      let lo = Infinity,
        hi = -Infinity;
      const add = v => {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      };
      const [a, b] = [Math.max(0, Math.floor(from)), Math.min(n - 1, Math.floor(to))];
      if (series === main)
        for (let i = a; i <= b; i++) {
          add(bars[i].high);
          add(bars[i].low);
        }
      if (!(series === main && T.candlesOnly))
        for (const p of plots)
          if ((p.show || p.scale) && here(p) === series) {
            if (p.bars) {
              for (const q of p.bars) {
                const i = at.get(q.time);
                if (i >= a && i <= b) for (const v of [q.open, q.high, q.low, q.close]) if (v != null) add(v);
              }
              continue;
            }
            let any = false;
            for (let i = a; i <= b; i++)
              if (p.v[i]) {
                add(p.v[i].y);
                any = true;
              }
            if (any && /histogram|columns/.test(p.kind) && p.show && Number.isFinite(p.style.base ?? 0)) add(p.style.base ?? 0);
          }
      if (series === pane2) for (const l of m.priceLines) add(l.price);
      return lo <= hi ? { priceRange: { minValue: lo, maxValue: hi === lo ? hi + (R.tick ?? 1) : hi } } : null;
    };
    for (const s of [main, pane2])
      s?.applyOptions({
        autoscaleInfoProvider: () => {
          if (s === main && V.price) return { priceRange: { minValue: V.price[0], maxValue: V.price[1] } };
          const r = ts.getVisibleLogicalRange();
          return r ? extent(s, r.from, r.to) : null;
        },
      });
    // ---- shapes
    const font = (px, family, bold, italic) => `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${px}px ${family === 'monospace' ? MONO : FONT}`;
    const tw = (g, s) => g.measureText(s).width;
    function stroke(g, pts, color, w, style, closed, round) {
      // straight parts on whole pixels, like TradingView
      if (!alpha(color) || !w || pts.length < 2) return;
      g.strokeStyle = color;
      g.lineWidth = w;
      g.setLineDash(DASH[style]?.(w) ?? []);
      g.lineCap = round ? 'round' : 'butt';
      g.lineJoin = 'round';
      g.beginPath();
      pts.forEach(([a, b], i) => (i ? g.lineTo(a, b) : g.moveTo(a, b)));
      if (closed) g.closePath();
      g.stroke();
      g.setLineDash([]);
    }
    const snap = (v, w) => Math.round(v) + (w % 2 ? 0.5 : 0);
    function segment(g, x1, y1, x2, y2, color, w, style, W, H) {
      if (Math.round(y1) === Math.round(y2)) y1 = y2 = snap(y1, w);
      if (Math.round(x1) === Math.round(x2)) x1 = x2 = snap(x1, w);
      const a = Math.max(-50, Math.min(x1, x2)),
        b = Math.min(W + 50, Math.max(x1, x2));
      if (y1 === y2) {
        const flip = x1 > x2;
        x1 = flip ? b : a;
        x2 = flip ? a : b;
      }
      if (x1 === x2) {
        const p = Math.max(-50, Math.min(H + 50, y1)),
          q = Math.max(-50, Math.min(H + 50, y2));
        y1 = p;
        y2 = q;
      }
      if (x1 !== x2 && y1 !== y2) {
        const o = w % 2 ? 0.5 : 0;
        x1 += o;
        x2 += o;
        y1 += o;
        y2 += o;
      }
      stroke(
        g,
        [
          [x1, y1],
          [x2, y2],
        ],
        color,
        w,
        style,
      );
    }
    const arrow = (g, x1, y1, x2, y2, color, w) => {
      const a = Math.atan2(y2 - y1, x2 - x1),
        k = 7 * Math.max(1, w),
        e = d => [x2 - k * Math.cos(a + d), y2 - k * Math.sin(a + d)];
      g.setLineDash([]);
      g.lineCap = 'butt';
      g.lineJoin = 'bevel';
      g.strokeStyle = color;
      g.lineWidth = w;
      g.beginPath();
      g.moveTo(...e(Math.PI / 4));
      g.lineTo(x2, y2);
      g.lineTo(...e(-Math.PI / 4));
      g.stroke();
    };
    function ends(l, W) {
      // line ends in pixels, with extend
      const s = here(l);
      let [x1, y1, x2, y2] = [x(X(l.xloc, l.x1)), s.priceToCoordinate(l.y1), x(X(l.xloc, l.x2)), s.priceToCoordinate(l.y2)];
      if ([x1, y1, x2, y2].some(v => v == null || Number.isNaN(v))) return null;
      const k = x2 === x1 ? 0 : (y2 - y1) / (x2 - x1),
        L = -60,
        Q = W + 60,
        far = (v, p, q) => (v === 'right' ? (x2 >= x1 ? [x2, y2] : [x1, y1]) : x2 >= x1 ? [x1, y1] : [x2, y2]);
      if (x1 !== x2) {
        const lr = x1 < x2;
        for (const e of ['left', 'right'])
          if (l.extend === e || l.extend === 'both') {
            const X0 = e === 'left' ? L : Q,
              first = (e === 'left') === lr;
            if (first) {
              y1 += (X0 - x1) * k;
              x1 = X0;
            } else {
              y2 += (X0 - x2) * k;
              x2 = X0;
            }
          }
      } else if (l.extend !== 'none') {
        if (l.extend !== 'left') y2 = y2 < y1 ? -60 : 5000;
        if (l.extend !== 'right') y1 = y2 < y1 ? 5000 : -60;
      }
      return [x1, y1, x2, y2];
    }
    function line(g, l, W, H) {
      const e = l.invisible ? null : ends(l, W);
      if (!e || !alpha(l.color ?? '#2962FF')) return;
      const col = l.color ?? '#2962FF';
      segment(g, ...e, col, l.width, l.style, W, H);
      const q = e.map(v => v + (l.width % 2 ? 0.5 : 0));
      if (l.arrowLeft) arrow(g, q[2], q[3], q[0], q[1], col, l.width);
      if (l.arrowRight) arrow(g, ...q, col, l.width);
    }
    const wrap = (g, s, w) =>
      s.split('\n').flatMap(p => {
        const out = [''];
        for (const q of p.split(' ')) {
          const t = out.at(-1) ? out.at(-1) + ' ' + q : q;
          if (tw(g, t) <= w || !out.at(-1)) out[out.length - 1] = t;
          else out.push(q);
        }
        return out.map((r, i) => (i < out.length - 1 ? r + ' ' : r));
      });
    function text(g, rows, px, cx, cy, align, color, lh = px * 1.2) {
      // block of rows, centre (cx, cy)
      g.fillStyle = color;
      g.textBaseline = 'alphabetic';
      g.textAlign = align;
      rows.forEach((r, i) => {
        const p = g.measureText('Hg'),
          up = p.fontBoundingBoxAscent,
          dn = p.fontBoundingBoxDescent;
        g.fillText(r, cx, Math.floor(cy + (i - (rows.length - 1) / 2) * lh + (up - dn) / 2));
      });
    }
    function box(g, b, W, H) {
      const s = here(b),
        [i, j] = [X(b.xloc, b.left), X(b.xloc, b.right)];
      let [l, r, t, d] = [x(i), x(j), s.priceToCoordinate(b.top), s.priceToCoordinate(b.bottom)];
      if ([l, r, t, d].some(v => v == null || Number.isNaN(v))) return;
      if (l > r) [l, r] = [r, l];
      if (t > d) [t, d] = [d, t];
      if (b.extend === 'left' || b.extend === 'both') l = -20;
      if (b.extend === 'right' || b.extend === 'both') r = W + 20;
      if (r < -20 || l > W + 20) return;
      const [a, y0, w, h] = [Math.round(l), Math.round(t), Math.round(r) - Math.round(l), Math.round(d) - Math.round(t)],
        bw = b.borderWidth;
      if (alpha(b.bgColor)) {
        g.fillStyle = b.bgColor;
        g.fillRect(a, y0, w + 1, h + 1);
      }
      if (bw && alpha(b.borderColor)) {
        const o = bw % 2 ? 0.5 : 0;
        for (const q of [
          [a, y0, a + w, y0],
          [a, y0 + h, a + w, y0 + h],
          [a, y0, a, y0 + h],
          [a + w, y0, a + w, y0 + h],
        ]) {
          const v = q[0] === q[2];
          stroke(
            g,
            [
              [q[0] + (v ? o : 0), q[1] + (v ? 0 : o)],
              [q[2] + (v ? o : 1), q[3] + (v ? 1 : o)],
            ],
            b.borderColor,
            bw,
            b.borderStyle,
          );
        }
      }
      if (b.text) {
        let px = sizeOf(b.textSize);
        if (b.textSize === 'auto' || b.textSize === 0) {
          px = 40;
          for (; px > 4; px--) {
            g.font = font(px, b.fontFamily, b.bold, b.italic);
            const q = b.text.split('\n');
            if (Math.max(...q.map(u => tw(g, u))) <= w - 8 && q.length * px * 1.2 <= h - 4) break;
          }
        }
        g.font = font(px, b.fontFamily, b.bold, b.italic);
        const rows = b.wrap ? wrap(g, b.text, w - 8) : b.text.split('\n'),
          th = rows.length * px * 1.2,
          cx = b.hAlign === 'left' ? a + 3 : b.hAlign === 'right' ? a + w - 4 : a + w / 2,
          cy = b.vAlign === 'top' ? y0 + 3 + th / 2 : b.vAlign === 'bottom' ? y0 + h - 3 - th / 2 : y0 + h / 2;
        text(g, rows, px, cx, cy, b.hAlign, b.textColor ?? '#000', px * 1.07);
      }
    }
    // Marks: the sizes of label.style_* and of plotshape() are not the same. Both were read from real pictures at three zoom levels.
    const MARK = {
      tiny: [16, 18, 10, 6, 5, 10],
      small: [20, 24, 14, 7, 7, 13],
      normal: [26, 30, 16, 10, 8, 17],
      large: [38, 46, 26, 12, 13, 24],
      huge: [56, 68, 39, 17, 20, 35],
    }; // height, width, then triangle up: above and below the point, triangle down: above and below
    const PLOT = { tiny: 9, small: 16, normal: 26, large: 38, huge: 56 },
      GAP = { auto: 4, tiny: 5, small: 14, normal: 26, large: 38, huge: 50 },
      CHAR = { auto: 12, tiny: 18, small: 30, normal: 50, large: 74, huge: 108 };
    const autoMark = () => 2 * Math.floor((3 + spacingNow() / 3) / 2) + 1;
    function shape(g, s, cx, cy, [d, wide, upA, upB, dnA, dnB], color) {
      // centre (cx, cy)
      const c = Math.round(cx),
        m = Math.round(cy),
        h = d / 2,
        e = wide / 2,
        poly = (...p) => {
          g.beginPath();
          for (const [a, b] of p) g.lineTo(c + a, m + b);
          g.closePath();
          g.fill();
        };
      g.fillStyle = g.strokeStyle = color;
      g.setLineDash([]);
      g.lineCap = 'butt';
      g.lineJoin = 'miter';
      if (s === 'circle') {
        g.beginPath();
        g.arc(c, m, e, 0, 7);
        g.fill();
      } else if (s === 'square') g.fillRect(c - h, m - h, d + 1, d + 1);
      else if (s === 'diamond') poly([0, -h - 0.5], [h + 0.5, 0], [0, h + 0.5], [-h - 0.5, 0]);
      else if (s === 'triangleup') poly([0.5, -upA - 0.5], [e + 1.5, upB], [-e - 0.5, upB]);
      else if (s === 'triangledown') poly([0.5, dnB + 0.5], [e + 1.5, -dnA], [-e - 0.5, -dnA]);
      else if (s === 'arrowup' || s === 'arrowdown') {
        g.fillRect(c, m - h, 1, d);
        g.save();
        for (const [a, y, k] of [
          [0.28, -h, d],
          [0.4, -h, 1],
          [0.4, h - 1, 1],
        ]) {
          g.globalAlpha = a;
          g.fillRect(c - 1, m + y, 1, k);
          g.fillRect(c + 1, m + y, 1, k);
        }
        g.restore();
      } else if (s === 'flag') {
        const p = Math.max(3, Math.round(d * 0.16)),
          w = wide - p,
          t = m - h,
          q = (x, y) => [c - e + p + w * x, t + d * y];
        g.fillRect(c - e, t, p, d + 1);
        g.beginPath();
        g.moveTo(...q(0, 0));
        g.bezierCurveTo(...q(0.3, -0.34), ...q(0.55, 0.3), ...q(1, 0.03));
        g.lineTo(...q(1, 0.61));
        g.bezierCurveTo(...q(0.55, 0.88), ...q(0.3, 0.26), ...q(0, 0.54));
        g.closePath();
        g.fill();
      } else if (s === 'cross') {
        g.fillRect(c - e, m - 1, wide, 2);
        g.fillRect(c - 1, m - h, 2, d);
      } else if (s === 'xcross') {
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(c - e, m - h);
        g.lineTo(c + e, m + h);
        g.moveTo(c + e, m - h);
        g.lineTo(c - e, m + h);
        g.stroke();
      }
    }
    // a text box with a point: (cx, y) = the point, bw/bh = body, sx/sy = where the body is, seen from the point
    function bubble(g, cx, y, half, bh, tip, wing, sx, sy, color, off = 0, offY = off) {
      const c = Math.round(cx),
        p = Math.round(y + 0.04),
        w = 2 * half + 1,
        D = sx && sy,
        L = D ? (sx > 0 ? c + off : c + 1 - off - w) : sx > 0 ? c + tip + 1 : sx < 0 ? c - tip - w : c - half,
        T = D ? (sy > 0 ? p + offY : p - offY - bh) : sy > 0 ? p + tip + 1 : sy < 0 ? p - tip - bh : p - (bh >> 1);
      if (!alpha(color)) return [L, T, w, bh];
      const l = L + 0.5,
        t = T + 0.5,
        r = L + w - 0.5,
        b = T + bh - 0.5,
        q = 2,
        m = c + 0.5,
        v = p + (sy < 0 ? 0 : 0.5);
      g.beginPath();
      g.moveTo(l + q, t);
      if (!sx && sy > 0) {
        g.lineTo(m - wing, t);
        g.lineTo(m, v);
        g.lineTo(m + wing, t);
      }
      if (D && sy > 0 && sx < 0) {
        g.lineTo(r - 3, t);
        g.lineTo(m, v);
        g.lineTo(r, t + 6);
      } else {
        g.lineTo(r - q, t);
        g.arcTo(r, t, r, t + q, q);
      }
      if (sx < 0 && !sy) {
        g.lineTo(r, v - wing);
        g.lineTo(m, v);
        g.lineTo(r, v + wing);
      }
      if (D && sy < 0 && sx < 0) {
        g.lineTo(r, b - 6);
        g.lineTo(m, v);
        g.lineTo(r - 3, b);
      } else {
        g.lineTo(r, b - q);
        g.arcTo(r, b, r - q, b, q);
      }
      if (!sx && sy < 0) {
        g.lineTo(m + wing, b);
        g.lineTo(m, v);
        g.lineTo(m - wing, b);
      }
      if (D && sy < 0 && sx > 0) {
        g.lineTo(l + 3, b);
        g.lineTo(m, v);
        g.lineTo(l, b - 6);
      } else {
        g.lineTo(l + q, b);
        g.arcTo(l, b, l, b - q, q);
      }
      if (sx > 0 && !sy) {
        g.lineTo(l, v + wing);
        g.lineTo(m, v);
        g.lineTo(l, v - wing);
      }
      if (D && sy > 0 && sx > 0) {
        g.lineTo(l, t + 6);
        g.lineTo(m, v);
        g.lineTo(l + 3, t);
      } else {
        g.lineTo(l, t + q);
        g.arcTo(l, t, l + q, t, q);
      }
      g.closePath();
      g.setLineDash([]);
      g.lineWidth = 1;
      g.lineJoin = 'round';
      g.fillStyle = g.strokeStyle = color;
      g.fill();
      g.stroke();
      return [L, T, w, bh];
    }
    const stack = new Map(); // several plotted marks on one bar do not cover each other
    function plotted(g, l, kind, s, i, cx, W, H) {
      // plotshape, plotchar, plotarrow
      const b = bars[i],
        up = l.yloc === 'belowbar' || l.yloc === 'bottom',
        d = up ? 1 : -1,
        low = H * (1 - T.margins[1]),
        top = H * T.margins[0];
      let y =
        l.yloc === 'price'
          ? s.priceToCoordinate(l.y)
          : l.yloc === 'top'
            ? top
            : l.yloc === 'bottom'
              ? low
              : b
                ? s.priceToCoordinate(up ? b.low : b.high)
                : null;
      if (y == null || Number.isNaN(y)) return;
      const color = l.color ?? '#2962FF',
        tc = l.textColor ?? T.text,
        free = l.yloc === 'price' || l.yloc === 'top' || l.yloc === 'bottom',
        k = `${i}|${l.yloc}|${s === main}`,
        used = free ? 0 : (stack.get(k) ?? 0),
        rows = l.text ? l.text.split('\n') : [],
        LH = 12.5;
      y += d * used;
      if (kind === 'arrow') {
        const sp = spacingNow(),
          all = arrowMax(l.id),
          L = Math.round(5 + (95 * Math.abs(l.y)) / (all || 1)),
          p = Math.round(y + d * 3),
          c = Math.round(cx),
          w = sp < 8 ? 1 : 2 * Math.round(sp * 0.17) + 1,
          hw = sp < 8 ? 1 : Math.round(sp * 0.46),
          hh = sp < 8 ? 0 : hw;
        g.fillStyle = color;
        if (sp < 8) {
          g.fillRect(c, Math.min(p, p + d * L), 1, L);
          g.save();
          g.globalAlpha = 0.28;
          g.fillRect(c - 1, Math.min(p, p + d * L), 3, L);
          g.restore();
          return;
        }
        const m = c + 0.5;
        g.beginPath();
        for (const [a, e] of [
          [0, 0],
          [hw, hh],
          [w / 2, hh],
          [w / 2, L],
          [-w / 2, L],
          [-w / 2, hh],
          [-hw, hh],
        ])
          g.lineTo(m + a, p + d * e);
        g.closePath();
        g.save();
        g.globalAlpha = 0.45;
        g.strokeStyle = color;
        g.lineWidth = 1.5;
        g.lineJoin = 'miter';
        g.stroke();
        g.restore();
        g.fill();
        return;
      }
      if (kind === 'char') {
        const [ch, ...more] = rows,
          px = CHAR[l.size] ?? CHAR.small,
          gap = { auto: 8, tiny: 12, small: 22, normal: 38, large: 54, huge: 72 }[l.size] ?? 22;
        g.font = font(px);
        const m = g.measureText(ch),
          hh = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent,
          y0 = up ? y + gap : y - gap - hh;
        g.fillStyle = color;
        g.textAlign = 'center';
        g.textBaseline = 'alphabetic';
        g.fillText(ch, cx + 0.5, Math.round(y0 + m.actualBoundingBoxAscent));
        if (more.length) {
          g.font = font(12);
          text(g, more, 12, Math.round(cx), up ? y0 + hh + 34.5 : y0 - 24.5, 'center', tc, LH);
        }
        stack.set(k, used + gap + hh + more.length * 24);
        return;
      }
      if (SIDE[l.style]) {
        const [sx, sy] = SIDE[l.style],
          pad = { auto: 2, tiny: 3.5, small: 6.6, normal: 9.6, large: 14, huge: 20 }[l.size] ?? 6.6,
          gap = { auto: 5, tiny: 12, small: 23, normal: 38, large: 56, huge: 76 }[l.size] ?? 23,
          tip = Math.round(pad * 0.8);
        g.font = font(12);
        const w = rows.length ? Math.max(...rows.map(r => tw(g, r))) : 0,
          half = Math.round(w / 2 + pad),
          bh = Math.round(Math.max(1, rows.length) * LH + 2 * pad),
          P = free ? y : y + d * gap + (d < 0 ? 0.6 : 0),
          q = bubble(g, cx, P, half, bh, tip, Math.round(pad * 0.9), sx, sy, color);
        if (rows.length) text(g, rows, 12, q[0] + (q[2] - 1) / 2, q[1] + q[3] / 2 - 1, 'center', tc, LH);
        stack.set(k, used + gap + bh + tip);
        return;
      }
      const z = l.size === 'auto' ? autoMark() : (PLOT[l.size] ?? 16),
        gap = GAP[l.size] ?? 14,
        cy = l.yloc === 'price' ? y : l.yloc === 'top' ? y + 17 + z / 2 : l.yloc === 'bottom' ? y - 6 - z / 2 : y + d * (gap + z / 2) + 1;
      shape(g, l.style, cx, cy, [z, z, z / 2, z * 0.4, z * 0.45, z / 2], color);
      const below = up || l.yloc === 'top';
      if (rows.length) {
        g.font = font(12);
        text(
          g,
          rows,
          12,
          Math.round(cx),
          cy - 0.5 + (below ? 1 : -1) * (z / 2 + (below ? 14.5 : 25) + ((rows.length - 1) * LH) / 2),
          'center',
          tc,
          LH,
        );
      }
      if (!free) stack.set(k, used + gap + z + (rows.length ? 14 + rows.length * LH : 0));
    }
    const most = new Map(),
      arrowMax = id => {
        const k = id.split('#')[1];
        if (!most.has(k))
          most.set(k, Math.max(...m.labels.filter(l => /:plotarrow#/.test(l.id) && l.id.split('#')[1] === k).map(l => Math.abs(l.y))));
        return most.get(k);
      };
    const SIDE = {
      label_up: [0, 1],
      label_down: [0, -1],
      label_left: [1, 0],
      label_right: [-1, 0],
      label_center: [0, 0],
      label_lower_left: [1, -1],
      label_lower_right: [-1, -1],
      label_upper_left: [1, 1],
      label_upper_right: [-1, 1],
    }; // where the body is, seen from the point
    function label(g, l, W, H) {
      const s = here(l),
        i = X(l.xloc, l.x),
        cx = x(i);
      if (cx == null || cx < -600 || cx > W + 600) return;
      const b = bars[i],
        kind = /:plot(shape|char|arrow)#/.exec(l.id ?? '')?.[1];
      if (kind) return plotted(g, l, kind, s, i, cx, W, H);
      const px = typeof l.size === 'number' && l.size > 0 ? l.size : (LABEL[l.size] ?? Math.min(12, 0.27 * spacingNow())),
        y =
          l.yloc === 'price'
            ? s.priceToCoordinate(l.y)
            : b
              ? s.priceToCoordinate(l.yloc === 'abovebar' ? b.high : b.low) + (l.yloc === 'abovebar' ? -29.4 : 30.2)
              : null;
      if (y == null || Number.isNaN(y)) return;
      const rows = l.text ? l.text.split('\n') : [],
        lh = px * 1.15,
        color = l.color ?? '#2962FF',
        tc = l.textColor ?? '#FFFFFF',
        al = l.textAlign;
      g.font = font(px, l.fontFamily, l.bold, l.italic);
      const w = rows.length ? Math.max(...rows.map(r => tw(g, r))) : 0,
        h = rows.length * lh;
      if (!SIDE[l.style] && l.style !== 'none' && l.style !== 'text_outline') {
        const z = autoMark(),
          k = MARK[l.size] ?? (l.size === 'auto' ? [z, z, z / 2, z * 0.4, z * 0.45, z / 2] : MARK.normal.map(v => Math.round((v * px) / 12))),
          d = k[0];
        if (!l.noFill) shape(g, l.style, cx, y, k, color);
        if (rows.length) text(g, rows, px, cx + 0.5, y - d / 2 - px * 1.6 - h / 2 + lh / 2, 'center', tc, lh);
        return;
      }
      if (l.style === 'none') {
        if (rows.length) text(g, rows, px, Math.round(cx), y - h / 2, 'center', tc, lh);
        return;
      }
      if (l.style === 'text_outline') {
        if (!rows.length) return;
        g.strokeStyle = color;
        g.lineWidth = 5;
        g.lineJoin = 'round';
        g.setLineDash([]);
        g.textAlign = 'center';
        const p = g.measureText('Hg');
        rows.forEach((r, q) =>
          g.strokeText(
            r,
            Math.round(cx),
            Math.floor(y + 0.5 + (q - (rows.length - 1) / 2) * lh + (p.fontBoundingBoxAscent - p.fontBoundingBoxDescent) / 2),
          ),
        );
        text(g, rows, px, Math.round(cx), y + 0.5, 'center', tc, lh);
        return;
      }
      const [sx, sy] = SIDE[l.style],
        half = Math.round(w / 2 + (l.size === 'tiny' ? 5.6 : l.size === 'small' ? 6.2 : 0.7 * px)),
        bh = rows.length ? Math.round(2.1 * px + (px > 20 ? 0.2 : 0)) + (rows.length - 1) * Math.round(1.2 * px) : Math.round(1.08 * px),
        q = bubble(
          g,
          cx,
          y,
          half,
          bh,
          sx && !sy ? Math.round(0.6 * px) : Math.floor(0.6 * px + (px > 16 ? px / 15 : 0)),
          Math.round(0.66 * px),
          sx,
          sy,
          l.noFill ? 'transparent' : color,
          Math.max(5, Math.round(0.42 * px)),
          Math.round(px / 2 - 1.5),
        );
      if (rows.length)
        text(
          g,
          rows,
          px,
          al === 'left' ? q[0] + (px < 12 ? 0.55 : 0.64) * px : al === 'right' ? q[0] + q[2] - 0.88 * px : q[0] + (q[2] - 1) / 2,
          q[1] + Math.floor(q[3] / 2) - 0.5 + (l.noFill ? Math.floor(y) - Math.round(y) : 0),
          al,
          tc,
          lh,
        );
    }
    function polyline(g, p, W, H) {
      const s = here(p),
        pts = p.points
          .map(q => [x(X(q.xloc, q.x)), s.priceToCoordinate(q.price)])
          .filter(q => q[0] != null && q[1] != null)
          .map(q => q.map(v => v + (p.lineWidth % 2 ? 0.5 : 0)));
      if (pts.length < 2 || pts.every(q => q[0] < -50) || pts.every(q => q[0] > W + 50)) return;
      const w = p.lineWidth,
        at = pts;
      const path = q => {
        g.beginPath();
        if (!p.curved) q.forEach(([a, b], i) => (i ? g.lineTo(a, b) : g.moveTo(a, b)));
        else {
          g.moveTo(...q[0]);
          const k = q.length,
            G = i => q[p.closed ? (i + k) % k : Math.max(0, Math.min(k - 1, i))];
          for (let i = 0; i < k - (p.closed ? 0 : 1); i++) {
            const [a, b, c, d] = [G(i - 1), G(i), G(i + 1), G(i + 2)];
            g.bezierCurveTo(b[0] + (c[0] - a[0]) / 3, b[1] + (c[1] - a[1]) / 3, c[0] - (d[0] - b[0]) / 3, c[1] - (d[1] - b[1]) / 3, c[0], c[1]);
          }
        }
        if (p.closed) g.closePath();
      };
      if (alpha(p.fillColor)) {
        path(at);
        g.fillStyle = p.fillColor;
        g.fill();
      }
      const col = p.lineColor ?? '#2962FF';
      if (alpha(col) && w) {
        path(at);
        g.strokeStyle = col;
        g.lineWidth = w;
        g.lineJoin = 'round';
        g.setLineDash(DASH[p.lineStyle]?.(w) ?? []);
        g.stroke();
        g.setLineDash([]);
        if (p.arrowLeft) arrow(g, ...at[1], ...at[0], col, w);
        if (p.arrowRight) arrow(g, ...at.at(-2), ...at.at(-1), col, w);
      }
    }
    function table(g, t, W, H) {
      const rows = t.rows,
        cols = t.columns,
        bw = t.borderWidth,
        fw = t.frameWidth,
        cw = new Array(cols).fill(0),
        ch = new Array(rows).fill(0),
        cell = (r, c) => t.cells[r]?.[c],
        merges = t.merges ?? [],
        own = (r, c) => merges.find(q => r >= q.startRow && r <= q.endRow && c >= q.startCol && c <= q.endCol);
      const size = k => {
          const px = sizeOf(k.textSize);
          g.font = font(px, k.fontFamily, k.bold, k.italic);
          const q = String(k.text ?? '').split('\n');
          return [k.text ? Math.max(...q.map(u => tw(g, u))) : 0, k.text ? (1.2 + (q.length - 1) * 0.8) * px : 0, px, q];
        },
        PAD = px => (px < 14 ? 3 : 6),
        PADY = px => (px < 14 ? 2.5 : 4.5);
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
          const k = cell(r, c);
          if (!k) continue;
          const q = own(r, c),
            [w, h, px] = size(k),
            PX = PAD(px),
            PY = PADY(px),
            ww = k.width ? Math.floor((k.width / 100) * W) : w + 2 * PX + (px < 14 ? 2 : 0),
            hh = k.height ? (k.height / 100) * H : h + 2 * PY;
          if (!q || q.startCol === q.endCol) cw[c] = Math.max(cw[c], Math.floor(ww));
          if (!q || q.startRow === q.endRow) ch[r] = Math.max(ch[r], Math.round(hh));
        }
      for (const q of merges) {
        const k = cell(q.startRow, q.startCol);
        if (!k) continue;
        const [w, h, px] = size(k),
          PX = PAD(px),
          PY = PADY(px),
          sw = cw.slice(q.startCol, q.endCol + 1).reduce((a, b) => a + b, 0),
          sh = ch.slice(q.startRow, q.endRow + 1).reduce((a, b) => a + b, 0);
        if (w + 2 * PX > sw) cw[q.endCol] += w + 2 * PX - sw;
        if (h + 2 * PY > sh) ch[q.endRow] += h + 2 * PY - sh;
      }
      const sum = (a, k) => a.slice(0, k).reduce((p, q) => p + q, 0),
        usedC = cw.filter(Boolean).length,
        usedR = ch.filter(Boolean).length,
        tw0 = sum(cw, cols) + bw * Math.max(0, usedC - 1) + 2 * fw,
        th0 = sum(ch, rows) + bw * Math.max(0, usedR - 1) + 2 * fw;
      if (!usedC || !usedR) return;
      const [v, u] = t.position.split('_'),
        M = 10 - fw,
        L = Math.round(u === 'left' ? M : u === 'right' ? W - tw0 - M : (W - tw0) / 2),
        Y = Math.round(v === 'top' ? M : v === 'bottom' ? H - th0 - M : (H - th0) / 2),
        gapC = k => cw.slice(0, k).filter(Boolean).length * bw,
        gapR = k => ch.slice(0, k).filter(Boolean).length * bw;
      if (alpha(t.bgColor)) {
        g.fillStyle = t.bgColor;
        g.fillRect(L, Y, Math.round(tw0), Math.round(th0));
      }
      const frame = () => {
        if (fw && alpha(t.frameColor)) {
          g.strokeStyle = t.frameColor;
          g.lineWidth = fw;
          g.strokeRect(L + fw / 2, Y + fw / 2, Math.round(tw0) - fw, Math.round(th0) - fw);
        }
      };
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
          const k = cell(r, c),
            q = own(r, c);
          if (!k || (q && (q.startRow !== r || q.startCol !== c))) continue;
          const x0 = Math.round(L + fw + sum(cw, c) + gapC(c)),
            y0 = Math.round(Y + fw + sum(ch, r) + gapR(r)),
            ec = q ? q.endCol : c,
            er = q ? q.endRow : r,
            x1 = Math.round(L + fw + sum(cw, ec + 1) + gapC(ec)),
            y1 = Math.round(Y + fw + sum(ch, er + 1) + gapR(er));
          if (alpha(k.bgColor)) {
            g.fillStyle = k.bgColor;
            g.fillRect(x0, y0, x1 - x0, y1 - y0);
          }
          if (bw && alpha(t.borderColor)) {
            g.strokeStyle = t.borderColor;
            g.lineWidth = bw;
            g.strokeRect(x0 - bw / 2, y0 - bw / 2, x1 - x0 + bw, y1 - y0 + bw);
          }
          if (k.text && alpha(k.textColor ?? '#fff')) {
            const [, h, px, rowsT] = size(k),
              PX = PAD(px);
            g.font = font(px, k.fontFamily, k.bold, k.italic);
            text(
              g,
              rowsT,
              px,
              k.hAlign === 'left'
                ? x0 + PX - 0.5
                : k.hAlign === 'right'
                  ? x1 - PX - 0.5
                  : (x0 + x1 + (px < 12 ? 1 : px < 14 ? -1 : px < 30 ? 1 : 0)) / 2,
              (k.vAlign === 'top'
                ? y0 + (px < 14 ? 2 : 5) + (rowsT.length * px) / 2
                : k.vAlign === 'bottom'
                  ? y1 - (px < 14 ? 2 : 5) - (rowsT.length * px) / 2
                  : (y0 + y1) / 2) - (px >= 18 && px < 30 ? 0.5 : 0),
              k.hAlign,
              k.textColor ?? T.text,
              px,
            );
          }
        }
      frame();
    }
    function plot(g, p, W, H) {
      const s = here(p),
        [a, b] = range(),
        w = p.style?.width ?? 1,
        st = p.style?.lineStyle;
      if (!p.show) return;
      if (p.bars) {
        const cw = widthOf(spacingNow()),
          Y = v => Math.round(s.priceToCoordinate(v));
        p.bars.forEach((q, j) => {
          const i = at.get(q.time),
            k = p.barColors?.[j];
          if (i < a || i > b || [q.open, q.high, q.low, q.close].some(v => v == null)) return;
          const cx = Math.round(x(i)),
            col = k?.color ?? p.style?.[q.close >= q.open ? 'up' : 'down'] ?? '#2962FF';
          if (p.kind === 'bar') {
            g.fillStyle = col;
            g.fillRect(cx, Y(q.high), 1, Y(q.low) - Y(q.high) + 1);
            g.fillRect(cx - (cw >> 1), Y(q.open), cw >> 1, 1);
            g.fillRect(cx, Y(q.close), (cw >> 1) + 1, 1);
          } else candle(g, Y, q, { body: col, border: k?.borderColor ?? col, wick: k?.wickColor ?? col }, cx, cw);
        });
        return;
      }
      const v = p.v,
        y = q => s.priceToCoordinate(q.y),
        base = p.style.base ?? 0;
      if (p.kind === 'histogram' || p.kind === 'columns') {
        const z = s.priceToCoordinate(Number.isFinite(base) ? base : 0),
          wide = p.kind === 'columns' ? Math.max(1, Math.round(spacingNow() * 0.8)) : w;
        for (let i = a; i <= Math.max(b, v.length - 1) && i < v.length; i++)
          if (v[i] && alpha(v[i].c)) {
            const q = y(v[i]),
              t = Math.round(Math.min(q, z)),
              d = Math.round(Math.max(q, z));
            g.fillStyle = v[i].c;
            g.fillRect(Math.round(x(i) - wide / 2), t, wide, Math.max(1, d - t));
          }
        return;
      }
      if (p.kind === 'circles' || p.kind === 'cross') {
        for (let i = a; i < v.length; i++)
          if (v[i] && alpha(v[i].c)) {
            const cx = x(i),
              cy = y(v[i]);
            g.fillStyle = g.strokeStyle = v[i].c;
            if (p.kind === 'circles') {
              g.beginPath();
              g.arc(Math.round(cx) + 0.5, Math.round(cy) + 0.5, w + 0.5, 0, 7);
              g.fill();
            } else {
              const h = (3 * w) >> 1,
                c = Math.round(cx),
                m = Math.round(cy),
                o = w >> 1;
              g.fillRect(c - h, m - o, 3 * w, w);
              g.fillRect(c - o, m - h, w, 3 * w);
            }
          }
        return;
      }
      const steps = p.kind === 'step',
        half = spacingNow() / 2,
        gems = [];
      let prev = null,
        run = [];
      const flush = () => {
        if (run.length > 1) {
          if (p.kind === 'area') {
            const z = s.priceToCoordinate(Number.isFinite(base) ? base : 0);
            g.beginPath();
            g.moveTo(run[0][0], z);
            run.forEach(q => g.lineTo(q[0], q[1]));
            g.lineTo(run.at(-1)[0], z);
            g.closePath();
            g.fillStyle = run.c;
            g.fill();
          }
          stroke(g, run, run.c, w, st, false, !steps && (!st || st === 'solid'));
        }
      };
      for (let i = Math.max(0, a - 1); i < v.length && i <= b + 1 + (v.length - n); i++) {
        const q = v[i];
        if (!q) {
          if (p.join) continue;
          flush();
          run = [];
          prev = null;
          continue;
        }
        const pt = steps ? [Math.round(x(i) - half) + 0.5, snap(y(q), w)] : [x(i), y(q)];
        if (steps) {
          if (prev && pt[1] !== prev[1]) gems.push([pt, q.c]);
          if (!prev) {
            run = [];
            run.c = q.c;
          } else {
            run.push([pt[0], prev[1]]);
            if (run.c !== q.c) {
              flush();
              run = [[pt[0], prev[1]]];
              run.c = q.c;
            }
          }
          run.push(pt);
          if (!v[i + 1]) run.push([pt[0] + spacingNow(), pt[1]]);
          prev = pt;
          continue;
        }
        if (prev) {
          if (run.c !== q.c) {
            flush();
            run = [prev];
            run.c = q.c;
          }
          run.push(pt);
        } else {
          run = [pt];
          run.c = q.c;
        }
        prev = pt;
      }
      flush();
      if (p.diamonds) {
        const r = 5 + w / 2,
          path = (cx, cy) => {
            g.moveTo(cx, cy - r);
            g.lineTo(cx + r, cy);
            g.lineTo(cx, cy + r);
            g.lineTo(cx - r, cy);
            g.closePath();
          },
          by = new Map();
        for (const [q, c] of gems) by.set(c, [...(by.get(c) ?? []), q]);
        g.setLineDash([]);
        for (const [c, list] of by) {
          if (!alpha(c)) continue;
          const soft = document.createElement('canvas');
          soft.width = W;
          soft.height = H;
          const z = soft.getContext('2d');
          z.strokeStyle = z.fillStyle = solid(c);
          z.lineWidth = 15;
          z.lineJoin = 'round';
          for (const [cx, cy] of list) {
            z.beginPath();
            z.moveTo(cx, cy - r);
            z.lineTo(cx + r, cy);
            z.lineTo(cx, cy + r);
            z.lineTo(cx - r, cy);
            z.closePath();
            z.fill();
            z.stroke();
          }
          g.save();
          g.globalAlpha = 0.16;
          g.drawImage(soft, 0, 0);
          g.restore();
          g.fillStyle = c;
          g.beginPath();
          for (const q of list) path(...q);
          g.fill();
        }
      }
    }
    function fill(g, f, W) {
      const A = byId.get(f.fromSeriesId),
        B = byId.get(f.toSeriesId),
        PA = m.priceLines.find(l => l.id === f.fromSeriesId),
        PB = m.priceLines.find(l => l.id === f.toSeriesId),
        [a, b] = range(),
        s = here(f),
        val = (S, L, i) => (S ? S.v[i]?.y : L?.price);
      if (PA && PB) {
        const [p, q] = [s.priceToCoordinate(PA.price), s.priceToCoordinate(PB.price)],
          col = f.color ?? f.colors?.at(-1);
        if (alpha(col)) {
          g.fillStyle = col;
          g.fillRect(0, Math.min(p, q), W, Math.abs(p - q));
        }
        return;
      }
      for (let i = Math.max(0, a - 1); i < b + 1; i++) {
        const q = [val(A, PA, i), val(A, PA, i + 1), val(B, PB, i + 1), val(B, PB, i)],
          col = f.colors ? f.colors[i + 1] : f.color,
          gr = f.gradient?.[i + 1];
        if (q.some(v => v == null) || (!gr && !alpha(col))) continue;
        const [x0, x1] = [x(i), x(i + 1)],
          y = q.map(v => s.priceToCoordinate(v));
        if (gr) {
          const k = g.createLinearGradient(0, s.priceToCoordinate(gr.topValue), 0, s.priceToCoordinate(gr.bottomValue));
          k.addColorStop(0, gr.topColor);
          k.addColorStop(1, gr.bottomColor);
          g.fillStyle = k;
        } else g.fillStyle = col;
        g.beginPath();
        g.moveTo(x0, y[0]);
        g.lineTo(x1, y[1]);
        g.lineTo(x1, y[2]);
        g.lineTo(x0, y[3]);
        g.closePath();
        g.fill();
      }
    }
    const spacingNow = () => ts.options().barSpacing,
      edge = i => Math.round(x(i) - spacingNow() / 2);
    function orders(g) {
      // strategy marks: arrow, name and size under or over the bar, a small triangle at the price
      const at = new Map();
      g.setLineDash([]);
      g.lineJoin = 'miter';
      const edgeColor = T.bg.at(-1),
        poly = (...p) => {
          g.beginPath();
          for (const [a, b] of p) g.lineTo(a, b);
          g.closePath();
          g.strokeStyle = edgeColor;
          g.lineWidth = 2;
          g.stroke();
          g.fill();
        };
      for (const t of m.trades ?? []) {
        const i = indexOf(t.time),
          k = `${i}|${t.side}`;
        if (i < 0 || i >= n) continue;
        const cx = x(i);
        if (cx < -50) continue;
        const b = bars[i],
          buy = t.side === 'buy',
          exit = t.kind !== 'entry',
          d = buy ? 1 : -1,
          o = at.get(k) ?? 0,
          c = Math.round(cx) + 0.5;
        at.set(k, o + 1);
        g.fillStyle = ARROW[exit ? 'exit' : t.side];
        if (t.price != null) {
          const yp = Math.round(main.priceToCoordinate(t.price)) + 0.5,
            h = widthOf(spacingNow()) / 2;
          buy ? poly([c - 1.5, yp], [c - 6.5, yp - 4.5], [c - 6.5, yp + 4.5]) : poly([c + 1.5, yp], [c + 6.5, yp - 4.5], [c + 6.5, yp + 4.5]);
        }
        const raw = main.priceToCoordinate(buy ? b.low : b.high),
          part = Math.floor(raw) - Math.round(raw);
        let y = Math.round(raw) + d * (10 + o * 58);
        if (exit) {
          g.fillRect(c - 5.5, buy ? y : y - 2, 11, 2);
          y += d * 2;
        }
        poly(
          [c, y],
          [c + 5.5, y + d * 5],
          [c + 1.5, y + d * 5],
          [c + 1.5, y + d * 15],
          [c - 1.5, y + d * 15],
          [c - 1.5, y + d * 5],
          [c - 5.5, y + d * 5],
        );
        const q = `${buy ? '+' : '-'}${t.qty ?? ''}`,
          rows = [t.label ?? '', q].filter(Boolean);
        if (!buy) rows.reverse();
        g.font = font(12);
        g.textAlign = 'center';
        g.textBaseline = 'alphabetic';
        rows.forEach((r, j) => {
          const yy = part + (buy ? y + 33 + j * 14 : y - 24 - (rows.length - 1 - j) * 14);
          g.lineJoin = 'round';
          g.lineWidth = 2;
          g.strokeStyle = edgeColor;
          g.strokeText(r, c, yy);
          g.fillStyle = T.text;
          g.fillText(r, c, yy);
        });
      }
    }
    const backs = s => (g, W, H) => {
      // bgcolor is always under the candles
      for (const b of (m?.backgrounds ?? []).filter(v => here(v) === s)) {
        const i = indexOf(b.from),
          j = b.to > bars[n - 1].time ? n : Math.max(i + 1, indexOf(b.to)),
          l = edge(i) + 1,
          r = edge(j) + 1;
        if (r >= 0 && l <= W) {
          g.fillStyle = b.color;
          g.fillRect(l, 0, r - l, H);
        }
      }
    };
    // TradingView order, bottom to top: background, fills, plots, hlines, linefills, lines, boxes, polylines, labels, tables
    const layer = s => (g, W, H) => {
      if (!m) return;
      stack.clear();
      const on = q => (q ?? []).filter(v => here(v) === s);
      for (const f of on(m.fills)) fill(g, f, W);
      for (const p of on(plots)) plot(g, p, W, H);
      for (const l of on(m.priceLines)) {
        const y = s.priceToCoordinate(l.price);
        if (y != null) segment(g, 0, y, W, y, l.color ?? '#787B86', l.width ?? 1, l.lineStyle ?? 'dashed', W, H);
      }
      for (const f of on(m.linefills)) {
        const [a, b] = [ends(f.line1, W), ends(f.line2, W)];
        if (a && b && alpha(f.color)) {
          g.fillStyle = f.color;
          g.beginPath();
          g.moveTo(a[0], a[1]);
          g.lineTo(a[2], a[3]);
          g.lineTo(b[2], b[3]);
          g.lineTo(b[0], b[1]);
          g.closePath();
          g.fill();
        }
      }
      for (const l of on(m.lines)) line(g, l, W, H);
      for (const p of on(m.polylines)) polyline(g, p, W, H);
      for (const b of on(m.boxes)) box(g, b, W, H);
      for (const l of on(m.labels)) label(g, l, W, H);
      if (s === main) orders(g);
      for (const t of on(m.tables)) table(g, t, W, H);
    };
    const corner = document.createElement('div');
    // ---- sessions and scales
    const day = R.rth,
      rth = t => {
        const q = (local(t) % DAY) / MIN;
        return q >= day[0] && q < day[1];
      },
      shade = !daily && !!day;
    const sessions = (g, W, H) => {
      if (!shade) return;
      g.fillStyle = T.session;
      const [a, b] = range();
      let s = null;
      for (let i = a; i <= b + 1; i++) {
        const off = i <= b && !rth(bars[i].time);
        if (off && s == null) s = i;
        if (!off && s != null) {
          const l = edge(s),
            r = i > n - 1 ? edge(n) : edge(i);
          g.fillRect(l, 0, r - l, H);
          s = null;
        }
      }
    };
    const weight = i => {
        if (!i) return 0;
        const [a, b] = [new Date(dayOf(bars[i - 1].time)), new Date(dayOf(bars[i].time))];
        if (a.getUTCFullYear() !== b.getUTCFullYear()) return 70;
        if (a.getUTCMonth() !== b.getUTCMonth()) return 60;
        if (a.getUTCDate() !== b.getUTCDate()) return 50;
        for (const [w, k] of [
          [33, 720],
          [32, 360],
          [31, 180],
          [30, 60],
          [22, 30],
          [21, 5],
          [20, 1],
        ])
          if (Math.floor(a / MIN / k) !== Math.floor(b / MIN / k)) return w;
        return 10;
      },
      weights = bars.map((b, i) => weight(i));
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const tickLabel = (i, w) => {
      const d = new Date(dayOf(i < n ? bars[i].time : future(i)));
      if (w >= 70) return String(d.getUTCFullYear());
      if (w >= 60) return MON[d.getUTCMonth()];
      if (w >= 50) return String(d.getUTCDate());
      const h = d.getUTCHours();
      return `${String(h % 12 || 12).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
    };
    function timeAxis(g, W, H) {
      corner.style.left = W + 'px';
      const r = ts.getVisibleLogicalRange(),
        a = Math.max(0, Math.floor(r.from) - 20),
        b = Math.ceil(r.to) + 5,
        per = Math.ceil(60 / spacingNow()),
        all = [];
      for (let i = a; i <= b; i++) {
        let w = weights[i];
        if (i >= n) {
          const [p, q] = [new Date(dayOf(i > n ? future(i - 1) : bars[n - 1].time)), new Date(dayOf(future(i)))];
          w =
            p.getUTCDate() !== q.getUTCDate()
              ? 50
              : ([
                  [33, 720],
                  [32, 360],
                  [31, 180],
                  [30, 60],
                  [22, 30],
                  [21, 5],
                  [20, 1],
                ].find(([, k]) => Math.floor(p / MIN / k) !== Math.floor(q / MIN / k)) ?? [10])[0];
        }
        all.push([i, w]);
      }
      const marks = [];
      for (const w of [...new Set(all.map(q => q[1]))].sort((p, q) => q - p))
        for (const q of all) if (q[1] === w && marks.every(z => Math.abs(z[0] - q[0]) >= per)) marks.push(q);
      const max = Math.max(...marks.map(q => q[1])),
        top = max > 30 && max < 50 ? 30 : max;
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillStyle = T.text;
      for (const [i, w] of marks) {
        if (x(i) >= W - 1) continue;
        g.font = font(12, '', w >= top && top >= 50);
        g.fillText(tickLabel(i, w), Math.round(x(i)), 18);
      }
    }
    function nice(lo, hi, H) {
      const min = (30 * (hi - lo)) / H,
        mt = R.tick ?? 0.01;
      let s = 10 ** Math.ceil(Math.log10(hi - lo)),
        k = 0;
      const D = [2, 2.5, 2];
      for (;;) {
        const q = s / D[k % 3];
        if (q < min || q < mt - 1e-12 || Math.abs(q / mt - Math.round(q / mt)) > 1e-6) break;
        s = q;
        k++;
      }
      return s;
    }
    function priceAxis(s) {
      return (g, W, H) => {
        const hi = s.coordinateToPrice(0),
          lo = s.coordinateToPrice(H);
        if (hi == null || lo == null) return;
        const st = nice(lo, hi, H),
          bold = v => {
            const big =
              [5, 2, 4]
                .map(k => st * k)
                .find(q => /^[125]0*$/.test(String(+(q / 10 ** Math.floor(Math.log10(q))).toPrecision(6)).replace('.', ''))) ?? st * 5;
            return Math.abs(v / big - Math.round(v / big)) < 1e-6;
          };
        g.textAlign = 'left';
        g.textBaseline = 'alphabetic';
        g.fillStyle = T.text;
        const dg = s === main ? digits : Math.max(2, Math.min(8, Math.ceil(-Math.log10(st))));
        for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) {
          const y = s.priceToCoordinate(v);
          if (y < 6 || y > H - 6) continue;
          g.font = font(12, '', bold(v));
          g.fillText(price(Math.abs(v) < st / 1e6 ? 0 : v, dg), 9, Math.floor(y) + (s === main ? 4 : 5));
        }
        const tags = [];
        const [, b] = range();
        if (T.lastValue !== false)
          for (const p of plots)
            if (p.show && p.scale && here(p) === s && p.v) {
              let i = Math.min(b, n - 1);
              while (i >= 0 && !p.v[i]) i--;
              if (i >= 0 && i >= b - 1 && alpha(p.v[i].c)) tags.push([p.v[i].y, solid(p.v[i].c)]);
            }
        if (s === main && T.lastPrice) {
          const z = bars[Math.min(b, n - 1)];
          tags.push([z.close, z.close >= z.open ? T.up.border : T.down.border]);
        }
        g.font = font(12);
        for (const [v, col] of tags) {
          const y = Math.round(s.priceToCoordinate(v));
          g.fillStyle = col;
          g.beginPath();
          g.roundRect(1, y - 8, W - 5, 17, [0, 2, 2, 0]);
          g.fill();
          g.fillStyle = black(col) ? '#000' : '#fff';
          g.fillText(price(v, dg), 9, y + 4);
        }
      };
    }
    const behind = V.behind ?? R.behind ?? true,
      pads = s =>
        prim({
          paneViews: () => [
            paint('bottom', sessions),
            paint('bottom', backs(s)),
            ...(s === main && !behind ? [paint('bottom', candles)] : []),
            paint('bottom', layer(s)),
            ...(s === main && behind ? [paint('bottom', candles)] : []),
          ],
          priceAxisPaneViews: () => [paint('top', priceAxis(s))],
          timeAxisPaneViews: () => (s === main ? [paint('top', timeAxis)] : []),
        });
    main.attachPrimitive(pads(main));
    pane2?.attachPrimitive(pads(pane2));
    el.id ||= 'chart';
    const light = black(T.bg[0]),
      css = document.createElement('style');
    css.textContent = `#${el.id} a#tv-attr-logo{--fill:${light ? '#131722' : '#DBDBDB'}!important;--stroke:${light ? '#FFFFFF' : '#000000'}!important;margin-bottom:3px}`;
    document.head.append(css);
    corner.style.cssText = `position:absolute;bottom:0;height:${ts.height()}px;right:0;box-sizing:border-box;border:solid ${T.line};border-width:1px 0 0 1px;pointer-events:none;z-index:3`;
    el.append(corner); // the line between chart and price scale goes on through the time scale
    const lg = document.createElement('div');
    lg.style.cssText = `position:absolute;left:9px;top:6px;z-index:3;pointer-events:none;font-family:${FONT};color:${T.title}`;
    lg.innerHTML = '';
    for (const [s, px, top] of [[[R.desc ?? R.sym, R.tf, R.exchange].filter(Boolean), 16, 1], ...(m ? [[m.shorttitle || m.title, 13, 26]] : [])]) {
      const d = document.createElement('div');
      [s].flat().forEach((q, i) => {
        if (i) {
          const e = document.createElement('span');
          e.textContent = ' · ';
          e.style.margin = '0 -1.75px';
          d.append(e);
        }
        d.append(q);
      });
      d.style.cssText = `position:absolute;white-space:nowrap;left:0;top:${top}px;font-size:${px}px;line-height:${px + 4}px`;
      lg.append(d);
    }
    el.style.position = 'relative';
    el.append(lg);
    if (!T.logo) {
      const by = document.createElement('a'); // the license of the chart library asks for this link
      by.href = 'https://www.tradingview.com/';
      by.textContent = 'Lightweight Charts by TradingView';
      by.style.cssText = `position:absolute;left:9px;bottom:${ts.height() + 5}px;z-index:3;font:11px ${FONT};color:${T.title};opacity:.55;text-decoration:none`;
      el.append(by);
    }
    return chart;
  }
  window.TVChart = { draw, THEMES };
})();
