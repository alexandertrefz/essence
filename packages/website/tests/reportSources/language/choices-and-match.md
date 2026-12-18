# Programs behind the reports on `language/choices-and-match.mdx`

## routes.es:9:12 `assignment-type-mismatch`

```essence
import {
	from host { terminal }
}

implementation {

	variable current = Route#Home

	current = #Article("choices")
	choice Route {
		Home,
		Article { slug: String },
	}

	choice Colour {
		Red,
		Green,
		Blue,
	}

	constant reading: Route = #Article("choices")
	constant chosen: Colour = #Green

	Terminal.inspect(reading::is(#Article("choices"))) // true
	Terminal.inspect(reading::isNot(#Home)) // true
	Terminal.inspect(chosen::is(#Red)) // false
	terminal::print(Colour.cases()::length()) // 3
	Terminal.inspect(Colour.cases()::firstItem()) // Colour#Red
	Terminal.inspect(reading) // Route#Article("choices")
}
```

## routes.es:14:6 `missing-case`

```essence
import {
	from host { terminal }
}

implementation {
	choice Route {
		Home,
		Article { slug: String },
		Search { query: String, page: Integer },
		Archive { year: Integer },
	}

	function path(_ route: Route) -> String {
		<- match route -> String {
			case #Home    { <- "/" }
			case #Article { <- "/articles/{@.slug}" }
			case #Search  { <- "/search?q={@.query}&page={@.page}" }
		}
	}

	constant landing: Route = #Home
	constant reading: Route = #Article({ slug = "choices" })
	constant looking: Route = #Search({ query = "match", page = 2 })

	terminal::print(path(landing)) // /
	terminal::print(path(reading)) // /articles/choices
	terminal::print(path(looking)) // /search?q=match&page=2
}
```

## paid.es:4:24 `match-on-non-union`

```essence
implementation {
	variable paid: Boolean = true

	terminal::print(match paid -> String {
		case _ { <- "a" }
	})
}
```
