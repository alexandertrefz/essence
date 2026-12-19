## Tests beside the code

```
tests {
	test "greets by name" {
		expect greet("Grace")::is("Hello, Grace!")
	}
}
```

They run again as you type. Change the expected text, and the test turns red before you save. A build leaves the whole block out.

[Your first test](https://essencelang.org/docs/getting-started/your-first-test) has more.
