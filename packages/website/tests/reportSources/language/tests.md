# Programs behind the reports on `language/tests.mdx`

## Snapshots.es:25:10 `test-failed`

```essence
implementation {
	type Standing = { team: String, points: Integer }

	constant table: List<Standing> = [
		{ team = "Lions", points = 8 },
		{ team = "Tigers", points = 4 },
	]

	function headline(of table: List<Standing>) -> String {
		<- match table::firstItem() -> String {
			case #Value(leader) {
				<- "{leader.team} lead with {leader.points} points"
			}
			case #Empty { <- "no games played" }
		}
	}
}

tests {
	test "renders the headline" {
		expect headline(of table) matches snapshot
	}

	test "renders the whole table" {
		expect table matches snapshot from "table"
	}

	test "renders {team}" across ["Lions", "Tigers"] (team: String) {
		expect team matches snapshot from "team"
	}
}
```

```text
// file: __snapshots__/Snapshots.es.snap
// Snapshots recorded by `essence test`. They are read back on every run,
// so a change here is a change to what the tests assert. Rewrite them with
// `essence test --update`.

snapshot "table"
	[{ team = "Lions", points = 7 }, { team = "Tigers", points = 4 }]

snapshot "team [0]"
	Lions

snapshot "team [1]"
	Tigers
```
