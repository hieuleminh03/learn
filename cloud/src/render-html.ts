// Pure TypeScript SSR HTML shell & component primitives for Cloudflare Workers (1:1 parity with Astro UI).
import type { Progress, ProgressStatus, TocNode } from '../../src/lib/types';
import { containsPath, domainDot, domainLabel, pad2, type Tally } from '../../src/components/view';
import { i18nAria, i18nAttrs, L, tr, tx, type Lang } from '../../src/lib/i18n';
import { buildCspHeader } from './auth';
import { docHref } from './r2';

export type NavId = 'desk' | 'library' | 'bugle' | 'ask' | 'paths' | 'problems' | 'papers' | 'notes' | 'sync';

export const ICON_PATHS = {
  'arrow-left': '<path d="M224,128a8,8,0,0,1-8,8H59.31l58.35,58.34a8,8,0,0,1-11.32,11.32l-72-72a8,8,0,0,1,0-11.32l72-72a8,8,0,0,1,11.32,11.32L59.31,120H216A8,8,0,0,1,224,128Z"/>',
  'arrow-right': '<path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z"/>',
  'arrow-up-right': '<path d="M200,64V168a8,8,0,0,1-16,0V83.31L69.66,197.66a8,8,0,0,1-11.32-11.32L172.69,72H88a8,8,0,0,1,0-16H192A8,8,0,0,1,200,64Z"/>',
  'arrows-clockwise': '<path d="M224,48V96a8,8,0,0,1-8,8H168a8,8,0,0,1,0-16h28.69L182.06,73.37a79.56,79.56,0,0,0-56.13-23.43h-.45A79.52,79.52,0,0,0,69.59,72.71,8,8,0,0,1,58.41,61.27a96,96,0,0,1,135,.79L208,76.69V48a8,8,0,0,1,16,0ZM186.41,183.29a80,80,0,0,1-112.47-.66L59.31,168H88a8,8,0,0,0,0-16H40a8,8,0,0,0-8,8v48a8,8,0,0,0,16,0V179.31l14.63,14.63A95.43,95.43,0,0,0,130,222.06h.53a95.36,95.36,0,0,0,67.07-27.33,8,8,0,0,0-11.18-11.44Z"/>',
  article: '<path d="M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40Zm0,160H40V56H216V200ZM184,96a8,8,0,0,1-8,8H80a8,8,0,0,1,0-16h96A8,8,0,0,1,184,96Zm0,32a8,8,0,0,1-8,8H80a8,8,0,0,1,0-16h96A8,8,0,0,1,184,128Zm0,32a8,8,0,0,1-8,8H80a8,8,0,0,1,0-16h96A8,8,0,0,1,184,160Z"/>',
  'book-open': '<path d="M232,48H160a40,40,0,0,0-32,16A40,40,0,0,0,96,48H24a8,8,0,0,0-8,8V200a8,8,0,0,0,8,8H96a24,24,0,0,1,24,24,8,8,0,0,0,16,0,24,24,0,0,1,24-24h72a8,8,0,0,0,8-8V56A8,8,0,0,0,232,48ZM96,192H32V64H96a24,24,0,0,1,24,24V200A39.81,39.81,0,0,0,96,192Zm128,0H160a39.81,39.81,0,0,0-24,8V88a24,24,0,0,1,24-24h64Z"/>',
  bookmark: '<path d="M184,32H72A16,16,0,0,0,56,48V224a8,8,0,0,0,12.24,6.78L128,193.43l59.77,37.35A8,8,0,0,0,200,224V48A16,16,0,0,0,184,32Zm0,177.57-51.77-32.35a8,8,0,0,0-8.48,0L72,209.57V48H184Z"/>',
  books: '<path d="M231.65,194.55,198.46,36.75a16,16,0,0,0-19-12.39L132.65,34.42a16.08,16.08,0,0,0-12.3,19l33.19,157.8A16,16,0,0,0,169.16,224a16.25,16.25,0,0,0,3.38-.36l46.81-10.06A16.09,16.09,0,0,0,231.65,194.55ZM136,50.15c0-.06,0-.09,0-.09l46.8-10,3.33,15.87L139.33,66Zm6.62,31.47,46.82-10.05,3.34,15.9L146,97.53Zm6.64,31.57,46.82-10.06,13.3,63.24-46.82,10.06ZM216,197.94l-46.8,10-3.33-15.87L212.67,182,216,197.85C216,197.91,216,197.94,216,197.94ZM104,32H56A16,16,0,0,0,40,48V208a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V48A16,16,0,0,0,104,32ZM56,48h48V64H56Zm0,32h48v96H56Zm48,128H56V192h48v16Z"/>',
  cards: '<path d="M184,72H40A16,16,0,0,0,24,88V200a16,16,0,0,0,16,16H184a16,16,0,0,0,16-16V88A16,16,0,0,0,184,72Zm0,128H40V88H184V200ZM232,56V176a8,8,0,0,1-16,0V56H64a8,8,0,0,1,0-16H216A16,16,0,0,1,232,56Z"/>',
  'caret-down': '<path d="M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z"/>',
  'caret-left': '<path d="M165.66,202.34a8,8,0,0,1-11.32,11.32l-80-80a8,8,0,0,1,0-11.32l80-80a8,8,0,0,1,11.32,11.32L91.31,128Z"/>',
  'caret-right': '<path d="M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z"/>',
  'chat-circle-text': '<path d="M168,112a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,112Zm-8,24H96a8,8,0,0,0,0,16h64a8,8,0,0,0,0-16Zm72-8A104,104,0,0,1,79.12,219.82L45.07,231.17a16,16,0,0,1-20.24-20.24l11.35-34.05A104,104,0,1,1,232,128Zm-16,0A88,88,0,1,0,51.81,172.06a8,8,0,0,1,.66,6.54L40,216,77.4,203.53a7.85,7.85,0,0,1,2.53-.42,8,8,0,0,1,4,1.08A88,88,0,0,0,216,128Z"/>',
  check: '<path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z"/>',
  'check-circle': '<path d="M173.66,98.34a8,8,0,0,1,0,11.32l-56,56a8,8,0,0,1-11.32,0l-24-24a8,8,0,0,1,11.32-11.32L112,148.69l50.34-50.35A8,8,0,0,1,173.66,98.34ZM232,128A104,104,0,1,1,128,24,104.11,104.11,0,0,1,232,128Zm-16,0a88,88,0,1,0-88,88A88.1,88.1,0,0,0,216,128Z"/>',
  clock: '<path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm64-88a8,8,0,0,1-8,8H128a8,8,0,0,1-8-8V72a8,8,0,0,1,16,0v48h48A8,8,0,0,1,192,128Z"/>',
  'cloud-down': '<path d="M248,128a87.34,87.34,0,0,1-17.6,52.81,8,8,0,1,1-12.8-9.62A71.34,71.34,0,0,0,232,128a72,72,0,0,0-144,0,8,8,0,0,1-16,0,88,88,0,0,1,3.29-23.88C74.2,104,73.1,104,72,104a48,48,0,0,0,0,96H96a8,8,0,0,1,0,16H72A64,64,0,1,1,81.29,88.68,88,88,0,0,1,248,128Zm-69.66,42.34L160,188.69V128a8,8,0,0,0-16,0v60.69l-18.34-18.35a8,8,0,0,0-11.32,11.32l32,32a8,8,0,0,0,11.32,0l32-32a8,8,0,0,0-11.32-11.32Z"/>',
  'cloud-check': '<path d="M160,40A88.09,88.09,0,0,0,81.29,88.67,64,64,0,1,0,72,216h88a88,88,0,0,0,0-176Zm0,160H72a48,48,0,0,1,0-96c1.1,0,2.2,0,3.29.11A88,88,0,0,0,72,128a8,8,0,0,0,16,0,72,72,0,1,1,72,72Zm37.66-93.66a8,8,0,0,1,0,11.32l-48,48a8,8,0,0,1-11.32,0l-24-24a8,8,0,0,1,11.32-11.32L144,148.69l42.34-42.35A8,8,0,0,1,197.66,106.34Z"/>',
  'cloud-slash': '<path d="M53.92,34.62A8,8,0,1,0,42.08,45.38L81.32,88.55l-.06.12A65,65,0,0,0,72,88a64,64,0,0,0,0,128h88a87.34,87.34,0,0,0,31.8-5.93l10.28,11.31a8,8,0,1,0,11.84-10.76ZM160,200H72a48,48,0,0,1,0-96c1.1,0,2.2,0,3.3.12A88.4,88.4,0,0,0,72,128a8,8,0,0,0,16,0,72.25,72.25,0,0,1,5.06-26.54l87,95.7A71.66,71.66,0,0,1,160,200Zm88-72a87.89,87.89,0,0,1-22.35,58.61A8,8,0,0,1,213.71,176,72,72,0,0,0,117.37,70a8,8,0,0,1-9.48-12.89A88,88,0,0,1,248,128Z"/>',
  code: '<path d="M69.12,94.15,28.5,128l40.62,33.85a8,8,0,1,1-10.24,12.29l-48-40a8,8,0,0,1,0-12.29l48-40a8,8,0,0,1,10.24,12.3Zm176,27.7-48-40a8,8,0,1,0-10.24,12.3L227.5,128l-40.62,33.85a8,8,0,1,0,10.24,12.29l48-40a8,8,0,0,0,0-12.29ZM162.73,32.48a8,8,0,0,0-10.25,4.79l-64,176a8,8,0,0,0,4.79,10.26A8.14,8.14,0,0,0,96,224a8,8,0,0,0,7.52-5.27l64-176A8,8,0,0,0,162.73,32.48Z"/>',
  copy: '<path d="M216,32H88a8,8,0,0,0-8,8V80H40a8,8,0,0,0-8,8V216a8,8,0,0,0,8,8H168a8,8,0,0,0,8-8V176h40a8,8,0,0,0,8-8V40A8,8,0,0,0,216,32ZM160,208H48V96H160Zm48-48H176V88a8,8,0,0,0-8-8H96V48H208Z"/>',
  'corners-in': '<path d="M152,96V48a8,8,0,0,1,16,0V88h40a8,8,0,0,1,0,16H160A8,8,0,0,1,152,96ZM96,152H48a8,8,0,0,0,0,16H88v40a8,8,0,0,0,16,0V160A8,8,0,0,0,96,152Zm112,0H160a8,8,0,0,0-8,8v48a8,8,0,0,0,16,0V168h40a8,8,0,0,0,0-16ZM96,40a8,8,0,0,0-8,8V88H48a8,8,0,0,0,0,16H96a8,8,0,0,0,8-8V48A8,8,0,0,0,96,40Z"/>',
  'corners-out': '<path d="M216,48V88a8,8,0,0,1-16,0V56H168a8,8,0,0,1,0-16h40A8,8,0,0,1,216,48ZM88,200H56V168a8,8,0,0,0-16,0v40a8,8,0,0,0,8,8H88a8,8,0,0,0,0-16Zm120-40a8,8,0,0,0-8,8v32H168a8,8,0,0,0,0,16h40a8,8,0,0,0,8-8V168A8,8,0,0,0,208,160ZM88,40H48a8,8,0,0,0-8,8V88a8,8,0,0,0,16,0V56H88a8,8,0,0,0,0-16Z"/>',
  desktop: '<path d="M208,40H48A24,24,0,0,0,24,64V176a24,24,0,0,0,24,24h72v16H96a8,8,0,0,0,0,16h64a8,8,0,0,0,0-16H136V200h72a24,24,0,0,0,24-24V64A24,24,0,0,0,208,40ZM48,56H208a8,8,0,0,1,8,8v80H40V64A8,8,0,0,1,48,56ZM208,184H48a8,8,0,0,1-8-8V160H216v16A8,8,0,0,1,208,184Z"/>',
  'device-mobile': '<path d="M176,16H80A24,24,0,0,0,56,40V216a24,24,0,0,0,24,24h96a24,24,0,0,0,24-24V40A24,24,0,0,0,176,16ZM72,64H184V192H72Zm8-32h96a8,8,0,0,1,8,8v8H72V40A8,8,0,0,1,80,32Zm96,192H80a8,8,0,0,1-8-8v-8H184v8A8,8,0,0,1,176,224Z"/>',
  'dots-three': '<path d="M140,128a12,12,0,1,1-12-12A12,12,0,0,1,140,128Zm56-12a12,12,0,1,0,12,12A12,12,0,0,0,196,116ZM60,116a12,12,0,1,0,12,12A12,12,0,0,0,60,116Z"/>',
  download: '<path d="M224,144v64a8,8,0,0,1-8,8H40a8,8,0,0,1-8-8V144a8,8,0,0,1,16,0v56H208V144a8,8,0,0,1,16,0Zm-101.66,5.66a8,8,0,0,0,11.32,0l40-40a8,8,0,0,0-11.32-11.32L136,124.69V32a8,8,0,0,0-16,0v92.69L93.66,98.34a8,8,0,0,0-11.32,11.32Z"/>',
  eye: '<path d="M247.31,124.76c-.35-.79-8.82-19.58-27.65-38.41C194.57,61.26,162.88,48,128,48S61.43,61.26,36.34,86.35C17.51,105.18,9,124,8.69,124.76a8,8,0,0,0,0,6.5c.35.79,8.82,19.57,27.65,38.4C61.43,194.74,93.12,208,128,208s66.57-13.26,91.66-38.34c18.83-18.83,27.3-37.61,27.65-38.4A8,8,0,0,0,247.31,124.76ZM128,192c-30.78,0-57.67-11.19-79.93-33.25A133.47,133.47,0,0,1,25,128,133.33,133.33,0,0,1,48.07,97.25C70.33,75.19,97.22,64,128,64s57.67,11.19,79.93,33.25A133.46,133.46,0,0,1,231.05,128C223.84,141.46,192.43,192,128,192Zm0-112a48,48,0,1,0,48,48A48.05,48.05,0,0,0,128,80Zm0,80a32,32,0,1,1,32-32A32,32,0,0,1,128,160Z"/>',
  'file-pdf': '<path d="M224,152a8,8,0,0,1-8,8H192v16h16a8,8,0,0,1,0,16H192v16a8,8,0,0,1-16,0V152a8,8,0,0,1,8-8h32A8,8,0,0,1,224,152ZM92,172a28,28,0,0,1-28,28H56v8a8,8,0,0,1-16,0V152a8,8,0,0,1,8-8H64A28,28,0,0,1,92,172Zm-16,0a12,12,0,0,0-12-12H56v24h8A12,12,0,0,0,76,172Zm88,8a36,36,0,0,1-36,36H112a8,8,0,0,1-8-8V152a8,8,0,0,1,8-8h16A36,36,0,0,1,164,180Zm-16,0a20,20,0,0,0-20-20h-8v40h8A20,20,0,0,0,148,180ZM40,112V40A16,16,0,0,1,56,24h96a8,8,0,0,1,5.66,2.34l56,56A8,8,0,0,1,216,88v24a8,8,0,0,1-16,0V96H152a8,8,0,0,1-8-8V40H56v72a8,8,0,0,1-16,0ZM160,80h28.69L160,51.31Z"/>',
  'file-text': '<path d="M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Zm-32-80a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,136Zm0,32a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,168Z"/>',
  flame: '<path d="M173.79,51.48a221.25,221.25,0,0,0-41.67-34.34,8,8,0,0,0-8.24,0A221.25,221.25,0,0,0,82.21,51.48C54.59,80.48,40,112.47,40,144a88,88,0,0,0,176,0C216,112.47,201.41,80.48,173.79,51.48ZM96,184c0-27.67,22.53-47.28,32-54.3,9.48,7,32,26.63,32,54.3a32,32,0,0,1-64,0Zm77.27,15.93A47.8,47.8,0,0,0,176,184c0-44-42.09-69.79-43.88-70.86a8,8,0,0,0-8.24,0C122.09,114.21,80,140,80,184a47.8,47.8,0,0,0,2.73,15.93A71.88,71.88,0,0,1,56,144c0-34.41,20.4-63.15,37.52-81.19A216.21,216.21,0,0,1,128,33.54a215.77,215.77,0,0,1,34.48,29.27C193.49,95.5,200,125,200,144A71.88,71.88,0,0,1,173.27,199.93Z"/>',
  'graduation-cap': '<path d="M251.76,88.94l-120-64a8,8,0,0,0-7.52,0l-120,64a8,8,0,0,0,0,14.12L32,117.87v48.42a15.91,15.91,0,0,0,4.06,10.65C49.16,191.53,78.51,216,128,216a130,130,0,0,0,48-8.76V240a8,8,0,0,0,16,0V199.51a115.63,115.63,0,0,0,27.94-22.57A15.91,15.91,0,0,0,224,166.29V117.87l27.76-14.81a8,8,0,0,0,0-14.12ZM128,200c-43.27,0-68.72-21.14-80-33.71V126.4l76.24,40.66a8,8,0,0,0,7.52,0L176,143.47v46.34C163.4,195.69,147.52,200,128,200Zm80-33.75a97.83,97.83,0,0,1-16,14.25V134.93l16-8.53ZM188,118.94l-.22-.13-56-29.87a8,8,0,0,0-7.52,14.12L171,128l-43,22.93L25,96,128,41.07,231,96Z"/>',
  highlighter: '<path d="M253.66,106.34a8,8,0,0,0-11.32,0L192,156.69,107.31,72l50.35-50.34a8,8,0,1,0-11.32-11.32L96,60.69A16,16,0,0,0,93.18,79.5L72,100.69a16,16,0,0,0,0,22.62L76.69,128,18.34,186.34a8,8,0,0,0,3.13,13.25l72,24A7.88,7.88,0,0,0,96,224a8,8,0,0,0,5.66-2.34L136,187.31l4.69,4.69a16,16,0,0,0,22.62,0l21.19-21.18A16,16,0,0,0,203.31,168l50.35-50.34A8,8,0,0,0,253.66,106.34ZM93.84,206.85l-55-18.35L88,139.31,124.69,176ZM152,180.69,83.31,112,104,91.31,172.69,160Z"/>',
  house: '<path d="M219.31,108.68l-80-80a16,16,0,0,0-22.62,0l-80,80A15.87,15.87,0,0,0,32,120v96a8,8,0,0,0,8,8h64a8,8,0,0,0,8-8V160h32v56a8,8,0,0,0,8,8h64a8,8,0,0,0,8-8V120A15.87,15.87,0,0,0,219.31,108.68ZM208,208H160V152a8,8,0,0,0-8-8H104a8,8,0,0,0-8,8v56H48V120l80-80,80,80Z"/>',
  keyboard: '<path d="M224,48H32A16,16,0,0,0,16,64V192a16,16,0,0,0,16,16H224a16,16,0,0,0,16-16V64A16,16,0,0,0,224,48Zm0,144H32V64H224V192Zm-16-64a8,8,0,0,1-8,8H56a8,8,0,0,1,0-16H200A8,8,0,0,1,208,128Zm0-32a8,8,0,0,1-8,8H56a8,8,0,0,1,0-16H200A8,8,0,0,1,208,96ZM72,160a8,8,0,0,1-8,8H56a8,8,0,0,1,0-16h8A8,8,0,0,1,72,160Zm96,0a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,160Zm40,0a8,8,0,0,1-8,8h-8a8,8,0,0,1,0-16h8A8,8,0,0,1,208,160Z"/>',
  link: '<path d="M165.66,90.34a8,8,0,0,1,0,11.32l-64,64a8,8,0,0,1-11.32-11.32l64-64A8,8,0,0,1,165.66,90.34ZM215.6,40.4a56,56,0,0,0-79.2,0L106.34,70.45a8,8,0,0,0,11.32,11.32l30.06-30a40,40,0,0,1,56.57,56.56l-30.07,30.06a8,8,0,0,0,11.31,11.32L215.6,119.6a56,56,0,0,0,0-79.2ZM138.34,174.22l-30.06,30.06a40,40,0,1,1-56.56-56.57l30.05-30.05a8,8,0,0,0-11.32-11.32L40.4,136.4a56,56,0,0,0,79.2,79.2l30.06-30.07a8,8,0,0,0-11.32-11.31Z"/>',
  list: '<path d="M224,128a8,8,0,0,1-8,8H40a8,8,0,0,1,0-16H216A8,8,0,0,1,224,128ZM40,72H216a8,8,0,0,0,0-16H40a8,8,0,0,0,0,16ZM216,184H40a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16Z"/>',
  'list-bullets': '<path d="M80,64a8,8,0,0,1,8-8H216a8,8,0,0,1,0,16H88A8,8,0,0,1,80,64Zm136,56H88a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16Zm0,64H88a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16ZM44,52A12,12,0,1,0,56,64,12,12,0,0,0,44,52Zm0,64a12,12,0,1,0,12,12A12,12,0,0,0,44,116Zm0,64a12,12,0,1,0,12,12A12,12,0,0,0,44,180Z"/>',
  search: '<path d="M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Z"/>',
  moon: '<path d="M233.54,142.23a8,8,0,0,0-8-2,88.08,88.08,0,0,1-109.8-109.8,8,8,0,0,0-10-10,104.84,104.84,0,0,0-52.91,37A104,104,0,0,0,136,224a103.09,103.09,0,0,0,62.52-20.88,104.84,104.84,0,0,0,37-52.91A8,8,0,0,0,233.54,142.23ZM188.9,190.34A88,88,0,0,1,65.66,67.11a89,89,0,0,1,31.4-26A106,106,0,0,0,96,56,104.11,104.11,0,0,0,200,160a106,106,0,0,0,14.92-1.06A89,89,0,0,1,188.9,190.34Z"/>',
  'note-pencil': '<path d="M229.66,58.34l-32-32a8,8,0,0,0-11.32,0l-96,96A8,8,0,0,0,88,128v32a8,8,0,0,0,8,8h32a8,8,0,0,0,5.66-2.34l96-96A8,8,0,0,0,229.66,58.34ZM124.69,152H104V131.31l64-64L188.69,88ZM200,76.69,179.31,56,192,43.31,212.69,64ZM224,128v80a16,16,0,0,1-16,16H48a16,16,0,0,1-16-16V48A16,16,0,0,1,48,32h80a8,8,0,0,1,0,16H48V208H208V128a8,8,0,0,1,16,0Z"/>',
  path: '<path d="M200,168a32.06,32.06,0,0,0-31,24H72a32,32,0,0,1,0-64h96a40,40,0,0,0,0-80H72a8,8,0,0,0,0,16h96a24,24,0,0,1,0,48H72a48,48,0,0,0,0,96h97a32,32,0,1,0,31-40Zm0,48a16,16,0,1,1,16-16A16,16,0,0,1,200,216Z"/>',
  pencil: '<path d="M227.31,73.37,182.63,28.68a16,16,0,0,0-22.63,0L36.69,152A15.86,15.86,0,0,0,32,163.31V208a16,16,0,0,0,16,16H92.69A15.86,15.86,0,0,0,104,219.31L227.31,96a16,16,0,0,0,0-22.63ZM92.69,208H48V163.31l88-88L180.69,120ZM192,108.68,147.31,64l24-24L216,84.68Z"/>',
  plus: '<path d="M224,128a8,8,0,0,1-8,8H136v80a8,8,0,0,1-16,0V136H40a8,8,0,0,1,0-16h80V40a8,8,0,0,1,16,0v80h80A8,8,0,0,1,224,128Z"/>',
  pin: '<path d="M216,168h-9.29L185.54,48H192a8,8,0,0,0,0-16H64a8,8,0,0,0,0,16h6.46L49.29,168H40a8,8,0,0,0,0,16h80v56a8,8,0,0,0,16,0V184h80a8,8,0,0,0,0-16ZM86.71,48h82.58l21.17,120H65.54Z"/>',
  'qr-code': '<path d="M104,40H56A16,16,0,0,0,40,56v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V56A16,16,0,0,0,104,40Zm0,64H56V56h48v48Zm0,32H56a16,16,0,0,0-16,16v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V152A16,16,0,0,0,104,136Zm0,64H56V152h48v48ZM200,40H152a16,16,0,0,0-16,16v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V56A16,16,0,0,0,200,40Zm0,64H152V56h48v48Zm-64,72V144a8,8,0,0,1,16,0v32a8,8,0,0,1-16,0Zm80-16a8,8,0,0,1-8,8H184v40a8,8,0,0,1-8,8H144a8,8,0,0,1,0-16h24V144a8,8,0,0,1,16,0v8h24A8,8,0,0,1,216,160Zm0,32v16a8,8,0,0,1-16,0V192a8,8,0,0,1,16,0Z"/>',
  scroll: '<path d="M96,104a8,8,0,0,1,8-8h64a8,8,0,0,1,0,16H104A8,8,0,0,1,96,104Zm8,40h64a8,8,0,0,0,0-16H104a8,8,0,0,0,0,16Zm128,48a32,32,0,0,1-32,32H88a32,32,0,0,1-32-32V64a16,16,0,0,0-32,0c0,5.74,4.83,9.62,4.88,9.66h0A8,8,0,0,1,24,88a7.89,7.89,0,0,1-4.79-1.61h0C18.05,85.54,8,77.61,8,64A32,32,0,0,1,40,32H176a32,32,0,0,1,32,32V168h8a8,8,0,0,1,4.8,1.6C222,170.46,232,178.39,232,192ZM96.26,173.48A8.07,8.07,0,0,1,104,168h88V64a16,16,0,0,0-16-16H67.69A31.71,31.71,0,0,1,72,64V192a16,16,0,0,0,32,0c0-5.74-4.83-9.62-4.88-9.66A7.82,7.82,0,0,1,96.26,173.48ZM216,192a12.58,12.58,0,0,0-3.23-8h-94a26.92,26.92,0,0,1,1.21,8,31.82,31.82,0,0,1-4.29,16H200A16,16,0,0,0,216,192Z"/>',
  shuffle: '<path d="M237.66,178.34a8,8,0,0,1,0,11.32l-24,24a8,8,0,0,1-11.32-11.32L212.69,192H200.94a72.12,72.12,0,0,1-58.59-30.15l-41.72-58.4A56.1,56.1,0,0,0,55.06,80H32a8,8,0,0,1,0-16H55.06a72.12,72.12,0,0,1,58.59,30.15l41.72,58.4A56.1,56.1,0,0,0,200.94,176h11.75l-10.35-10.34a8,8,0,0,1,11.32-11.32ZM143,107a8,8,0,0,0,11.16-1.86l1.2-1.67A56.1,56.1,0,0,1,200.94,80h11.75L202.34,90.34a8,8,0,0,0,11.32,11.32l24-24a8,8,0,0,0,0-11.32l-24-24a8,8,0,0,0-11.32,11.32L212.69,64H200.94a72.12,72.12,0,0,0-58.59,30.15l-1.2,1.67A8,8,0,0,0,143,107Zm-30,42a8,8,0,0,0-11.16,1.86l-1.2,1.67A56.1,56.1,0,0,1,55.06,176H32a8,8,0,0,0,0,16H55.06a72.12,72.12,0,0,0,58.59-30.15l1.2-1.67A8,8,0,0,0,113,149Z"/>',
  sidebar: '<path d="M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM40,56H80V200H40ZM216,200H96V56H216V200Z"/>',
  sliders: '<path d="M40,88H73a32,32,0,0,0,62,0h81a8,8,0,0,0,0-16H135a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16Zm64-24A16,16,0,1,1,88,80,16,16,0,0,1,104,64ZM216,168H199a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16h97a32,32,0,0,0,62,0h17a8,8,0,0,0,0-16Zm-48,24a16,16,0,1,1,16-16A16,16,0,0,1,168,192Z"/>',
  sun: '<path d="M120,40V16a8,8,0,0,1,16,0V40a8,8,0,0,1-16,0Zm72,88a64,64,0,1,1-64-64A64.07,64.07,0,0,1,192,128Zm-16,0a48,48,0,1,0-48,48A48.05,48.05,0,0,0,176,128ZM58.34,69.66A8,8,0,0,0,69.66,58.34l-16-16A8,8,0,0,0,42.34,53.66Zm0,116.68-16,16a8,8,0,0,0,11.32,11.32l16-16a8,8,0,0,0-11.32-11.32ZM192,72a8,8,0,0,0,5.66-2.34l16-16a8,8,0,0,0-11.32-11.32l-16,16A8,8,0,0,0,192,72Zm5.66,114.34a8,8,0,0,0-11.32,11.32l16,16a8,8,0,0,0,11.32-11.32ZM48,128a8,8,0,0,0-8-8H16a8,8,0,0,0,0,16H40A8,8,0,0,0,48,128Zm80,80a8,8,0,0,0-8,8v24a8,8,0,0,0,16,0V216A8,8,0,0,0,128,208Zm112-88H216a8,8,0,0,0,0,16h24a8,8,0,0,0,0-16Z"/>',
  'text-aa': '<path d="M87.24,52.59a8,8,0,0,0-14.48,0l-64,136a8,8,0,1,0,14.48,6.81L39.9,160h80.2l16.66,35.4a8,8,0,1,0,14.48-6.81ZM47.43,144,80,74.79,112.57,144ZM200,96c-12.76,0-22.73,3.47-29.63,10.32a8,8,0,0,0,11.26,11.36c3.8-3.77,10-5.68,18.37-5.68,13.23,0,24,9,24,20v3.22A42.76,42.76,0,0,0,200,128c-22.06,0-40,16.15-40,36s17.94,36,40,36a42.73,42.73,0,0,0,24-7.25,8,8,0,0,0,16-.75V132C240,112.15,222.06,96,200,96Zm0,88c-13.23,0-24-9-24-20s10.77-20,24-20,24,9,24,20S213.23,184,200,184Z"/>',
  translate: '<path d="M247.15,212.42l-56-112a8,8,0,0,0-14.31,0l-21.71,43.43A88,88,0,0,1,108,126.93,103.65,103.65,0,0,0,135.69,64H160a8,8,0,0,0,0-16H104V32a8,8,0,0,0-16,0V48H32a8,8,0,0,0,0,16h87.63A87.76,87.76,0,0,1,96,116.35a87.74,87.74,0,0,1-19-31,8,8,0,1,0-15.08,5.34A103.63,103.63,0,0,0,84,127a87.55,87.55,0,0,1-52,17,8,8,0,0,0,0,16,103.46,103.46,0,0,0,64-22.08,104.18,104.18,0,0,0,51.44,21.31l-26.6,53.19a8,8,0,0,0,14.31,7.16L148.94,192h70.11l13.79,27.58A8,8,0,0,0,240,224a8,8,0,0,0,7.15-11.58ZM156.94,176,184,121.89,211.05,176Z"/>',
  trash: '<path d="M216,48H176V40a24,24,0,0,0-24-24H104A24,24,0,0,0,80,40v8H40a8,8,0,0,0,0,16h8V208a16,16,0,0,0,16,16H192a16,16,0,0,0,16-16V64h8a8,8,0,0,0,0-16ZM96,40a8,8,0,0,1,8-8h48a8,8,0,0,1,8,8v8H96Zm96,168H64V64H192ZM112,104v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Zm48,0v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Z"/>',
  upload: '<path d="M224,144v64a8,8,0,0,1-8,8H40a8,8,0,0,1-8-8V144a8,8,0,0,1,16,0v56H208V144a8,8,0,0,1,16,0ZM93.66,77.66,120,51.31V144a8,8,0,0,0,16,0V51.31l26.34,26.35a8,8,0,0,0,11.32-11.32l-40-40a8,8,0,0,0-11.32,0l-40,40A8,8,0,0,0,93.66,77.66Z"/>',
  warning: '<path d="M236.8,188.09,149.35,36.22h0a24.76,24.76,0,0,0-42.7,0L19.2,188.09a23.51,23.51,0,0,0,0,23.72A24.35,24.35,0,0,0,40.55,224h174.9a24.35,24.35,0,0,0,21.33-12.19A23.51,23.51,0,0,0,236.8,188.09ZM222.93,203.8a8.5,8.5,0,0,1-7.48,4.2H40.55a8.5,8.5,0,0,1-7.48-4.2,7.59,7.59,0,0,1,0-7.72L120.52,44.21a8.75,8.75,0,0,1,15,0l87.45,151.87A7.59,7.59,0,0,1,222.93,203.8ZM120,144V104a8,8,0,0,1,16,0v40a8,8,0,0,1-16,0Zm20,36a12,12,0,1,1-12-12A12,12,0,0,1,140,180Z"/>',
  wifi: '<path d="M140,204a12,12,0,1,1-12-12A12,12,0,0,1,140,204ZM237.08,87A172,172,0,0,0,18.92,87,8,8,0,0,0,29.08,99.37a156,156,0,0,1,197.84,0A8,8,0,0,0,237.08,87ZM205,122.77a124,124,0,0,0-153.94,0A8,8,0,0,0,61,135.31a108,108,0,0,1,134.06,0,8,8,0,0,0,11.24-1.3A8,8,0,0,0,205,122.77Zm-32.26,35.76a76.05,76.05,0,0,0-89.42,0,8,8,0,0,0,9.42,12.94,60,60,0,0,1,70.58,0,8,8,0,1,0,9.42-12.94Z"/>',
  x: '<path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z"/>',
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function esc(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function icon(name: IconName, size: 16 | 18 = 16, cls = ''): string {
  return `<svg class="icon${size === 18 ? ' icon-18' : ''}${cls ? ` ${esc(cls)}` : ''}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" focusable="false">${ICON_PATHS[name]}</svg>`;
}

export function kbd(k: string): string {
  return `<kbd class="kbd">${esc(k)}</kbd>`;
}

export function countHtml(done: number, total: number, pad = true): string {
  const fmt = (n: number) => (pad ? pad2(n) : String(n));
  return `<span class="count"><b>${fmt(done)}</b>/${fmt(total)}</span>`;
}

export function progressBar(value: number, max: number, label?: string): string {
  const p = max > 0 ? Math.min(100, Math.round((value / max) * 1000) / 10) : 0;
  return `<span class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${value}"${label ? ` aria-label="${esc(label)}"` : ''}><span style="width:${p}%"></span></span>`;
}

const TICK_LABEL: Record<ProgressStatus | 'missing' | 'failed', { en: string; vi: string }> = {
  none: { en: 'Not started', vi: 'Chưa đọc' },
  reading: { en: 'In progress', vi: 'Đang đọc' },
  done: { en: 'Done', vi: 'Đã xong' },
  missing: { en: 'Not downloaded', vi: 'Chưa tải' },
  failed: { en: 'Download failed', vi: 'Lỗi tải' },
};

export function statusTick(
  status: ProgressStatus | 'missing' | 'failed',
  label?: string,
  lang: Lang = 'en',
  labelVi?: string,
): string {
  const enText = label ?? TICK_LABEL[status].en;
  const viText = labelVi ?? (label ? label : TICK_LABEL[status].vi);
  return `<span class="tick tick-${status}" role="img" ${i18nAria(lang, enText, viText)}></span>`;
}

export function tagHtml(domain: string, labelEn?: string, lang: Lang = 'en', labelVi?: string): string {
  const en = labelEn ?? domainLabel(domain, 'en');
  const vi = labelVi ?? (labelEn ? labelEn : domainLabel(domain, 'vi'));
  return `<span class="tag"><span class="dot" style="${domainDot(domain)}" aria-hidden="true"></span>${tx(lang, en, vi, 'span', 'tag-label')}</span>`;
}

export function breadcrumbs(raw: { label: string; labelVi?: string; href?: string }[], lang: Lang = 'en'): string {
  const items = raw.reduce<{ label: string; labelVi?: string; href?: string }[]>((out, it) => {
    if (out.length && out[out.length - 1]!.label === it.label) out[out.length - 1] = it;
    else out.push(it);
    return out;
  }, []);
  return `<nav class="crumbs" ${i18nAria(lang, 'Breadcrumbs', 'Đường dẫn', false)}>${items
    .map((it, i) => {
      const sep = i > 0 ? '<span class="sep" aria-hidden="true">/</span>' : '';
      const attrs = it.labelVi ? ` ${i18nAttrs(it.label, it.labelVi)}` : '';
      const text = esc(it.labelVi ? L(lang, it.label, it.labelVi) : it.label);
      const node =
        it.href && i < items.length - 1
          ? `<a href="${esc(it.href)}"${attrs}>${text}</a>`
          : `<span aria-current="page"${attrs}>${text}</span>`;
      return sep + node;
    })
    .join('')}</nav>`;
}

export function emptyState(title: string, bodyHtml = '', actionsHtml = '', lang: Lang = 'en', titleVi?: string): string {
  const titleHtml = titleVi
    ? `<p class="empty-title" ${i18nAttrs(title, titleVi)}>${esc(L(lang, title, titleVi))}</p>`
    : `<p class="empty-title">${esc(title)}</p>`;
  return `<div class="empty">${titleHtml}${bodyHtml}${actionsHtml ? `<div class="empty-actions">${actionsHtml}</div>` : ''}</div>`;
}

export function island(name: string, props?: Record<string, unknown>, cls?: string): string {
  const pAttr = props ? ` data-props="${esc(JSON.stringify(props))}"` : '';
  return `<div${cls ? ` class="${esc(cls)}"` : ''} data-island="${esc(name)}"${pAttr}></div>`;
}

export interface TocTreeOpts {
  nodes: TocNode[];
  sourceId: string;
  current?: string;
  focus?: string;
  progress?: Map<string, Progress>;
  counts?: Map<string, Tally>;
  variant?: 'nav' | 'lg';
  openAll?: boolean;
  nested?: boolean;
  lang?: Lang;
  batchTranslate?: boolean;
}

export function tocTree(o: TocTreeOpts): string {
  const { nodes, sourceId, current, focus, progress, counts, variant = 'nav', openAll = false, nested = false, lang = 'en', batchTranslate = false } = o;
  const cls = nested ? '' : ` class="tree${variant === 'lg' ? ' tree-lg' : ''}"`;
  const srcAttr = nested ? '' : ` data-source="${esc(sourceId)}"`;
  const statusOf = (p: string): ProgressStatus => progress?.get(p)?.status ?? 'none';

  const items = nodes
    .map((n) => {
      const group = n.children.length > 0 || n.collapsed === true;
      const t = n.key ? counts?.get(n.key) : undefined;
      const open = !n.collapsed && (openAll || containsPath(n, current) || containsPath(n, focus));
      const isCur = n.path !== undefined && n.path === current;
      const curAttr = isCur ? ' aria-current="page"' : '';

      if (group) {
        const lazyAttr = n.collapsed && n.key ? ` data-lazy="${esc(n.key)}"` : '';
        const num = n.number ? `<span class="num">${esc(n.number)}</span>` : '';
        const title = n.path
          ? `<a class="tree-title" href="${esc(docHref(sourceId, n.path))}" data-path="${esc(n.path)}" title="${esc(n.title)}"${curAttr}>${esc(n.title)}</a>`
          : `<span class="tree-title" title="${esc(n.title)}">${esc(n.title)}</span>`;
        const trBtn = batchTranslate
          ? `<button type="button" class="tree-tr-btn mono" data-batch-translate${n.key ? ` data-node-key="${esc(n.key)}"` : ''} ${i18nAria(lang, 'Translate this chapter to Vietnamese', 'Dịch toàn bộ chương này sang tiếng Việt')}>VI</button>`
          : '';
        const cnt = t ? countHtml(t.done, t.total) : n.count ? `<span class="count">${n.count}</span>` : '';
        const kids = n.collapsed ? '<ul role="list"></ul>' : tocTree({ ...o, nodes: n.children, nested: true });
        return `<li><details${open ? ' open' : ''}${lazyAttr}><summary class="tree-item" title="${esc(n.title)}"><span class="chev" aria-hidden="true"></span>${num}${title}${trBtn}${cnt}</summary>${kids}</details></li>`;
      }
      if (n.path) {
        const chevSpace = !nested ? '<span class="chev-space"></span>' : '';
        const num = n.number ? `<span class="num">${esc(n.number)}</span>` : '';
        return `<li><a class="tree-item" href="${esc(docHref(sourceId, n.path))}" data-path="${esc(n.path)}" title="${esc(n.title)}"${curAttr}>${chevSpace}${num}<span class="tree-title">${esc(n.title)}</span>${statusTick(statusOf(n.path), undefined, lang)}</a></li>`;
      }
      return `<li><span class="tree-item" title="${esc(n.title)}"><span class="tree-title">${esc(n.title)}</span></span></li>`;
    })
    .join('');

  return `<ul${cls} role="list"${srcAttr}>${items}</ul>`;
}

// ---------- AppShell ----------

const NAV: { id: NavId; href: string; label: string }[] = [
  { id: 'desk', href: '/', label: 'Desk' },
  { id: 'library', href: '/library', label: 'Library' },
  { id: 'bugle', href: '/bugle', label: 'Bugle' },
  { id: 'ask', href: '/ask', label: 'Ask' },
  { id: 'problems', href: '/problems', label: 'Problems' },
  { id: 'paths', href: '/paths', label: 'Paths' },
  { id: 'notes', href: '/notes', label: 'Notes' },
];

const MOBILE_NAV: { id: NavId; href: string; label: string; icon: IconName }[] = [
  { id: 'desk', href: '/', label: 'Desk', icon: 'house' },
  { id: 'library', href: '/library', label: 'Library', icon: 'books' },
  { id: 'bugle', href: '/bugle', label: 'Bugle', icon: 'article' },
  { id: 'notes', href: '/notes', label: 'Notes', icon: 'note-pencil' },
];

export interface AppShellOpts {
  title: string;
  nav?: NavId;
  variant?: 'index' | 'reader';
  lang?: Lang;
  isGuest?: boolean;
  dueProblems?: number;
  dueCards?: number;
  barStartHtml?: string;
  barHtml?: string;
  actionsHtml?: string;
  barBottomHtml?: string;
  bodyHtml: string;
}

export function renderAppShell(o: AppShellOpts): string {
  const {
    title,
    nav,
    variant = 'index',
    lang = 'en',
    isGuest = false,
    dueProblems = 0,
    barStartHtml = '',
    barHtml = '',
    actionsHtml = '',
    barBottomHtml = '',
    bodyHtml,
  } = o;

  const visibleNav = isGuest ? NAV.filter((n) => n.id !== 'ask') : NAV;

  const navHtml =
    variant === 'index'
      ? `<nav class="mainnav" ${i18nAria(lang, 'Main navigation', 'Điều hướng chính', false)}>${visibleNav.map((n) => {
          const cur = n.id === nav ? ' aria-current="page"' : '';
          const badge =
            n.id === 'problems' && dueProblems > 0
              ? `<span class="due-pill is-warn" data-due-badge>${dueProblems}</span>`
              : '';
          return `<a href="${n.href}"${cur}><span data-i18n="nav.${n.id}">${esc(tr(lang, `nav.${n.id}`, n.label))}</span>${badge}</a>`;
        }).join('')}</nav>`
      : barHtml;

  const mobileNavHtml =
    variant === 'index'
      ? `<nav class="mobile-nav" ${i18nAria(lang, 'Primary navigation', 'Điều hướng nhanh', false)}>${MOBILE_NAV.map((m) => {
          const cur = m.id === nav ? ' aria-current="page"' : '';
          return `<a href="${m.href}"${cur}><span class="mobile-nav-ico">${icon(m.icon, 18)}</span><span data-i18n="nav.${m.id}">${esc(tr(lang, `nav.${m.id}`, m.label))}</span></a>`;
        }).join('')}</nav>`
      : '';

  const menuBtn =
    variant === 'index'
      ? `<button type="button" class="icon-btn menu-btn" data-menu-toggle ${i18nAria(lang, 'More navigation', 'Menu điều hướng', false)}>${icon('list', 18)}</button>`
      : '';

  const orSpan = tx(lang, 'or', 'hoặc');
  const authNavHtml = isGuest
    ? `<a href="/pair?signin=1" class="sync-nav-btn guest-signin-btn${variant === 'reader' ? ' hide-sm' : ''}" ${i18nAria(lang, 'Sign in', 'Đăng nhập')} data-guest-signin>
            <span class="sync-nav-label" ${i18nAttrs('Sign in', 'Đăng nhập')}>${esc(L(lang, 'Sign in', 'Đăng nhập'))}</span>
          </a>`
    : `<a href="/sync" class="sync-nav-btn${variant === 'reader' ? ' hide-sm' : ''}"${nav === 'sync' ? ' aria-current="page"' : ''} ${i18nAria(lang, 'Sync & offline (g s)', 'Đồng bộ & ngoại tuyến (g s)')} data-sync-link>
            <span class="sync-dot" data-sync="synced" data-sync-dot aria-hidden="true"></span>
            <span class="sync-nav-label" data-sync-label>${esc(L(lang, 'Sync', 'Đồng bộ'))}</span>
          </a>
          <button type="button" class="icon-btn ai-top-btn" data-ai-toggle ${i18nAria(lang, 'Ask AI (a)', 'Hỏi đáp AI (a)')}>
            ${icon('chat-circle-text', 16)}
          </button>`;

  return `<!doctype html>
<html lang="${lang}" data-lang="${lang}"${isGuest ? ' data-guest="1"' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="referrer" content="no-referrer" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" content="#fbfbfc" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#0d0e10" media="(prefers-color-scheme: dark)" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" type="image/svg+xml" href="/icons/icon.svg" />
    <link rel="icon" href="/icons/favicon.ico" sizes="any" />
    <link rel="apple-touch-icon" href="/icons/icon-192.png" />
    <title>${esc(title)} · lib</title>
    <script src="/theme-init.js"></script>
    <link rel="stylesheet" href="/assets/app.css" />
  </head>
  <body${variant === 'reader' ? ' class="is-reader"' : ''}>
    <div class="route-bar" id="appRouteBar" aria-hidden="true"></div>
    <a class="sr-only" href="#appMain" ${i18nAttrs('Skip to content', 'Chuyển đến nội dung')}>${esc(L(lang, 'Skip to content', 'Chuyển đến nội dung'))}</a>

    <header class="topbar shell-${variant}">
      <div class="topbar-inner">
        <div class="topbar-start">
          ${barStartHtml}
          <a class="wordmark" href="/" ${i18nAria(lang, 'lib: Desk', 'lib: Bàn học', false)}>
            <svg class="wordmark-mark" viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
              <rect x="2.2" y="3" width="4.4" height="18" rx="1.2" fill="currentColor" />
              <rect x="8.4" y="4.6" width="4.4" height="16.4" rx="1.2" fill="currentColor" />
              <rect x="14.7" y="4.6" width="4.4" height="16.4" rx="1.2" fill="var(--accent)" transform="rotate(12 14.7 21)" />
            </svg>
            lib
          </a>
          <span class="vsep" aria-hidden="true"></span>
          ${navHtml}
        </div>
        <div class="topbar-end">
          ${actionsHtml}
          <button type="button" class="search-field" data-palette-open ${i18nAria(lang, 'Search (Ctrl K)', 'Tìm kiếm (Ctrl K)', false)}>
            ${icon('search')}
            <span data-i18n="nav.search">${esc(tr(lang, 'nav.search', 'Search'))}</span>
            ${kbd('Ctrl K')}
          </button>
          ${authNavHtml}
          <button type="button" class="icon-btn lang-btn mono" data-lang-toggle ${i18nAria(lang, 'Switch language (EN / VI)', 'Đổi ngôn ngữ (EN / VI)')}>
            <span class="l-en">EN</span>
            <span class="l-vi">VI</span>
          </button>
          <button type="button" class="icon-btn theme-btn" data-theme-toggle ${i18nAria(lang, 'Theme', 'Giao diện', false)}>
            ${icon('desktop', 16, 't-system')}
            ${icon('sun', 16, 't-light')}
            ${icon('moon', 16, 't-dark')}
          </button>
          ${menuBtn}
        </div>
      </div>
      ${barBottomHtml}
    </header>

    <div id="appMain">${bodyHtml}</div>
    ${mobileNavHtml}

    <div class="scrim" id="appShortcutsScrim"></div>
    <section class="sheet overlay" id="appShortcuts" role="dialog" aria-modal="true" aria-labelledby="appShortcutsTitle" hidden>
      <h2 id="appShortcutsTitle">
        ${tx(lang, 'Keyboard shortcuts', 'Phím tắt')}
        <button type="button" class="icon-btn" data-sheet-close ${i18nAria(lang, 'Close', 'Đóng', false)}>${icon('x')}</button>
      </h2>
      <p class="label" ${i18nAttrs('Anywhere', 'Toàn trang')}>${esc(L(lang, 'Anywhere', 'Toàn trang'))}</p>
      <dl>
        <dt ${i18nAttrs('Search & commands', 'Tìm kiếm & lệnh')}>${esc(L(lang, 'Search & commands', 'Tìm kiếm & lệnh'))}</dt><dd>${kbd('Ctrl K')} ${orSpan} ${kbd('/')}</dd>
        <dt ${i18nAttrs('Desk', 'Bàn học')}>${esc(L(lang, 'Desk', 'Bàn học'))}</dt><dd>${kbd('g')}${kbd('d')}</dd>
        <dt ${i18nAttrs('Library', 'Thư viện')}>${esc(L(lang, 'Library', 'Thư viện'))}</dt><dd>${kbd('g')}${kbd('l')}</dd>
        <dt ${i18nAttrs('The Daily Bugle', 'Nhật báo kỹ thuật')}>${esc(L(lang, 'The Daily Bugle', 'Nhật báo kỹ thuật'))}</dt><dd>${kbd('g')}${kbd('b')}</dd>
        <dt ${i18nAttrs('Paths', 'Lộ trình')}>${esc(L(lang, 'Paths', 'Lộ trình'))}</dt><dd>${kbd('g')}${kbd('r')}</dd>
        <dt ${i18nAttrs('Problems', 'Thiết kế')}>${esc(L(lang, 'Problems', 'Thiết kế'))}</dt><dd>${kbd('g')}${kbd('x')}</dd>
        <dt ${i18nAttrs('Papers', 'Bài báo')}>${esc(L(lang, 'Papers', 'Bài báo'))}</dt><dd>${kbd('g')}${kbd('p')}</dd>
        <dt ${i18nAttrs('Notes & highlights', 'Ghi chú & tô sáng')}>${esc(L(lang, 'Notes & highlights', 'Ghi chú & tô sáng'))}</dt><dd>${kbd('g')}${kbd('n')}</dd>
        ${
          isGuest
            ? ''
            : `<dt ${i18nAttrs('Sync & offline', 'Đồng bộ & ngoại tuyến')}>${esc(L(lang, 'Sync & offline', 'Đồng bộ & ngoại tuyến'))}</dt><dd>${kbd('g')}${kbd('s')}</dd>
        <dt ${i18nAttrs('Ask AI', 'Hỏi đáp AI')}>${esc(L(lang, 'Ask AI', 'Hỏi đáp AI'))}</dt><dd>${kbd('a')}</dd>`
        }
        <dt ${i18nAttrs('This sheet', 'Bảng phím tắt này')}>${esc(L(lang, 'This sheet', 'Bảng phím tắt này'))}</dt><dd>${kbd('?')}</dd>
      </dl>
      <p class="label" ${i18nAttrs('Reader', 'Trình đọc')}>${esc(L(lang, 'Reader', 'Trình đọc'))}</p>
      <dl>
        <dt ${i18nAttrs('Previous / next doc', 'Chương trước / sau')}>${esc(L(lang, 'Previous / next doc', 'Chương trước / sau'))}</dt><dd>${kbd('[')}${kbd(']')} ${orSpan} ${kbd('k')}${kbd('j')}</dd>
        <dt ${i18nAttrs('Mark done', 'Đánh dấu đã đọc')}>${esc(L(lang, 'Mark done', 'Đánh dấu đã đọc'))}</dt><dd>${kbd('m')}</dd>
        <dt ${i18nAttrs('Bookmark', 'Đánh dấu trang')}>${esc(L(lang, 'Bookmark', 'Đánh dấu trang'))}</dt><dd>${kbd('b')}</dd>
        <dt ${i18nAttrs('Pin to queue', 'Ghim vào hàng đợi')}>${esc(L(lang, 'Pin to queue', 'Ghim vào hàng đợi'))}</dt><dd>${kbd('q')}</dd>
        <dt ${i18nAttrs('Notes', 'Ghi chú')}>${esc(L(lang, 'Notes', 'Ghi chú'))}</dt><dd>${kbd('n')}</dd>
        <dt ${i18nAttrs('Focus mode', 'Chế độ tập trung')}>${esc(L(lang, 'Focus mode', 'Chế độ tập trung'))}</dt><dd>${kbd('f')}</dd>
        <dt ${i18nAttrs('Toggle contents', 'Ẩn/hiện mục lục')}>${esc(L(lang, 'Toggle contents', 'Ẩn/hiện mục lục'))}</dt><dd>${kbd('t')}</dd>
      </dl>
    </section>

    <div class="toasts" id="appToasts" aria-live="polite"></div>
    ${island('CommandPalette')}
    ${nav === 'ask' || isGuest ? '' : island('AiBuddy')}
    <script type="module" src="/assets/app.js"></script>
  </body>
</html>`;
}

export function renderPairPage(opts: { next: string; token: string; defaultMode?: 'passcode' | 'code'; lang?: Lang }): string {
  const safeNext = opts.next.startsWith('/') && !opts.next.startsWith('//') ? opts.next : '/';
  const token = opts.token;
  const defaultMode = opts.defaultMode ?? 'passcode';
  const lang: Lang = opts.lang ?? 'en';

  return `<!doctype html>
<html lang="${lang}" data-lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="referrer" content="no-referrer" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" content="#fbfbfc" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#0d0e10" media="(prefers-color-scheme: dark)" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" type="image/svg+xml" href="/icons/icon.svg" />
    <link rel="apple-touch-icon" href="/icons/icon-192.png" />
    <title>${esc(L(lang, 'Sign in', 'Đăng nhập'))} · lib</title>
    <script src="/theme-init.js"></script>
    <link rel="stylesheet" href="/assets/app.css" />
  </head>
  <body>
    <main class="pair-wrap" data-next="${esc(safeNext)}" data-token="${esc(token)}" data-default-mode="${defaultMode}">
      <section class="pair-card" aria-labelledby="pair-title">
        <header class="pair-head">
          <div class="pair-head-brand">
            <svg class="pair-mark" viewBox="0 0 32 32" width="32" height="32" fill="none" aria-hidden="true">
              <rect x="0.5" y="0.5" width="31" height="31" rx="8" fill="#0d0e10" stroke="#262930" />
              <rect x="6.5" y="7" width="3.8" height="18" rx="1.1" fill="#f2f4f7" />
              <rect x="12.1" y="8.5" width="3.8" height="16.5" rx="1.1" fill="#f2f4f7" />
              <rect x="17.8" y="8.5" width="3.8" height="16.5" rx="1.1" fill="#6ea1ff" transform="rotate(12 17.8 25)" />
            </svg>
            <h1 id="pair-title" class="pair-title" ${i18nAttrs('Sign in', 'Đăng nhập')}>${esc(L(lang, 'Sign in', 'Đăng nhập'))}</h1>
          </div>
          <button type="button" class="icon-btn lang-btn mono" data-lang-toggle ${i18nAria(lang, 'Switch language (EN / VI)', 'Đổi ngôn ngữ (EN / VI)')}>
            <span class="l-en">EN</span>
            <span class="l-vi">VI</span>
          </button>
        </header>

        <p class="pair-desc" id="pairStatus"${token ? '' : ' hidden'}>${token ? esc(L(lang, 'Verifying…', 'Đang xác thực…')) : ''}</p>

        <div class="tabs pair-tabs" role="tablist" ${i18nAria(lang, 'Sign-in method', 'Phương thức đăng nhập', false)}${token ? ' hidden' : ''}>
          <button type="button" role="tab" data-pair-mode="passcode" aria-selected="${defaultMode === 'passcode' ? 'true' : 'false'}" ${i18nAttrs('Passcode', 'Mã truy cập')}>${esc(L(lang, 'Passcode', 'Mã truy cập'))}</button>
          <button type="button" role="tab" data-pair-mode="code" aria-selected="${defaultMode === 'code' ? 'true' : 'false'}" ${i18nAttrs('Pairing code', 'Mã ghép nối')}>${esc(L(lang, 'Pairing code', 'Mã ghép nối'))}</button>
        </div>

        <form id="pairForm" class="pair-form"${token ? ' hidden' : ''} novalidate>
          <label class="pair-field" id="pairPassGroup"${defaultMode !== 'passcode' ? ' hidden' : ''}>
            <span class="pair-label" ${i18nAttrs('Passcode', 'Mã truy cập')}>${esc(L(lang, 'Passcode', 'Mã truy cập'))}</span>
            <input id="pairPasscode" name="passcode" type="password" autocomplete="current-password" placeholder="••••••••" />
          </label>

          <label class="pair-field" id="pairCodeGroup"${defaultMode !== 'code' ? ' hidden' : ''}>
            <span class="pair-label" ${i18nAttrs('Pairing code', 'Mã ghép nối')}>${esc(L(lang, 'Pairing code', 'Mã ghép nối'))}</span>
            <input id="pairCode" name="code" type="text" inputmode="text" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="7" placeholder="A7K9X2" />
          </label>

          <button id="pairSubmit" type="submit" class="pair-btn" ${
            defaultMode === 'passcode'
              ? i18nAttrs('Sign in', 'Đăng nhập')
              : i18nAttrs('Pair', 'Ghép thiết bị')
          }>${esc(defaultMode === 'passcode' ? L(lang, 'Sign in', 'Đăng nhập') : L(lang, 'Pair', 'Ghép thiết bị'))}</button>
        </form>

        <div class="pair-guest-block"${token ? ' hidden' : ''}>
          <div class="pair-divider"><span ${i18nAttrs('or', 'hoặc')}>${esc(L(lang, 'or', 'hoặc'))}</span></div>
          <button id="pairGuestBtn" type="button" class="pair-guest-btn" ${i18nAttrs('Enter as guest', 'Zô đọc free')}>${esc(L(lang, 'Enter as guest', 'Zô đọc free'))}</button>
        </div>

        <p id="pairError" class="pair-error" role="alert" hidden></p>
      </section>
    </main>
    <script type="module" src="/assets/pair.js"></script>
  </body>
</html>`;
}

export function htmlResponse(html: string, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      Vary: 'Cookie',
      'Content-Security-Policy': buildCspHeader(),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...(extraHeaders ?? {}),
    },
  });
}
