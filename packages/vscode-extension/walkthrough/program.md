## hello.es

```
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
```

- `from host { terminal }` asks for the terminal the program prints to.
- `implementation { … }` holds the statements, which run from top to bottom.
- `<-` returns a value, and `::` calls a method on one.

[Your first program](https://essencelang.org/docs/getting-started/your-first-program) goes through it line by line.
