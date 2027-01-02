import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Captions,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  Eye,
  FileText,
  GalleryHorizontal,
  Headphones,
  Layers,
  LayoutGrid,
  Lightbulb,
  List,
  Maximize,
  Mic,
  Minimize,
  Moon,
  PanelRight,
  Pause,
  PenTool,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat1,
  RotateCcw,
  RotateCw,
  Search,
  SkipForward,
  SlidersHorizontal,
  Square,
  Star,
  Sun,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide';

const ICONS = {
  'arrow-left': ArrowLeft,
  'arrow-right': ArrowRight,
  'book-open': BookOpen,
  captions: Captions,
  check: Check,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-up': ChevronUp,
  download: Download,
  'external-link': ExternalLink,
  eye: Eye,
  'file-text': FileText,
  'gallery-horizontal': GalleryHorizontal,
  headphones: Headphones,
  layers: Layers,
  'layout-grid': LayoutGrid,
  lightbulb: Lightbulb,
  list: List,
  maximize: Maximize,
  mic: Mic,
  minimize: Minimize,
  moon: Moon,
  'panel-right': PanelRight,
  pause: Pause,
  'pen-tool': PenTool,
  pencil: Pencil,
  play: Play,
  plus: Plus,
  'refresh-cw': RefreshCw,
  repeat: Repeat1,
  'rotate-ccw': RotateCcw,
  'rotate-cw': RotateCw,
  search: Search,
  'skip-forward': SkipForward,
  sliders: SlidersHorizontal,
  square: Square,
  star: Star,
  sun: Sun,
  'thumbs-down': ThumbsDown,
  'thumbs-up': ThumbsUp,
  trash: Trash2,
  undo: Undo2,
  upload: Upload,
  volume: Volume2,
  'volume-x': VolumeX,
  x: X,
};

/**
 * Render a Lucide SVG line icon with strict 1.5px stroke and no fill.
 */
export function icon(name, size = 18, extraClass = '') {
  const nodes = ICONS[name];
  if (!nodes) return '';
  const inner = nodes
    .map(([tag, attrs]) => {
      const attrStr = Object.entries(attrs)
        .map(([k, v]) => `${k}="${String(v)}"`)
        .join(' ');
      return `<${tag} ${attrStr} />`;
    })
    .join('');

  const cls = extraClass ? `lucide-icon ${extraClass}` : 'lucide-icon';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="${cls}" aria-hidden="true">${inner}</svg>`;
}
