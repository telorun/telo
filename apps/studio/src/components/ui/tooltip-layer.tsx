import { useEffect, useState } from "react"

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip"

/** How long the pointer rests on an element before its tooltip shows. */
const SHOW_AFTER_MS = 400

interface Shown {
  text: string
  rect: { left: number; top: number; width: number; height: number }
}

/**
 * The one tooltip of the app, for every element that carries `data-tooltip`.
 *
 * A browser's own `title` tooltip is unstyled, slow, never shown on a disabled
 * control or by touch, and cannot hold a sentence of explanation. Asking for
 * one tooltip per control would mount a Radix tooltip for each of the hundreds
 * of buttons a canvas draws, so this listens once on the document, finds the
 * nearest `data-tooltip` under the pointer or the focus, and shows the same
 * tooltip primitive anchored over that element. Mount it once, inside the theme.
 */
export function TooltipLayer() {
  const [shown, setShown] = useState<Shown | null>(null)

  useEffect(() => {
    let timer: number | undefined
    let current: Element | null = null

    const hide = () => {
      window.clearTimeout(timer)
      current = null
      setShown(null)
    }
    const show = (element: Element, after: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const text = element.getAttribute("data-tooltip")?.trim()
        if (!text || !element.isConnected) return
        const { left, top, width, height } = element.getBoundingClientRect()
        setShown({ text, rect: { left, top, width, height } })
      }, after)
    }
    const targetOf = (event: Event): Element | null =>
      event.target instanceof Element ? event.target.closest("[data-tooltip]") : null

    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch") return
      const element = targetOf(event)
      if (element === current) return
      hide()
      if (element) {
        current = element
        show(element, SHOW_AFTER_MS)
      }
    }
    const focus = (event: FocusEvent) => {
      const element = targetOf(event)
      if (element && event.target instanceof Element && event.target.matches(":focus-visible")) {
        hide()
        current = element
        show(element, 0)
      }
    }
    const leave = (event: Event) => {
      // The pointer left the window, or focus left the element it showed for.
      if (event.type === "pointerout" && (event as PointerEvent).relatedTarget) return
      hide()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide()
    }

    document.addEventListener("pointerover", over, true)
    document.addEventListener("pointerout", leave, true)
    document.addEventListener("pointerdown", hide, true)
    document.addEventListener("focusin", focus, true)
    document.addEventListener("focusout", hide, true)
    document.addEventListener("keydown", escape, true)
    // A canvas pans and a panel scrolls under a still pointer.
    document.addEventListener("scroll", hide, true)
    document.addEventListener("wheel", hide, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("pointerover", over, true)
      document.removeEventListener("pointerout", leave, true)
      document.removeEventListener("pointerdown", hide, true)
      document.removeEventListener("focusin", focus, true)
      document.removeEventListener("focusout", hide, true)
      document.removeEventListener("keydown", escape, true)
      document.removeEventListener("scroll", hide, true)
      document.removeEventListener("wheel", hide, true)
    }
  }, [])

  return (
    <TooltipProvider>
      <Tooltip open={!!shown}>
        <TooltipTrigger asChild>
          <span
            aria-hidden
            data-tooltip-anchor
            className="pointer-events-none fixed"
            style={shown ? shown.rect : { left: 0, top: 0, width: 0, height: 0 }}
          />
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} className="whitespace-pre-line">
          {shown?.text}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
