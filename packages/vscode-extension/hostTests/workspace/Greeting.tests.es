import {
	from "./Greeting.es" { greet }
}

tests {
	suite "greet" {
		test "greets by name" {
			constant greeting = greet("Grace")

			expect greeting::is("Hello, Grace!")
		}

		// Wrong on purpose, for the failure the Test Explorer shows.
		test "says goodbye" {
			expect greet("Grace")::is("Goodbye, Grace!")
		}
	}
}
