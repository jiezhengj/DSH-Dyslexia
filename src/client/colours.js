/**
 * Colours the drawings the role rules could not reach.
 *
 * A picture is coloured by role where the author said what each box is: a start,
 * a decision, a data store, an input. But most diagrams describe a flow of plain
 * steps, and a plain step has no role to hang a hue on — the stylesheet keeps it
 * neutral on purpose, so that the picture reads as one kind of thing. In practice
 * that made whole conversations grey: the model writes `A["..."]` boxes, not
 * `([start])` or `{decision}`, so nothing was ever coloured, and every new
 * diagram type the engine draws arrived with the same problem, one bad case at a
 * time.
 *
 * So colour is applied here for whatever the stylesheet left grey, by position in
 * the drawing rather than by meaning: the picture is cut into bands across its
 * flow (down for a diagram that is taller than it is wide, right otherwise) and
 * each band takes one of the host's series hues. A reader gets layers they can
 * tell apart, and the mechanism knows nothing about diagram types — a type the
 * engine adds tomorrow is coloured the same way, without a rule or a test sample
 * for it.
 *
 * Three things are deliberately left alone:
 *
 * - anything already coloured (a pie slice, a series bar, a role shape, a
 *   `classDef` the author wrote): the point is to colour what is grey, never to
 *   overrule what someone chose;
 * - the frame around a subgraph, which gets a much fainter wash so that a group
 *   reads as ground rather than as another box;
 * - decoration — grid lines, axes, arrowheads, edge labels — which would become
 *   noise if a hue landed on it.
 *
 * Every colour is a `color-mix` of a host token, so it follows the theme without
 * the plugin holding a palette of its own, and nothing here writes a literal
 * colour value.
 */

/** Marks a shape this pass coloured, so a second pass over the same drawing is a no-op. */
const TINT_ATTRIBUTE = 'data-dx-tint'

/** How much of the hue goes into a fill; the rest is the picture's own background. */
const NODE_FILL = 32
const NODE_STROKE = 72

/** A subgraph frame is ground, not a box: a third of the strength, same hue family. */
const GROUP_FILL = 10
const GROUP_STROKE = 45

/**
 * The hues the bands take, in order.
 *
 * Neighbouring bands have to be told apart, and the host's palette has three
 * blues in it: reading it in order would give a reader two or three bands of
 * nearly the same colour in a row. This is the stylesheet's walk around the
 * wheel (`--dx-wash-1` …), so no two bands that touch are close in hue.
 */
const BAND_HUES = [1, 2, 3, 4, 5, 6]

/**
 * Parts of a drawing that a hue would only make harder to read: the grid a chart
 * is measured against, an axis, an arrowhead, a dot, the plate behind an edge
 * label, a zoom control's glyph.
 */
const DECORATION = /(^|[\s-])(pele-grid|pele-axis|pele-axis-labels|pele-marker|pele-dot|pele-line|pele-edge-label|pele-edge-labels|pele-zoom|pele-legend)([\s-]|$)/

/** A fill whose channels differ by this much is already a colour someone chose. */
const ALREADY_COLOURED = 12

/** Shapes that can carry a fill. Text is not one: its colour comes from the fill it sits on. */
const SHAPES = 'rect, circle, ellipse, polygon, path'

/**
 * The RGB of a computed `fill`, or null when there is nothing to measure.
 *
 * Chrome reports a `color-mix()` result as `color(srgb r g b / a)` with channels
 * in 0–1 and everything else as `rgb()`/`rgba()` in 0–255, so both forms have to
 * be read here. A fill that is not a colour at all (`none`, `transparent`) means
 * the shape is a line, not a surface.
 */
function fillChannels(fill) {
  const text = String(fill || '')
  const mixed = /color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)/.exec(text)
  if (mixed) {
    return [Number(mixed[1]) * 255, Number(mixed[2]) * 255, Number(mixed[3]) * 255]
  }
  const plain = /rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)/.exec(text)
  if (plain) {
    return [Number(plain[1]), Number(plain[2]), Number(plain[3])]
  }
  return null
}

function spreadOf(channels) {
  if (!channels) return 0
  return Math.max(...channels) - Math.min(...channels)
}

/**
 * The channels of a resolved host token, read through the engine's own cascade.
 *
 * A probe element asks the browser what `var(--pele-series-3)` actually is in
 * this theme; mixing that number with the background lets the pass know the
 * contrast it is about to create before it creates it, instead of measuring the
 * page once per shape.
 */
function tokenChannels(host, view, name) {
  try {
    // The declared value first: a wash hue is a plain `var(--dsw-…)`, and reading
    // it off the figure resolves it to a colour without touching the document.
    // Adding a probe element inside the figure would be a mutation of the drawing,
    // which the view watches — a second paint would follow every paint.
    const declared = view.getComputedStyle(host).getPropertyValue(name)
    const direct = fillChannels(declared)
    if (direct) return direct
    if (!declared || !/color-mix\(/.test(declared)) return null
    // A recipe (`color-mix(…)`) is only resolved once something uses it, so a probe
    // outside the observed subtree is the one honest way to ask for its colour.
    const probe = host.ownerDocument.createElement('span')
    probe.setAttribute('style', 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none')
    probe.style.color = `var(${name})`
    const holder = host.ownerDocument.body || host
    holder.appendChild(probe)
    const text = view.getComputedStyle(probe).color
    holder.removeChild(probe)
    return fillChannels(text)
  } catch (error) {
    void error
    return null
  }
}

/** Luminance and WCAG contrast, so a tint is only applied where words stay readable. */
function luminanceOf(channels) {
  if (!channels) return 0
  const channel = (value) => {
    const unit = value / 255
    return unit <= 0.03928 ? unit / 12.92 : Math.pow((unit + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(channels[0]) + 0.7152 * channel(channels[1]) + 0.0722 * channel(channels[2])
}

function contrastOf(one, other) {
  const a = luminanceOf(one)
  const b = luminanceOf(other)
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

/** A share of one colour laid over another, the way `color-mix(in srgb, …)` does it. */
function mixChannels(front, back, share) {
  if (!front || !back) return back
  const part = Math.min(1, Math.max(0, share))
  return [
    front[0] * part + back[0] * (1 - part),
    front[1] * part + back[1] * (1 - part),
    front[2] * part + back[2] * (1 - part),
  ]
}

/**
 * Whether this shape is a surface the pass may colour.
 *
 * `getComputedStyle` is used rather than the attribute because the stylesheet —
 * role rules included — is the authority on what the reader already sees.
 */
function decorated(shape, svg) {
  // Edge labels and grids carry their class on the group, not on the rectangle
  // inside it, so the walk has to look upwards: a label's plate is drawn in the
  // page colour and must stay that colour, or the label would sit on a band that
  // means nothing.
  let node = shape
  for (let depth = 0; node && node !== svg && depth < 4; depth += 1) {
    const classes = (node.getAttribute && node.getAttribute('class')) || ''
    if (DECORATION.test(classes)) return true
    node = node.parentElement
  }
  return false
}

function paintable(shape, view) {
  if (!shape || typeof shape.getAttribute !== 'function') return false
  if (shape.hasAttribute(TINT_ATTRIBUTE)) return false
  if (shape.closest('defs, marker, clipPath, mask, pattern, symbol')) return false
  const classes = shape.getAttribute('class') || ''
  if (DECORATION.test(classes)) return false
  // A `classDef` or a `style` attribute is the author speaking: leave it.
  const inline = shape.getAttribute('style') || ''
  if (/\bfill\s*:/.test(inline)) return false
  let computed = ''
  try {
    computed = view.getComputedStyle(shape).fill
  } catch (error) {
    void error
    return false
  }
  const channels = fillChannels(computed)
  if (!channels) return false
  // Already a colour: a pie slice, a series bar, a role shape.
  if (spreadOf(channels) >= ALREADY_COLOURED) return false
  return true
}

/**
 * The band a shape belongs to, 0 upwards.
 *
 * The drawing is measured once along its flow direction, then every shape is
 * placed by where its centre sits in that span. Two boxes on the same row of a
 * top-down diagram share a band, so they share a hue and read as one layer;
 * the next row takes the next hue. This is a property of the picture's geometry,
 * not of its syntax, which is what makes it work for every diagram type.
 */
function bandIndex(centre, low, high, count) {
  const span = high - low
  if (!(span > 0)) return 0
  const fraction = (centre - low) / span
  const index = Math.floor(fraction * count)
  if (!(index >= 0)) return 0
  return Math.min(index, count - 1)
}

/**
 * The ink of the first label inside a shape's own box, or null when there is none.
 *
 * The engine writes a label's colour to suit the fill it expects; a tint that
 * would leave that label hard to read has to be dropped, so the pass reads the
 * label rather than guessing from the theme.
 */
function textChannels(shape, isGroup) {
  try {
    const owner = isGroup
      ? shape.closest('g.pele-cluster, g.pele-column')
      : shape.closest('[data-id]') || shape.parentElement
    if (!owner) return null
    const label = owner.querySelector('text')
    if (!label) return null
    const view = label.ownerDocument && label.ownerDocument.defaultView
    if (!view) return null
    return fillChannels(view.getComputedStyle(label).fill)
  } catch (error) {
    void error
    return null
  }
}

/**
 * Where a shape sits, in the engine's own coordinates.
 *
 * A drawing can be measured before the page has laid it out — the picture is
 * mounted while the message is still being built — and then every rectangle
 * reports a size of zero. The engine writes the layout it chose into each node's
 * `transform`, though, and that is there the moment the node is, so the bands are
 * cut from those numbers first and fall back to the measured box only when there
 * is no such attribute.
 */
function placeOf(shape, group) {
  const parse = (text) => {
    const match = /translate\(\s*(-?[0-9.]+)[,\s]+(-?[0-9.]+)/.exec(String(text || ''))
    if (!match) return null
    return { x: Number(match[1]), y: Number(match[2]) }
  }
  const owner = group
    ? shape.closest('g.pele-cluster, g.pele-column')
    : shape.closest('[data-id]') || shape.parentElement
  const fromTransform = owner ? parse(owner.getAttribute && owner.getAttribute('transform')) : null
  if (fromTransform) return fromTransform
  const fromSelf = parse(shape.getAttribute && shape.getAttribute('transform'))
  if (fromSelf) return fromSelf
  const number = (name) => {
    const raw = shape.getAttribute && shape.getAttribute(name)
    if (raw === null || raw === undefined || raw === '') return null
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  }
  const x = number('x')
  const y = number('y')
  const cx = number('cx')
  const cy = number('cy')
  if (x !== null || y !== null || cx !== null || cy !== null) {
    return { x: cx !== null ? cx : x || 0, y: cy !== null ? cy : y || 0 }
  }
  return null
}

/**
 * Colours every grey surface in the drawing, in place.
 *
 * Runs after each mount and after each re-layout, because the engine replaces its
 * whole `<svg>` when it draws again; the shapes of the new node have to be
 * coloured the way the old ones were. It never throws: a drawing that refuses
 * measurement must still be shown, grey, rather than disappear.
 */
function paintFigure(host) {
  if (!host) return
  const svg = host.querySelector('svg')
  if (!svg) return
  let view = null
  try {
    view = host.ownerDocument && host.ownerDocument.defaultView
  } catch (error) {
    void error
  }
  if (!view) return
  let frame = null
  let shapes = []
  try {
    frame = svg.getBoundingClientRect()
    shapes = Array.prototype.slice.call(svg.querySelectorAll(SHAPES))
  } catch (error) {
    void error
    return
  }
  // The page colour, read before the boxes are judged: a surface already drawn in
  // it is a plate for a label, not a box on the picture, and giving it a band
  // would put a coloured chip behind text that belongs to the page.
  const background = tokenChannels(host, view, '--pele-bg')
  const candidates = []
  for (const shape of shapes) {
    if (!paintable(shape, view)) continue
    if (decorated(shape, svg)) continue
    if (background) {
      const own = fillChannels(view.getComputedStyle(shape).fill)
      if (own) {
        const apart = Math.max(
          Math.abs(own[0] - background[0]),
          Math.abs(own[1] - background[1]),
          Math.abs(own[2] - background[2]),
        )
        if (apart <= 6) continue
      }
    }
    const group = shape.closest('g.pele-cluster, g.pele-column') !== null
    let box = null
    try {
      box = shape.getBoundingClientRect()
    } catch (error) {
      void error
    }
    // A surface that covers the drawing is the page, not a box on it.
    if (box && frame && frame.width > 0 && frame.height > 0) {
      const sharesWidth = box.width / frame.width
      const sharesHeight = box.height / frame.height
      if (sharesWidth > 0.8 && sharesHeight > 0.8) continue
    }
    const place = placeOf(shape, group)
    const x = place ? place.x : box ? box.left + box.width / 2 : 0
    const y = place ? place.y : box ? box.top + box.height / 2 : 0
    candidates.push({ shape: shape, group: group, x: x, y: y })
  }
  if (!candidates.length) return
  const ink = tokenChannels(host, view, '--pele-fg') || background
  const series = []
  for (let index = 1; index <= BAND_HUES.length; index += 1) {
    series.push(tokenChannels(host, view, `--dx-wash-${index}`))
  }
  let low = Infinity
  let high = -Infinity
  let spanX = 0
  let spanY = 0
  {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const item of candidates) {
      if (item.x < minX) minX = item.x
      if (item.x > maxX) maxX = item.x
      if (item.y < minY) minY = item.y
      if (item.y > maxY) maxY = item.y
    }
    spanX = maxX - minX
    spanY = maxY - minY
    // A drawing wider than it is tall reads left to right, so its bands run
    // across; a tall one reads downwards and its bands run down. Degenerate
    // drawings (one box, or everything in a row) fall back to whichever axis
    // actually spreads its boxes out.
    alongX = spanX > spanY
  }
  for (const item of candidates) {
    const value = alongX ? item.x : item.y
    if (value < low) low = value
    if (value > high) high = value
  }
  for (const item of candidates) {
    const value = alongX ? item.x : item.y
    const hue = BAND_HUES[bandIndex(value, low, high, BAND_HUES.length)]
    const fill = item.group ? GROUP_FILL : NODE_FILL
    const stroke = item.group ? GROUP_STROKE : NODE_STROKE
    const hueChannels = series[hue - 1]
    // A wash that would put a word under 4.5:1 is not a colour, it is a defect:
    // leave that surface grey instead.
    if (hueChannels && background) {
      const washed = mixChannels(hueChannels, background, fill / 100)
      const words = textChannels(item.shape, item.group)
      const edges = mixChannels(hueChannels, ink || background, stroke / 100)
      if (words && contrastOf(words, washed) < 4.5) continue
      if (background && contrastOf(edges, background) < 3) continue
    }
    try {
      item.shape.style.setProperty('fill', `color-mix(in srgb, var(--dx-wash-${hue}) ${fill}%, var(--pele-bg))`)
      item.shape.style.setProperty('stroke', `color-mix(in srgb, var(--dx-wash-${hue}) ${stroke}%, var(--pele-fg))`)
      item.shape.setAttribute(TINT_ATTRIBUTE, String(hue))
    } catch (error) {
      void error
    }
  }
}
