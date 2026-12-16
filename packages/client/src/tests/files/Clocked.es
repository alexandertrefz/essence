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

	function local() -> String {
		<- clock::now()::dateTime(in clock::zone())::toString()
	}
}

export {
	local
	moment
	stamp
}
