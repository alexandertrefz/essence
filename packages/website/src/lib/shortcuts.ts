/*
 * Shortcuts of one plain key. They stay out of the way of a reader who types,
 * and of the browser's own shortcuts.
 *
 * The key is compared as the character it writes, since `[` and `/` need Shift,
 * Option or AltGr on many keyboards. Windows reports AltGr as Control with Alt,
 * so Control only counts without Alt.
 */

const FIELDS = "input, textarea, select, [contenteditable]"

export function isShortcut(event: KeyboardEvent, key: string): boolean {
	let isTyping =
		event.target instanceof Element && event.target.closest(FIELDS) !== null

	return (
		event.key === key &&
		!event.defaultPrevented &&
		!event.repeat &&
		!event.metaKey &&
		!(event.ctrlKey && !event.altKey) &&
		!isTyping
	)
}
