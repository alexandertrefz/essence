implementation {
	type Badge = distinct String
	type Pass = distinct { holder: String }
	type Point = { x: Integer }

	choice Clearance {
		Low,
		High { level: Integer },
	}

	namespace Badges for Badge {
		static issued(to name: String) -> Badge {
			<- Badge(name)
		}
	}

	function admitted(_ name: String) -> Pass {
		<- Pass({ holder = name })
	}

	function cleared() -> Clearance {
		<- #Low
	}
}

export {
	opaque Badge
	Badges
	opaque Clearance
	opaque Pass

	// misplaced-opaque — a structural Type is the same wherever it is written,
	// so it has nothing of its own to hide.
	opaque Point
	admitted
	cleared
}
