import {
	from host { files }
}

implementation {
	// Copies a file and answers what each step answered, with the names in
	// the folder after.
	function copy(
		from source: String,
		to target: String,
		listing folder: String,
	) -> Future<String> {
		constant read    = complete files::readText(at source)
		constant text    = read::value(defaultingTo "")
		constant written = complete files::writeText(text, to target)
		constant listed  = complete files::list(in folder)
		constant names   = listed::value(defaultingTo [])::join(with ",")
		constant there   = complete files::exists(at target)

		<- "{read} {written} {names} {there}"
	}
}

export {
	copy
}
