const REMOVED = 'script, iframe, frame, frameset, object, embed, link, base, meta, form';
const URL_ATTRIBUTES = new Set(['href', 'src', 'srcset', 'action', 'formaction', 'poster', 'data']);
const LOCAL_URL = /^\s*(blob|data):/i;

// Images and fonts embedded in the file arrive as blob: or data: URLs; any other URL would make
// the browser fetch an address chosen by the file.
function loadsFromElsewhere(value: string): boolean {
  const urls = value.match(/url\(/gi)?.length ?? 0;
  const local = value.match(/url\(\s*['"]?\s*(blob|data):/gi)?.length ?? 0;
  return urls !== local || /image-set\(/i.test(value);
}

// The browser serialises standard properties canonically, so `url(` can't hide behind CSS
// escapes there; custom properties keep their raw text, so any escape in one is dropped too.
function cleanDeclarations(style: CSSStyleDeclaration) {
  const names = Array.from({ length: style.length }, (_, i) => style.item(i));
  for (const name of names) {
    const value = style.getPropertyValue(name);
    if (loadsFromElsewhere(value) || (name.startsWith('--') && value.includes('\\'))) {
      style.removeProperty(name);
    }
  }
}

function cleanRules(rules: CSSRuleList) {
  for (const rule of Array.from(rules)) {
    if ('style' in rule && rule.style instanceof CSSStyleDeclaration) cleanDeclarations(rule.style);
    if ('cssRules' in rule && rule.cssRules instanceof CSSRuleList) cleanRules(rule.cssRules);
  }
}

// Re-serialising the parsed rules keeps only what was cleaned; a rule that still names a URL
// after cleaning is an at-rule such as @import and is dropped whole.
function cleanStylesheet(element: HTMLStyleElement | SVGStyleElement) {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(element.textContent ?? '');
    cleanRules(sheet.cssRules);
    element.textContent = Array.from(sheet.cssRules, (rule) => rule.cssText)
      .filter((css) => !loadsFromElsewhere(css))
      .join('\n');
  } catch {
    element.remove();
  }
}

function cleanAttributes(element: Element) {
  for (const { name, localName, value } of Array.from(element.attributes)) {
    if (localName === 'style') continue;
    const unsafe =
      localName.startsWith('on') ||
      (URL_ATTRIBUTES.has(localName) && (localName === 'srcset' || !LOCAL_URL.test(value))) ||
      loadsFromElsewhere(value);
    if (unsafe) element.removeAttribute(name);
  }
  if ('style' in element && element.style instanceof CSSStyleDeclaration) {
    cleanDeclarations(element.style);
  }
}

/**
 * Makes HTML rendered from an untrusted file inert, in place: nothing in it can run, navigate
 * or load anything from outside the file. Call it while `root` is still detached from the page.
 */
export function neutralize(root: HTMLElement) {
  root.querySelectorAll(REMOVED).forEach((element) => element.remove());
  root.querySelectorAll('style').forEach(cleanStylesheet);
  root.querySelectorAll('*').forEach(cleanAttributes);
  root.querySelectorAll('a').forEach((link) => {
    for (const name of ['href', 'xlink:href', 'target', 'ping']) link.removeAttribute(name);
  });
}
