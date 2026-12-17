import type { ObjectDirective } from 'vue'
import { settings } from './store'
import type { AiTask } from './types'

export function aiReason(task: AiTask): string {
  const s = settings()
  const route = s.routes?.[task]
  if (!route?.baseUrl?.trim() && !s.baseUrl?.trim()) return '请先打开「设置」，填写 AI 服务的 API 地址。'
  if (!route?.apiKey?.trim() && !s.apiKey?.trim()) return '请先打开「设置」，填写 AI 服务的 API Key。'
  return ''
}

type Hint = { reason?: string | false | null; target?: string }
const hints = new WeakMap<HTMLElement, Hint>()
let active: HTMLElement | undefined
let mark: HTMLElement | undefined
let tip: HTMLElement | undefined
let timer: number | undefined

function clear() {
  window.clearTimeout(timer)
  mark?.removeAttribute('data-guide-focus')
  tip?.remove()
  active = mark = tip = undefined
}

function explain(event: Event) {
  const el = event.currentTarget as HTMLElement
  const hint = hints.get(el)
  if (!hint?.reason) return
  if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (event instanceof KeyboardEvent && event.repeat) return
  clear()
  active = el
  const scope = el.closest('dialog, .modal, .lightbox, [role="dialog"]') ?? document
  const dest = hint.target && scope.querySelector<HTMLElement>(hint.target)
  if (dest) {
    for (let p = dest.parentElement; p; p = p.parentElement) {
      if (p instanceof HTMLDetailsElement) p.open = true
    }
    if (dest.getClientRects().length) {
      dest.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      dest.focus({ preventScroll: true })
      mark = dest
      mark.setAttribute('data-guide-focus', '')
    }
  }
  tip = document.createElement('div')
  tip.className = 'guide-tip'
  tip.setAttribute('role', 'alert')
  tip.textContent = hint.reason
  ;(el.closest('dialog[open]') ?? document.body).append(tip)
  if ((mark ?? el).getBoundingClientRect().top > innerHeight / 2) tip.classList.add('at-top')
  timer = window.setTimeout(clear, 5500)
}

function sync(el: HTMLElement, hint?: Hint | null) {
  if (active === el && hints.get(el)?.reason !== hint?.reason) clear()
  if (hint?.reason) {
    hints.set(el, hint)
    el.setAttribute('aria-disabled', 'true')
    el.setAttribute('aria-description', hint.reason)
    el.setAttribute('data-guide', hint.reason)
  } else {
    hints.delete(el)
    el.removeAttribute('aria-disabled')
    el.removeAttribute('aria-description')
    el.removeAttribute('data-guide')
  }
}

// Capture before Vue click handlers (including checkbox defaults). Busy controls stay natively disabled.
export const guide: ObjectDirective<HTMLElement, Hint | null | undefined> = {
  mounted(el, { value }) {
    sync(el, value)
    el.addEventListener('click', explain, true)
    el.addEventListener('keydown', explain, true)
  },
  updated(el, { value }) { sync(el, value) },
  beforeUnmount(el) {
    if (active === el) clear()
    el.removeEventListener('click', explain, true)
    el.removeEventListener('keydown', explain, true)
  },
}
