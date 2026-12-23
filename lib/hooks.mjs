// vela-pinets keeps the functions that turn a finished Pine run into a chart model private. This exports them when the
// package is loaded, and keeps details that it drops and TradingView shows. No file on disk is changed.
import { registerHooks } from 'node:module';
const NONE = '"#00000000"',
  na = f => `(${f} === void 0 ? void 0 : ${NONE})`;
const FIX = [
  ['textColor: normColor(c.text_color),', `textColor: normColor(c.text_color, c.text_color == null ? void 0 : ${NONE}),`], // transparent table text stays hidden
  ['lineColor: normColor(o.line_color),', `lineColor: normColor(o.line_color, ${na('o.line_color')}),`], // "na" is no color, not the default color
  ['bgColor: normColor(o.bgcolor),\n      borderColor', `bgColor: normColor(o.bgcolor, ${na('o.bgcolor')}),\n      borderColor`],
  [
    'borderColor: normColor(o.border_color),\n      borderWidth: Math.max(0, coerceNum(o.border_width) ?? 1)',
    `borderColor: normColor(o.border_color, ${na('o.border_color')}),\n      borderWidth: Math.max(0, coerceNum(o.border_width) ?? 1)`,
  ],
  ['function nearestNamedSize(px) {', 'function nearestNamedSize(px) {\n  return px > 0 ? px : "auto";'], // text sizes in points
  ['s === "huge" || s === "normal" ? s : "small";', 's === "huge" || s === "normal" ? s : "auto";'], // markerSize: size.auto stays auto
  ['if (line) priceLines.push(line);', 'if (line) { priceLines.push(line); keyToSeriesId.set(plot.key, line.id); }'], // hline can be filled
  [
    'size: normLabelSize(o.size),',
    'size: normLabelSize(o.size), bold: /bold/.test(asString(o.text_formatting) ?? ""), italic: /italic/.test(asString(o.text_formatting) ?? ""),',
  ],
  [
    'return { id, title, paneId: "unrouted", kind, points, style,',
    'return { id, title, paneId: "unrouted", kind, join: !/br$/.test(String(plot.options.style ?? plot.style ?? "")), diamonds: /diamond/.test(String(plot.options.style ?? plot.style ?? "")), points, style,',
  ], // style_line joins over empty bars, style_linebr does not
];
registerHooks({
  load: (url, context, next) => {
    const r = next(url, context);
    if (!url.endsWith('/@luxalgo/vela-pinets/dist/index.js')) return r;
    let s = String(r.source);
    for (const [a, b] of FIX) {
      if (s.split(a).length !== 2) throw new Error('this version of @luxalgo/vela-pinets is not supported: ' + a);
      s = s.replace(a, () => b);
    }
    return { ...r, source: s + '\nexport { preparePine, pineCtxToModel, ensurePineTablePatch, ensurePineMarkerPatch };' };
  },
});
