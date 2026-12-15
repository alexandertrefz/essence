import {
	from "./Boolean.es" { Boolean }
	from "./Dictionary.es" { Dictionary }
	from "./Future.es" { Future }
	from "./List.es" { List }
	from "./Protocols.es" {
		Equatable
		Printable
	}
	from "./Result.es" { Result }
	from "./String.es" { String }
}

declarations {

	// The host's files, as a capability. A Module reaches them only through
	// `from host { files }` or a Parameter. A test runs with an empty store
	// in memory, so no test touches the disk unless it is handed the host's.
	//
	// Every reading and writing answers a Future, because a file system
	// answers when it is done. A path is a String, read as the host reads
	// one: relative to where the Program was started, with `/` between names.

	/// Why a file could not be read, written, listed or removed.
	///
	/// The Case `#NotFound` is a path where there is nothing. The Case `#NotPermitted` is a path the host refused to touch. The Case `#Failed` is every other reason, and its `reason` says which.
	///
	/// Each Case carries the path as it was written.
	choice FileFailure {
		NotFound { path: String },
		NotPermitted { path: String },
		Failed { path: String, reason: String },
	}

	// Printing is written, for the reason `HttpFailure`'s is: a derived
	// rendering prints the Case name alone, and the path would go missing.
	namespace FileFailure for FileFailure is Equatable, is Printable {
		/// Answers the failure as a String, written `NotFound(…)`, `NotPermitted(…)` or `Failed({ … })`.
		///
		/// The path is quoted, as a String payload is quoted inside any structure. The `#` sigil is left out, as `Result` prints `Failure`.
		///
		/// @example
		///   constant failure = FileFailure#NotFound("notes.txt")
		///
		///   expect failure::toString()::is("NotFound(\"notes.txt\")")
		///
		/// @returns — the rendering of the Case and what it carries.
		toString() -> String
	}

	// A host hands in six Functions, one per Method. Each Method passes its
	// Arguments through, so the surface a Program reads is labelled Essence
	// and what crosses to the host is positional.

	/// A way to read and write the host's files.
	///
	/// A Module reaches the host's own by naming it in `from host { files }`, or by taking one as a Parameter. A test builds one with `Files.holding(_:)`, which keeps its files in memory.
	type Files = distinct {
		readText: (_ path: String) -> Future<Result<String, FileFailure>>,
		writeText: (
			_ text: String,
			_ path: String,
		) -> Future<Result<{}, FileFailure>>,
		append: (
			_ text: String,
			_ path: String,
		) -> Future<Result<{}, FileFailure>>,
		exists: (_ path: String) -> Future<Boolean>,
		list: (
			_ directory: String,
		) -> Future<Result<List<String>, FileFailure>>,
		remove: (_ path: String) -> Future<Result<{}, FileFailure>>,
	}

	// `holding` is native. A store that a write changes and a later read sees
	// is state, and an Essence Function captures nothing it can change.
	namespace Files for Files {
		/// Answers files kept in memory, starting with the given contents, by path.
		///
		/// Writing changes the store, and every later reading sees the change. A folder is any path that a stored file's path starts with, so writing a file makes its folders.
		///
		/// @example
		///   constant files = Files.holding(["notes/today.txt" = "rain"])
		///   constant read = complete files::readText(at "notes/today.txt")
		///
		///   expect read::value(defaultingTo "")::is("rain")
		///
		/// @param _ — the text of each file, by its path
		/// @returns — files that never reach the host.
		static holding(_ contents: Dictionary<String, String>) -> Files

		/// Answers work that reads the whole file at the given path as text.
		///
		/// The text is decoded as UTF-8. Bytes that are not text are read as replacement characters.
		///
		/// @example
		///   constant files = Files.holding(["a.txt" = "one"])
		///   constant read = complete files::readText(at "a.txt")
		///   constant missing = complete files::readText(at "b.txt")
		///
		///   expect read::value(defaultingTo "")::is("one")
		///   expect missing::is(#Failure(FileFailure#NotFound("b.txt")))
		///
		/// @param at — the path of the file
		/// @returns — work answering the text, or why there is none.
		readText(at path: String) -> Future<Result<String, FileFailure>> {
			<- @.readText(path)
		}

		/// Answers work that replaces the file at the given path with the text.
		///
		/// A file that is not there yet is made, and so are the folders its path names.
		///
		/// @example
		///   constant files = Files.holding([=])
		///   constant written = complete files::writeText("one", to "a.txt")
		///   constant read = complete files::readText(at "a.txt")
		///
		///   expect written::hasValue()
		///   expect read::value(defaultingTo "")::is("one")
		///
		/// @param _ — the whole new text of the file
		/// @param to — the path of the file
		/// @returns — work answering nothing, or why the text was not written.
		writeText(
			_ text: String,
			to path: String,
		) -> Future<Result<{}, FileFailure>> {
			<- @.writeText(text, path)
		}

		/// Answers work that adds the text to the end of the file at the given path.
		///
		/// A file that is not there yet is made, as `writeText(_:to:)` makes one.
		///
		/// @example
		///   constant files = Files.holding(["log.txt" = "one"])
		///   constant appended = complete files::append(" two", to "log.txt")
		///   constant read = complete files::readText(at "log.txt")
		///
		///   expect appended::hasValue()
		///   expect read::value(defaultingTo "")::is("one two")
		///
		/// @param _ — the text to add
		/// @param to — the path of the file
		/// @returns — work answering nothing, or why the text was not added.
		append(
			_ text: String,
			to path: String,
		) -> Future<Result<{}, FileFailure>> {
			<- @.append(text, path)
		}

		/// Answers work that answers whether there is a file or a folder at the given path.
		///
		/// A path the host refuses to look at answers `false`.
		///
		/// @example
		///   constant files = Files.holding(["notes/a.txt" = ""])
		///   constant file = complete files::exists(at "notes/a.txt")
		///   constant folder = complete files::exists(at "notes")
		///   constant nothing = complete files::exists(at "b.txt")
		///
		///   expect file
		///   expect folder
		///   expect nothing::negate()
		///
		/// @param at — the path to look at
		/// @returns — work answering `true` when something is there.
		exists(at path: String) -> Future<Boolean> {
			<- @.exists(path)
		}

		/// Answers work that answers the names of what is in the folder at the given path.
		///
		/// The names are bare, without the folder's path, and in code-point order. Files and folders are both named.
		///
		/// @example
		///   constant files = Files.holding(["notes/b.txt" = "", "notes/a.txt" = ""])
		///   constant names = complete files::list(in "notes")
		///
		///   expect names::value(defaultingTo [])::is(["a.txt", "b.txt"])
		///
		/// @param in — the path of the folder
		/// @returns — work answering the names, or why there are none.
		list(
			in directory: String,
		) -> Future<Result<List<String>, FileFailure>> {
			<- @.list(directory)
		}

		/// Answers work that removes the file at the given path.
		///
		/// A folder is not removed, and answers `#Failed`.
		///
		/// @example
		///   constant files = Files.holding(["a.txt" = "one"])
		///   constant removed = complete files::remove(at "a.txt")
		///   constant left = complete files::exists(at "a.txt")
		///
		///   expect removed::hasValue()
		///   expect left::negate()
		///
		/// @param at — the path of the file
		/// @returns — work answering nothing, or why the file was not removed.
		remove(at path: String) -> Future<Result<{}, FileFailure>> {
			<- @.remove(path)
		}
	}
}

export {
	FileFailure
	opaque Files
}
