// How the page makes its elements. Words go in only as text, so no word of a form can become an element or a script.

type Child = Node | string | null

export function el<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  attributes: Record<string, string | boolean> = {},
  ...children: Child[]
): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) if (value !== false) element.setAttribute(name, value === true ? "" : value)
  element.append(...children.filter((child) => child !== null))
  return element
}

/** Words of the firm or of a person. The language can be another one than the page's, also one that goes from right to left. */
export const said = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, ...children: Child[]) =>
  el(tag, { class: className, dir: "auto" }, ...children)

export function button(className: string, label: string, act: () => void): HTMLButtonElement {
  const made = el("button", { type: "button", class: className }, label)
  made.addEventListener("click", act)
  return made
}
