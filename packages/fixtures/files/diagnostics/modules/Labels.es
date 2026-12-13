import {
	from "./Point.es" { Point }
}

implementation {

	// orphan-conformance — `Point.es` declares Point and the standard library
	// declares 'Printable', so this file may declare neither's conformance. The
	// Help names both places that may.
	namespace Labels for Point is Printable {
		toString() -> String {
			<- "({@.x}, {@.y})"
		}
	}
}
