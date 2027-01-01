export function focusTimelineRow(viewport: HTMLElement, row: HTMLElement) {
  const bounds = row.getBoundingClientRect();
  const centerOffset = Math.max(0, (viewport.clientHeight - bounds.height) / 2);
  viewport.scrollTop += bounds.top - viewport.getBoundingClientRect().top - centerOffset;
  row.focus({ preventScroll: true });
}

export function flashChatBackground(element: HTMLElement) {
  const background = getComputedStyle(element).backgroundColor;
  return element.animate?.([
    { backgroundColor: `color-mix(in srgb, var(--accent) 28%, ${background})` },
    { backgroundColor: background },
  ], 1200);
}
