import {
	from host { storage: KeyValueStore }
}

implementation {
	type KeyValueStore = distinct {
		read: (_ key: String) -> Optional<String>,
		write: (_ key: String, _ value: String) -> {},
		fetch: (_ key: String) -> Future<String>,
	}

	function remember(_ name: String) -> String {
		storage.write("last", name)

		<- storage.read("last")::value(defaultingTo "nobody")
	}

	function fetched(_ key: String) -> Future<String> {
		<- storage.fetch(key)
	}
}

export {
	fetched
	remember
}
