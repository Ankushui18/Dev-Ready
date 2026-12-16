export type LayerType =
  | 'FRAME'
  | 'COMPONENT'
  | 'INSTANCE'
  | 'GROUP'
  | 'TEXT'
  | 'RECTANGLE'
  | 'ELLIPSE'
  | 'VECTOR'
  | 'IMAGE';

export type ScreenStatus = 'ready' | 'in-progress' | 'done';

export type UnitMode = 'px' | 'rem';

export type CanvasViewMode = 'inspect' | 'preview' | 'diff';

export type CodeTarget =
  | 'react-tailwind-ts'
  | 'next-tailwind-ts'
  | 'react-tailwind'
  | 'react-css'
  | 'html-css'
  | 'vue'
  | 'svelte'
  | 'react-native'
  | 'swiftui'
  | 'compose'
  | 'flutter'
  | 'tailwind'
  | 'css';

export interface FillSpec {
  type: 'SOLID' | 'LINEAR_GRADIENT' | 'IMAGE';
  color?: string; // hex e.g. #0D99FF
  opacity?: number; // 0..1
  gradient?: string; // CSS linear-gradient(...)
  token?: string; // e.g. --color-accent-primary
  /**
   * Only meaningful on an `IMAGE` fill, and only worth carrying: it is the one fact about a photo that costs
   * nothing in a transfer, and it decides `background-size` (Figma's FILL is `cover`, FIT is `contain`,
   * STRETCH is `100% 100%`, TILE repeats). The bridge plugin used to drop `IMAGE` fills outright, so the
   * web could not tell a missing photo from a layer that never had one.
   */
  scaleMode?: 'FILL' | 'FIT' | 'TILE' | 'STRETCH' | 'CROP';
}

export interface StrokeSpec {
  color: string;
  width: number;
  align?: 'INSIDE' | 'CENTER' | 'OUTSIDE';
  dash?: number[];
  token?: string;
  /**
   * Figma's individual stroke weights (the "four lines" toggle). Written as four or not at all: a frame with a
   * header rule and no other edge is `top: 0, right: 0, bottom: 1, left: 0`, and `width` alone turned that into
   * a box outlined on every side. When all four equal `width`, renderers treat the stroke as uniform.
   */
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface EffectSpec {
  type: 'DROP_SHADOW' | 'INNER_SHADOW' | 'LAYER_BLUR' | 'BACKGROUND_BLUR';
  x?: number;
  y?: number;
  blur: number;
  spread?: number;
  color?: string;
  token?: string;
}

export interface AutoLayoutSpec {
  direction: 'HORIZONTAL' | 'VERTICAL';
  gap: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  alignItems?: 'START' | 'CENTER' | 'END' | 'STRETCH';
  justifyContent?: 'START' | 'CENTER' | 'END' | 'SPACE_BETWEEN';
  wrap?: boolean;
  /**
   * Figma's `counterAxisSpacing`: the gap *between the rows* of a wrapped stack. Since 2024 the two numbers are
   * independent, and a deck that only reports `gap` loses the row spacing — the developer's grid wraps, and its
   * rows touch. Absent when the file never wrapped anything (an older plugin, or a container that does not wrap).
   */
  rowGap?: number;
  gapToken?: string;
  paddingToken?: string;
}

export interface TypographySpec {
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  lineHeight: number; // in px
  letterSpacing?: number; // in px
  /** The face is slanted. Figma reports it as a style ("Manrope SemiBold Italic"), CSS needs it asked for. */
  italic?: boolean;
  textAlign?: 'LEFT' | 'CENTER' | 'RIGHT';
  textTransform?: 'NONE' | 'UPPERCASE' | 'LOWERCASE' | 'CAPITALIZE';
  /**
   * Figma's `textDecoration`, normalised. An array because a run can be underlined *and* struck through, and
   * absent (not empty) when the deck was copied by a plugin that never read the property — "no decoration" and
   * "never told" are different answers.
   */
  decoration?: Array<'UNDERLINE' | 'LINE_THROUGH'>;
  token?: string;
}

export interface InspectLayer {
  id: string;
  name: string;
  type: LayerType;
  /** Absolute coordinates relative to the root artboard (0,0) */
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  opacity?: number;
  radius?: number | [number, number, number, number];
  radiusToken?: string;
  clipsContent?: boolean;
  visible?: boolean;
  componentName?: string;
  fills?: FillSpec[];
  strokes?: StrokeSpec[];
  effects?: EffectSpec[];
  autoLayout?: AutoLayoutSpec;
  typography?: TypographySpec;
  text?: string;
  svg?: string;
  /** Wire-format only: the transfer payload swaps repeated icon markup for an index into
   *  `DevReadyBundle.svgTable`; `validateBundle` writes it back, so nothing else reads this. */
  svgRef?: number;
  imageUrl?: string;
  interactive?: boolean;
  children?: InspectLayer[];
}

export interface TokenEntry {
  name: string;
  category: 'color' | 'spacing' | 'radius' | 'typography' | 'shadow';
  value: string;
  modes?: Record<string, string>;
}

export interface AssetEntry {
  id: string;
  name: string;
  format: 'SVG' | 'PNG';
  width: number;
  height: number;
  svg?: string;
  /** Wire-format only, see `InspectLayer.svgRef`. */
  svgRef?: number;
  dataUrl?: string;
  /**
   * Computed by `collectScreenAssets`, never carried on the wire: the container the bytes *arrive* in, sniffed
   * from the data URL. `format` is what the exporting tool declared, and the two disagree — a photo uploaded as a
   * JPEG is declared `PNG`, which is how a lossy source ends up re-encoded into a lossless container three times
   * its size. Absent on any asset that has not been through the collector.
   */
  sourceFormat?: 'svg' | 'png' | 'jpeg' | 'webp' | 'avif' | 'gif' | null;
  /** UTF-8 bytes of `svg` after the tidy pass, so an asset list can state a size instead of guessing one. */
  bytes?: number;
  /** UTF-8 bytes of `svg` before tidying — the difference is what the export saved, and it is printed. */
  rawBytes?: number;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

/**
 * A designer's answer to one pre-handoff review finding: this value is off-system **on purpose**, and this is
 * why. Stored on the bundle rather than in a panel, because the artefact is the product — `HANDOFF.md` and the
 * agent context print the exception instead of the complaint, which is the difference between a report someone
 * dismisses and a spec that explains itself.
 *
 * `key` is `lib/review.ts`'s `ackKeyFor()`: the finding's id **joined with a hash of the values it measured**.
 * That is the whole safety property. An ack recorded against "gap 9px, gap 3px" cannot silence the review the
 * day a fifth off-grid value appears — the hash moves, the row comes back, and the stale ack is counted.
 */
export interface ReviewAck {
  key: string;
  /** The reason a human gave. Printed verbatim in the artefact, so it is capped and sanitised on import. */
  reason: string;
  at?: string;
}

export type AnnotationCategory = 'dev' | 'a11y' | 'interaction' | 'content';

export interface LayerAnnotation {
  id: string;
  layerId: string;
  category: AnnotationCategory;
  text: string;
  createdAt: string;
}

export interface TeamComment {
  id: string;
  author: string;
  text: string;
  layerId?: string;
  layerName?: string;
  resolved: boolean;
  createdAt: string;
}

export type DevResourceKind = 'github' | 'linear' | 'jira' | 'storybook' | 'figma' | 'docs' | 'link';

export interface DevResource {
  id: string;
  layerId?: string;
  label: string;
  url: string;
  kind: DevResourceKind;
}

export interface CodeConnectEntry {
  componentName: string;
  importPath: string;
  snippet: string;
  docsUrl?: string;
}

export interface VersionHistoryEntry {
  id: string;
  summary: string;
  author?: string;
  status?: ScreenStatus;
  timestamp: string;
  /** Optional full layer-tree snapshot for Figma-style Compare Changes diffing */
  rootSnapshot?: InspectLayer;
}

export interface CanvasMeasurement {
  id: string;
  fromLayerId: string;
  toLayerId: string;
  orientation: 'horizontal' | 'vertical';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  distance: number;
  labelX: number;
  labelY: number;
}

export interface DevReadyBundle {
  version: 1;
  /** Wire-format only: the distinct icon markup that a payload's `svgRef` fields index into.
   *  `validateBundle` expands it back into every layer and asset, so a bundle in the app's own state
   *  never carries it. See `packSvgTable` in lib/transfer.ts. */
  svgTable?: string[];
  id: string;
  name: string;
  fileName?: string;
  /**
   * Figma's file key, ~22 characters, carried so the *app* can fetch the photos the clipboard refuses to.
   *
   * An image fill arrives as a marker (`type: 'IMAGE'`) and no pixels: a downsampled JPEG is ~11–20 kB of
   * base64 each, which is precisely what a lean handoff code is not. The marker plus this key is enough to
   * resolve them later, in the browser, against Figma's own `/v1/images` endpoint — same credential the
   * file-link import already uses.
   */
  fileKey?: string;
  pageName?: string;
  figmaUrl?: string;
  status: ScreenStatus;
  updatedAt: string;
  /** Where the *current* copy came from. 'shared-project' means a teammate's (or this browser's) save to the
   *  shared workspace won over an older import — it also means provenance hints like "update your plugin"
   *  must not fire, since nothing here was touched by the plugin just now. */
  source: 'demo' | 'figma-plugin' | 'figma-api' | 'file' | 'cloud-link' | 'shared-project';
  pluginVersion?: string;
  /** Original top-left coordinates on the Figma page canvas (used for Figma-style multi-artboard layout) */
  canvasX?: number;
  canvasY?: number;
  width: number;
  height: number;
  backgroundColor: string;
  /** Optional 2x PNG screenshot data URL captured directly from Figma */
  screenshotDataUrl?: string;
  root: InspectLayer;
  tokens: TokenEntry[];
  tokenModes?: string[];
  assets?: AssetEntry[];
  notes?: string;
  checklist?: ChecklistItem[];
  /** Accepted pre-handoff review findings — see `ReviewAck`. App-authored (like `checklist`), never sent by the plugin. */
  reviewAcks?: ReviewAck[];
  annotations?: LayerAnnotation[];
  devResources?: DevResource[];
  codeConnect?: Record<string, CodeConnectEntry>;
  history?: VersionHistoryEntry[];
  measurements?: CanvasMeasurement[];
}
