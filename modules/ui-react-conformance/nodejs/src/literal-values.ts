import * as csstree from "css-tree/dist/csstree.esm";
import type { CssNode, Declaration } from "css-tree";

/** A literal a declaration holds that a theme reads from a token instead. */
export interface LiteralValue {
  kind: "length" | "color";
  /** The literal as written. */
  text: string;
}

/** Units that state a size outright; viewport and percentage units are relative to the page, and font-relative ones to the type scale a token sets. */
const ABSOLUTE_UNITS = new Set(["px", "rem", "pt", "pc", "cm", "mm", "in", "q"]);

/** Declarations whose lengths are a line's own thickness or distance, which no token scales. */
const EXEMPT_LENGTHS =
  /^(border|outline)(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-(width|style|color))?$|^outline-offset$|^(box|text)-shadow$|^text-decoration(-.+)?$|^text-underline-offset$/;

/** Declarations that take a colour, where an identifier may name one. */
const COLOR_PROPERTIES = /color|^background$|^border|^outline|^fill$|^stroke$|shadow|^column-rule|^text-decoration$|^mask$/;

/** CSS Color 4's system colours, which the user agent and the viewer's settings pick: a theme reads its colours from tokens. */
const SYSTEM_COLORS = new Set(
  `accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext activeborder activecaption appworkspace background buttonhighlight buttonshadow captiontext inactiveborder inactivecaption inactivecaptiontext infobackground infotext menu menutext scrollbar threeddarkshadow threedface threedhighlight threedlightshadow threedshadow window windowframe windowtext`.split(
    /\s+/,
  ),
);

const COLOR_FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color"]);

/** CSS Color 4's named colours, which a theme writes as a literal. */
const NAMED_COLORS = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(
    /\s+/,
  ),
);

/** Relative colour syntax, `rgb(from var(--token) r g b / 50%)`: the colour is the token's, only its channels are changed. */
const isRelative = (node: CssNode): boolean => node.type === "Function" && node.children.first?.type === "Identifier" && node.children.first.name.toLowerCase() === "from";

/** One pixel: the hairline a border or a clip is drawn with, which no token scales. */
const isHairline = (node: CssNode): boolean => node.type === "Dimension" && node.unit.toLowerCase() === "px" && Math.abs(Number(node.value)) === 1;

/**
 * The literals a declaration holds: absolute non-zero lengths other than a
 * hairline, and colours. A colour function is a literal unless it is written
 * relative to a colour it reads. Whether a `--telo-*` declaration is a token's
 * default is the rule's to say, so its literals are reported here too.
 */
export function literalsOf(declaration: Declaration): LiteralValue[] {
  const property = declaration.property.toLowerCase();
  const found: LiteralValue[] = [];
  const lengths = !EXEMPT_LENGTHS.test(property);
  const colors = COLOR_PROPERTIES.test(property) || property.startsWith("--");
  const text = (node: CssNode) => csstree.generate(node);
  const raw = declaration.value.type === "Raw" ? declaration.value.value : undefined;
  if (raw !== undefined) return found;
  csstree.walk(declaration.value, {
    enter(node: CssNode) {
      if (node.type === "Dimension" && lengths && ABSOLUTE_UNITS.has(node.unit.toLowerCase()) && Number(node.value) !== 0 && !isHairline(node)) {
        found.push({ kind: "length", text: text(node) });
      } else if (node.type === "Hash") {
        found.push({ kind: "color", text: text(node) });
      } else if (node.type === "Function" && COLOR_FUNCTIONS.has(node.name.toLowerCase()) && !isRelative(node)) {
        found.push({ kind: "color", text: text(node) });
      } else if (node.type === "Identifier" && colors && (NAMED_COLORS.has(node.name.toLowerCase()) || SYSTEM_COLORS.has(node.name.toLowerCase()))) {
        found.push({ kind: "color", text: node.name });
      }
    },
  });
  return found;
}
