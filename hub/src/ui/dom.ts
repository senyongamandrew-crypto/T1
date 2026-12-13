/**
 * A 40-line rendering layer.
 *
 * `html` is a tagged template that escapes every interpolation unless it is
 * explicitly wrapped in `raw()`, so a business name containing an ampersand or a
 * support agent pasting a message with quotes cannot break a screen or inject
 * markup. Events are attached once, by delegation, in `app.ts`.
 */

export class Raw {
  constructor(readonly value: string) {}
}

export const raw = (value: string): Raw => new Raw(value);

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const esc = (value: unknown): string =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);

function render(value: unknown): string {
  if (value === null || value === undefined || value === false) return "";
  if (value instanceof Raw) return value.value;
  if (Array.isArray(value)) return value.map(render).join("");
  return esc(value);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  let out = strings[0] ?? "";
  for (let i = 0; i < values.length; i += 1) {
    out += render(values[i]) + (strings[i + 1] ?? "");
  }
  return new Raw(out);
}

/** Class list helper: `cls("a", cond && "b")`. */
export const cls = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(" ");

export const qs = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T | null =>
  root.querySelector<T>(selector);

export const qsa = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T[] =>
  Array.from(root.querySelectorAll<T>(selector));

export const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

export function downloadText(filename: string, text: string, type = "text/csv;charset=utf-8"): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const formValue = (root: ParentNode, name: string): string => {
  const field = root.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    `[name="${name}"]`,
  );
  return field?.value ?? "";
};

export const formChecked = (root: ParentNode, name: string): boolean =>
  root.querySelector<HTMLInputElement>(`[name="${name}"]`)?.checked ?? false;

export const formValues = (root: ParentNode, name: string): string[] =>
  qsa<HTMLInputElement>(`input[name="${name}"]:checked`, root).map((el) => el.value);
