import {
	from host { terminal }
}

implementation {

	function greet(_ greetee: String) -> String {
		variable message = "Hello, {greetee}"

		if greetee::isEmpty() {
			message = "Greetee can not be empty!"
		} else if greetee::is("Universe") {
			message = "{message}!"
		} else {
			message = "{message}."
		}

		<- message
	}

	terminal::print(greet(""))
	terminal::print(greet("World"))
	terminal::print(greet("Universe"))
}
