import {
	from host { clock }
	from "essence:time" { Instant }
}

implementation {
	function stamp() -> String {
		<- clock::now()::toString()
	}

	function moment() -> Instant {
		<- clock::now()
	}
}

export {
	moment
	stamp
}
