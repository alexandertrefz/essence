// Where a running app listens for a debugger. Node and Chrome both list what can
// be attached to under `/json/list`. See "Attaching" in DEVELOPMENT.md.

export type Endpoint = {
	port: number
	address: string
	// A part of the page's address, for a browser with more than one page open.
	url: string | null
}

export type App = { webSocketUrl: string; isPage: boolean }

type Target = {
	type: string
	url: string
	webSocketDebuggerUrl?: string
}

// A page the browser shows of its own, such as a new tab or the developer tools.
const ownPage = /^(chrome|chrome-extension|devtools|edge|about):/

// What to connect to, or null where nothing fits yet.
export function chosenTarget(
	targets: Array<Target>,
	url: string | null,
): App | null {
	let found = targets.find(
		(target) =>
			target.type === "node" ||
			(target.type === "page" &&
				(url === null
					? !ownPage.test(target.url)
					: target.url.includes(url))),
	)

	return found?.webSocketDebuggerUrl === undefined
		? null
		: {
				webSocketUrl: found.webSocketDebuggerUrl,
				isPage: found.type === "page",
			}
}

// Waits for the app, which may be started together with the debugger.
export async function findTarget(
	{ port, address, url }: Endpoint,
	patience = 10_000,
): Promise<App> {
	let deadline = Date.now() + patience
	let listens = false

	while (true) {
		let targets = await targetsAt(address, port)
		let found = targets === null ? null : chosenTarget(targets, url)

		listens ||= targets !== null

		if (found !== null) {
			return found
		}

		if (Date.now() >= deadline) {
			throw new Error(problemOf({ port, address, url }, listens))
		}

		await new Promise((resolve) => setTimeout(resolve, 100))
	}
}

async function targetsAt(
	address: string,
	port: number,
): Promise<Array<Target> | null> {
	try {
		let response = await fetch(`http://${address}:${port}/json/list`, {
			signal: AbortSignal.timeout(2_000),
		})
		let targets: unknown = await response.json()

		return Array.isArray(targets) ? (targets as Array<Target>) : null
	} catch {
		return null
	}
}

function problemOf({ port, address, url }: Endpoint, listens: boolean): string {
	if (!listens) {
		return (
			`nothing to attach to listens on ${address}:${port} — start Node with ` +
			`'--inspect=${port}', or Chrome with '--remote-debugging-port=${port}'.`
		)
	}

	return url === null
		? `the browser on ${address}:${port} shows no page to attach to.`
		: `the browser on ${address}:${port} shows no page with '${url}' in its address.`
}
