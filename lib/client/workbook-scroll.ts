export function workbookScrollContainer(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (/(auto|scroll)/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return null;
}

export function workbookScrollTop(element: HTMLElement) {
  return workbookScrollContainer(element)?.scrollTop ?? window.scrollY;
}

export function restoreWorkbookScroll(element: HTMLElement, top: number) {
  const container = workbookScrollContainer(element);
  if (container) container.scrollTo({ top, behavior: 'instant' });
  else window.scrollTo({ top, behavior: 'instant' });
}

export function focusWorkbookControl(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement)
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  element.focus({ preventScroll: true });
  // Scroll each nested container, reserving space for the dashboard's sticky header.
  const offset = 96;
  let container = workbookScrollContainer(element);
  while (container) {
    container.scrollTo({
      top: Math.max(0, container.scrollTop + element.getBoundingClientRect().top - container.getBoundingClientRect().top - offset),
      behavior: 'instant',
    });
    container = workbookScrollContainer(container);
  }
  const top = element.getBoundingClientRect().top;
  if (top < offset || top > window.innerHeight - offset)
    window.scrollTo({ top: Math.max(0, window.scrollY + top - offset), behavior: 'instant' });
}
