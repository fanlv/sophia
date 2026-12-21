export function focusTimelineRow(viewport: HTMLElement, row: HTMLElement) {
  const bounds = row.getBoundingClientRect();
  const centerOffset = Math.max(0, (viewport.clientHeight - bounds.height) / 2);
  viewport.scrollTop += bounds.top - viewport.getBoundingClientRect().top - centerOffset;
  row.focus({ preventScroll: true });
}
