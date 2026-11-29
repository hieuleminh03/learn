// Phosphor (regular) icons, inlined as SVG. Shared by Astro components and Preact islands.
import arrowLeft from '@phosphor-icons/core/regular/arrow-left.svg?raw';
import arrowRight from '@phosphor-icons/core/regular/arrow-right.svg?raw';
import arrowUpRight from '@phosphor-icons/core/regular/arrow-up-right.svg?raw';
import arrowsClockwise from '@phosphor-icons/core/regular/arrows-clockwise.svg?raw';
import article from '@phosphor-icons/core/regular/article.svg?raw';
import bookOpen from '@phosphor-icons/core/regular/book-open.svg?raw';
import bookmark from '@phosphor-icons/core/regular/bookmark-simple.svg?raw';
import books from '@phosphor-icons/core/regular/books.svg?raw';
import cards from '@phosphor-icons/core/regular/cards.svg?raw';
import chatCircleText from '@phosphor-icons/core/regular/chat-circle-text.svg?raw';
import caretDown from '@phosphor-icons/core/regular/caret-down.svg?raw';
import caretLeft from '@phosphor-icons/core/regular/caret-left.svg?raw';
import caretRight from '@phosphor-icons/core/regular/caret-right.svg?raw';
import check from '@phosphor-icons/core/regular/check.svg?raw';
import checkCircle from '@phosphor-icons/core/regular/check-circle.svg?raw';
import clock from '@phosphor-icons/core/regular/clock.svg?raw';
import cloudArrowDown from '@phosphor-icons/core/regular/cloud-arrow-down.svg?raw';
import cloudCheck from '@phosphor-icons/core/regular/cloud-check.svg?raw';
import cloudSlash from '@phosphor-icons/core/regular/cloud-slash.svg?raw';
import code from '@phosphor-icons/core/regular/code.svg?raw';
import copy from '@phosphor-icons/core/regular/copy.svg?raw';
import cornersIn from '@phosphor-icons/core/regular/corners-in.svg?raw';
import cornersOut from '@phosphor-icons/core/regular/corners-out.svg?raw';
import desktop from '@phosphor-icons/core/regular/desktop.svg?raw';
import deviceMobile from '@phosphor-icons/core/regular/device-mobile.svg?raw';
import dotsThree from '@phosphor-icons/core/regular/dots-three.svg?raw';
import downloadSimple from '@phosphor-icons/core/regular/download-simple.svg?raw';
import eye from '@phosphor-icons/core/regular/eye.svg?raw';
import filePdf from '@phosphor-icons/core/regular/file-pdf.svg?raw';
import fileText from '@phosphor-icons/core/regular/file-text.svg?raw';
import flame from '@phosphor-icons/core/regular/flame.svg?raw';
import graduationCap from '@phosphor-icons/core/regular/graduation-cap.svg?raw';
import highlighter from '@phosphor-icons/core/regular/highlighter.svg?raw';
import house from '@phosphor-icons/core/regular/house.svg?raw';
import keyboard from '@phosphor-icons/core/regular/keyboard.svg?raw';
import linkSimple from '@phosphor-icons/core/regular/link-simple.svg?raw';
import list from '@phosphor-icons/core/regular/list.svg?raw';
import listBullets from '@phosphor-icons/core/regular/list-bullets.svg?raw';
import magnifyingGlass from '@phosphor-icons/core/regular/magnifying-glass.svg?raw';
import moon from '@phosphor-icons/core/regular/moon.svg?raw';
import notePencil from '@phosphor-icons/core/regular/note-pencil.svg?raw';
import path from '@phosphor-icons/core/regular/path.svg?raw';
import pencilSimple from '@phosphor-icons/core/regular/pencil-simple.svg?raw';
import plus from '@phosphor-icons/core/regular/plus.svg?raw';
import pushPin from '@phosphor-icons/core/regular/push-pin-simple.svg?raw';
import qrCode from '@phosphor-icons/core/regular/qr-code.svg?raw';
import scroll from '@phosphor-icons/core/regular/scroll.svg?raw';
import shuffle from '@phosphor-icons/core/regular/shuffle.svg?raw';
import sidebar from '@phosphor-icons/core/regular/sidebar-simple.svg?raw';
import sliders from '@phosphor-icons/core/regular/sliders-horizontal.svg?raw';
import sun from '@phosphor-icons/core/regular/sun.svg?raw';
import textAa from '@phosphor-icons/core/regular/text-aa.svg?raw';
import translate from '@phosphor-icons/core/regular/translate.svg?raw';
import trash from '@phosphor-icons/core/regular/trash.svg?raw';
import uploadSimple from '@phosphor-icons/core/regular/upload-simple.svg?raw';
import warning from '@phosphor-icons/core/regular/warning.svg?raw';
import wifiHigh from '@phosphor-icons/core/regular/wifi-high.svg?raw';
import x from '@phosphor-icons/core/regular/x.svg?raw';

const RAW = {
  'arrow-left': arrowLeft,
  'arrow-right': arrowRight,
  'arrow-up-right': arrowUpRight,
  'arrows-clockwise': arrowsClockwise,
  article,
  'book-open': bookOpen,
  bookmark,
  books,
  cards,
  'chat-circle-text': chatCircleText,
  'caret-down': caretDown,
  'caret-left': caretLeft,
  'caret-right': caretRight,
  check,
  'check-circle': checkCircle,
  clock,
  'cloud-down': cloudArrowDown,
  'cloud-check': cloudCheck,
  'cloud-slash': cloudSlash,
  code,
  copy,
  'corners-in': cornersIn,
  'corners-out': cornersOut,
  desktop,
  'device-mobile': deviceMobile,
  'dots-three': dotsThree,
  download: downloadSimple,
  eye,
  'file-pdf': filePdf,
  'file-text': fileText,
  flame,
  'graduation-cap': graduationCap,
  highlighter,
  house,
  keyboard,
  link: linkSimple,
  list,
  'list-bullets': listBullets,
  search: magnifyingGlass,
  moon,
  'note-pencil': notePencil,
  path,
  pencil: pencilSimple,
  plus,
  pin: pushPin,
  'qr-code': qrCode,
  scroll,
  shuffle,
  sidebar,
  sliders,
  sun,
  'text-aa': textAa,
  translate,
  trash,
  upload: uploadSimple,
  warning,
  wifi: wifiHigh,
  x,
};

export type IconName = keyof typeof RAW;

const inner = (svg: string) => svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

/** Inner SVG markup (paths) of an icon, for a 256×256 viewBox. */
export const iconBody = (name: IconName): string => inner(RAW[name]);

/** Complete `<svg>` markup. */
export function iconSvg(name: IconName, size: 16 | 18 = 16, cls = ''): string {
  return `<svg class="icon${size === 18 ? ' icon-18' : ''}${cls ? ` ${cls}` : ''}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" focusable="false">${iconBody(name)}</svg>`;
}
