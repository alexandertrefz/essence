import * as vscode from "vscode"

// The `essence` tasks of "Run Task". A task runs the CLI the extension ships, so
// it needs nothing installed, and the `$essence` matcher puts what it reports
// into Problems.

export const taskType = "essence"

// What each command does when a task names no files. A check covers the whole
// workspace. A build writes beside its source, so it takes the open file only.
// The test run finds its files itself.
const commands = {
	check: { files: ["**/*.es"], group: vscode.TaskGroup.Build },
	build: { files: ["${file}"], group: vscode.TaskGroup.Build },
	test: { files: [], group: vscode.TaskGroup.Test },
}

// `resolveCli` answers the executable, its arguments and its environment, or
// nothing where no CLI can run, which it has reported by then.
export function createTaskProvider(resolveCli) {
	async function taskFor(definition, scope) {
		let command = commands[definition.command]

		if (command === undefined) {
			return undefined
		}

		let cli = await resolveCli()

		if (cli === undefined) {
			return undefined
		}

		let task = new vscode.Task(
			// The definition as it was written, which VS Code matches the
			// answer by.
			definition,
			scope,
			definition.command,
			"essence",
			new vscode.ProcessExecution(
				cli.command,
				[
					...cli.args,
					definition.command,
					...(definition.files ?? command.files),
					...(definition.args ?? []),
				],
				{ env: cli.env },
			),
			"$essence",
		)

		task.group = command.group

		return task
	}

	return {
		provideTasks: async () => {
			let folders = vscode.workspace.workspaceFolders ?? []
			let tasks = await Promise.all(
				folders.flatMap((folder) =>
					Object.keys(commands).map((command) =>
						taskFor({ type: taskType, command }, folder),
					),
				),
			)

			return tasks.filter((task) => task !== undefined)
		},
		// A task of a `tasks.json`, which carries its definition alone.
		resolveTask: (task) =>
			taskFor(task.definition, task.scope ?? vscode.TaskScope.Workspace),
	}
}
