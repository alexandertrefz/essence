// What `Imported.es` imports.

export function slug(text, separator) {
	return text.toLowerCase().split(" ").join(separator)
}

export async function later(text) {
	await Promise.resolve()

	return text
}

export function miscounted(text) {
	return text.length
}
