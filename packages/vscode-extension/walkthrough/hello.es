import {
	from host { terminal }
}

implementation {
	function greet(_ name: String) -> String {
		constant greeting = "Hello, {name}!"

		<- greeting
	}

	terminal::print(greet("Ada"))
}

tests {
	test "greets by name" {
		expect greet("Grace")::is("Hello, Grace!")
	}
}
