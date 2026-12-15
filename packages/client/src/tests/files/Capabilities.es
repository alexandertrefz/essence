import {
	from host {
		http
		random
		terminal
		timer
	}
}

implementation {
	function greet(_ name: String) -> {} {
		terminal::print("Hello, {name}!")
		terminal::write("done", to #Error)

		<- {}
	}

	function heard() -> Optional<String> {
		<- terminal::readLine()
	}

	function later(_ name: String) -> Future<String> {
		<- timer::sleep(milliseconds 5)::map((_) { <- "late {name}" })
	}

	function roll() -> Integer {
		<- random::drawInteger(between 1, and 1000)
	}

	function status(of url: String) -> Future<String> {
		<- http::get(url)
			::map((answer) {
				<- match answer -> String {
					case #Value(response) {
						<- "{response.status} {response.body}"
					}
					case #Failure(failure) { <- failure::toString() }
				}
			})
	}
}

export {
	greet
	heard
	later
	roll
	status
}
