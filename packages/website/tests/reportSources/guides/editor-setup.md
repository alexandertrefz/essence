# Programs behind the reports on `guides/editor-setup.mdx`

## lights.es:17:6 `missing-case`

```essence
import {
	from host { terminal }
}

implementation {

	choice Light {
		Red,
		Amber,
		Green,
	}

	/// Whether a driver arriving at this Light has to stop.
	/// @param _ — the Light as it is showing now.
	/// @returns — true for every Light that is not Green.
	function waiting(_ light: Light) -> Boolean {
		<- match light -> Boolean {
			case #Red   { <- true }
			case #Green { <- false }
		}
	}

	constant crossing = waiting(#Red)

	terminal::print(crossing) // true
}
```
