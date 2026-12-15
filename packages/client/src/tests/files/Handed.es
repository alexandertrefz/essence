import {
	from "essence:http" { Http }
}

implementation {
	function shout(_ name: String, on terminal: Terminal) -> {} {
		terminal::print(name::uppercase())

		<- {}
	}

	function fetched(using http: Http) -> Future<Boolean> {
		<- http::get("https://example.com")
			::map((answer) { <- answer::hasFailed() })
	}

	function each(_ item: Integer, doing act: (_: Integer) -> {}) -> {} {
		<- act(item)
	}
}

export {
	each
	fetched
	shout
}
