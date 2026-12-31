/** Reads the emitted CSS the way a viewport of this width would: jsdom itself ignores media queries. */
export function styleAtWidth(element: Element, width: number) {
  const style: Record<string, string> = {};
  const apply = (rules: CSSRuleList) => Array.from(rules).forEach(rule => {
    if ('media' in rule) {
      const min = /^\(min-width:\s*([\d.]+)px\)$/.exec((rule as CSSMediaRule).media.mediaText);
      if (min && width >= Number(min[1])) apply((rule as CSSMediaRule).cssRules);
    } else if ('selectorText' in rule) {
      const { selectorText, style: declared } = rule as CSSStyleRule;
      if (!selectorText.includes(':') && element.matches(selectorText)) {
        Array.from(declared).forEach(name => { style[name] = declared.getPropertyValue(name); });
      }
    }
  });
  Array.from(document.styleSheets).forEach(sheet => apply(sheet.cssRules));
  return style;
}

/** What keeps content inside its own box instead of letting the page scroll: an inner scroller or a viewport bound. */
export function boundsAbove(element: Element, width: number) {
  const bounds: string[] = [];
  for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
    const css = styleAtWidth(node, width);
    const overflow = css['overflow-y'] || css.overflow;
    if (overflow === 'auto' || overflow === 'scroll') bounds.push('scrolls');
    if (css.height === '100%') bounds.push('full height');
    if (overflow === 'hidden' && css['min-height'] === '0') bounds.push('clips');
  }
  return bounds;
}
